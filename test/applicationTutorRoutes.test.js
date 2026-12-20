import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { requireRole } from "../src/middleware/auth.js";
import { createApplicationRoutes } from "../src/routes/applicationRoutes.js";

function matches(document, filter) {
  for (const [field, expected] of Object.entries(filter)) {
    if (field === "$or") {
      if (!expected.some((clause) => matches(document, clause))) return false;
      continue;
    }
    const actual = document[field];
    if (expected && typeof expected === "object" && "$in" in expected) {
      if (!expected.$in.some((value) => String(value) === String(actual))) return false;
      continue;
    }
    if (expected && typeof expected === "object" && "$regex" in expected) {
      const regex = new RegExp(expected.$regex, expected.$options ?? "");
      if (typeof actual !== "string" || !regex.test(actual)) return false;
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
  const included = Object.keys(projection).filter(
    (field) => field !== "_id" && projection[field] === 1,
  );
  if (included.length) {
    const result = {};
    if (projection._id !== 0 && document._id !== undefined) result._id = document._id;
    for (const field of included) {
      if (document[field] !== undefined) result[field] = document[field];
    }
    return result;
  }
  const result = { ...document };
  for (const [field, value] of Object.entries(projection)) {
    if (value === 0) delete result[field];
  }
  return result;
}

class FakeCollection {
  constructor(documents = []) {
    this.documents = documents;
  }

  async findOne(filter, options = {}) {
    const document = this.documents.find((item) => matches(item, filter));
    return document ? project(document, options.projection) : null;
  }

  async countDocuments(filter) {
    return this.documents.filter((item) => matches(item, filter)).length;
  }

  find(filter, options = {}) {
    let results = this.documents.filter((item) => matches(item, filter));
    let skip = 0;
    let limit = results.length;
    const cursor = {
      sort: (fields) => {
        results = [...results].sort((left, right) => {
          for (const [field, direction] of Object.entries(fields)) {
            const leftValue = left[field] instanceof Date ? left[field].getTime() : String(left[field]);
            const rightValue = right[field] instanceof Date ? right[field].getTime() : String(right[field]);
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
      toArray: async () =>
        results.slice(skip, skip + limit).map((item) => project(item, options.projection)),
    };
    return cursor;
  }

  async findOneAndUpdate(filter, update, options = {}) {
    const document = this.documents.find((item) => matches(item, filter));
    if (!document) return null;
    Object.assign(document, update.$set);
    return project(document, options.projection);
  }
}

function makeUser({ role, authUserId, email, name }) {
  return { _id: new ObjectId(), authUserId, email, name, role, plan: "free" };
}

const tutor = makeUser({ role: "tutor", authUserId: "tutor-one", email: "tutor@example.invalid", name: "Tutor One" });
const otherTutor = makeUser({ role: "tutor", authUserId: "tutor-two", email: "other-tutor@example.invalid", name: "Tutor Two" });
const student = makeUser({ role: "student", authUserId: "student-one", email: "student@example.invalid", name: "Student One" });
const admin = makeUser({ role: "admin", authUserId: "admin-one", email: "admin@example.invalid", name: "Admin One" });

function makeApplication(overrides = {}) {
  return {
    _id: new ObjectId(),
    tuitionId: new ObjectId(),
    tuitionTitle: "Algebra tutoring",
    subject: "Mathematics",
    monthlyFee: 5000,
    tutorEmail: tutor.email,
    studentName: "Student One",
    studentEmail: "student@example.invalid",
    studentPhone: "123456789",
    preferredSchedule: "Evenings",
    studentNote: "Note",
    status: "pending",
    appliedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

async function createHarness({ users = [], tuitions = [], applications = [] } = {}) {
  const collections = {
    users: new FakeCollection(users.map((u) => ({ ...u }))),
    tuitions: new FakeCollection(tuitions),
    applications: new FakeCollection(applications),
  };
  const usersByToken = new Map(collections.users.documents.map((u) => [`test-${u.authUserId}`, u]));
  const authenticate = (req, res, next) => {
    const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const user = usersByToken.get(token);
    if (!user) return res.status(401).json({ success: false, message: "Authentication is required." });
    req.auth = { userId: user.authUserId, email: user.email, role: user.role };
    return next();
  };
  const app = express();
  app.use(express.json());
  app.use(
    "/api/applications",
    createApplicationRoutes({
      authenticate,
      requireRole,
      applicationsCollection: collections.applications,
      tuitionsCollection: collections.tuitions,
      usersCollection: collections.users,
    }),
  );
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    ...collections,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/applications`,
    close: () =>
      new Promise((resolve, reject) => {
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

const tutorToken = "test-tutor-one";

test("tutor applicants require auth (401) and the tutor role (403)", async (t) => {
  const harness = await createHarness({ users: [tutor, student, admin] });
  t.after(() => harness.close());

  assert.equal((await request(harness, "GET", "/tutor")).status, 401);
  assert.equal((await request(harness, "PATCH", "/x/status", { body: { status: "accepted" } })).status, 401);
  for (const token of ["test-student-one", "test-admin-one"]) {
    assert.equal((await request(harness, "GET", "/tutor", { token })).status, 403);
    assert.equal(
      (await request(harness, "PATCH", `/${new ObjectId()}/status`, { token, body: { status: "accepted" } })).status,
      403,
    );
  }
});

test("tutor lists only own applications, newest first, with projections and counts", async (t) => {
  const tuitionA = new ObjectId();
  const tuitionB = new ObjectId();
  const apps = [
    makeApplication({ tuitionId: tuitionA, tuitionTitle: "Algebra (A)", status: "pending", appliedAt: new Date("2026-01-03") }),
    makeApplication({ tuitionId: tuitionA, tuitionTitle: "Algebra (A)", status: "accepted", appliedAt: new Date("2026-01-02") }),
    makeApplication({ tuitionId: tuitionB, tuitionTitle: "Biology", status: "rejected", appliedAt: new Date("2026-01-01") }),
    makeApplication({ tutorEmail: otherTutor.email, tuitionId: tuitionB, status: "pending", appliedAt: new Date("2026-01-04") }),
  ];
  const harness = await createHarness({ users: [tutor, otherTutor], applications: apps });
  t.after(() => harness.close());

  const result = await request(harness, "GET", "/tutor", { token: tutorToken });
  assert.equal(result.status, 200);
  assert.equal(result.body.success, true);
  assert.equal(result.body.total, 3);
  assert.equal(result.body.page, 1);
  assert.equal(result.body.totalPages, 1);
  assert.deepEqual(result.body.counts, { all: 3, pending: 1, accepted: 1, rejected: 1 });
  assert.deepEqual(
    result.body.applications.map((a) => a.status),
    ["pending", "accepted", "rejected"],
  );
  for (const field of ["_id", "tuitionId", "tuitionTitle", "subject", "monthlyFee", "studentName", "studentEmail", "studentPhone", "preferredSchedule", "studentNote", "status", "appliedAt"]) {
    assert.ok(Object.hasOwn(result.body.applications[0], field), `Missing ${field}`);
  }
  assert.equal("tutorEmail" in result.body.applications[0], false);

  // Status filter affects listing but not counts.
  const filtered = await request(harness, "GET", "/tutor?status=accepted", { token: tutorToken });
  assert.equal(filtered.body.total, 1);
  assert.equal(filtered.body.applications[0].status, "accepted");
  assert.deepEqual(filtered.body.counts, { all: 3, pending: 1, accepted: 1, rejected: 1 });

  assert.equal((await request(harness, "GET", "/tutor?status=bogus", { token: tutorToken })).status, 400);
  assert.equal((await request(harness, "GET", "/tutor?unknown=1", { token: tutorToken })).status, 400);
});

test("tutor list supports tuitionId filter, search (escaped), and pagination", async (t) => {
  const tuitionA = new ObjectId();
  const tuitionB = new ObjectId();
  const apps = [
    makeApplication({ tuitionId: tuitionA, tuitionTitle: "Algebra (A) + basics", studentName: "Alice A", status: "pending", appliedAt: new Date("2026-01-05") }),
    makeApplication({ tuitionId: tuitionA, tuitionTitle: "Algebra (A) + basics", studentName: "Bob B", studentEmail: "bob@example.invalid", status: "accepted", appliedAt: new Date("2026-01-04") }),
    makeApplication({ tuitionId: tuitionB, tuitionTitle: "Biology", studentName: "Carol (C)", status: "pending", appliedAt: new Date("2026-01-03") }),
    // Belongs to other tutor; filtering by its tuitionId as tutor-one yields empty.
    makeApplication({ tuitionId: tuitionB, tutorEmail: otherTutor.email, tuitionTitle: "Biology", status: "pending", appliedAt: new Date("2026-01-06") }),
  ];
  const harness = await createHarness({ users: [tutor, otherTutor], applications: apps });
  t.after(() => harness.close());

  const byTuition = await request(harness, "GET", `/tutor?tuitionId=${tuitionA}`, { token: tutorToken });
  assert.equal(byTuition.status, 200);
  assert.equal(byTuition.body.total, 2);
  // Counts respect tuitionId, ignore status.
  assert.deepEqual(byTuition.body.counts, { all: 2, pending: 1, accepted: 1, rejected: 0 });

  const byTuitionStatus = await request(harness, "GET", `/tutor?tuitionId=${tuitionA}&status=accepted`, { token: tutorToken });
  assert.equal(byTuitionStatus.body.total, 1);
  assert.deepEqual(byTuitionStatus.body.counts, { all: 2, pending: 1, accepted: 1, rejected: 0 });

  // Invalid format -> 400; well-formed but not this tutor's tuition -> empty.
  assert.equal((await request(harness, "GET", "/tutor?tuitionId=not-an-id", { token: tutorToken })).status, 400);
  const notOwn = await request(harness, "GET", `/tutor?tuitionId=${new ObjectId()}`, { token: tutorToken });
  assert.equal(notOwn.status, 200);
  assert.equal(notOwn.body.total, 0);
  assert.deepEqual(notOwn.body.applications, []);
  assert.deepEqual(notOwn.body.counts, { all: 0, pending: 0, accepted: 0, rejected: 0 });

  // Search hits studentName / studentEmail / tuitionTitle, regex chars escaped:
  // "(A)" and "+" must be literal, not regex syntax.
  const searchTitle = await request(harness, "GET", `/tutor?search=${encodeURIComponent("+ basics")}`, { token: tutorToken });
  assert.equal(searchTitle.body.total, 2);
  const searchParens = await request(harness, "GET", `/tutor?search=${encodeURIComponent("(C)")}`, { token: tutorToken });
  assert.equal(searchParens.body.total, 1);
  assert.equal(searchParens.body.applications[0].studentName, "Carol (C)");
  const searchEmail = await request(harness, "GET", "/tutor?search=bob@", { token: tutorToken });
  assert.equal(searchEmail.body.total, 1);
  const searchName = await request(harness, "GET", "/tutor?search=alice", { token: tutorToken });
  assert.equal(searchName.body.total, 1);

  // Pagination.
  const page1 = await request(harness, "GET", "/tutor?page=1&limit=2", { token: tutorToken });
  assert.equal(page1.body.total, 3);
  assert.equal(page1.body.totalPages, 2);
  assert.equal(page1.body.applications.length, 2);
  const page2 = await request(harness, "GET", "/tutor?page=2&limit=2", { token: tutorToken });
  assert.equal(page2.body.applications.length, 1);
  assert.equal((await request(harness, "GET", "/tutor?limit=101", { token: tutorToken })).status, 400);
  assert.equal((await request(harness, "GET", "/tutor?page=0", { token: tutorToken })).status, 400);
});

test("tutor can accept/reject/re-decide own applications; other tutor gets 404", async (t) => {
  const pending = makeApplication({ status: "pending" });
  const otherTutorApp = makeApplication({ tutorEmail: otherTutor.email, status: "pending" });
  const harness = await createHarness({ users: [tutor, otherTutor], applications: [pending, otherTutorApp] });
  t.after(() => harness.close());

  const accepted = await request(harness, "PATCH", `/${pending._id}/status`, { token: tutorToken, body: { status: "accepted" } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.success, true);
  assert.equal(accepted.body.application.status, "accepted");
  assert.equal(String(accepted.body.application._id), String(pending._id));
  assert.equal("tutorEmail" in accepted.body.application, false);
  assert.equal(harness.applications.documents.find((d) => String(d._id) === String(pending._id)).status, "accepted");

  // Re-decision accepted -> rejected allowed.
  const rejected = await request(harness, "PATCH", `/${pending._id}/status`, { token: tutorToken, body: { status: "rejected" } });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.application.status, "rejected");

  // Re-decision rejected -> accepted allowed.
  const reAccepted = await request(harness, "PATCH", `/${pending._id}/status`, { token: tutorToken, body: { status: "accepted" } });
  assert.equal(reAccepted.status, 200);
  assert.equal(reAccepted.body.application.status, "accepted");

  // Another tutor's application is invisible -> 404.
  const foreign = await request(harness, "PATCH", `/${otherTutorApp._id}/status`, { token: tutorToken, body: { status: "accepted" } });
  assert.equal(foreign.status, 404);
  assert.equal(harness.applications.documents.find((d) => String(d._id) === String(otherTutorApp._id)).status, "pending");

  // Nonexistent / malformed ids.
  assert.equal((await request(harness, "PATCH", `/${new ObjectId()}/status`, { token: tutorToken, body: { status: "accepted" } })).status, 404);
  assert.equal((await request(harness, "PATCH", "/nope/status", { token: tutorToken, body: { status: "accepted" } })).status, 400);
});

test("tutor status update validates body, rejects pending target and extra fields", async (t) => {
  const app = makeApplication({ status: "pending" });
  const harness = await createHarness({ users: [tutor], applications: [app] });
  t.after(() => harness.close());

  const cases = [
    { status: "pending" },
    { status: "bogus" },
    { status: 123 },
    {},
    { status: "accepted", extra: "no" },
    { status: "accepted", expectedStatus: "bogus" },
  ];
  for (const body of cases) {
    const result = await request(harness, "PATCH", `/${app._id}/status`, { token: tutorToken, body });
    assert.equal(result.status, 400, JSON.stringify(body));
  }
  assert.equal(harness.applications.documents[0].status, "pending");
});

test("expectedStatus guards against stale decisions with 409 message", async (t) => {
  const app = makeApplication({ status: "pending" });
  const harness = await createHarness({ users: [tutor], applications: [app] });
  t.after(() => harness.close());

  // Matching expectedStatus succeeds.
  const ok = await request(harness, "PATCH", `/${app._id}/status`, {
    token: tutorToken,
    body: { status: "accepted", expectedStatus: "pending" },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.application.status, "accepted");

  // Stale expectedStatus (client still thinks pending) -> 409 exact message, no change.
  const stale = await request(harness, "PATCH", `/${app._id}/status`, {
    token: tutorToken,
    body: { status: "rejected", expectedStatus: "pending" },
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.message, "The application status changed since it was loaded.");
  assert.equal(harness.applications.documents[0].status, "accepted");

  // Correct current expectedStatus allows re-decision.
  const redecide = await request(harness, "PATCH", `/${app._id}/status`, {
    token: tutorToken,
    body: { status: "rejected", expectedStatus: "accepted" },
  });
  assert.equal(redecide.status, 200);
  assert.equal(redecide.body.application.status, "rejected");
});
