import assert from "node:assert/strict";
import { test } from "node:test";
import { getGoogleOAuthConfiguration } from "../src/config/auth.js";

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
