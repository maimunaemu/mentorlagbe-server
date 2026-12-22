import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { requireRole } from "../src/middleware/auth.js";
import { createAdminRoutes } from "../src/routes/adminRoutes.js";

function matches(document, filter) {
  for (const [field, expected] of Object.entries(filter)) {
    if (field === "$and") {
      if (!expected.every((clause) => matches(document, clause))) return false;
      continue;
    }
    if (field === "$or") {
      if (!expected.some((clause) => matches(document, clause))) return false;
      continue;
    }

    const actual = document[field];
    if (expected && typeof expected === "object" && "$regex" in expected) {
      if (!new RegExp(expected.$regex, expected.$options).test(String(actual ?? ""))) {
        return false;
      }
      continue;
    }
    if (actual instanceof ObjectId || expected instanceof ObjectId) {
      if (String(actual) !== String(expected)) return false;
      continue;
    }
    if (actual !== expected) return false;
  }
  return true;
}

function project(document, projection) {
  if (!projection) return { ...document };
  const fields = Object.keys(projection).filter(
    (field) => field === "_id" || projection[field] === 1,
  );
  return Object.fromEntries(
    fields
      .filter((field) => document[field] !== undefined)
      .map((field) => [field, document[field]]),
  );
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

  find(filter, options = {}) {
    let results = this.documents.filter((document) => matches(document, filter));
    let skip = 0;
    let limit = results.length;
    const cursor = {
      sort: (fields) => {
        results = [...results].sort((left, right) => {
          for (const [field, direction] of Object.entries(fields)) {
            const leftValue = left[field] instanceof Date ? left[field].getTime() : left[field];
            const rightValue = right[field] instanceof Date ? right[field].getTime() : right[field];
            if (leftValue < rightValue) return -direction;
            if (leftValue > rightValue) return direction;
          }
          return 0;
        });
        return cursor;
      },
      skip: (value) => {
        skip = value;
        return cursor;
      },
      limit: (value) => {
        limit = value;
        return cursor;
      },
      toArray: async () => results.slice(skip, skip + limit).map((item) => project(item, options.projection)),
    };
    return cursor;
  }

  async updateOne(filter, update) {
    const document = this.documents.find((item) => matches(item, filter));
    if (!document) return { matchedCount: 0 };
    Object.assign(document, update.$set);
    return { matchedCount: 1 };
  }
}

function user({ id = new ObjectId(), authUserId, email, name, role, plan = "free", createdAt, ...extra }) {
  return {
    _id: id,
    authUserId,
    email,
    name,
    role,
    plan,
    createdAt: createdAt ?? new Date("2026-01-01T00:00:00.000Z"),
    image: null,
    phone: "",
    bio: "",
    ...extra,
  };
}

function makeSessionClient() {
  return {
    startSession() {
      return {
        withTransaction: async (callback) => callback(),
        endSession: async () => {},
      };
    },
  };
}

