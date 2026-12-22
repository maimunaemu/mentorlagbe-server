import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { requireRole } from "../src/middleware/auth.js";
import { createApplicationRoutes } from "../src/routes/applicationRoutes.js";
import { createUserRoutes } from "../src/routes/userRoutes.js";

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
    if (expected && typeof expected === "object" && "$in" in expected) {
      if (!expected.$in.some((value) => String(value) === String(actual))) return false;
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
            const leftValue = left[field] instanceof Date
              ? left[field].getTime()
              : String(left[field]);
            const rightValue = right[field] instanceof Date
              ? right[field].getTime()
              : String(right[field]);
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

  async insertOne(document) {
    if (
      this.documents.some(
        (existing) =>
          String(existing.tuitionId) === String(document.tuitionId) &&
          existing.studentEmail === document.studentEmail,
      )
    ) {
      const error = new Error("Duplicate application.");
      error.code = 11000;
      throw error;
    }
    const inserted = { ...document, _id: new ObjectId() };
    this.documents.push(inserted);
    return { insertedId: inserted._id };
  }

  async deleteOne(filter) {
    const index = this.documents.findIndex((document) => matches(document, filter));
    if (index < 0) return { deletedCount: 0 };
    this.documents.splice(index, 1);
    return { deletedCount: 1 };
  }

  async updateOne(filter, update) {
    const document = this.documents.find((item) => matches(item, filter));
    if (!document) return { matchedCount: 0 };
    Object.assign(document, update.$set);
    return { matchedCount: 1 };
  }

  async updateMany(filter, update) {
    const documents = this.documents.filter((item) => matches(item, filter));
    for (const document of documents) Object.assign(document, update.$set);
    return { matchedCount: documents.length };
  }
}

