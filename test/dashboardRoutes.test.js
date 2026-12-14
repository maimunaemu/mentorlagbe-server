import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { requireRole } from "../src/middleware/auth.js";
import { createDashboardRoutes } from "../src/routes/dashboardRoutes.js";

function matches(document, filter) {
  for (const [field, expected] of Object.entries(filter)) {
    if (field === "$or") {
      if (!expected.some((clause) => matches(document, clause))) return false;
      continue;
    }

    const actual = document[field];
    if (expected && typeof expected === "object" && "$in" in expected) {
      if (!expected.$in.some((value) => String(value) === String(actual))) {
        return false;
      }
      continue;
    }
    if (expected && typeof expected === "object" && "$type" in expected) {
      if (typeof actual !== expected.$type) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

class FakeCollection {
  constructor(documents = []) {
    this.documents = documents;
  }

  async findOne(filter) {
    return this.documents.find((document) => matches(document, filter)) ?? null;
  }

  async countDocuments(filter) {
    return this.documents.filter((document) => matches(document, filter)).length;
  }

  async distinct(field, filter) {
    return [
      ...new Set(
        this.documents
          .filter((document) => matches(document, filter))
          .map((document) => document[field]),
      ),
    ];
  }

  aggregate(pipeline) {
    const match = pipeline.find((stage) => stage.$match)?.$match ?? {};
    const totals = new Map();
    for (const document of this.documents.filter((item) => matches(item, match))) {
      const currency = document.currency.toLowerCase();
      totals.set(
        currency,
        (totals.get(currency) ?? 0) + document.amount_total,
      );
    }
    return {
      toArray: async () =>
        [...totals]
          .map(([_id, amountMinor]) => ({ _id, amountMinor }))
          .sort((left, right) => left._id.localeCompare(right._id)),
    };
  }
}

function makeUser({ authUserId, email, role, plan = "free" }) {
  return { authUserId, email, role, plan };
}

async function createHarness({
  users = [],
  tuitions = [],
  applications = [],
  payments = [],
} = {}) {
  const collections = {
    users: new FakeCollection(users),
    tuitions: new FakeCollection(tuitions),
    applications: new FakeCollection(applications),
    payments: new FakeCollection(payments),
  };
  const usersByToken = new Map(
    users.map((user) => [`test-${user.authUserId}`, user]),
  );
  const authenticate = (req, res, next) => {
    const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const user = usersByToken.get(token);
    if (!user) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }
    req.auth = { userId: user.authUserId, role: user.role };
    return next();
  };

  const app = express();
  app.use(
    "/api/dashboard",
    createDashboardRoutes({
      authenticate,
      requireRole,
      usersCollection: collections.users,
      tuitionsCollection: collections.tuitions,
      applicationsCollection: collections.applications,
      paymentsCollection: collections.payments,
    }),
  );

  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/api/dashboard`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

async function request(harness, path, token) {
  const response = await fetch(`${harness.baseUrl}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  return { status: response.status, body: await response.json() };
}

test("dashboard statistics require an authenticated user with the matching role", async (t) => {
  const users = [
    makeUser({
      authUserId: "student-1",
      email: "student@example.invalid",
      role: "student",
    }),
    makeUser({
      authUserId: "tutor-1",
      email: "tutor@example.invalid",
      role: "tutor",
    }),
    makeUser({
      authUserId: "admin-1",
      email: "admin@example.invalid",
      role: "admin",
    }),
  ];
  const harness = await createHarness({ users });
  t.after(() => harness.close());

  assert.equal((await request(harness, "/student/stats")).status, 401);
  const roleChecks = [
    ["student-1", "/tutor/stats"],
    ["student-1", "/admin/stats"],
    ["tutor-1", "/student/stats"],
    ["tutor-1", "/admin/stats"],
    ["admin-1", "/student/stats"],
    ["admin-1", "/tutor/stats"],
  ];
  for (const [userId, path] of roleChecks) {
    assert.equal(
      (await request(harness, path, `test-${userId}`)).status,
      403,
      `${userId} must not access ${path}`,
    );
  }

  assert.equal(
    (await request(harness, "/student/stats", "test-student-1")).status,
    200,
  );
  assert.equal(
    (await request(harness, "/tutor/stats", "test-tutor-1")).status,
    200,
  );
  assert.equal(
    (await request(harness, "/admin/stats", "test-admin-1")).status,
    200,
  );
});

test("student statistics are scoped to the authenticated profile email", async (t) => {
  const harness = await createHarness({
    users: [
      makeUser({
        authUserId: "student-1",
        email: "student@example.invalid",
        role: "student",
        plan: "pro",
      }),
    ],
    applications: [
      { studentEmail: "student@example.invalid", status: "accepted" },
      { studentEmail: "student@example.invalid", status: "pending" },
      { studentEmail: "student@example.invalid", status: "rejected" },
      { studentEmail: "another@example.invalid", status: "accepted" },
    ],
  });
  t.after(() => harness.close());

  const result = await request(harness, "/student/stats", "test-student-1");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data, {
    totalAppliedTuitions: 3,
    acceptedApplications: 1,
    pendingApplications: 1,
    currentPlan: "Pro",
  });
});

test("tutor statistics count only the tutor's own tuition and applicants", async (t) => {
  const harness = await createHarness({
    users: [
      makeUser({
        authUserId: "tutor-1",
        email: "tutor@example.invalid",
        role: "tutor",
      }),
    ],
    tuitions: [
      {
        _id: "tuition-1",
        tutorEmail: "tutor@example.invalid",
        approvalStatus: "approved",
        isActive: true,
      },
      {
        _id: "tuition-2",
        tutorEmail: "tutor@example.invalid",
        approvalStatus: "pending",
        isActive: true,
      },
      {
        _id: "tuition-3",
        tutorEmail: "another@example.invalid",
        approvalStatus: "approved",
        isActive: true,
      },
    ],
    applications: [
      { tuitionId: "tuition-1", studentEmail: "one@example.invalid" },
      { tuitionId: "tuition-1", studentEmail: "two@example.invalid" },
      { tuitionId: "tuition-3", studentEmail: "three@example.invalid" },
    ],
  });
  t.after(() => harness.close());

  const result = await request(harness, "/tutor/stats", "test-tutor-1");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data, {
    totalTuitionsPosted: 2,
    activeApprovedTuitions: 1,
    totalApplicantsReceived: 2,
    currentPlan: "Free",
  });
});

