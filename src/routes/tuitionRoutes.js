import { Router } from "express";
import { ObjectId } from "mongodb";
import { logDatabaseError } from "../config/db.js";

const editableFields = new Set([
  "title",
  "subject",
  "classLevel",
  "mode",
  "location",
  "monthlyFee",
  "daysPerWeek",
  "bannerImage",
  "description",
]);

const requiredFields = [
  "title",
  "subject",
  "classLevel",
  "mode",
  "monthlyFee",
  "daysPerWeek",
  "description",
];

const freePlanSlots = [1, 2];
const maximumFreePlanPosts = 2;
const maximumSlotRetries = 3;

const publicProjection = {
  _id: 1,
  title: 1,
  subject: 1,
  classLevel: 1,
  mode: 1,
  location: 1,
  monthlyFee: 1,
  daysPerWeek: 1,
  bannerImage: 1,
  description: 1,
  tutorName: 1,
  approvalStatus: 1,
  isActive: 1,
  createdAt: 1,
};

function databaseError(res, context, error) {
  logDatabaseError(context, error);
  return res.status(500).json({
    success: false,
    message: "A database error occurred.",
  });
}

function publicTuition(tuition) {
  return {
    id: tuition._id.toString(),
    title: tuition.title,
    subject: tuition.subject,
    classLevel: tuition.classLevel,
    mode: tuition.mode,
    location: tuition.location,
    monthlyFee: tuition.monthlyFee,
    daysPerWeek: tuition.daysPerWeek,
    bannerImage: tuition.bannerImage,
    description: tuition.description,
    tutorName: tuition.tutorName,
    approvalStatus: tuition.approvalStatus,
    isActive: tuition.isActive,
    createdAt: tuition.createdAt,
  };
}

function validateTuitionInput(body, { partial = false } = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object." };
  }

  const keys = Object.keys(body);
  if (keys.some((key) => !editableFields.has(key))) {
    return { error: "Request contains fields that cannot be changed." };
  }
  if (partial && keys.length === 0) {
    return { error: "Provide at least one tuition field to update." };
  }

  const value = {};
  for (const field of keys) {
    const fieldValue = body[field];

    if (["title", "subject", "classLevel", "description", "location"].includes(field)) {
      if (typeof fieldValue !== "string") {
        return { error: `${field} must be a string.` };
      }

      const trimmedValue = fieldValue.trim();
      const limits = {
        title: 160,
        subject: 100,
        classLevel: 80,
        description: 10000,
        location: 250,
      };

      if (trimmedValue.length > limits[field]) {
        return { error: `${field} is too long.` };
      }
      if (field !== "location" && trimmedValue.length === 0) {
        return { error: `${field} is required.` };
      }
      value[field] = trimmedValue;
      continue;
    }

    if (field === "mode") {
      if (fieldValue !== "Online" && fieldValue !== "Offline") {
        return { error: 'mode must be "Online" or "Offline".' };
      }
      value.mode = fieldValue;
      continue;
    }

    if (field === "monthlyFee") {
      if (typeof fieldValue !== "number" || !Number.isFinite(fieldValue) || fieldValue <= 0) {
        return { error: "monthlyFee must be a positive number." };
      }
      value.monthlyFee = fieldValue;
      continue;
    }

    if (field === "daysPerWeek") {
      if (
        typeof fieldValue !== "number" ||
        !Number.isInteger(fieldValue) ||
        fieldValue < 1 ||
        fieldValue > 7
      ) {
        return { error: "daysPerWeek must be an integer from 1 to 7." };
      }
      value.daysPerWeek = fieldValue;
      continue;
    }

    if (field === "bannerImage") {
      if (fieldValue !== null && typeof fieldValue !== "string") {
        return { error: "bannerImage must be a string or null." };
      }
      const image = typeof fieldValue === "string" ? fieldValue.trim() : "";
      if (image.length > 2048) {
        return { error: "bannerImage is too long." };
      }
      if (image.length > 0) {
        let parsed;
        try {
          parsed = new URL(image);
        } catch {
          return { error: "bannerImage must be a valid https URL." };
        }
        if (parsed.protocol !== "https:") {
          return { error: "bannerImage must be a valid https URL." };
        }
      }
      value.bannerImage = image;
    }
  }

  if (!partial) {
    for (const field of requiredFields) {
      if (!Object.hasOwn(value, field)) {
        return { error: `${field} is required.` };
      }
    }
    value.location ??= "";
    value.bannerImage ??= "";
    if (value.mode === "Offline" && value.location.length === 0) {
      return { error: "location is required for Offline tuition." };
    }
  }

  return { value };
}