function makeUser({ role = "student", id = new ObjectId(), authUserId, email, name }) {
  return {
    _id: id,
    authUserId,
    email,
    name,
    role,
    image: null,
    phone: "",
    bio: "",
    plan: "free",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function makeTuition(overrides = {}) {
  return {
    _id: new ObjectId(),
    title: "Algebra tutoring",
    subject: "Mathematics",
    monthlyFee: 5000,
    tutorEmail: "tutor@example.invalid",
    tutorName: "Tutor One",
    approvalStatus: "approved",
    isActive: true,
    ...overrides,
  };
}

function createTransactionClient() {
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
  applications = [],
  authUsers = [],
} = {}) {
  const collections = {
    users: new FakeCollection(users.map((user) => ({ ...user }))),
    tuitions: new FakeCollection(tuitions),
    applications: new FakeCollection(applications),
    authUsers: new FakeCollection(authUsers),
  };
  const usersByToken = new Map(
    collections.users.documents.map((user) => [`test-${user.authUserId}`, user]),
  );
  const authenticate = (req, res, next) => {
    const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const user = usersByToken.get(token);
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication is required." });
    }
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
  app.use(
    "/api/users",
    createUserRoutes(authenticate, collections.users, {
      authUsersCollection: collections.authUsers,
      tuitionsCollection: collections.tuitions,
      client: createTransactionClient(),
    }),
  );
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return {
    ...collections,
    baseUrl: `http://127.0.0.1:${server.address().port}/api`,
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

const student = makeUser({
  authUserId: "student-one",
  email: "student@example.invalid",
  name: "Student One",
});
const anotherStudent = makeUser({
  authUserId: "student-two",
  email: "student-two@example.invalid",
  name: "Student Two",
});
const tutor = makeUser({
  role: "tutor",
  authUserId: "tutor-one",
  email: "tutor@example.invalid",
  name: "Tutor One",
});
const admin = makeUser({
  role: "admin",
  authUserId: "admin-one",
  email: "admin@example.invalid",
  name: "Admin One",
});
const studentToken = "test-student-one";

const validApplication = (tuitionId) => ({
  tuitionId: tuitionId.toString(),
  studentPhone: "+1 234 567 8901",
  preferredSchedule: "Weekday evenings",
  studentNote: "Please contact me after 5pm.",
});

test("students can apply to eligible tuition and duplicate application is rejected", async (t) => {
  const publicTuition = makeTuition();
  const ownTuition = makeTuition({ tutorEmail: student.email });
  const pendingTuition = makeTuition({ approvalStatus: "pending" });
  const inactiveTuition = makeTuition({ isActive: false });
  const harness = await createHarness({
    users: [student, tutor, admin],
    tuitions: [publicTuition, ownTuition, pendingTuition, inactiveTuition],
  });
  t.after(() => harness.close());

  assert.equal((await request(harness, "POST", "/applications", {
    body: validApplication(publicTuition._id),
  })).status, 401);
  assert.equal((await request(harness, "POST", "/applications", {
    token: "test-tutor-one",
    body: validApplication(publicTuition._id),
  })).status, 403);
  assert.equal((await request(harness, "POST", "/applications", {
    token: "test-admin-one",
    body: validApplication(publicTuition._id),
  })).status, 403);

  const invalid = await request(harness, "POST", "/applications", {
    token: studentToken,
    body: { ...validApplication(publicTuition._id), extra: "no" },
  });
  assert.equal(invalid.status, 400);
  assert.equal((await request(harness, "POST", "/applications", {
    token: studentToken,
    body: { ...validApplication(publicTuition._id), studentPhone: "123abc" },
  })).status, 400);
  assert.equal((await request(harness, "POST", "/applications", {
    token: studentToken,
    body: validApplication(pendingTuition._id),
  })).status, 409);
  assert.equal((await request(harness, "POST", "/applications", {
    token: studentToken,
    body: validApplication(inactiveTuition._id),
  })).status, 409);
  assert.equal((await request(harness, "POST", "/applications", {
    token: studentToken,
    body: validApplication(new ObjectId()),
  })).status, 404);
  assert.equal((await request(harness, "POST", "/applications", {
    token: studentToken,
    body: validApplication(ownTuition._id),
  })).status, 409);

  const applied = await request(harness, "POST", "/applications", {
    token: studentToken,
    body: validApplication(publicTuition._id),
  });
  assert.equal(applied.status, 201);
  assert.equal(applied.body.application.studentName, student.name);
  assert.equal(applied.body.application.studentEmail, student.email);
  assert.equal(applied.body.application.tuitionTitle, publicTuition.title);
  assert.equal(applied.body.application.subject, publicTuition.subject);
  assert.equal(applied.body.application.monthlyFee, publicTuition.monthlyFee);
  assert.equal(applied.body.application.tutorEmail, publicTuition.tutorEmail);
  assert.equal(applied.body.application.status, "pending");
  assert.equal("tutorName" in harness.applications.documents[0], false);

  const duplicate = await request(harness, "POST", "/applications", {
    token: studentToken,
    body: validApplication(publicTuition._id),
  });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.message, "You have already applied for this tuition");
});

test("application history is owner-scoped, paginated, counted, and enriched with tutor names", async (t) => {
  const ownedTuitions = [
    makeTuition({ title: "Newest", tutorName: "Tutor New" }),
    makeTuition({ title: "Accepted", tutorName: "Tutor Accepted" }),
    makeTuition({ title: "Rejected", tutorName: "Tutor Rejected" }),
  ];
  const otherTuition = makeTuition({ tutorName: "Other Tutor" });
  const owned = [
    { _id: new ObjectId(), tuitionId: ownedTuitions[0]._id, studentEmail: student.email, status: "pending", appliedAt: new Date("2026-01-03"), tuitionTitle: "Newest", subject: "Math", monthlyFee: 5000, tutorEmail: tutor.email, studentName: student.name, studentPhone: "123456789", preferredSchedule: "Evenings", studentNote: "" },
    { _id: new ObjectId(), tuitionId: ownedTuitions[1]._id, studentEmail: student.email, status: "accepted", appliedAt: new Date("2026-01-02"), tuitionTitle: "Accepted", subject: "Math", monthlyFee: 5000, tutorEmail: tutor.email, studentName: student.name, studentPhone: "123456789", preferredSchedule: "Evenings", studentNote: "" },
    { _id: new ObjectId(), tuitionId: ownedTuitions[2]._id, studentEmail: student.email, status: "rejected", appliedAt: new Date("2026-01-01"), tuitionTitle: "Rejected", subject: "Math", monthlyFee: 5000, tutorEmail: tutor.email, studentName: student.name, studentPhone: "123456789", preferredSchedule: "Evenings", studentNote: "" },
    { _id: new ObjectId(), tuitionId: otherTuition._id, studentEmail: anotherStudent.email, status: "pending", appliedAt: new Date("2026-01-04"), tuitionTitle: "Private", subject: "Math", monthlyFee: 5000, tutorEmail: tutor.email, studentName: anotherStudent.name, studentPhone: "123456789", preferredSchedule: "Evenings", studentNote: "" },
  ];
  const harness = await createHarness({
    users: [student, anotherStudent],
    tuitions: [...ownedTuitions, otherTuition],
    applications: owned,
  });
  t.after(() => harness.close());

  const result = await request(harness, "GET", "/applications/my?page=1&limit=2", {
    token: studentToken,
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.total, 3);
  assert.equal(result.body.totalPages, 2);
  assert.deepEqual(result.body.counts, { all: 3, pending: 1, accepted: 1, rejected: 1 });
  assert.equal(result.body.applications.length, 2);
  assert.equal(result.body.applications[0].tuitionTitle, "Newest");
  assert.equal(result.body.applications[0].tutorName, ownedTuitions[0].tutorName);
  for (const field of [
    "_id", "tuitionId", "tuitionTitle", "subject", "monthlyFee", "tutorEmail",
    "studentName", "studentEmail", "studentPhone", "preferredSchedule",
    "studentNote", "status", "appliedAt", "tutorName",
  ]) {
    assert.ok(Object.hasOwn(result.body.applications[0], field), `Missing ${field}`);
  }

  const filtered = await request(harness, "GET", "/applications/my?status=accepted", {
    token: studentToken,
  });
  assert.equal(filtered.body.total, 1);
  assert.equal(filtered.body.applications[0].status, "accepted");

  const check = await request(
    harness,
    "GET",
    `/applications/check/${ownedTuitions[0]._id}`,
    { token: studentToken },
  );
  assert.deepEqual(check.body, { success: true, applied: true, status: "pending" });
  const notApplied = await request(
    harness,
    "GET",
    `/applications/check/${otherTuition._id}`,
    { token: studentToken },
  );
  assert.deepEqual(notApplied.body, { success: true, applied: false, status: null });
});

test("students can only cancel their own pending applications", async (t) => {
  const ownPending = {
    _id: new ObjectId(),
    tuitionId: new ObjectId(),
    studentEmail: student.email,
    status: "pending",
  };
  const accepted = {
    _id: new ObjectId(),
    tuitionId: new ObjectId(),
    studentEmail: student.email,
    status: "accepted",
  };
  const rejected = {
    _id: new ObjectId(),
    tuitionId: new ObjectId(),
    studentEmail: student.email,
    status: "rejected",
  };
  const anotherPending = {
    _id: new ObjectId(),
    tuitionId: new ObjectId(),
    studentEmail: anotherStudent.email,
    status: "pending",
  };
  const harness = await createHarness({
    users: [student],
    applications: [ownPending, accepted, rejected, anotherPending],
  });
  t.after(() => harness.close());

  assert.equal((await request(harness, "DELETE", `/applications/${ownPending._id}`)).status, 401);
  const cancelled = await request(
    harness,
    "DELETE",
    `/applications/${ownPending._id}`,
    { token: studentToken },
  );
  assert.equal(cancelled.status, 200);
  assert.equal(harness.applications.documents.some((item) => item._id.equals(ownPending._id)), false);
  for (const application of [accepted, rejected]) {
    const result = await request(
      harness,
      "DELETE",
      `/applications/${application._id}`,
      { token: studentToken },
    );
    assert.equal(result.status, 409);
    assert.equal(result.body.message, "Only pending applications can be cancelled");
  }
  assert.equal((await request(
    harness,
    "DELETE",
    `/applications/${anotherPending._id}`,
    { token: studentToken },
  )).status, 404);
});

test("profile reads include the id and profile updates synchronize Better Auth for every role", async (t) => {
  const users = [student, tutor, admin];
  const authUsers = users.map((user) => ({
    _id: new ObjectId(),
    id: user.authUserId,
    email: user.email,
    role: user.role,
    name: user.name,
    image: user.image,
  }));
  const tutorTuition = makeTuition({ tutorEmail: tutor.email });
  const harness = await createHarness({
    users,
    authUsers,
    tuitions: [tutorTuition],
  });
  t.after(() => harness.close());

  for (const user of users) {
    const token = `test-${user.authUserId}`;
    const updated = await request(harness, "PATCH", "/users/me", {
      token,
      body: {
        name: `${user.name} Updated`,
        phone: "+1 222 333 4444",
        bio: "Updated biography.",
        image: "https://cdn.example.invalid/profile.png",
      },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.user.name, `${user.name} Updated`);
    assert.equal(updated.body.user.phone, "+1 222 333 4444");
    assert.equal(updated.body.user.image, "https://cdn.example.invalid/profile.png");
    assert.equal("authUserId" in updated.body.user, false);

    const authUser = harness.authUsers.documents.find((item) => item.id === user.authUserId);
    assert.equal(authUser.name, `${user.name} Updated`);
    assert.equal(authUser.image, "https://cdn.example.invalid/profile.png");
  }

  const profile = await request(harness, "GET", "/users/me", { token: "test-tutor-one" });
  assert.equal(profile.status, 200);
  assert.ok(profile.body.user._id);
  for (const field of ["name", "email", "image", "role", "phone", "bio", "plan", "createdAt"]) {
    assert.ok(Object.hasOwn(profile.body.user, field), `Missing ${field}`);
  }
  assert.equal(tutorTuition.tutorName, "Tutor One Updated");
});

test("profile updates reject protected fields and invalid values and accept clearing image", async (t) => {
  const authUser = {
    _id: new ObjectId(),
    id: student.authUserId,
    email: student.email,
    role: student.role,
    name: student.name,
    image: null,
  };
  const harness = await createHarness({ users: [student], authUsers: [authUser] });
  t.after(() => harness.close());

  for (const protectedField of ["role", "plan", "email"]) {
    const result = await request(harness, "PATCH", "/users/me", {
      token: studentToken,
      body: { name: "Valid Name", [protectedField]: "changed" },
    });
    assert.equal(result.status, 400);
  }
  for (const body of [
    { name: "A" },
    { name: "A".repeat(81) },
    { phone: "call me" },
    { bio: "x".repeat(501) },
    { image: "http://example.invalid/image.png" },
  ]) {
    const result = await request(harness, "PATCH", "/users/me", {
      token: studentToken,
      body,
    });
    assert.equal(result.status, 400);
  }

  const cleared = await request(harness, "PATCH", "/users/me", {
    token: studentToken,
    body: { image: "" },
  });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.body.user.image, null);
  assert.equal(authUser.image, null);

  const mismatchHarness = await createHarness({
    users: [student],
    authUsers: [{ ...authUser, email: "different@example.invalid" }],
  });
  t.after(() => mismatchHarness.close());
  const mismatch = await request(mismatchHarness, "PATCH", "/users/me", {
    token: studentToken,
    body: { name: "Updated Student" },
  });
  assert.equal(mismatch.status, 409);
});

test("profile updates repair a stale Better Auth role for the linked account", async (t) => {
  const harness = await createHarness({
    users: [student],
    authUsers: [{
      _id: new ObjectId(),
      id: student.authUserId,
      email: student.email,
      role: "tutor",
      name: student.name,
      image: null,
    }],
  });
  t.after(() => harness.close());

  const result = await request(harness, "PATCH", "/users/me", {
    token: studentToken,
    body: { bio: "Updated safely." },
  });

  assert.equal(result.status, 200);
  assert.equal(
    harness.authUsers.documents[0].role,
    "student",
  );
  assert.equal(result.body.user.bio, "Updated safely.");
});

test("profile updates reject a missing Better Auth account", async (t) => {
  const harness = await createHarness({ users: [student], authUsers: [] });
  t.after(() => harness.close());

  const result = await request(harness, "PATCH", "/users/me", {
    token: studentToken,
    body: { bio: "Should not update." },
  });

  assert.equal(result.status, 409);
  assert.equal(
    result.body.message,
    "The linked Better Auth account does not match the application profile.",
  );
});
