import assert from "node:assert/strict";
import { test } from "node:test";
import { APIError } from "better-auth/api";
import { memoryAdapter } from "better-auth/adapters/memory";
import { createAuth } from "../src/config/auth.js";
import { provisionAdminAccount } from "../src/config/adminProvisioning.js";

class FakeUsersCollection {
  constructor() {
    this.documents = [];
  }

  async findOne(filter) {
    return (
      this.documents.find((document) =>
        Object.entries(filter).every(([field, value]) => document[field] === value),
      ) ?? null
    );
  }

  async updateOne(filter, update, options = {}) {
    let document = await this.findOne(filter);
    if (!document && options.upsert) {
      document = { ...update.$setOnInsert, ...update.$set };
      this.documents.push(document);
      return { matchedCount: 0, upsertedCount: 1 };
    }

    if (!document) return { matchedCount: 0, upsertedCount: 0 };
    Object.assign(document, update.$set);
    return { matchedCount: 1, upsertedCount: 0 };
  }
}

function configureTestAuth(t) {
  const keys = ["BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "FRONTEND_URL"];
  const originalValues = new Map(
    keys.map((key) => [key, process.env[key]]),
  );
  process.env.BETTER_AUTH_SECRET = "test-only-better-auth-secret-with-enough-length";
  process.env.BETTER_AUTH_URL = "http://localhost:5000";
  process.env.FRONTEND_URL = "http://localhost:3000";

  t.after(() => {
    for (const [key, value] of originalValues) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
}

function createTestAuth({ allowAdminProvisioning = false } = {}) {
  const usersCollection = new FakeUsersCollection();
  const { auth } = createAuth({
    applicationUsers: usersCollection,
    databaseAdapter: memoryAdapter({
      user: [],
      account: [],
      session: [],
      verification: [],
    }),
    allowAdminProvisioning,
  });
  return { auth, usersCollection };
}

test("Admin provisioning creates one Better Auth account and is idempotent", async (t) => {
  configureTestAuth(t);
  const { auth, usersCollection } = createTestAuth({
    allowAdminProvisioning: true,
  });
  const credentials = {
    email: "admin@example.test",
    password: "A-strong-test-password-42",
  };

  assert.deepEqual(
    await provisionAdminAccount({ auth, usersCollection, ...credentials }),
    { created: true },
  );
  assert.deepEqual(
    await provisionAdminAccount({ auth, usersCollection, ...credentials }),
    { created: false },
  );
  await assert.rejects(
    provisionAdminAccount({
      auth,
      usersCollection,
      email: credentials.email,
      password: "a-different-test-password",
    }),
    /does not match ADMIN_PASSWORD/,
  );
  assert.equal(usersCollection.documents.length, 1);
  assert.equal(usersCollection.documents[0].role, "admin");
  assert.equal(usersCollection.documents[0].plan, "free");

  const validLogin = await auth.api.signInEmail({
    body: credentials,
  });
  assert.equal(validLogin.user.role, "admin");
  await assert.rejects(
    auth.api.signInEmail({
      body: { ...credentials, password: "incorrect-test-password" },
    }),
  );
});

test("public Better Auth registration accepts students and tutors but rejects Admin", async (t) => {
  configureTestAuth(t);
  const { auth, usersCollection } = createTestAuth();

  for (const role of ["student", "tutor"]) {
    const result = await auth.api.signUpEmail({
      body: {
        name: `${role} user`,
        email: `${role}@example.test`,
        password: "A-strong-test-password-42",
        role,
      },
    });
    assert.equal(result.user.role, role);
  }

  await assert.rejects(
    auth.api.signUpEmail({
      body: {
        name: "Public Admin",
        email: "public-admin@example.test",
        password: "A-strong-test-password-42",
        role: "admin",
      },
    }),
    APIError,
  );
  assert.equal(
    usersCollection.documents.some((profile) => profile.role === "admin"),
    false,
  );

  const signedIn = await auth.api.signInEmail({
    body: {
      email: "student@example.test",
      password: "A-strong-test-password-42",
    },
    asResponse: true,
  });
  const cookie = signedIn.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);

  const roleUpdate = await auth.api.updateUser({
    body: { role: "admin" },
    headers: new Headers({ cookie }),
    asResponse: true,
  });
  assert.equal(roleUpdate.status, 403);
  assert.equal(usersCollection.documents.length, 2);
});