function readQueryText(query, field, maxLength = 100) {
  const value = query[field];
  if (value === undefined) {
    return { value: undefined };
  }
  if (typeof value !== "string") {
    return { error: `${field} must be a string.` };
  }

  const trimmedValue = value.trim();
  if (trimmedValue.length > maxLength) {
    return { error: `${field} is too long.` };
  }
  return { value: trimmedValue || undefined };
}

function readPositiveInteger(query, field, defaultValue, maximum = Number.MAX_SAFE_INTEGER) {
  const rawValue = query[field];
  if (rawValue === undefined) {
    return { value: defaultValue };
  }
  if (typeof rawValue !== "string" || !/^\d+$/.test(rawValue)) {
    return { error: `${field} must be a positive integer.` };
  }

  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
    return { error: `${field} must be a positive integer no greater than ${maximum}.` };
  }
  return { value };
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseTuitionId(value) {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) {
    return null;
  }
  return new ObjectId(value);
}

function isFreePlanSlotConflict(error) {
  return (
    error?.code === 11000 &&
    error.keyPattern?.tutorEmail === 1 &&
    error.keyPattern?.freePlanSlot === 1
  );
}

async function findAvailableFreePlanSlot(tuitionsCollection, tutorEmail) {
  for (const slot of freePlanSlots) {
    const existingSlot = await tuitionsCollection.findOne(
      { tutorEmail, freePlanSlot: slot },
      { projection: { _id: 1 } },
    );
    if (!existingSlot) {
      return slot;
    }
  }
  return undefined;
}

async function assignExistingFreePlanSlot(tuitionsCollection, tutorEmail) {
  const unassignedTuition = await tuitionsCollection.findOne(
    { tutorEmail, freePlanSlot: { $exists: false } },
    { projection: { _id: 1 } },
  );
  if (!unassignedTuition) {
    return true;
  }

  const slot = await findAvailableFreePlanSlot(tuitionsCollection, tutorEmail);
  if (slot === undefined) {
    return false;
  }

  try {
    const result = await tuitionsCollection.updateOne(
      {
        _id: unassignedTuition._id,
        tutorEmail,
        freePlanSlot: { $exists: false },
      },
      { $set: { freePlanSlot: slot } },
    );
    return result.matchedCount > 0;
  } catch (error) {
    if (isFreePlanSlotConflict(error)) {
      return false;
    }
    throw error;
  }
}

async function insertFreeTutorTuition(tuitionsCollection, tuition, tutorEmail) {
  for (let attempt = 0; attempt < maximumSlotRetries; attempt += 1) {
    const existingCount = await tuitionsCollection.countDocuments({ tutorEmail });
    if (existingCount >= maximumFreePlanPosts) {
      return { limitReached: true };
    }

    const assigned = await assignExistingFreePlanSlot(tuitionsCollection, tutorEmail);
    if (!assigned) {
      continue;
    }

    const freePlanSlot = await findAvailableFreePlanSlot(tuitionsCollection, tutorEmail);
    if (freePlanSlot === undefined) {
      return { limitReached: true };
    }

    try {
      const tuitionWithSlot = { ...tuition, freePlanSlot };
      const result = await tuitionsCollection.insertOne(tuitionWithSlot);
      return { result, tuition: tuitionWithSlot };
    } catch (error) {
      if (!isFreePlanSlotConflict(error)) {
        throw error;
      }
    }
  }

  const existingCount = await tuitionsCollection.countDocuments({ tutorEmail });
  if (existingCount >= maximumFreePlanPosts) {
    return { limitReached: true };
  }

  throw new Error("Could not allocate a free tutor tuition slot after retrying.");
}

