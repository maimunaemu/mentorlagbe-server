import { Router } from "express";
import { ObjectId } from "mongodb";
import { logDatabaseError } from "../config/db.js";
import { isPlausiblePhone } from "../utils/validation.js";

const applicationProjection = {
  _id: 1,
  tuitionId: 1,
  tuitionTitle: 1,
  subject: 1,
  monthlyFee: 1,
  tutorEmail: 1,
  studentName: 1,
  studentEmail: 1,
  studentPhone: 1,
  preferredSchedule: 1,
  studentNote: 1,
  status: 1,
  appliedAt: 1,
};

function databaseError(res, context, error) {
  logDatabaseError(context, error);
  return res.status(500).json({
    success: false,
    message: "A database error occurred.",
  });
}

function parseObjectId(value) {
  return typeof value === "string" && /^[a-f\d]{24}$/i.test(value)
    ? new ObjectId(value)
    : null;
}

function parsePagination(query) {
  const page = query.page === undefined ? 1 : Number(query.page);
  const limit = query.limit === undefined ? 10 : Number(query.limit);
  if (
    (query.page !== undefined && typeof query.page !== "string") ||
    (query.limit !== undefined && typeof query.limit !== "string") ||
    !Number.isSafeInteger(page) ||
    page < 1 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    return { error: "page and limit must be positive integers; limit cannot exceed 100." };
  }

  const skip = (page - 1) * limit;
  if (!Number.isSafeInteger(skip)) return { error: "page is too large." };
  return { page, limit, skip };
}

function validateApplicationBody(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object." };
  }
  const allowedFields = new Set([
    "tuitionId",
    "studentPhone",
    "preferredSchedule",
    "studentNote",
  ]);
  if (Object.keys(body).some((field) => !allowedFields.has(field))) {
    return { error: "Request contains unsupported fields." };
  }

  const tuitionId = parseObjectId(body.tuitionId);
  if (!tuitionId) return { error: "tuitionId must be a valid ObjectId." };

  if (typeof body.studentPhone !== "string") {
    return { error: "studentPhone is required." };
  }
  const studentPhone = body.studentPhone.trim();
  if (!isPlausiblePhone(studentPhone)) {
    return { error: "studentPhone must contain 7 to 20 valid phone characters." };
  }

  if (
    typeof body.preferredSchedule !== "string" ||
    body.preferredSchedule.trim().length === 0 ||
    body.preferredSchedule.trim().length > 200
  ) {
    return { error: "preferredSchedule is required and must be at most 200 characters." };
  }

  const studentNote = body.studentNote ?? "";
  if (typeof studentNote !== "string" || studentNote.length > 1000) {
    return { error: "studentNote must be a string of at most 1000 characters." };
  }

  return {
    value: {
      tuitionId,
      studentPhone,
      preferredSchedule: body.preferredSchedule.trim(),
      studentNote: studentNote.trim(),
    },
  };
}

