import { createRemoteJWKSet, jwtVerify } from "jose";
import { logDatabaseError } from "../config/db.js";

const knownRoles = new Set(["student", "tutor", "admin"]);

export function createAuthMiddleware({ baseURL, usersCollection }) {
  const jwksUrl = new URL(`${baseURL}/api/auth/jwks`);
  const jwks = createRemoteJWKSet(jwksUrl);

  return async function authenticate(req, res, next) {
    const match = req.get("authorization")?.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }

    let payload;
    try {
      ({ payload } = await jwtVerify(match[1], jwks, {
        issuer: baseURL,
        audience: baseURL,
      }));
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      console.warn(`JWT verification failed (${errorName}).`);
      return res.status(401).json({
        success: false,
        message: "The authentication token is invalid or expired.",
      });
    }

    if (typeof payload.sub !== "string") {
      return res.status(401).json({
        success: false,
        message: "The authentication token is invalid or expired.",
      });
    }

    let profile;
    try {
      profile = await usersCollection.findOne({ authUserId: payload.sub });
    } catch (error) {
      logDatabaseError("Application profile lookup failed during authentication.", error);
      return res.status(503).json({
        success: false,
        message: "Authentication is temporarily unavailable.",
      });
    }

    if (!profile || !knownRoles.has(profile.role)) {
      return res.status(401).json({
        success: false,
        message: "No valid application profile is associated with this account.",
      });
    }

    req.auth = {
      userId: payload.sub,
      role: profile.role,
      email: profile.email,
    };
    return next();
  };
}

export function requireRole(...allowedRoles) {
  if (
    allowedRoles.length === 0 ||
    allowedRoles.some((role) => !knownRoles.has(role))
  ) {
    throw new TypeError("requireRole needs one or more valid user roles.");
  }

  return function authorizeRole(req, res, next) {
    if (!req.auth) {
      return res.status(401).json({
        success: false,
        message: "Authentication is required.",
      });
    }

    if (!allowedRoles.includes(req.auth.role)) {
      return res.status(403).json({
        success: false,
        message: "You do not have permission to access this resource.",
      });
    }

    return next();
  };
}