async function createHarness({
  users = [],
  tuitions = [],
  payments = [],
  authUsers = [],
} = {}) {
  const collections = {
    users: new FakeCollection(users),
    tuitions: new FakeCollection(tuitions),
    payments: new FakeCollection(payments),
    authUsers: new FakeCollection(authUsers),
  };
  const tokenUsers = new Map(users.map((item) => [`test-${item.authUserId}`, item]));
  const authenticate = (req, res, next) => {
    const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const profile = tokenUsers.get(token);
    if (!profile) {
      return res.status(401).json({ success: false, message: "Authentication is required." });
    }
    req.auth = {
      userId: profile.authUserId,
      role: profile.role,
      email: profile.email,
    };
    return next();
  };
  const app = express();
  app.use(express.json());
  app.use(
    "/api/admin",
    createAdminRoutes({
      authenticate,
      requireRole,
      usersCollection: collections.users,
      tuitionsCollection: collections.tuitions,
      paymentsCollection: collections.payments,
      authUsersCollection: collections.authUsers,
      client: makeSessionClient(),
    }),
  );
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    ...collections,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/admin`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

async function request(harness, method, path, { token, body } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${harness.baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const admin = user({
  authUserId: "admin-auth",
  email: "admin@example.invalid",
  name: "Administrator",
  role: "admin",
});
const tutor = user({
  authUserId: "tutor-auth",
  email: "tutor@example.invalid",
  name: "Tutor Alpha",
  role: "tutor",
});
const student = user({
  authUserId: "student-auth",
  email: "student@example.invalid",
  name: "Student Beta",
  role: "student",
});
const adminToken = "test-admin-auth";
const studentToken = "test-student-auth";

function tuition(overrides = {}) {
  return {
    _id: new ObjectId(),
    title: "Algebra tutoring",
    subject: "Mathematics",
    classLevel: "Class 8",
    mode: "Online",
    location: "",
    monthlyFee: 5000,
    daysPerWeek: 3,
    bannerImage: "",
    description: "Weekly mathematics lessons.",
    tutorName: "Tutor Alpha",
    tutorEmail: "tutor@example.invalid",
    approvalStatus: "pending",
    isActive: true,
    createdAt: new Date("2026-02-01T00:00:00.000Z"),
    ...overrides,
  };
}

test("all admin data routes require authentication and admin authorization", async (t) => {
  const harness = await createHarness({ users: [admin, student] });
  t.after(() => harness.close());
  const routes = [
    ["GET", "/stats"],
    ["GET", "/users"],
    ["PATCH", `/users/${student._id}/role`, { role: "tutor" }],
    ["GET", "/tuitions"],
    ["GET", "/payments"],
  ];

  for (const [method, path, body] of routes) {
    assert.equal((await request(harness, method, path, { body })).status, 401);
    assert.equal(
      (await request(harness, method, path, { token: studentToken, body })).status,
      403,
    );
  }
});

test("admin overview counts roles and tuition statuses and sums paid whole-unit amounts", async (t) => {
  const users = [
    admin,
    tutor,
    student,
    user({ authUserId: "student-two", email: "other@example.invalid", name: "Other", role: "student" }),
  ];
  const harness = await createHarness({
    users,
    tuitions: [
      tuition({ approvalStatus: "pending" }),
      tuition({ approvalStatus: "approved" }),
      tuition({ approvalStatus: "rejected" }),
    ],
    payments: [
      { paymentStatus: "paid", amount: 15, currency: "usd" },
      { paymentStatus: "paid", amount: 5.5, currency: "USD" },
      { paymentStatus: "unpaid", amount: 100, currency: "usd" },
      { payment_status: "paid", amount_total: 5000, currency: "usd" },
    ],
  });
  t.after(() => harness.close());

  const result = await request(harness, "GET", "/stats", { token: adminToken });
  assert.equal(result.status, 200);
  assert.deepEqual(
    {
      totalUsers: result.body.data.totalUsers,
      totalTutors: result.body.data.totalTutors,
      totalStudents: result.body.data.totalStudents,
      tuitions: result.body.data.tuitions,
      totalRevenue: result.body.data.totalRevenue,
      currency: result.body.data.currency,
      totalTransactions: result.body.data.totalTransactions,
    },
    {
      totalUsers: 4,
      totalTutors: 1,
      totalStudents: 2,
      tuitions: { pending: 1, approved: 1, rejected: 1, total: 3 },
      totalRevenue: 20.5,
      currency: "USD",
      totalTransactions: 2,
    },
  );
  assert.equal(result.body.data.recentActivity.users.length, 4);
});

test("user search, role and plan filters paginate and never expose auth internals", async (t) => {
  const records = [
    user({ authUserId: "admin-auth", email: "admin@example.invalid", name: "Admin", role: "admin" }),
    user({ authUserId: "s1", email: "ann@example.invalid", name: "Ann [Tutor]", role: "tutor", plan: "pro", createdAt: new Date("2026-02-01"), password: "hash", sessions: ["secret"] }),
    user({ authUserId: "s2", email: "anna@example.invalid", name: "Anna", role: "tutor", plan: "Pro", createdAt: new Date("2026-03-01") }),
    user({ authUserId: "s3", email: "bob@example.invalid", name: "Bob", role: "student", plan: "free" }),
  ];
  const harness = await createHarness({ users: records });
  t.after(() => harness.close());

  const result = await request(
    harness,
    "GET",
    "/users?search=%5B&role=tutor&plan=pro&page=1&limit=1",
    { token: adminToken },
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 1);

  const filtered = await request(
    harness,
    "GET",
    "/users?search=ann&role=tutor&plan=PRO&page=1&limit=1",
    { token: adminToken },
  );
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.total, 2);
  assert.equal(filtered.body.totalPages, 2);
  assert.equal(filtered.body.users.length, 1);
  assert.equal(filtered.body.users[0].name, "Anna");
  assert.equal("password" in filtered.body.users[0], false);
  assert.equal("authUserId" in filtered.body.users[0], false);

  const next = await request(
    harness,
    "GET",
    "/users?search=ann&role=tutor&plan=pro&page=2&limit=1",
    { token: adminToken },
  );
  assert.equal(next.body.users[0].name, "Ann [Tutor]");
});

test("role changes enforce constraints and synchronize both account records", async (t) => {
  const authStudent = { _id: new ObjectId(), id: "student-auth", role: "student" };
  const authTutor = { _id: new ObjectId(), id: "tutor-auth", role: "tutor" };
  const authAdmin = { _id: new ObjectId(), id: "another-admin-auth", role: "admin" };
  const anotherAdmin = user({
    authUserId: "another-admin-auth",
    email: "another-admin@example.invalid",
    name: "Another admin",
    role: "admin",
  });
  const harness = await createHarness({
    users: [admin, student, tutor, anotherAdmin],
    authUsers: [authStudent, authTutor, authAdmin],
    tuitions: [tuition({ tutorEmail: tutor.email })],
  });
  t.after(() => harness.close());

  const promoted = await request(harness, "PATCH", `/users/${student._id}/role`, {
    token: adminToken,
    body: { role: "tutor" },
  });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.user.role, "tutor");
  assert.equal(harness.users.documents.find((item) => item._id.equals(student._id)).role, "tutor");
  assert.equal(harness.authUsers.documents.find((item) => item.id === student.authUserId).role, "tutor");

  const self = await request(harness, "PATCH", `/users/${admin._id}/role`, {
    token: adminToken,
    body: { role: "tutor" },
  });
  assert.equal(self.status, 409);

  const demotedAdmin = await request(harness, "PATCH", `/users/${anotherAdmin._id}/role`, {
    token: adminToken,
    body: { role: "student" },
  });
  assert.equal(demotedAdmin.status, 409);

  const secondAdmin = await request(harness, "PATCH", `/users/${student._id}/role`, {
    token: adminToken,
    body: { role: "admin" },
  });
  assert.equal(secondAdmin.status, 409);
  assert.equal(secondAdmin.body.message, "Only one Admin account is allowed");

  const blockedTutorDemotion = await request(harness, "PATCH", `/users/${tutor._id}/role`, {
    token: adminToken,
    body: { role: "student" },
  });
  assert.equal(blockedTutorDemotion.status, 409);
  assert.equal(harness.users.documents.find((item) => item._id.equals(tutor._id)).role, "tutor");
});

test("admin tuition listing filters, paginates, and returns all required fields and badge counts", async (t) => {
  const harness = await createHarness({
    users: [admin],
    tuitions: [
      tuition({ approvalStatus: "pending", title: "Algebra one" }),
      tuition({ approvalStatus: "approved", title: "Algebra two" }),
      tuition({ approvalStatus: "rejected", title: "Geometry" }),
    ],
  });
  t.after(() => harness.close());

  const result = await request(harness, "GET", "/tuitions?status=all&search=algebra&page=1&limit=1", {
    token: adminToken,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 2);
  assert.deepEqual(result.body.counts, { all: 3, pending: 1, approved: 1, rejected: 1 });
  assert.equal(result.body.tuitions.length, 1);
  assert.equal(result.body.tuitions[0].title, "Algebra two");
  for (const key of [
    "_id", "title", "subject", "classLevel", "mode", "location", "monthlyFee",
    "daysPerWeek", "bannerImage", "description", "tutorName", "tutorEmail",
    "approvalStatus", "isActive", "createdAt",
  ]) {
    assert.ok(Object.hasOwn(result.body.tuitions[0], key), `Missing ${key}`);
  }
});

test("paid transactions are searched and paginated with an unfiltered revenue summary", async (t) => {
  const payments = [
    {
      _id: new ObjectId(),
      userName: "Rina",
      userEmail: "rina@example.invalid",
      userRole: "tutor",
      planName: "Pro",
      amount: 20,
      currency: "USD",
      transactionId: "txn-1",
      stripeSessionId: "sess-1",
      paymentStatus: "paid",
      paidAt: new Date("2026-01-01"),
    },
    {
      _id: new ObjectId(),
      userName: "Nila",
      userEmail: "nila@example.invalid",
      userRole: "student",
      planName: "Pro",
      amount: 30,
      currency: "USD",
      transactionId: "txn-2",
      stripeSessionId: "sess-2",
      paymentStatus: "paid",
      paidAt: new Date("2026-02-01"),
    },
    {
      _id: new ObjectId(),
      userName: "Rina",
      userEmail: "rina@example.invalid",
      userRole: "tutor",
      planName: "Free",
      amount: 100,
      currency: "USD",
      transactionId: "txn-unpaid",
      paymentStatus: "unpaid",
      paidAt: new Date("2026-03-01"),
    },
  ];
  const harness = await createHarness({ users: [admin], payments });
  t.after(() => harness.close());

  const result = await request(
    harness,
    "GET",
    "/payments?search=TXN&plan=pro&page=1&limit=1",
    { token: adminToken },
  );
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 2);
  assert.equal(result.body.payments[0].transactionId, "txn-2");
  assert.deepEqual(result.body.summary, {
    totalRevenue: 50,
    totalTransactions: 2,
    currency: "USD",
  });

  const emptyHarness = await createHarness({ users: [admin] });
  t.after(() => emptyHarness.close());
  const empty = await request(emptyHarness, "GET", "/payments", { token: adminToken });
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.payments, []);
  assert.deepEqual(empty.body.summary, {
    totalRevenue: 0,
    totalTransactions: 0,
    currency: "USD",
  });
});