export function createTuitionRoutes({
  authenticate,
  requireRole,
  tuitionsCollection,
  applicationsCollection,
  usersCollection,
}) {
  const router = Router();
  const requireTutor = requireRole("tutor");
  const requireAdmin = requireRole("admin");

  const moderateTuition = async (req, res, approvalStatus) => {
    const id = parseTuitionId(req.params.id);
    if (!id) {
      return res.status(404).json({
        success: false,
        message: "Tuition not found.",
      });
    }

    try {
      if (
        req.body !== undefined &&
        (!req.body ||
          typeof req.body !== "object" ||
          Array.isArray(req.body) ||
          Object.keys(req.body).some((key) => key !== "expectedStatus"))
      ) {
        return res.status(400).json({
          success: false,
          message: "Only expectedStatus may be provided.",
        });
      }
      const expectedStatus = req.body?.expectedStatus;
      if (
        expectedStatus !== undefined &&
        !["pending", "approved", "rejected"].includes(expectedStatus)
      ) {
        return res.status(400).json({
          success: false,
          message: "expectedStatus is invalid.",
        });
      }

      const existing = await tuitionsCollection.findOne({ _id: id });
      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Tuition not found.",
        });
      }

      if (existing.tutorEmail === req.auth.email) {
        return res.status(403).json({
          success: false,
          message: "You cannot moderate your own tuition post.",
        });
      }

      if (expectedStatus !== undefined && existing.approvalStatus !== expectedStatus) {
        return res.status(409).json({
          success: false,
          message: "The tuition status changed since it was loaded.",
        });
      }

      const currentStatus = existing.approvalStatus;
      const result = await tuitionsCollection.updateOne(
        { _id: id, approvalStatus: currentStatus },
        { $set: { approvalStatus } },
      );
      if (result.matchedCount === 0) {
        const current = await tuitionsCollection.findOne({ _id: id });
        if (!current) {
          return res.status(404).json({
            success: false,
            message: "Tuition not found.",
          });
        }

        return res.status(409).json({
          success: false,
          message: "The tuition status changed during moderation.",
        });
      }

      const updatedTuition = await tuitionsCollection.findOne({ _id: id });
      return res.status(200).json({
        success: true,
        message:
          approvalStatus === "approved"
            ? "Tuition approved successfully."
            : "Tuition rejected successfully.",
        data: publicTuition(updatedTuition),
      });
    } catch (error) {
      return databaseError(
        res,
        `Failed to ${approvalStatus === "approved" ? "approve" : "reject"} tuition.`,
        error,
      );
    }
  };

  const loadTutorProfile = async (req, res, next) => {
    try {
      const profile = await usersCollection.findOne(
        { authUserId: req.auth.userId },
        { projection: { _id: 0, name: 1, email: 1, role: 1, plan: 1 } },
      );

      if (
        !profile ||
        profile.role !== "tutor" ||
        typeof profile.name !== "string" ||
        typeof profile.email !== "string"
      ) {
        return res.status(401).json({
          success: false,
          message: "A valid tutor profile is required.",
        });
      }

      req.tutorProfile = profile;
      return next();
    } catch (error) {
      return databaseError(res, "Failed to load the authenticated tutor profile.", error);
    }
  };

  router.post("/", authenticate, requireTutor, loadTutorProfile, async (req, res) => {
    const validation = validateTuitionInput(req.body);
    if (validation.error) {
      return res.status(400).json({ success: false, message: validation.error });
    }

    const tuition = {
      ...validation.value,
      tutorName: req.tutorProfile.name,
      tutorEmail: req.tutorProfile.email,
      approvalStatus: "pending",
      isActive: true,
      createdAt: new Date(),
    };

    try {
      let result;
      let storedTuition = tuition;
      if (String(req.tutorProfile.plan).toLowerCase() === "pro") {
        result = await tuitionsCollection.insertOne(tuition);
      } else {
        const insertion = await insertFreeTutorTuition(
          tuitionsCollection,
          tuition,
          req.tutorProfile.email,
        );
        if (insertion.limitReached) {
          return res.status(403).json({
            success: false,
            code: "FREE_TUITION_LIMIT_REACHED",
            message: "Free tutors can have at most 2 tuition posts.",
          });
        }
        result = insertion.result;
        storedTuition = insertion.tuition;
      }

      return res.status(201).json({
        success: true,
        message: "Tuition submitted for approval.",
        data: publicTuition({ ...storedTuition, _id: result.insertedId }),
      });
    } catch (error) {
      return databaseError(res, "Failed to create tuition.", error);
    }
  });
  router.get("/admin/pending", authenticate, requireAdmin, async (req, res) => {
    try {
      const pendingTuitions = await tuitionsCollection
        .find(
          { approvalStatus: "pending" },
          {
            projection: {
              ...publicProjection,
              tutorEmail: 1,
            },
          },
        )
        .sort({ createdAt: -1, _id: -1 })
        .toArray();

      return res.status(200).json({
        success: true,
        data: pendingTuitions.map((tuition) => ({
          ...publicTuition(tuition),
          tutorEmail: tuition.tutorEmail,
        })),
      });
    } catch (error) {
      return databaseError(res, "Failed to list pending tuition posts for admin.", error);
    }
  });

  router.get("/admin/all", authenticate, requireAdmin, async (req, res) => {
    try {
      const allTuitions = await tuitionsCollection
        .find(
          {},
          {
            projection: {
              ...publicProjection,
              tutorEmail: 1,
            },
          },
        )
        .sort({ createdAt: -1, _id: -1 })
        .toArray();

      return res.status(200).json({
        success: true,
        data: allTuitions.map((tuition) => ({
          ...publicTuition(tuition),
          tutorEmail: tuition.tutorEmail,
        })),
      });
    } catch (error) {
      return databaseError(res, "Failed to list all tuition posts for admin.", error);
    }
  });

  router.patch("/admin/:id/approve", authenticate, requireAdmin, (req, res) =>
    moderateTuition(req, res, "approved"),
  );

  router.patch("/admin/:id/reject", authenticate, requireAdmin, (req, res) =>
    moderateTuition(req, res, "rejected"),
  );

  // Registered before GET /:id so "/my" is never treated as a tuition id.
  router.get("/my", authenticate, requireTutor, loadTutorProfile, async (req, res) => {
    const allowedQueryFields = new Set([
      "search",
      "approvalStatus",
      "isActive",
      "page",
      "limit",
    ]);
    if (Object.keys(req.query).some((field) => !allowedQueryFields.has(field))) {
      return res.status(400).json({
        success: false,
        message: "Request contains unsupported query parameters.",
      });
    }

    const search = readQueryText(req.query, "search", 100);
    if (search.error) {
      return res.status(400).json({ success: false, message: search.error });
    }
    const approvalStatus = readQueryText(req.query, "approvalStatus", 20);
    if (approvalStatus.error) {
      return res.status(400).json({ success: false, message: approvalStatus.error });
    }
    if (
      approvalStatus.value !== undefined &&
      !["pending", "approved", "rejected"].includes(approvalStatus.value)
    ) {
      return res.status(400).json({
        success: false,
        message: 'approvalStatus must be "pending", "approved", or "rejected".',
      });
    }
    let isActive;
    if (req.query.isActive !== undefined) {
      if (req.query.isActive !== "true" && req.query.isActive !== "false") {
        return res.status(400).json({
          success: false,
          message: 'isActive must be "true" or "false".',
        });
      }
      isActive = req.query.isActive === "true";
    }

    const page = readPositiveInteger(req.query, "page", 1);
    const limit = readPositiveInteger(req.query, "limit", 20, 100);
    if (page.error || limit.error) {
      return res.status(400).json({
        success: false,
        message: page.error ?? limit.error,
      });
    }
    const skip = (page.value - 1) * limit.value;
    if (!Number.isSafeInteger(skip)) {
      return res.status(400).json({ success: false, message: "page is too large." });
    }

    const filter = { tutorEmail: req.tutorProfile.email };
    if (approvalStatus.value !== undefined) filter.approvalStatus = approvalStatus.value;
    if (isActive !== undefined) filter.isActive = isActive;
    if (search.value) {
      const searchRegex = { $regex: escapeRegex(search.value), $options: "i" };
      filter.$or = [
        { title: searchRegex },
        { subject: searchRegex },
        { classLevel: searchRegex },
      ];
    }

    try {
      const totalItems = await tuitionsCollection.countDocuments(filter);
      const tuitions = await tuitionsCollection
        .find(filter, { projection: publicProjection })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit.value)
        .toArray();

      return res.status(200).json({
        success: true,
        // `_id` mirrors `id` for existing consumers (e.g. getTutorTuitionOptions).
        data: tuitions.map((tuition) => {
          const mapped = publicTuition(tuition);
          return { ...mapped, _id: mapped.id };
        }),
        pagination: {
          page: page.value,
          limit: limit.value,
          totalItems,
          totalPages: Math.ceil(totalItems / limit.value),
        },
      });
    } catch (error) {
      return databaseError(res, "Failed to list your tuition posts.", error);
    }
  });

  router.get("/", async (req, res) => {
    const allowedQueryFields = new Set([
      "search",
      "title",
      "subject",
      "classLevel",
      "mode",
      "page",
      "limit",
    ]);
    if (Object.keys(req.query).some((field) => !allowedQueryFields.has(field))) {
      return res.status(400).json({
        success: false,
        message: "Request contains unsupported query parameters.",
      });
    }

    const queryValues = {};
    for (const [field, maxLength] of [
      ["search", 100],
      ["title", 160],
      ["subject", 100],
      ["classLevel", 80],
      ["mode", 10],
    ]) {
      const parsed = readQueryText(req.query, field, maxLength);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }
      queryValues[field] = parsed.value;
    }

    if (
      queryValues.mode !== undefined &&
      queryValues.mode !== "Online" &&
      queryValues.mode !== "Offline"
    ) {
      return res.status(400).json({
        success: false,
        message: 'mode must be "Online" or "Offline".',
      });
    }

    const page = readPositiveInteger(req.query, "page", 1);
    const limit = readPositiveInteger(req.query, "limit", 20, 100);
    if (page.error || limit.error) {
      return res.status(400).json({
        success: false,
        message: page.error ?? limit.error,
      });
    }

    const skip = (page.value - 1) * limit.value;
    if (!Number.isSafeInteger(skip)) {
      return res.status(400).json({
        success: false,
        message: "page is too large.",
      });
    }

    const filter = { approvalStatus: "approved", isActive: true };
    if (queryValues.title) {
      filter.title = { $regex: escapeRegex(queryValues.title), $options: "i" };
    }
    if (queryValues.subject) {
      filter.subject = {
        $regex: `^${escapeRegex(queryValues.subject)}$`,
        $options: "i",
      };
    }
    if (queryValues.classLevel) {
      filter.classLevel = {
        $regex: `^${escapeRegex(queryValues.classLevel)}$`,
        $options: "i",
      };
    }
    if (queryValues.mode) {
      filter.mode = queryValues.mode;
    }
    if (queryValues.search) {
      const searchRegex = { $regex: escapeRegex(queryValues.search), $options: "i" };
      filter.$or = [
        { title: searchRegex },
        { subject: searchRegex },
        { classLevel: searchRegex },
      ];
    }

    try {
      const totalItems = await tuitionsCollection.countDocuments(filter);
      const tuitions = await tuitionsCollection
        .find(filter, { projection: publicProjection })
        .sort({ createdAt: -1, _id: -1 })
        .skip(skip)
        .limit(limit.value)
        .toArray();

      return res.status(200).json({
        success: true,
        data: tuitions.map(publicTuition),
        pagination: {
          page: page.value,
          limit: limit.value,
          totalItems,
          totalPages: Math.ceil(totalItems / limit.value),
        },
      });
    } catch (error) {
      return databaseError(res, "Failed to list public tuition posts.", error);
    }
  });

  router.get("/:id", async (req, res) => {
    const id = parseTuitionId(req.params.id);
    if (!id) {
      return res.status(404).json({
        success: false,
        message: "Tuition not found.",
      });
    }

    try {
      const tuition = await tuitionsCollection.findOne(
        { _id: id, approvalStatus: "approved", isActive: true },
        { projection: publicProjection },
      );
      if (!tuition) {
        return res.status(404).json({
          success: false,
          message: "Tuition not found.",
        });
      }
      return res.status(200).json({ success: true, data: publicTuition(tuition) });
    } catch (error) {
      return databaseError(res, "Failed to retrieve public tuition details.", error);
    }
  });

  router.patch(
    "/:id/status",
    authenticate,
    requireTutor,
    loadTutorProfile,
    async (req, res) => {
      const id = parseTuitionId(req.params.id);
      if (!id) {
        return res.status(404).json({ success: false, message: "Tuition not found." });
      }
      if (
        !req.body ||
        typeof req.body !== "object" ||
        Array.isArray(req.body) ||
        Object.keys(req.body).some((key) => key !== "isActive") ||
        typeof req.body.isActive !== "boolean"
      ) {
        return res.status(400).json({
          success: false,
          message: "isActive must be provided as a boolean.",
        });
      }
      try {
        const result = await tuitionsCollection.updateOne(
          { _id: id, tutorEmail: req.tutorProfile.email },
          { $set: { isActive: req.body.isActive } },
        );
        if (result.matchedCount === 0) {
          return res.status(404).json({ success: false, message: "Tuition not found." });
        }
        const updated = await tuitionsCollection.findOne({ _id: id });
        return res.status(200).json({
          success: true,
          message: req.body.isActive ? "Tuition is now active." : "Tuition is now closed.",
          data: publicTuition(updated),
        });
      } catch (error) {
        return databaseError(res, "Failed to update tuition status.", error);
      }
    },
  );

  const updateOwnTuition = async (req, res) => {
    const id = parseTuitionId(req.params.id);
    if (!id) {
      return res.status(404).json({
        success: false,
        message: "Tuition not found.",
      });
    }

    try {
      const existing = await tuitionsCollection.findOne({
        _id: id,
        tutorEmail: req.tutorProfile.email,
      });
      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Tuition not found.",
        });
      }

      const validation = validateTuitionInput(req.body, { partial: true });
      if (validation.error) {
        return res.status(400).json({ success: false, message: validation.error });
      }

      const resultingMode = validation.value.mode ?? existing.mode;
      const resultingLocation = validation.value.location ?? existing.location ?? "";
      if (
        resultingMode === "Offline" &&
        resultingLocation.trim().length === 0 &&
        (Object.hasOwn(validation.value, "mode") ||
          Object.hasOwn(validation.value, "location"))
      ) {
        return res.status(400).json({
          success: false,
          message: "location is required for Offline tuition.",
        });
      }

      const update = { ...validation.value };
      if (existing.approvalStatus === "approved") {
        update.approvalStatus = "pending";
      }

      const result = await tuitionsCollection.updateOne(
        { _id: id, tutorEmail: req.tutorProfile.email },
        { $set: update },
      );
      if (result.matchedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Tuition not found.",
        });
      }

      return res.status(200).json({
        success: true,
        data: publicTuition({
          ...existing,
          ...validation.value,
          approvalStatus: update.approvalStatus ?? existing.approvalStatus,
        }),
      });
    } catch (error) {
      return databaseError(res, "Failed to update tuition.", error);
    }
  };

  router.patch("/:id", authenticate, requireTutor, loadTutorProfile, updateOwnTuition);
  router.put("/:id", authenticate, requireTutor, loadTutorProfile, updateOwnTuition);

  // Delete decision: block (409) when an accepted application exists, so an
  // enrolled student is never silently orphaned. Otherwise delete the tuition
  // together with its remaining (pending/rejected) applications.
  router.delete("/:id", authenticate, requireTutor, loadTutorProfile, async (req, res) => {
    const id = parseTuitionId(req.params.id);
    if (!id) {
      return res.status(404).json({
        success: false,
        message: "Tuition not found.",
      });
    }

    try {
      const existing = await tuitionsCollection.findOne({
        _id: id,
        tutorEmail: req.tutorProfile.email,
      });
      if (!existing) {
        return res.status(404).json({
          success: false,
          message: "Tuition not found.",
        });
      }

      if (applicationsCollection) {
        const acceptedCount = await applicationsCollection.countDocuments({
          tuitionId: id,
          status: "accepted",
        });
        if (acceptedCount > 0) {
          return res.status(409).json({
            success: false,
            code: "TUITION_HAS_ACCEPTED_APPLICATIONS",
            message:
              "This tuition has accepted applications and cannot be deleted. Close it instead so enrolled students keep their records.",
          });
        }
      }

      const result = await tuitionsCollection.deleteOne({
        _id: id,
        tutorEmail: req.tutorProfile.email,
      });
      if (result.deletedCount === 0) {
        return res.status(404).json({
          success: false,
          message: "Tuition not found.",
        });
      }
      if (applicationsCollection) {
        await applicationsCollection.deleteMany({ tuitionId: id });
      }
      return res.status(200).json({
        success: true,
        message: "Tuition deleted.",
      });
    } catch (error) {
      return databaseError(res, "Failed to delete tuition.", error);
    }
  });

  return router;
}
