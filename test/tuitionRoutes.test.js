import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { getCollections, initializeIndexes } from "../src/config/collections.js";
import { requireRole } from "../src/middleware/auth.js";
import { createTuitionRoutes } from "../src/routes/tuitionRoutes.js";

function duplicateSlotError() {
  const error = new Error("Duplicate free tuition slot.");
  error.code = 11000;
  error.keyPattern = { tutorEmail: 1, freePlanSlot: 1 };
  return error;
}

function createBarrier(parties) {
  let arrivals = 0;
  let release;
  const released = new Promise((resolve) => {
    release = resolve;
  });

  return async () => {
    arrivals += 1;
    if (arrivals === parties) {
      release();
    }
    await released;
  };
}

function matches(document, filter) {
  for (const [field, expected] of Object.entries(filter)) {
    if (field === "$or") {
      if (!expected.some((clause) => matches(document, clause))) {
        return false;
      }
      continue;
    }

    const actual = document[field];
    if (
      expected &&
      typeof expected === "object" &&
      "$exists" in expected
    ) {
      if ((actual !== undefined) !== expected.$exists) {
        return false;
      }
      continue;
    }
    if (expected && typeof expected === "object" && "$regex" in expected) {
      if (!new RegExp(expected.$regex, expected.$options).test(String(actual ?? ""))) {
        return false;
      }
      continue;
    }

    if (actual instanceof ObjectId || expected instanceof ObjectId) {
      if (String(actual) !== String(expected)) {
        return false;
      }
      continue;
    }

    if (actual !== expected) {
      return false;
    }
  }
  return true;
}

function project(document, projection) {
  if (!projection) {
    return { ...document };
  }

  const includedFields = Object.entries(projection)
    .filter(([field, include]) => field !== "_id" && include === 1)
    .map(([field]) => field);
  if (includedFields.length === 0) {
    const result = { ...document };
    for (const [field, include] of Object.entries(projection)) {
      if (include === 0) {
        delete result[field];
      }
    }
    return result;
  }

  const result = {};
  if (projection._id !== 0 && document._id !== undefined) {
    result._id = document._id;
  }
  for (const field of includedFields) {
    if (document[field] !== undefined) {
      result[field] = document[field];
    }
  }
  return result;
}

function validateProjection(projection) {
  if (!projection) {
    return;
  }

  const includesFields = Object.entries(projection).some(
    ([field, include]) => field !== "_id" && include === 1,
  );
  const excludesFields = Object.entries(projection).some(
    ([field, include]) => field !== "_id" && include === 0,
  );
  if (includesFields && excludesFields) {
    throw new Error("MongoDB inclusion and exclusion projection cannot be mixed.");
  }
}

class FakeCollection {
  constructor(documents = []) {
    this.documents = documents;
    this.failNextInsert = false;
    this.duplicateSlotConflicts = 0;
    this.slotReadBarrier = undefined;
  }

