import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { requireRole } from "../src/middleware/auth.js";
import { createBookmarkRoutes } from "../src/routes/bookmarkRoutes.js";

function matches(document, filter) {
  for (const [field, expected] of Object.entries(filter)) {
    const actual = document[field];
    if (expected && typeof expected === "object" && "$in" in expected) {
      if (!expected.$in.some((v) => String(v) === String(actual))) return false;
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
  const included = Object.keys(projection).filter((f) => f !== "_id" && projection[f] === 1);
  if (included.length) {
    const result = {};
    if (projection._id !== 0 && document._id !== undefined) result._id = document._id;
    for (const f of included) if (document[f] !== undefined) result[f] = document[f];
    return result;
  }
  const result = { ...document };
  for (const [f, v] of Object.entries(projection)) if (v === 0) delete result[f];
  return result;
}

class FakeCollection {
  constructor(documents = []) {
    this.documents = documents;
  }
  async findOne(filter, options = {}) {
    const doc = this.documents.find((d) => matches(d, filter));
    return doc ? project(doc, options.projection) : null;
  }
  find(filter, options = {}) {
    const results = this.documents.filter((d) => matches(d, filter));
    const cursor = {
      sort: () => cursor,
      skip: () => cursor,
      limit: () => cursor,
      toArray: async () => results.map((d) => project(d, options.projection)),
    };
    return cursor;
  }
  async updateOne(filter, update) {
    const doc = this.documents.find((d) => matches(d, filter));
    if (!doc) return { matchedCount: 0, modifiedCount: 0 };
    let modified = 0;
    if (update.$addToSet) {
      for (const [field, value] of Object.entries(update.$addToSet)) {
        doc[field] = Array.isArray(doc[field]) ? doc[field] : [];
        if (!doc[field].some((v) => String(v) === String(value))) {
          doc[field].push(value);
          modified = 1;
        }
      }
    }
    if (update.$pull) {
      for (const [field, value] of Object.entries(update.$pull)) {
        const before = (doc[field] || []).length;
        doc[field] = (doc[field] || []).filter((v) => String(v) !== String(value));
        if (doc[field].length !== before) modified = 1;
      }
    }
    if (update.$set) Object.assign(doc, update.$set);
    return { matchedCount: 1, modifiedCount: modified };
  }
}

function makeUser({ role, authUserId, email, plan = "free", bookmarks = [] }) {
  return { _id: new ObjectId(), authUserId, email, name: email, role, plan, bookmarks: [...bookmarks] };
}
function makeTuition(overrides = {}) {
  const id = new ObjectId();
  return {
    _id: id,
    title: `Tuition ${id.toString().slice(0, 6)}`,
    subject: "Mathematics",
    classLevel: "Class 10",
    mode: "Online",
    location: "",
    monthlyFee: 5000,
    daysPerWeek: 3,
    bannerImage: "",
    description: "Description",
    tutorName: "Tutor One",
    tutorEmail: "tutor@example.invalid",
    approvalStatus: "approved",
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

async function createHarness({ users = [], tuitions = [] } = {}) {
  const collections = {
    users: new FakeCollection(users.map((u) => ({ ...u }))),
    tuitions: new FakeCollection(tuitions),
  };
  const byToken = new Map(collections.users.documents.map((u) => [`test-${u.authUserId}`, u]));
  const authenticate = (req, res, next) => {
    const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const user = byToken.get(token);
    if (!user) return res.status(401).json({ success: false, message: "Authentication is required." });
    req.auth = { userId: user.authUserId, email: user.email, role: user.role };
    return next();
  };
  const app = express();
  app.use(express.json());
  app.use("/api/bookmarks", createBookmarkRoutes({
    authenticate, requireRole,
    usersCollection: collections.users, tuitionsCollection: collections.tuitions,
  }));
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return {
    ...collections,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/bookmarks`,
    close: () => new Promise((res, rej) => server.close((e) => (e ? rej(e) : res()))),
  };
}

async function request(harness, method, path, { token } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(`${harness.baseUrl}${path}`, { method, headers });
  return { status: response.status, body: await response.json() };
}

const studentTok = "test-student-one";

test("bookmarks require auth (401) and student role (403 for tutor/admin)", async (t) => {
  const student = makeUser({ role: "student", authUserId: "student-one", email: "s@example.invalid" });
  const tutor = makeUser({ role: "tutor", authUserId: "tutor-one", email: "t@example.invalid" });
  const admin = makeUser({ role: "admin", authUserId: "admin-one", email: "a@example.invalid" });
  const tuition = makeTuition();
  const h = await createHarness({ users: [student, tutor, admin], tuitions: [tuition] });
  t.after(() => h.close());
  const id = tuition._id.toString();
  assert.equal((await request(h, "GET", "/")).status, 401);
  assert.equal((await request(h, "POST", `/${id}`)).status, 401);
  assert.equal((await request(h, "DELETE", `/${id}`)).status, 401);
  for (const token of ["test-tutor-one", "test-admin-one"]) {
    assert.equal((await request(h, "GET", "/", { token })).status, 403);
    assert.equal((await request(h, "POST", `/${id}`, { token })).status, 403);
    assert.equal((await request(h, "DELETE", `/${id}`, { token })).status, 403);
  }
});

test("add success stores ObjectId string; duplicate is idempotent success", async (t) => {
  const tuition = makeTuition();
  const student = makeUser({ role: "student", authUserId: "student-one", email: "s@example.invalid" });
  const h = await createHarness({ users: [student], tuitions: [tuition] });
  t.after(() => h.close());
  const id = tuition._id.toString();

  const added = await request(h, "POST", `/${id}`, { token: studentTok });
  assert.equal(added.status, 200);
  assert.equal(added.body.success, true);
  assert.equal(added.body.bookmarked, true);
  assert.deepEqual(added.body.bookmarks, [id]);
  assert.equal(typeof h.users.documents[0].bookmarks[0], "string");
  assert.equal(added.body.limit, 5);
  assert.equal(added.body.plan, "free");

  const dup = await request(h, "POST", `/${id}`, { token: studentTok });
  assert.equal(dup.status, 200);
  assert.deepEqual(dup.body.bookmarks, [id]);
  assert.equal(h.users.documents[0].bookmarks.length, 1);

  assert.equal((await request(h, "POST", "/not-an-id", { token: studentTok })).status, 400);
});

test("free student hits 409 limit at 5; pro unlimited beyond 5", async (t) => {
  const tuitions = Array.from({ length: 7 }, () => makeTuition());
  const free = makeUser({ role: "student", authUserId: "student-one", email: "s@example.invalid" });
  const pro = makeUser({ role: "student", authUserId: "student-pro", email: "p@example.invalid", plan: "pro" });
  const h = await createHarness({ users: [free, pro], tuitions });
  t.after(() => h.close());

  for (let i = 0; i < 5; i++) {
    assert.equal((await request(h, "POST", `/${tuitions[i]._id}`, { token: studentTok })).status, 200);
  }
  const sixth = await request(h, "POST", `/${tuitions[5]._id}`, { token: studentTok });
  assert.equal(sixth.status, 409);
  assert.match(sixth.body.message, /Upgrade to Pro/);
  assert.equal(sixth.body.limit, 5);
  assert.equal(sixth.body.used, 5);
  assert.equal(h.users.documents[0].bookmarks.length, 5);

  // Re-adding an existing bookmark at the limit stays idempotent success.
  assert.equal((await request(h, "POST", `/${tuitions[0]._id}`, { token: studentTok })).status, 200);

  for (let i = 0; i < 7; i++) {
    const r = await request(h, "POST", `/${tuitions[i]._id}`, { token: "test-student-pro" });
    assert.equal(r.status, 200);
    assert.equal(r.body.limit, null);
    assert.equal(r.body.plan, "pro");
  }
  assert.equal(h.users.documents.find((u) => u.authUserId === "student-pro").bookmarks.length, 7);
});

test("add returns 404 for missing, pending, rejected, or inactive tuitions", async (t) => {
  const pending = makeTuition({ approvalStatus: "pending" });
  const rejected = makeTuition({ approvalStatus: "rejected" });
  const inactive = makeTuition({ isActive: false });
  const student = makeUser({ role: "student", authUserId: "student-one", email: "s@example.invalid" });
  const h = await createHarness({ users: [student], tuitions: [pending, rejected, inactive] });
  t.after(() => h.close());
  for (const tuition of [pending, rejected, inactive]) {
    assert.equal((await request(h, "POST", `/${tuition._id}`, { token: studentTok })).status, 404);
  }
  assert.equal((await request(h, "POST", `/${new ObjectId()}`, { token: studentTok })).status, 404);
  assert.equal(h.users.documents[0].bookmarks.length, 0);
});

test("delete removes bookmark and is idempotent; bad id is 400", async (t) => {
  const tuition = makeTuition();
  const student = makeUser({ role: "student", authUserId: "student-one", email: "s@example.invalid", bookmarks: [tuition._id.toString()] });
  const h = await createHarness({ users: [student], tuitions: [tuition] });
  t.after(() => h.close());
  const id = tuition._id.toString();

  const removed = await request(h, "DELETE", `/${id}`, { token: studentTok });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.bookmarks, []);
  assert.equal(h.users.documents[0].bookmarks.length, 0);

  const again = await request(h, "DELETE", `/${id}`, { token: studentTok });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.bookmarks, []);

  const absent = await request(h, "DELETE", `/${new ObjectId()}`, { token: studentTok });
  assert.equal(absent.status, 200);

  assert.equal((await request(h, "DELETE", "/bogus", { token: studentTok })).status, 400);
});

test("GET skips removed/unapproved, preserves order, reports limit fields", async (t) => {
  const a = makeTuition({ title: "A" });
  const b = makeTuition({ title: "B", approvalStatus: "pending" });
  const c = makeTuition({ title: "C" });
  const missing = new ObjectId();
  const student = makeUser({
    role: "student", authUserId: "student-one", email: "s@example.invalid",
    bookmarks: [c._id.toString(), missing.toString(), b._id.toString(), a._id.toString()],
  });
  const pro = makeUser({
    role: "student", authUserId: "student-pro", email: "p@example.invalid", plan: "pro",
    bookmarks: [a._id.toString()],
  });
  const h = await createHarness({ users: [student, pro], tuitions: [a, b, c] });
  t.after(() => h.close());

  const result = await request(h, "GET", "/", { token: studentTok });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.bookmarks.map((x) => x.title), ["C", "A"]);
  assert.equal(result.body.bookmarks[0].id, c._id.toString());
  assert.equal(result.body.bookmarks[0]._id, c._id.toString());
  assert.equal("tutorEmail" in result.body.bookmarks[0], false);
  assert.equal(result.body.total, 2);
  assert.equal(result.body.used, 4);
  assert.equal(result.body.limit, 5);
  assert.equal(result.body.plan, "free");

  const proResult = await request(h, "GET", "/", { token: "test-student-pro" });
  assert.equal(proResult.body.limit, null);
  assert.equal(proResult.body.plan, "pro");
  assert.equal(proResult.body.total, 1);
});

test("GET with no bookmarks returns empty list with limit fields", async (t) => {
  const student = makeUser({ role: "student", authUserId: "student-one", email: "s@example.invalid" });
  const h = await createHarness({ users: [student] });
  t.after(() => h.close());
  const result = await request(h, "GET", "/", { token: studentTok });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.bookmarks, []);
  assert.equal(result.body.total, 0);
  assert.equal(result.body.used, 0);
  assert.equal(result.body.limit, 5);
});
