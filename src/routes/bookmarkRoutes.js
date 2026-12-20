import { Router } from "express";
import { ObjectId } from "mongodb";
import { logDatabaseError } from "../config/db.js";

const FREE_BOOKMARK_LIMIT = 5;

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
  return res.status(500).json({ success: false, message: "A database error occurred." });
}

function parseObjectId(value) {
  return typeof value === "string" && /^[a-f\d]{24}$/i.test(value) ? new ObjectId(value) : null;
}

function publicTuition(tuition) {
  const mapped = {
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
  // `_id` mirrors `id` for consumers that key off `_id` (e.g. card components).
  return { ...mapped, _id: mapped.id };
}

function normalizeBookmarks(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const entry of value) {
    const id = String(entry);
    if (!seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

function isPro(user) {
  return String(user?.plan).toLowerCase() === "pro";
}

function limitFields(user, bookmarks) {
  const pro = isPro(user);
  return {
    total: bookmarks.length,
    count: bookmarks.length,
    used: bookmarks.length,
    limit: pro ? null : FREE_BOOKMARK_LIMIT,
    plan: pro ? "pro" : "free",
  };
}

const LIMIT_MESSAGE =
  "Free students can bookmark at most 5 tuitions. Upgrade to Pro for unlimited bookmarks.";

function limitReached(res, user, bookmarks) {
  return res.status(409).json({
    success: false,
    code: "FREE_BOOKMARK_LIMIT_REACHED",
    message: LIMIT_MESSAGE,
    ...limitFields(user, bookmarks),
  });
}

export function createBookmarkRoutes({ authenticate, requireRole, usersCollection, tuitionsCollection }) {
  const router = Router();
  const requireStudent = requireRole("student");
  const identity = (req) => ({ authUserId: req.auth.userId, role: "student" });

  async function loadStudent(req, res) {
    const user = await usersCollection.findOne(identity(req), {
      projection: { _id: 0, bookmarks: 1, plan: 1 },
    });
    if (!user) {
      res.status(401).json({ success: false, message: "A valid student profile is required." });
      return null;
    }
    return user;
  }

  router.get("/", authenticate, requireStudent, async (req, res) => {
    try {
      const user = await loadStudent(req, res);
      if (!user) return;
      const bookmarkIds = normalizeBookmarks(user.bookmarks).filter((id) => parseObjectId(id));
      const objectIds = bookmarkIds.map((id) => new ObjectId(id));
      const tuitions = objectIds.length
        ? await tuitionsCollection
            .find(
              { _id: { $in: objectIds }, approvalStatus: "approved", isActive: true },
              { projection: publicProjection },
            )
            .toArray()
        : [];
      const byId = new Map(tuitions.map((t) => [String(t._id), t]));
      // Preserve bookmark order; silently skip removed/unapproved/inactive.
      const bookmarks = bookmarkIds
        .map((id) => byId.get(id))
        .filter(Boolean)
        .map(publicTuition);
      const stored = normalizeBookmarks(user.bookmarks);
      return res.status(200).json({
        success: true,
        bookmarks,
        ...limitFields(user, bookmarks),
        // `used` reflects stored bookmarks (what counts toward the free limit).
        used: stored.length,
        bookmarkIds: stored,
      });
    } catch (error) {
      return databaseError(res, "Failed to list bookmarked tuitions.", error);
    }
  });

  router.post("/:tuitionId", authenticate, requireStudent, async (req, res) => {
    const tuitionId = parseObjectId(req.params.tuitionId);
    if (!tuitionId) {
      return res.status(400).json({ success: false, message: "tuitionId is invalid." });
    }
    const idString = tuitionId.toString();
    try {
      const tuition = await tuitionsCollection.findOne(
        { _id: tuitionId, approvalStatus: "approved", isActive: true },
        { projection: { _id: 1 } },
      );
      if (!tuition) {
        return res.status(404).json({ success: false, message: "Tuition not found." });
      }
      const user = await loadStudent(req, res);
      if (!user) return;
      const current = normalizeBookmarks(user.bookmarks);

      // Idempotent: already bookmarked is a success, never a conflict.
      if (current.includes(idString)) {
        return res.status(200).json({
          success: true,
          message: "Tuition already saved.",
          bookmarked: true,
          tuitionId: idString,
          bookmarks: current,
          ...limitFields(user, current),
        });
      }
      if (!isPro(user) && current.length >= FREE_BOOKMARK_LIMIT) {
        return limitReached(res, user, current);
      }

      await usersCollection.updateOne(identity(req), { $addToSet: { bookmarks: idString } });
      let updated = await usersCollection.findOne(identity(req), {
        projection: { _id: 0, bookmarks: 1, plan: 1 },
      });
      let updatedIds = normalizeBookmarks(updated?.bookmarks);

      // Best-effort atomic guard: if a concurrent add pushed a free student
      // over the limit, roll this bookmark back and report the limit.
      if (!isPro(updated ?? user) && updatedIds.length > FREE_BOOKMARK_LIMIT) {
        await usersCollection.updateOne(identity(req), { $pull: { bookmarks: idString } });
        updated = await usersCollection.findOne(identity(req), {
          projection: { _id: 0, bookmarks: 1, plan: 1 },
        });
        return limitReached(res, updated ?? user, normalizeBookmarks(updated?.bookmarks));
      }

      return res.status(200).json({
        success: true,
        message: "Tuition bookmarked.",
        bookmarked: true,
        tuitionId: idString,
        bookmarks: updatedIds,
        ...limitFields(updated ?? user, updatedIds),
      });
    } catch (error) {
      return databaseError(res, "Failed to bookmark tuition.", error);
    }
  });

  router.delete("/:tuitionId", authenticate, requireStudent, async (req, res) => {
    const tuitionId = parseObjectId(req.params.tuitionId);
    if (!tuitionId) {
      return res.status(400).json({ success: false, message: "tuitionId is invalid." });
    }
    const idString = tuitionId.toString();
    try {
      const user = await loadStudent(req, res);
      if (!user) return;
      await usersCollection.updateOne(identity(req), { $pull: { bookmarks: idString } });
      const updated = await usersCollection.findOne(identity(req), {
        projection: { _id: 0, bookmarks: 1, plan: 1 },
      });
      const remaining = normalizeBookmarks(updated?.bookmarks);
      return res.status(200).json({
        success: true,
        message: "Bookmark removed.",
        bookmarked: false,
        tuitionId: idString,
        bookmarks: remaining,
        ...limitFields(updated ?? user, remaining),
      });
    } catch (error) {
      return databaseError(res, "Failed to remove bookmark.", error);
    }
  });

  return router;
}
