import { Router } from "express";
import { ObjectId } from "mongodb";
import { logDatabaseError } from "../config/db.js";
import { betterAuthUserFilter } from "../utils/betterAuthUser.js";

const userProjection = {
  _id: 1,
  name: 1,
  email: 1,
  image: 1,
  role: 1,
  phone: 1,
  bio: 1,
  plan: 1,
  createdAt: 1,
};

const tuitionProjection = {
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
  tutorEmail: 1,
  approvalStatus: 1,
  isActive: 1,
  createdAt: 1,
};

const paymentProjection = {
  _id: 1,
  userName: 1,
  userEmail: 1,
  userRole: 1,
  planName: 1,
  amount: 1,
  currency: 1,
  transactionId: 1,
  stripeSessionId: 1,
  paymentStatus: 1,
  paidAt: 1,
};

function databaseError(res, context, error) {
  logDatabaseError(context, error);
  return res.status(500).json({
    success: false,
    message: "A database error occurred.",
  });
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseText(query, field, { maxLength = 100 } = {}) {
  const value = query[field];
  if (value === undefined) return { value: undefined };
  if (typeof value !== "string") return { error: `${field} must be a string.` };

  const trimmed = value.trim();
  if (trimmed.length > maxLength) return { error: `${field} is too long.` };
  return { value: trimmed || undefined };
}

function parsePage(query) {
  const parsedPage = parseText(query, "page", { maxLength: 12 });
  const parsedLimit = parseText(query, "limit", { maxLength: 12 });
  if (parsedPage.error || parsedLimit.error) {
    return { error: parsedPage.error ?? parsedLimit.error };
  }

  const page = parsedPage.value === undefined ? 1 : Number(parsedPage.value);
  const limit = parsedLimit.value === undefined ? 10 : Number(parsedLimit.value);
  if (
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

function parseObjectId(value) {
  return typeof value === "string" && /^[a-f\d]{24}$/i.test(value)
    ? new ObjectId(value)
    : null;
}

function safeUser(user) {
  return Object.fromEntries(
    Object.keys(userProjection)
      .filter((field) => field === "_id" || user[field] !== undefined)
      .map((field) => [field, user[field]]),
  );
}

function querySearch(search, fields) {
  if (!search) return {};
  const expression = { $regex: escapeRegex(search), $options: "i" };
  return { $or: fields.map((field) => ({ [field]: expression })) };
}

async function getPaidPaymentSummary(paymentsCollection) {
  const payments = await paymentsCollection
    .find(
      { paymentStatus: "paid" },
      { projection: { amount: 1, currency: 1 } },
    )
    .toArray();
  const currencies = new Set();
  let totalRevenue = 0;

  for (const payment of payments) {
    // payments.amount is stored in whole currency units (15 means $15), not minor units.
    if (typeof payment.amount === "number" && Number.isFinite(payment.amount)) {
      totalRevenue += payment.amount;
    }
    if (typeof payment.currency === "string" && payment.currency.trim()) {
      currencies.add(payment.currency.trim().toUpperCase());
    }
  }

  return {
    totalRevenue: Number(totalRevenue.toFixed(2)),
    totalTransactions: payments.length,
    currency:
      currencies.size === 1 ? [...currencies][0] : currencies.size ? "MIXED" : "USD",
  };
}

export function createAdminStatsHandler({
  usersCollection,
  tuitionsCollection,
  paymentsCollection,
}) {
  return async (_req, res) => {
    try {
      const [
        totalUsers,
        totalTutors,
        totalStudents,
        pending,
        approved,
        rejected,
        totalTuitions,
        paymentSummary,
        recentUsers,
        recentPendingTuitions,
      ] = await Promise.all([
        usersCollection.countDocuments({}),
        usersCollection.countDocuments({ role: "tutor" }),
        usersCollection.countDocuments({ role: "student" }),
        tuitionsCollection.countDocuments({ approvalStatus: "pending" }),
        tuitionsCollection.countDocuments({ approvalStatus: "approved" }),
        tuitionsCollection.countDocuments({ approvalStatus: "rejected" }),
        tuitionsCollection.countDocuments({}),
        getPaidPaymentSummary(paymentsCollection),
        usersCollection
          .find({}, { projection: userProjection })
          .sort({ createdAt: -1, _id: -1 })
          .limit(5)
          .toArray(),
        tuitionsCollection
          .find({ approvalStatus: "pending" }, { projection: tuitionProjection })
          .sort({ createdAt: -1, _id: -1 })
          .limit(5)
          .toArray(),
      ]);

      return res.status(200).json({
        success: true,
        data: {
          totalUsers,
          totalTutors,
          totalStudents,
          tuitions: { pending, approved, rejected, total: totalTuitions },
          totalRevenue: paymentSummary.totalRevenue,
          currency: paymentSummary.currency,
          totalTransactions: paymentSummary.totalTransactions,
          recentActivity: {
            users: recentUsers.map(safeUser),
            pendingTuitions: recentPendingTuitions,
          },
        },
      });
    } catch (error) {
      return databaseError(res, "Failed to retrieve admin dashboard statistics.", error);
    }
  };
}

export function createAdminRoutes({
  authenticate,
  requireRole,
  usersCollection,
  tuitionsCollection,
  paymentsCollection,
  authUsersCollection,
  client,
}) {
  const router = Router();
  const requireAdmin = requireRole("admin");
  const statsHandler = createAdminStatsHandler({
    usersCollection,
    tuitionsCollection,
    paymentsCollection,
  });

  router.get("/stats", authenticate, requireAdmin, statsHandler);

  router.get("/users", authenticate, requireAdmin, async (req, res) => {
    const allowed = new Set(["search", "role", "plan", "page", "limit"]);
    if (Object.keys(req.query).some((key) => !allowed.has(key))) {
      return res.status(400).json({ success: false, message: "Unsupported query parameter." });
    }

    const search = parseText(req.query, "search");
    const role = parseText(req.query, "role", { maxLength: 20 });
    const plan = parseText(req.query, "plan", { maxLength: 40 });
    const pagination = parsePage(req.query);
    const invalid = search.error ?? role.error ?? plan.error ?? pagination.error;
    if (invalid) return res.status(400).json({ success: false, message: invalid });
    if (role.value && !["student", "tutor", "admin"].includes(role.value)) {
      return res.status(400).json({ success: false, message: "role is invalid." });
    }

    const filter = {
      ...querySearch(search.value, ["name", "email"]),
      ...(role.value ? { role: role.value } : {}),
      ...(plan.value ? { plan: { $regex: `^${escapeRegex(plan.value)}$`, $options: "i" } } : {}),
    };

    try {
      const [total, users] = await Promise.all([
        usersCollection.countDocuments(filter),
        usersCollection
          .find(filter, { projection: userProjection })
          .sort({ createdAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .toArray(),
      ]);
      return res.status(200).json({
        success: true,
        users: users.map(safeUser),
        total,
        page: pagination.page,
        totalPages: Math.ceil(total / pagination.limit),
      });
    } catch (error) {
      return databaseError(res, "Failed to list admin-managed users.", error);
    }
  });

  router.patch("/users/:id/role", authenticate, requireAdmin, async (req, res) => {
    const id = parseObjectId(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: "User id is invalid." });

    const role = req.body?.role;
    if (typeof role !== "string" || !["student", "tutor", "admin"].includes(role)) {
      return res.status(400).json({
        success: false,
        message: 'role must be "student" or "tutor".',
      });
    }
    if (role === "admin") {
      return res.status(409).json({
        success: false,
        message: "Only one Admin account is allowed",
      });
    }

    let session;
    try {
      const user = await usersCollection.findOne({ _id: id });
      if (!user) return res.status(404).json({ success: false, message: "User not found." });
      if (user.authUserId === req.auth.userId) {
        return res.status(409).json({ success: false, message: "You cannot change your own role." });
      }
      if (user.role === "admin") {
        return res.status(409).json({ success: false, message: "The Admin account cannot be demoted." });
      }
      if (user.role !== "student" && user.role !== "tutor") {
        return res.status(409).json({ success: false, message: "The user's current role is invalid." });
      }
      if (user.role === role) {
        return res.status(200).json({ success: true, user: safeUser(user) });
      }
      const previousRole = user.role;
      if (user.role === "tutor" && role === "student") {
        const tuitionCount = await tuitionsCollection.countDocuments({
          tutorEmail: user.email,
        });
        if (tuitionCount > 0) {
          return res.status(409).json({
            success: false,
            message: "This tutor cannot be changed to a student while they own tuition posts.",
          });
        }
      }
      if (!user.authUserId || !authUsersCollection || !client) {
        return res.status(409).json({
          success: false,
          message: "The linked Better Auth account could not be verified.",
        });
      }

      session = client.startSession();
      await session.withTransaction(async () => {
        const profileResult = await usersCollection.updateOne(
          { _id: id, authUserId: user.authUserId, role: previousRole },
          { $set: { role } },
          { session },
        );
        if (profileResult.matchedCount !== 1) {
          const error = new Error("The user's role changed during this request.");
          error.code = "ROLE_CONFLICT";
          throw error;
        }

        const authResult = await authUsersCollection.updateOne(
          betterAuthUserFilter(user.authUserId, { role: previousRole }),
          { $set: { role } },
          { session },
        );
        if (authResult.matchedCount !== 1) {
          const error = new Error("The linked Better Auth account does not match the application profile.");
          error.code = "AUTH_ACCOUNT_MISMATCH";
          throw error;
        }
      });

      const updatedUser = await usersCollection.findOne({ _id: id });
      if (!updatedUser) {
        return res.status(404).json({ success: false, message: "User not found." });
      }
      return res.status(200).json({ success: true, user: safeUser(updatedUser) });
    } catch (error) {
      if (error?.code === "ROLE_CONFLICT" || error?.code === "AUTH_ACCOUNT_MISMATCH") {
        return res.status(409).json({ success: false, message: error.message });
      }
      return databaseError(res, "Failed to update user role.", error);
    } finally {
      await session?.endSession();
    }
  });

  router.get("/tuitions", authenticate, requireAdmin, async (req, res) => {
    const allowed = new Set(["status", "search", "page", "limit"]);
    if (Object.keys(req.query).some((key) => !allowed.has(key))) {
      return res.status(400).json({ success: false, message: "Unsupported query parameter." });
    }
    const status = parseText(req.query, "status", { maxLength: 20 });
    const search = parseText(req.query, "search");
    const pagination = parsePage(req.query);
    const invalid = status.error ?? search.error ?? pagination.error;
    if (invalid) return res.status(400).json({ success: false, message: invalid });
    const selectedStatus = status.value ?? "all";
    if (!["all", "pending", "approved", "rejected"].includes(selectedStatus)) {
      return res.status(400).json({ success: false, message: "status is invalid." });
    }

    const filter = {
      ...(selectedStatus === "all" ? {} : { approvalStatus: selectedStatus }),
      ...querySearch(search.value, ["title", "subject", "tutorName", "tutorEmail"]),
    };
    try {
      const [total, tuitions, all, pending, approved, rejected] = await Promise.all([
        tuitionsCollection.countDocuments(filter),
        tuitionsCollection
          .find(filter, { projection: tuitionProjection })
          .sort({ createdAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .toArray(),
        tuitionsCollection.countDocuments({}),
        tuitionsCollection.countDocuments({ approvalStatus: "pending" }),
        tuitionsCollection.countDocuments({ approvalStatus: "approved" }),
        tuitionsCollection.countDocuments({ approvalStatus: "rejected" }),
      ]);
      return res.status(200).json({
        success: true,
        tuitions,
        total,
        page: pagination.page,
        totalPages: Math.ceil(total / pagination.limit),
        counts: { all, pending, approved, rejected },
      });
    } catch (error) {
      return databaseError(res, "Failed to list admin tuition posts.", error);
    }
  });

  router.get("/payments", authenticate, requireAdmin, async (req, res) => {
    const allowed = new Set(["search", "plan", "page", "limit"]);
    if (Object.keys(req.query).some((key) => !allowed.has(key))) {
      return res.status(400).json({ success: false, message: "Unsupported query parameter." });
    }
    const search = parseText(req.query, "search");
    const plan = parseText(req.query, "plan", { maxLength: 80 });
    const pagination = parsePage(req.query);
    const invalid = search.error ?? plan.error ?? pagination.error;
    if (invalid) return res.status(400).json({ success: false, message: invalid });

    const filter = {
      paymentStatus: "paid",
      ...querySearch(search.value, ["userName", "userEmail", "transactionId"]),
      ...(plan.value ? { planName: { $regex: `^${escapeRegex(plan.value)}$`, $options: "i" } } : {}),
    };
    try {
      const [total, payments, summary] = await Promise.all([
        paymentsCollection.countDocuments(filter),
        paymentsCollection
          .find(filter, { projection: paymentProjection })
          .sort({ paidAt: -1, _id: -1 })
          .skip(pagination.skip)
          .limit(pagination.limit)
          .toArray(),
        getPaidPaymentSummary(paymentsCollection),
      ]);
      return res.status(200).json({
        success: true,
        payments,
        total,
        page: pagination.page,
        totalPages: Math.ceil(total / pagination.limit),
        summary,
      });
    } catch (error) {
      return databaseError(res, "Failed to list admin payment transactions.", error);
    }
  });

  return router;
}