test("admin statistics count paid Stripe revenue only and group by currency", async (t) => {
  const harness = await createHarness({
    users: [
      makeUser({
        authUserId: "admin-1",
        email: "admin@example.invalid",
        role: "admin",
      }),
      makeUser({
        authUserId: "tutor-1",
        email: "tutor@example.invalid",
        role: "tutor",
      }),
    ],
    tuitions: [
      { approvalStatus: "pending" },
      { approvalStatus: "approved" },
      { approvalStatus: "approved", isActive: false },
      { approvalStatus: "rejected" },
    ],
    payments: [
      { payment_status: "paid", currency: "usd", amount_total: 1299 },
      { payment_status: "paid", currency: "usd", amount_total: 500 },
      { payment_status: "paid", currency: "bdt", amount_total: 25000 },
      { payment_status: "unpaid", currency: "usd", amount_total: 9900 },
    ],
  });
  t.after(() => harness.close());

  const result = await request(harness, "/admin/stats", "test-admin-1");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.data, {
    totalUsers: 2,
    totalTutors: 1,
    pendingTuitions: 1,
    approvedTuitions: 2,
    totalStripeRevenue: [
      { currency: "bdt", amountMinor: 25000 },
      { currency: "usd", amountMinor: 1799 },
    ],
  });
});
