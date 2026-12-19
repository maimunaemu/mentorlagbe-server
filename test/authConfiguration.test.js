import assert from "node:assert/strict";
import { test } from "node:test";
import { APIError } from "better-auth/api";
import {
  getGoogleOAuthConfiguration,
  getPublicRegistrationFields,
} from "../src/config/auth.js";

test("Google OAuth is disabled when no credentials are configured", () => {
  assert.equal(getGoogleOAuthConfiguration({}), null);
});

test("Google OAuth requires both credentials", () => {
  assert.throws(
    () =>
      getGoogleOAuthConfiguration({
        GOOGLE_CLIENT_ID: "configured-client-id",
      }),
    {
      message:
        "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be configured.",
    },
  );
  assert.throws(
    () =>
      getGoogleOAuthConfiguration({
        GOOGLE_CLIENT_SECRET: "configured-client-secret",
      }),
    {
      message:
        "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be configured.",
    },
  );
});

test("Google OAuth returns configured credentials without exposing them elsewhere", () => {
  assert.deepEqual(
    getGoogleOAuthConfiguration({
      GOOGLE_CLIENT_ID: "configured-client-id",
      GOOGLE_CLIENT_SECRET: "configured-client-secret",
    }),
    {
      clientId: "configured-client-id",
      clientSecret: "configured-client-secret",
    },
  );
});

test("public registration preserves selected learner roles and assigns the free plan", () => {
  assert.deepEqual(
    getPublicRegistrationFields({ name: "  Samira Akter ", role: "tutor" }),
    { name: "Samira Akter", role: "tutor", plan: "free" },
  );
  assert.deepEqual(getPublicRegistrationFields({ name: "Student" }), {
    name: "Student",
    role: "student",
    plan: "free",
  });
});

test("public registration rejects admin roles and missing names", () => {
  assert.throws(
    () => getPublicRegistrationFields({ name: "Public Admin", role: "admin" }),
    APIError,
  );
  assert.throws(
    () => getPublicRegistrationFields({ name: "  ", role: "student" }),
    APIError,
  );
});