export function createApplicationRoutes({
  authenticate,
  requireRole,
  applicationsCollection,
  tuitionsCollection,
  usersCollection,
}) {
  const router = Router();
  const requireStudent = requireRole("student");

  router.post("/", authenticate, requireStudent, async (req, res) => {
    const validation = validateApplicationBody(req.body);
    if (validation.error) {
      return res.status(400).json({ success: false, message: validation.error });
    }

    try {
      const [student, tuition] = await Promise.all([
        usersCollection.findOne(
          { authUserId: req.auth.userId, role: "student" },
          { projection: { _id: 0, name: 1, email: 1 } },
        ),
        tuitionsCollection.findOne({ _id: validation.value.tuitionId }),
      ]);

      if (!student || typeof student.email !== "string" || typeof student.name !== "string") {
        return res.status(401).json({
          success: false,
          message: "A valid student profile is required.",
        });
      }
      if (!tuition) {
        return res.status(404).json({ success: false, message: "Tuition not found." });
      }
      if (tuition.approvalStatus !== "approved" || tuition.isActive !== true) {
        return res.status(409).json({
          success: false,
          message: "This tuition is not currently accepting applications.",
        });
      }
      if (String(tuition.tutorEmail).toLowerCase() === student.email.toLowerCase()) {
        return res.status(409).json({
          success: false,
          message: "You cannot apply to your own tuition post.",
        });
      }

      const application = {
        tuitionId: tuition._id,
        tuitionTitle: tuition.title,
        subject: tuition.subject,
        monthlyFee: tuition.monthlyFee,
        tutorEmail: tuition.tutorEmail,
        studentName: student.name,
        studentEmail: student.email,
        studentPhone: validation.value.studentPhone,
        preferredSchedule: validation.value.preferredSchedule,
        studentNote: validation.value.studentNote,
        status: "pending",
        appliedAt: new Date(),
      };
      const result = await applicationsCollection.insertOne(application);
      return res.status(201).json({
        success: true,
        application: { ...application, _id: result.insertedId },
      });
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).json({
          success: false,
          message: "You have already applied for this tuition",
        });
      }
      return databaseError(res, "Failed to submit tuition application.", error);
    }
  });

  router.get("/my", authenticate, requireStudent, async (req, res) => {
    const allowed = new Set(["status", "page", "limit"]);
    if (Object.keys(req.query).some((key) => !allowed.has(key))) {
      return res.status(400).json({ success: false, message: "Unsupported query parameter." });
    }
    const status = req.query.status;
    if (
      status !== undefined &&
      (typeof status !== "string" || !["pending", "accepted", "rejected"].includes(status))
    ) {
      return res.status(400).json({ success: false, message: "status is invalid." });
    }
    const pagination = parsePagination(req.query);
    if (pagination.error) {
      return res.status(400).json({ success: false, message: pagination.error });
    }

    const ownerFilter = { studentEmail: req.auth.email };
    const filter = status ? { ...ownerFilter, status } : ownerFilter;
    try {
      const [total, applications, all, pending, accepted, rejected] = await Promise.all([
        applicationsCollection.countDocuments(filter),
        applicationsCollection
          .find(filter, { projection: applicationProjection })
          .sort({ appliedAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .toArray(),
        applicationsCollection.countDocuments(ownerFilter),
        applicationsCollection.countDocuments({ ...ownerFilter, status: "pending" }),
        applicationsCollection.countDocuments({ ...ownerFilter, status: "accepted" }),
        applicationsCollection.countDocuments({ ...ownerFilter, status: "rejected" }),
      ]);

      const tuitionIds = [...new Set(applications.map((application) => String(application.tuitionId)))];
      const tuitionDocuments = tuitionIds.length
        ? await tuitionsCollection
            .find(
              { _id: { $in: applications.map((application) => application.tuitionId) } },
              { projection: { _id: 1, tutorName: 1 } },
            )
            .toArray()
        : [];
      const tutorNames = new Map(
        tuitionDocuments.map((tuition) => [String(tuition._id), tuition.tutorName ?? null]),
      );

      return res.status(200).json({
        success: true,
        applications: applications.map((application) => ({
          ...application,
          tutorName: tutorNames.get(String(application.tuitionId)) ?? null,
        })),
        total,
        page: pagination.page,
        totalPages: Math.ceil(total / pagination.limit),
        counts: { all, pending, accepted, rejected },
      });
    } catch (error) {
      return databaseError(res, "Failed to list student applications.", error);
    }
  });

  router.get("/check/:tuitionId", authenticate, requireStudent, async (req, res) => {
    const tuitionId = parseObjectId(req.params.tuitionId);
    if (!tuitionId) {
      return res.status(400).json({ success: false, message: "tuitionId is invalid." });
    }
    try {
      const application = await applicationsCollection.findOne(
        { tuitionId, studentEmail: req.auth.email },
        { projection: { _id: 0, status: 1 } },
      );
      return res.status(200).json({
        success: true,
        applied: Boolean(application),
        status: application?.status ?? null,
      });
    } catch (error) {
      return databaseError(res, "Failed to check student application status.", error);
    }
  });

  router.delete("/:id", authenticate, requireStudent, async (req, res) => {
    const id = parseObjectId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: "Application id is invalid." });

    const ownerFilter = { _id: id, studentEmail: req.auth.email };
    try {
      const application = await applicationsCollection.findOne(ownerFilter);
      if (!application) {
        return res.status(404).json({ success: false, message: "Application not found." });
      }
      if (application.status !== "pending") {
        return res.status(409).json({
          success: false,
          message: "Only pending applications can be cancelled",
        });
      }

      const result = await applicationsCollection.deleteOne({
        ...ownerFilter,
        status: "pending",
      });
      if (result.deletedCount !== 1) {
        const current = await applicationsCollection.findOne(ownerFilter);
        if (!current) {
          return res.status(404).json({ success: false, message: "Application not found." });
        }
        return res.status(409).json({
          success: false,
          message: "Only pending applications can be cancelled",
        });
      }
      return res.status(200).json({ success: true, message: "Application cancelled successfully." });
    } catch (error) {
      return databaseError(res, "Failed to cancel student application.", error);
    }
  });

  return router;
}
