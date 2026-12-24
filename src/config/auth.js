import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { bearer, jwt } from "better-auth/plugins";
import { logDatabaseError } from "./db.js";

const supportedRoles = new Set(["student", "tutor", "admin"]);

export function getGoogleOAuthConfiguration(env = process.env) {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  const hasClientId = typeof clientId === "string" && clientId.trim().length > 0;
  const hasClientSecret =
    typeof clientSecret === "string" && clientSecret.trim().length > 0;

  if (!hasClientId && !hasClientSecret) return null;
  if (!hasClientId || !hasClientSecret) {
    throw new Error(
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must both be configured.",
    );
  }

  return { clientId, clientSecret };
}

export function getPublicRegistrationFields(
  user,
  { allowAdminProvisioning = false } = {},
) {
  const name = typeof user.name === "string" ? user.name.trim() : "";
  if (!name) {
    throw new APIError("BAD_REQUEST", {
      message: "Full name is required.",
    });
  }

  const role = user.role ?? "student";
  if (!supportedRoles.has(role) || (role === "admin" && !allowAdminProvisioning)) {
    throw new APIError("BAD_REQUEST", {
      message: "Public registration is limited to student and tutor accounts.",
    });
  }

  return { name, role, plan: "free" };
}

function getAuthConfiguration() {
  const secret = process.env.BETTER_AUTH_SECRET;
  const configuredUrl = process.env.BETTER_AUTH_URL;

  if (!secret) {
    throw new Error("BETTER_AUTH_SECRET is not configured.");
  }
  if (!configuredUrl) {
    throw new Error("BETTER_AUTH_URL is not configured.");
  }

  let url;
  try {
    url = new URL(configuredUrl);
  } catch {
    throw new Error("BETTER_AUTH_URL must be a valid absolute URL.");
  }

  const path = url.pathname.replace(/\/+$/, "");
  const basePath = path.endsWith("/api/auth")
    ? path.slice(0, -"/api/auth".length)
    : path;
  const baseURL = `${url.origin}${basePath}`.replace(/\/+$/, "") || url.origin;
  const frontendUrls = (process.env.CLIENT_URL || process.env.FRONTEND_URL || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  if (frontendUrls.length === 0) {
    throw new Error("CLIENT_URL (or legacy FRONTEND_URL) must be configured.");
  }
  const frontendOrigins = frontendUrls.map((frontendUrl) => {
    try { return new URL(frontendUrl).origin; } catch { throw new Error("CLIENT_URL contains an invalid absolute URL."); }
  });

  return { secret, baseURL, frontendOrigins };
}

export function createAuth({
  client,
  authDatabase,
  applicationUsers,
  databaseAdapter,
  allowAdminProvisioning = false,
}) {
  const { secret, baseURL, frontendOrigins } = getAuthConfiguration();
  const googleOAuth = getGoogleOAuthConfiguration();

  const auth = betterAuth({
    database: databaseAdapter ?? mongodbAdapter(authDatabase, { client }),
    baseURL,
    basePath: "/api/auth",
    secret,
    trustedOrigins: frontendOrigins,
    advanced: {
      useSecureCookies: process.env.NODE_ENV === "production",
      ...(process.env.NODE_ENV === "production"
        ? {
            defaultCookieAttributes: {
              sameSite: "none",
              secure: true,
              httpOnly: true,
              partitioned: true,
            },
          }
        : {}),
    },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
    },
    ...(googleOAuth ? { socialProviders: { google: googleOAuth } } : {}),
    user: {
      additionalFields: {
        role: {
          type: ["student", "tutor", "admin"],
          required: false,
          defaultValue: "student",
          input: true,
        },
        phone: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
        bio: {
          type: "string",
          required: false,
          defaultValue: "",
          input: true,
        },
        plan: {
          type: "string",
          required: false,
          defaultValue: "free",
          input: false,
        },
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            const registrationFields = getPublicRegistrationFields(user, {
              allowAdminProvisioning,
            });

            return {
              data: {
                ...user,
                ...registrationFields,
              },
            };
          },
          after: async (user) => {
            if (!supportedRoles.has(user.role)) {
              throw new Error("Refusing to synchronize an invalid account role.");
            }

            try {
              await applicationUsers.updateOne(
                { email: user.email },
                {
                  $set: {
                    authUserId: user.id,
                    name: user.name,
                    email: user.email,
                    image: user.image ?? null,
                    role: user.role,
                    phone: user.phone ?? "",
                    bio: user.bio ?? "",
                    plan: "free",
                  },
                  $setOnInsert: {
                    createdAt: user.createdAt ?? new Date(),
                  },
                },
                { upsert: true },
              );
            } catch (error) {
              logDatabaseError("Application profile synchronization failed.", error);
              throw new APIError("INTERNAL_SERVER_ERROR", {
                message: "The application profile could not be created.",
              });
            }
          },
        },
        update: {
          before: async (user) => {
            if (Object.hasOwn(user, "role")) {
              throw new APIError("FORBIDDEN", {
                message: "Account roles cannot be changed through profile updates.",
              });
            }
          },
        },
      },
    },
    plugins: [
      bearer(),
      jwt({
        jwt: {
          issuer: baseURL,
          audience: baseURL,
        },
      }),
    ],
  });

  return { auth, baseURL, googleOAuthEnabled: Boolean(googleOAuth) };
}
