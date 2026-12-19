import { APIError } from "better-auth/api";
import { betterAuth } from "better-auth";
import { mongodbAdapter } from "@better-auth/mongo-adapter";
import { jwt } from "better-auth/plugins";
import { logDatabaseError } from "./db.js";

const publicRoles = new Set(["student", "tutor"]);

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

export function getPublicRegistrationFields(user) {
  const name = typeof user.name === "string" ? user.name.trim() : "";
  if (!name) {
    throw new APIError("BAD_REQUEST", {
      message: "Full name is required.",
    });
  }

  const role = user.role ?? "student";
  if (!publicRoles.has(role)) {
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
  const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";

  let frontendOrigin;
  try {
    frontendOrigin = new URL(frontendUrl).origin;
  } catch {
    throw new Error("FRONTEND_URL must be a valid absolute URL.");
  }

  return { secret, baseURL, frontendOrigin };
}

export function createAuth({ client, authDatabase, applicationUsers }) {
  const { secret, baseURL, frontendOrigin } = getAuthConfiguration();
  const googleOAuth = getGoogleOAuthConfiguration();

  const auth = betterAuth({
    database: mongodbAdapter(authDatabase, { client }),
    baseURL,
    basePath: "/api/auth",
    secret,
    trustedOrigins: [frontendOrigin],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 6,
    },
    ...(googleOAuth ? { socialProviders: { google: googleOAuth } } : {}),
    user: {
      additionalFields: {
        role: {
          type: ["student", "tutor"],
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
            const registrationFields = getPublicRegistrationFields(user);

            return {
              data: {
                ...user,
                ...registrationFields,
              },
            };
          },
          after: async (user) => {
            if (!publicRoles.has(user.role)) {
              throw new Error("Refusing to synchronize an invalid public user role.");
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
      },
    },
    plugins: [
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