  async findOne(filter, options = {}) {
    validateProjection(options.projection);
    const document = this.documents.find((item) => matches(item, filter));
    if (filter.freePlanSlot !== undefined && this.slotReadBarrier) {
      await this.slotReadBarrier();
    }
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
      sort: (sortFields) => {
        results = [...results].sort((left, right) => {
          for (const [field, direction] of Object.entries(sortFields)) {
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
      toArray: async () =>
        results.slice(skip, skip + limit).map((item) => project(item, options.projection)),
    };
    return cursor;
  }

  async insertOne(document) {
    if (this.failNextInsert) {
      this.failNextInsert = false;
      throw new Error("Simulated tuition insertion failure.");
    }

    if (
      document.freePlanSlot !== undefined &&
      this.documents.some(
        (item) =>
          item.tutorEmail === document.tutorEmail &&
          item.freePlanSlot === document.freePlanSlot,
      )
    ) {
      this.duplicateSlotConflicts += 1;
      throw duplicateSlotError();
    }

    const inserted = { ...document, _id: new ObjectId() };
    this.documents.push(inserted);
    return { insertedId: inserted._id };
  }

  async updateOne(filter, update) {
    const document = this.documents.find((item) => matches(item, filter));
    if (!document) {
      return { matchedCount: 0 };
    }
    if (
      update.$set.freePlanSlot !== undefined &&
      this.documents.some(
        (item) =>
          item !== document &&
          item.tutorEmail === document.tutorEmail &&
          item.freePlanSlot === update.$set.freePlanSlot,
      )
    ) {
      this.duplicateSlotConflicts += 1;
      throw duplicateSlotError();
    }
    Object.assign(document, update.$set);
    return { matchedCount: 1 };
  }

  async deleteOne(filter) {
    const index = this.documents.findIndex((item) => matches(item, filter));
    if (index === -1) {
      return { deletedCount: 0 };
    }
    this.documents.splice(index, 1);
    return { deletedCount: 1 };
  }

  async deleteMany(filter) {
    const before = this.documents.length;
    this.documents = this.documents.filter((item) => !matches(item, filter));
    return { deletedCount: before - this.documents.length };
  }
}

function makeUser({
  userId = "auth-tutor-a",
  email = "tutor-a@example.invalid",
  name = "Tutor A",
  role = "tutor",
  plan = "free",
} = {}) {
  return { authUserId: userId, email, name, role, plan };
}

function makeTuition(overrides = {}) {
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
    tutorName: "Tutor A",
    tutorEmail: "tutor-a@example.invalid",
    approvalStatus: "approved",
    isActive: true,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

async function createHarness({
  users = [makeUser()],
  tuitions = [],
  applications = [],
} = {}) {
  const usersCollection = new FakeCollection(users);
  const tuitionsCollection = new FakeCollection(tuitions);
  const applicationsCollection = new FakeCollection(applications);
  const tokens = new Map(
    users.map((user) => [`test-${user.authUserId}`, user]),
  );
  const authenticate = (req, res, next) => {
    const authorization = req.get("authorization");
    const token = authorization?.replace(/^Bearer\s+/i, "");
    const user = tokens.get(token);
    if (!user) {
      return res.status(401).json({ success: false, message: "Authentication is required." });
    }
    req.auth = {
      userId: user.authUserId,
      role: user.role,
      email: user.email,
    };
    return next();
  };

  const app = express();
  app.use(express.json());
  app.use(
    "/api/tuitions",
    createTuitionRoutes({
      authenticate,
      requireRole,
      tuitionsCollection,
      applicationsCollection,
      usersCollection,
    }),
  );

  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  return {
    usersCollection,
    tuitionsCollection,
    applicationsCollection,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/tuitions`,
    close: () => new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  };
}

async function request(harness, method, path, body, token) {
  const headers = {};
  if (body !== undefined) {
    headers["content-type"] = "application/json";
  }
  if (token) {
    headers.authorization = `Bearer ${token}`;
  }

  const response = await fetch(`${harness.baseUrl}${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

const validInput = {
  title: "Algebra tutoring",
  subject: "Mathematics",
  classLevel: "Class 8",
  mode: "Online",
  monthlyFee: 5000,
  daysPerWeek: 3,
  description: "Weekly mathematics lessons.",
};

test("the quota index uses only the existing four application collections", async () => {
  const createdIndexes = [];
  const database = {
    collection: (name) => ({
      createIndex: async (keys, options) => {
        createdIndexes.push({ collection: name, keys, options });
        return options?.name ?? "fake_index";
      },
    }),
  };
  const collections = getCollections(database);

  assert.deepEqual(Object.keys(collections), ["users", "tuitions", "applications", "payments"]);
  await initializeIndexes(collections);

  assert.ok(
    createdIndexes.some(
      (index) =>
        index.collection === "users" &&
        index.options?.name === "single_admin_role_unique" &&
        index.options.unique === true &&
        index.options.partialFilterExpression.role === "admin",
    ),
  );
  assert.ok(
    createdIndexes.some(
      (index) =>
        index.collection === "tuitions" &&
        index.options?.name === "tutor_free_tuition_slot_unique" &&
        index.options.unique === true &&
        index.options.partialFilterExpression.freePlanSlot.$exists === true,
    ),
  );
  assert.equal(
    createdIndexes.map((index) => index.collection).filter((name) => name === "tuitions").length,
    4,
  );
});

test("unauthenticated users and students cannot create, update, or delete tuition", async (t) => {
  const student = makeUser({
    userId: "auth-student",
    email: "student@example.invalid",
    name: "Student",
    role: "student",
  });
  const existing = makeTuition();
  const harness = await createHarness({ users: [makeUser(), student], tuitions: [existing] });
  t.after(() => harness.close());

  assert.equal((await request(harness, "POST", "/", validInput)).status, 401);
  assert.equal((await request(harness, "POST", "/", validInput, "test-auth-student")).status, 403);
  assert.equal(
    (await request(
      harness,
      "PATCH",
      `/${existing._id}`,
      { title: "Changed" },
      "test-auth-student",
    ))
      .status,
    403,
  );
  assert.equal(
    (await request(harness, "DELETE", `/${existing._id}`, undefined, "test-auth-student")).status,
    403,
  );
});

test("tutors create pending, active tuition using their own profile identity", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const result = await request(harness, "POST", "/", {
    ...validInput,
    tutorName: "Attacker",
    tutorEmail: "attacker@example.invalid",
    approvalStatus: "approved",
  }, "test-auth-tutor-a");
  assert.equal(result.status, 400);
  assert.equal(harness.tuitionsCollection.documents.length, 0);

  const created = await request(harness, "POST", "/", validInput, "test-auth-tutor-a");
  assert.equal(created.status, 201);
  assert.equal(harness.tuitionsCollection.documents.length, 1);
  assert.equal(harness.tuitionsCollection.documents[0].tutorName, "Tutor A");
  assert.equal(harness.tuitionsCollection.documents[0].tutorEmail, "tutor-a@example.invalid");
  assert.equal(harness.tuitionsCollection.documents[0].approvalStatus, "pending");
  assert.equal(harness.tuitionsCollection.documents[0].isActive, true);
  assert.ok(harness.tuitionsCollection.documents[0].createdAt instanceof Date);
});

test("free tutors are limited to two lifetime posts, including inactive and rejected posts", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  assert.equal((await request(harness, "POST", "/", validInput, "test-auth-tutor-a")).status, 201);
  assert.equal((await request(harness, "POST", "/", validInput, "test-auth-tutor-a")).status, 201);
  const third = await request(harness, "POST", "/", validInput, "test-auth-tutor-a");
  assert.equal(third.status, 403);
  assert.equal(third.body.code, "FREE_TUITION_LIMIT_REACHED");

  const inactivePosts = createHarness({
    tuitions: [
      makeTuition({ approvalStatus: "rejected", isActive: false }),
      makeTuition({ approvalStatus: "pending", isActive: false }),
    ],
  });
  const inactiveHarness = await inactivePosts;
  t.after(() => inactiveHarness.close());
  assert.equal(
    (await request(inactiveHarness, "POST", "/", validInput, "test-auth-tutor-a")).status,
    403,
  );
});

test("two simultaneous free tutor requests succeed when no posts exist", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());
  harness.tuitionsCollection.slotReadBarrier = createBarrier(2);

  const results = await Promise.all([
    request(harness, "POST", "/", validInput, "test-auth-tutor-a"),
    request(harness, "POST", "/", validInput, "test-auth-tutor-a"),
  ]);

  assert.deepEqual(results.map((result) => result.status), [201, 201]);
  assert.equal(harness.tuitionsCollection.documents.length, 2);
  assert.equal(harness.tuitionsCollection.duplicateSlotConflicts, 1);
});

test("only one simultaneous free tutor request succeeds with one existing post", async (t) => {
  const harness = await createHarness({
    tuitions: [makeTuition({ approvalStatus: "rejected", isActive: false })],
  });
  t.after(() => harness.close());
  harness.tuitionsCollection.slotReadBarrier = createBarrier(2);

  const results = await Promise.all([
    request(harness, "POST", "/", validInput, "test-auth-tutor-a"),
    request(harness, "POST", "/", validInput, "test-auth-tutor-a"),
  ]);

  assert.deepEqual(
    results.map((result) => result.status).sort((left, right) => left - right),
    [201, 403],
  );
  assert.equal(harness.tuitionsCollection.documents.length, 2);
  assert.deepEqual(
    harness.tuitionsCollection.documents.map((item) => item.freePlanSlot).sort(),
    [1, 2],
  );
});

test("a failed tuition insert does not consume a free tutor slot", async (t) => {
  const existing = makeTuition({ approvalStatus: "rejected", isActive: false });
  const harness = await createHarness({ tuitions: [existing] });
  t.after(() => harness.close());
  harness.tuitionsCollection.failNextInsert = true;

  const originalConsoleError = console.error;
  console.error = () => {};
  let failed;
  try {
    failed = await request(harness, "POST", "/", validInput, "test-auth-tutor-a");
  } finally {
    console.error = originalConsoleError;
  }

  assert.equal(failed.status, 500);
  assert.equal(harness.tuitionsCollection.documents.length, 1);
  assert.equal(existing.freePlanSlot, 1);
  const retry = await request(harness, "POST", "/", validInput, "test-auth-tutor-a");
  assert.equal(retry.status, 201);
  assert.equal(harness.tuitionsCollection.documents.length, 2);
  assert.equal(harness.tuitionsCollection.documents[1].freePlanSlot, 2);
});

test("pro tutors can create more than two posts", async (t) => {
  const pro = makeUser({ plan: "pro" });
  const harness = await createHarness({ users: [pro] });
  t.after(() => harness.close());

  for (let index = 0; index < 3; index += 1) {
    assert.equal((await request(harness, "POST", "/", validInput, "test-auth-tutor-a")).status, 201);
  }
  assert.equal(harness.tuitionsCollection.documents.length, 3);
});

test("public listings return only approved active posts and apply safe search filters", async (t) => {
  const harness = await createHarness({
    tuitions: [
      makeTuition(),
      makeTuition({ title: "Geometry lessons", subject: "Science", mode: "Offline", location: "Dhaka" }),
      makeTuition({ approvalStatus: "pending" }),
      makeTuition({ approvalStatus: "rejected" }),
      makeTuition({ isActive: false }),
    ],
  });
  t.after(() => harness.close());

  const all = await request(harness, "GET", "/");
  assert.equal(all.status, 200);
  assert.equal(all.body.data.length, 2);
  assert.ok(all.body.data.every((item) => item.approvalStatus === "approved" && item.isActive));
  assert.ok(all.body.data.every((item) => !("tutorEmail" in item) && !("_id" in item)));

  const filtered = await request(
    harness,
    "GET",
    "/?search=Algebra&title=Algebra&subject=Mathematics&classLevel=Class%208&mode=Online&page=1&limit=1",
  );
  assert.equal(filtered.status, 200);
  assert.equal(filtered.body.data.length, 1);
  assert.equal(filtered.body.pagination.totalItems, 1);
  assert.equal(filtered.body.pagination.totalPages, 1);

  assert.equal((await request(harness, "GET", "/?subject%5B%24ne%5D=Mathematics")).status, 400);
  assert.equal((await request(harness, "GET", "/?mode=Hybrid")).status, 400);
});

test("admins can manage tuition approval while tutors and students are forbidden", async (t) => {
  const admin = makeUser({
    userId: "auth-admin",
    email: "admin@example.invalid",
    name: "Admin",
    role: "admin",
  });

  const student = makeUser({
    userId: "auth-student",
    email: "student@example.invalid",
    name: "Student",
    role: "student",
  });

  const pendingOne = makeTuition({
    approvalStatus: "pending",
    freePlanSlot: 1,
  });

  const pendingTwo = makeTuition({
    approvalStatus: "pending",
    freePlanSlot: 2,
  });

  const approved = makeTuition();
  const rejected = makeTuition({ approvalStatus: "rejected" });

  const harness = await createHarness({
    users: [makeUser(), student, admin],
    tuitions: [pendingOne, pendingTwo, approved, rejected],
  });

  t.after(() => harness.close());

  // Only admins can access admin endpoints.
  assert.equal((await request(harness, "GET", "/admin/pending")).status, 401);
  assert.equal(
    (await request(
      harness,
      "PATCH",
      `/admin/${pendingOne._id}/approve`,
    )).status,
    401,
  );

  assert.equal(
    (await request(harness, "GET", "/admin/pending", undefined, "test-auth-tutor-a")).status,
    403,
  );

  assert.equal(
    (await request(harness, "GET", "/admin/all", undefined, "test-auth-student")).status,
    403,
  );
  assert.equal(
    (await request(
      harness,
      "PATCH",
      `/admin/${pendingOne._id}/approve`,
      undefined,
      "test-auth-tutor-a",
    )).status,
    403,
  );
  assert.equal(
    (await request(
      harness,
      "PATCH",
      `/admin/${pendingOne._id}/reject`,
      undefined,
      "test-auth-student",
    )).status,
    403,
  );

  // Admin can view pending tuition posts.
  const pendingList = await request(
    harness,
    "GET",
    "/admin/pending",
    undefined,
    "test-auth-admin",
  );

  assert.equal(pendingList.status, 200);
  assert.equal(pendingList.body.data.length, 2);
  assert.ok(pendingList.body.data.every((item) => item.approvalStatus === "pending"));
  assert.ok(pendingList.body.data.every((item) => "tutorEmail" in item));
  assert.ok(pendingList.body.data.every((item) => "title" in item));
  assert.ok(pendingList.body.data.every((item) => "subject" in item));
  assert.ok(pendingList.body.data.every((item) => "classLevel" in item));
  assert.ok(pendingList.body.data.every((item) => "tutorName" in item));
  assert.ok(pendingList.body.data.every((item) => "mode" in item));
  assert.ok(pendingList.body.data.every((item) => "location" in item));
  assert.ok(pendingList.body.data.every((item) => "monthlyFee" in item));
  assert.ok(pendingList.body.data.every((item) => "daysPerWeek" in item));
  assert.ok(pendingList.body.data.every((item) => "description" in item));
  assert.ok(pendingList.body.data.every((item) => "createdAt" in item));
  assert.ok(pendingList.body.data.every((item) => !("freePlanSlot" in item)));

  // Admin can view all tuition posts.
  const allList = await request(
    harness,
    "GET",
    "/admin/all",
    undefined,
    "test-auth-admin",
  );

  assert.equal(allList.status, 200);
  assert.equal(allList.body.data.length, 4);

  // Admin can approve pending tuition.
  const approval = await request(
    harness,
    "PATCH",
    `/admin/${pendingOne._id}/approve`,
    undefined,
    "test-auth-admin",
  );

  assert.equal(approval.status, 200);
  assert.equal(approval.body.data.approvalStatus, "approved");

  // Admin can reject pending tuition.
  const rejection = await request(
    harness,
    "PATCH",
    `/admin/${pendingTwo._id}/reject`,
    undefined,
    "test-auth-admin",
  );

  assert.equal(rejection.status, 200);
  assert.equal(rejection.body.data.approvalStatus, "rejected");

  const reconsideredApproval = await request(
    harness,
    "PATCH",
    `/admin/${pendingTwo._id}/approve`,
    { expectedStatus: "rejected" },
    "test-auth-admin",
  );
  assert.equal(reconsideredApproval.status, 200);
  assert.equal(reconsideredApproval.body.data.approvalStatus, "approved");

  const reconsideredRejection = await request(
    harness,
    "PATCH",
    `/admin/${pendingOne._id}/reject`,
    { expectedStatus: "approved" },
    "test-auth-admin",
  );
  assert.equal(reconsideredRejection.status, 200);
  assert.equal(reconsideredRejection.body.data.approvalStatus, "rejected");

  const staleDecision = await request(
    harness,
    "PATCH",
    `/admin/${pendingOne._id}/approve`,
    { expectedStatus: "pending" },
    "test-auth-admin",
  );
  assert.equal(staleDecision.status, 409);
});

test("admins cannot moderate their own posts and competing decisions are atomic", async (t) => {
  const admin = makeUser({
    userId: "auth-admin",
    email: "admin@example.invalid",
    name: "Admin",
    role: "admin",
  });
  const ownPost = makeTuition({
    tutorEmail: admin.email,
    approvalStatus: "pending",
  });
  const contestedPost = makeTuition({ approvalStatus: "pending" });
  const harness = await createHarness({
    users: [makeUser(), admin],
    tuitions: [ownPost, contestedPost],
  });
  t.after(() => harness.close());

  const ownModeration = await request(
    harness,
    "PATCH",
    `/admin/${ownPost._id}/approve`,
    undefined,
    "test-auth-admin",
  );
  assert.equal(ownModeration.status, 403);
  assert.equal(ownPost.approvalStatus, "pending");

  const decisions = await Promise.all([
    request(
      harness,
      "PATCH",
      `/admin/${contestedPost._id}/approve`,
      { expectedStatus: "pending" },
      "test-auth-admin",
    ),
    request(
      harness,
      "PATCH",
      `/admin/${contestedPost._id}/reject`,
      { expectedStatus: "pending" },
      "test-auth-admin",
    ),
  ]);
  assert.deepEqual(
    decisions.map((decision) => decision.status).sort(),
    [200, 409],
  );
  assert.ok(["approved", "rejected"].includes(contestedPost.approvalStatus));
});

test("public details hide invalid, missing, pending, rejected, and inactive tuition", async (t) => {
  const approved = makeTuition();
  const pending = makeTuition({ approvalStatus: "pending" });
  const rejected = makeTuition({ approvalStatus: "rejected" });
  const inactive = makeTuition({ isActive: false });
  const harness = await createHarness({ tuitions: [approved, pending, rejected, inactive] });
  t.after(() => harness.close());

  const detail = await request(harness, "GET", `/${approved._id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.id, approved._id.toString());
  assert.equal("tutorEmail" in detail.body.data, false);
  for (const id of ["invalid", new ObjectId().toString(), pending._id, rejected._id, inactive._id]) {
    assert.equal((await request(harness, "GET", `/${id}`)).status, 404);
  }
});

test("tutors update only their own posts and approved edits return to pending", async (t) => {
  const approved = makeTuition();
  const otherTutor = makeTuition({
    tutorEmail: "tutor-b@example.invalid",
    tutorName: "Tutor B",
  });
  const otherUser = makeUser({
    userId: "auth-tutor-b",
    email: "tutor-b@example.invalid",
    name: "Tutor B",
  });
  const harness = await createHarness({
    users: [makeUser(), otherUser],
    tuitions: [approved, otherTutor],
  });
  t.after(() => harness.close());

  const updated = await request(
    harness,
    "PATCH",
    `/${approved._id}`,
    { title: "Updated algebra lessons" },
    "test-auth-tutor-a",
  );
  assert.equal(updated.status, 200);
  assert.equal(updated.body.data.title, "Updated algebra lessons");
  assert.equal(updated.body.data.approvalStatus, "pending");
  assert.equal(harness.tuitionsCollection.documents[0].approvalStatus, "pending");

  assert.equal(
    (await request(
      harness,
      "PATCH",
      `/${otherTutor._id}`,
      { title: "Not yours" },
      "test-auth-tutor-a",
    ))
      .status,
    404,
  );
});

test("updates reject protected fields and invalid values", async (t) => {
  const existing = makeTuition();
  const harness = await createHarness({ tuitions: [existing] });
  t.after(() => harness.close());

  const protectedUpdate = await request(
    harness,
    "PATCH",
    `/${existing._id}`,
    {
      approvalStatus: "approved",
      tutorEmail: "attacker@example.invalid",
      isActive: false,
      _id: new ObjectId().toString(),
    },
    "test-auth-tutor-a",
  );
  assert.equal(protectedUpdate.status, 400);
  assert.equal(existing.approvalStatus, "approved");
  assert.equal(existing.isActive, true);
  assert.equal(existing.tutorEmail, "tutor-a@example.invalid");

  assert.equal(
    (await request(
      harness,
      "PATCH",
      `/${existing._id}`,
      { monthlyFee: { $gt: 1 } },
      "test-auth-tutor-a",
    ))
      .status,
    400,
  );
  assert.equal(
    (await request(harness, "POST", "/", { ...validInput, daysPerWeek: 8 }, "test-auth-tutor-a")).status,
    400,
  );
  assert.equal(
    (await request(harness, "POST", "/", { ...validInput, monthlyFee: "5000" }, "test-auth-tutor-a"))
      .status,
    400,
  );
});

test("tutors delete only their own posts", async (t) => {
  const own = makeTuition();
  const other = makeTuition({
    tutorEmail: "tutor-b@example.invalid",
    tutorName: "Tutor B",
  });
  const harness = await createHarness({ tuitions: [own, other] });
  t.after(() => harness.close());

  assert.equal((await request(harness, "DELETE", `/${other._id}`, undefined, "test-auth-tutor-a")).status, 404);
  assert.equal(harness.tuitionsCollection.documents.length, 2);
  assert.equal((await request(harness, "DELETE", `/${own._id}`, undefined, "test-auth-tutor-a")).status, 200);
  assert.equal(harness.tuitionsCollection.documents.length, 1);
  assert.equal(harness.tuitionsCollection.documents[0]._id.toString(), other._id.toString());
});

test("deleting a free tutor post releases its slot", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());

  const first = await request(harness, "POST", "/", validInput, "test-auth-tutor-a");
  const second = await request(harness, "POST", "/", validInput, "test-auth-tutor-a");
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);
  assert.equal(harness.tuitionsCollection.documents.length, 2);

  assert.equal(
    (await request(harness, "DELETE", `/${first.body.data.id}`, undefined, "test-auth-tutor-a")).status,
    200,
  );
  assert.equal(harness.tuitionsCollection.documents.length, 1);
  assert.equal((await request(harness, "POST", "/", validInput, "test-auth-tutor-a")).status, 201);
  assert.equal(harness.tuitionsCollection.documents.length, 2);
});

test("GET /my returns only the tutor's posts with filters, search, and pagination", async (t) => {
  const mine = [
    makeTuition({ title: "Algebra basics" }),
    makeTuition({ title: "Geometry basics", approvalStatus: "pending", isActive: false }),
    makeTuition({ title: "Physics basics", approvalStatus: "rejected" }),
  ];
  const other = makeTuition({ tutorEmail: "tutor-b@example.invalid", title: "Algebra other" });
  const harness = await createHarness({ tuitions: [...mine, other] });
  t.after(() => harness.close());

  assert.equal((await request(harness, "GET", "/my")).status, 401);

  const all = await request(harness, "GET", "/my?page=1&limit=2", undefined, "test-auth-tutor-a");
  assert.equal(all.status, 200);
  assert.equal(all.body.data.length, 2);
  assert.equal(all.body.pagination.totalItems, 3);
  assert.equal(all.body.pagination.totalPages, 2);
  assert.ok(all.body.data.every((item) => item.id && item._id === item.id));
  assert.ok(all.body.data.every((item) => !("tutorEmail" in item)));

  const pending = await request(harness, "GET", "/my?approvalStatus=pending", undefined, "test-auth-tutor-a");
  assert.equal(pending.body.data.length, 1);
  assert.equal(pending.body.data[0].isActive, false);

  const inactive = await request(harness, "GET", "/my?isActive=false", undefined, "test-auth-tutor-a");
  assert.equal(inactive.body.data.length, 1);

  const searched = await request(harness, "GET", "/my?search=Geometry", undefined, "test-auth-tutor-a");
  assert.equal(searched.body.data.length, 1);
  assert.equal(searched.body.data[0].title, "Geometry basics");

  assert.equal((await request(harness, "GET", "/my?approvalStatus=bogus", undefined, "test-auth-tutor-a")).status, 400);
  assert.equal((await request(harness, "GET", "/my?isActive=yes", undefined, "test-auth-tutor-a")).status, 400);
  assert.equal((await request(harness, "GET", "/my?foo=1", undefined, "test-auth-tutor-a")).status, 400);
});

test("bannerImage must be an https URL when present and is optional otherwise", async (t) => {
  const harness = await createHarness({ users: [makeUser({ plan: "pro" })] });
  t.after(() => harness.close());

  assert.equal(
    (await request(harness, "POST", "/", { ...validInput, bannerImage: "http://example.com/a.png" }, "test-auth-tutor-a")).status,
    400,
  );
  assert.equal(
    (await request(harness, "POST", "/", { ...validInput, bannerImage: "not-a-url" }, "test-auth-tutor-a")).status,
    400,
  );
  const ok = await request(harness, "POST", "/", { ...validInput, bannerImage: "https://example.com/a.png" }, "test-auth-tutor-a");
  assert.equal(ok.status, 201);
  assert.equal(ok.body.data.bannerImage, "https://example.com/a.png");
});

test("Offline tuition requires a location on create", async (t) => {
  const harness = await createHarness();
  t.after(() => harness.close());
  assert.equal(
    (await request(harness, "POST", "/", { ...validInput, mode: "Offline" }, "test-auth-tutor-a")).status,
    400,
  );
  assert.equal(
    (await request(harness, "POST", "/", { ...validInput, mode: "Offline", location: "Dhaka" }, "test-auth-tutor-a")).status,
    201,
  );
});

test("tutors toggle isActive via PATCH /:id/status on their own posts only", async (t) => {
  const own = makeTuition();
  const other = makeTuition({ tutorEmail: "tutor-b@example.invalid" });
  const harness = await createHarness({ tuitions: [own, other] });
  t.after(() => harness.close());

  const closed = await request(harness, "PATCH", `/${own._id}/status`, { isActive: false }, "test-auth-tutor-a");
  assert.equal(closed.status, 200);
  assert.equal(closed.body.data.isActive, false);
  assert.equal(own.isActive, false);
  // Approval status is untouched by toggling.
  assert.equal(own.approvalStatus, "approved");

  const reopened = await request(harness, "PATCH", `/${own._id}/status`, { isActive: true }, "test-auth-tutor-a");
  assert.equal(reopened.body.data.isActive, true);

  assert.equal(
    (await request(harness, "PATCH", `/${other._id}/status`, { isActive: false }, "test-auth-tutor-a")).status,
    404,
  );
  assert.equal(
    (await request(harness, "PATCH", `/${own._id}/status`, { isActive: "false" }, "test-auth-tutor-a")).status,
    400,
  );
  assert.equal(
    (await request(harness, "PATCH", `/${own._id}/status`, { isActive: false, extra: 1 }, "test-auth-tutor-a")).status,
    400,
  );
  assert.equal(
    (await request(harness, "PATCH", `/${own._id}/status`, { isActive: false })).status,
    401,
  );
});

test("PUT updates an own post like PATCH and resets approved to pending", async (t) => {
  const existing = makeTuition();
  const harness = await createHarness({ tuitions: [existing] });
  t.after(() => harness.close());
  const result = await request(harness, "PUT", `/${existing._id}`, { monthlyFee: 6000 }, "test-auth-tutor-a");
  assert.equal(result.status, 200);
  assert.equal(result.body.data.monthlyFee, 6000);
  assert.equal(result.body.data.approvalStatus, "pending");
});

test("delete is blocked with 409 when an accepted application exists", async (t) => {
  const own = makeTuition();
  const harness = await createHarness({
    tuitions: [own],
    applications: [
      { _id: new ObjectId(), tuitionId: own._id, status: "pending", tutorEmail: own.tutorEmail },
      { _id: new ObjectId(), tuitionId: own._id, status: "accepted", tutorEmail: own.tutorEmail },
    ],
  });
  t.after(() => harness.close());

  const blocked = await request(harness, "DELETE", `/${own._id}`, undefined, "test-auth-tutor-a");
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "TUITION_HAS_ACCEPTED_APPLICATIONS");
  assert.equal(harness.tuitionsCollection.documents.length, 1);
  assert.equal(harness.applicationsCollection.documents.length, 2);
});

test("delete removes the tuition and its non-accepted applications", async (t) => {
  const own = makeTuition();
  const otherTuition = makeTuition({ _id: new ObjectId(), title: "Other" });
  const harness = await createHarness({
    tuitions: [own, otherTuition],
    applications: [
      { _id: new ObjectId(), tuitionId: own._id, status: "pending" },
      { _id: new ObjectId(), tuitionId: own._id, status: "rejected" },
      { _id: new ObjectId(), tuitionId: otherTuition._id, status: "pending" },
    ],
  });
  t.after(() => harness.close());

  assert.equal((await request(harness, "DELETE", `/${own._id}`, undefined, "test-auth-tutor-a")).status, 200);
  assert.equal(harness.tuitionsCollection.documents.length, 1);
  assert.equal(harness.applicationsCollection.documents.length, 1);
  assert.equal(String(harness.applicationsCollection.documents[0].tuitionId), String(otherTuition._id));
});
