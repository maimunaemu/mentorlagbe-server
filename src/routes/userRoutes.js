import { Router } from "express";
import { logDatabaseError } from "../config/db.js";
import { isPlausiblePhone } from "../utils/validation.js";
import { betterAuthUserFilter } from "../utils/betterAuthUser.js";

const profileProjection = {
  _id: 1,
  name: 1,
  email: 1,
  image: 1,
  role: 1,
  phone: 1,
  bio: 1,
  plan: 1,
  createdAt: 1,
};

const safeProfile = (profile) =>
  Object.fromEntries(
    Object.keys(profileProjection)
      .filter((field) => profile[field] !== undefined)
      .map((field) => [field, profile[field]]),
  );

function validateProfileUpdate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { error: "Request body must be a JSON object." };
  }
  const allowedFields = new Set(["name", "phone", "bio", "image"]);
  const fields = Object.keys(body);
  if (fields.length === 0 || fields.some((field) => !allowedFields.has(field))) {
    return { error: "Provide only name, phone, bio, and image fields." };
  }

  const value = {};
  if (Object.hasOwn(body, "name")) {
    if (typeof body.name !== "string") {
      return { error: "name must be a string between 2 and 80 characters." };
    }
    const name = body.name.trim();
    if (name.length < 2 || name.length > 80) {
      return { error: "name must be a string between 2 and 80 characters." };
    }
    value.name = name;
  }

  if (Object.hasOwn(body, "phone")) {
    if (typeof body.phone !== "string") {
      return { error: "phone must be a string." };
    }
    const phone = body.phone.trim();
    if (phone && !isPlausiblePhone(phone)) {
      return { error: "phone must contain 7 to 20 valid phone characters." };
    }
    value.phone = phone;
  }

  if (Object.hasOwn(body, "bio")) {
    if (typeof body.bio !== "string" || body.bio.length > 500) {
      return { error: "bio must be a string of at most 500 characters." };
    }
    value.bio = body.bio.trim();
  }

  if (Object.hasOwn(body, "image")) {
    if (typeof body.image !== "string" || body.image.length > 500) {
      return { error: "image must be an HTTPS URL of at most 500 characters or empty." };
    }
    const image = body.image.trim();
    if (image) {
      let parsed;
      try {
        parsed = new URL(image);
      } catch {
        return { error: "image must be an HTTPS URL of at most 500 characters or empty." };
      }
      if (
        !/^https:\/\//i.test(image) ||
        parsed.protocol !== "https:" ||
        !parsed.hostname ||
        parsed.username ||
        parsed.password
      ) {
        return { error: "image must be an HTTPS URL of at most 500 characters or empty." };
      }
    }
    value.image = image || null;
  }

  return { value };
}

export function createUserRoutes(
  authenticate,
  usersCollection,
  { authUsersCollection, tuitionsCollection, client } = {},
) {
  const router = Router();

  router.get("/me", authenticate, async (req, res) => {
    let profile;
    try {
      profile = await usersCollection.findOne(
        { authUserId: req.auth.userId },
        {
          projection: profileProjection,
        },
      );
    } catch (error) {
      logDatabaseError("Failed to retrieve the authenticated user profile.", error);
      return res.status(500).json({
        success: false,
        message: "Failed to retrieve user profile.",
      });
    }

    if (!profile) {
      return res.status(404).json({
        success: false,
        message: "User profile not found.",
      });
    }

    return res.status(200).json({
      success: true,
      user: safeProfile(profile),
    });
  });

  router.patch("/me", authenticate, async (req, res) => {
    const validation = validateProfileUpdate(req.body);
    if (validation.error) {
      return res.status(400).json({ success: false, message: validation.error });
    }

    let session;
    try {
      const profile = await usersCollection.findOne({
        authUserId: req.auth.userId,
      });
      if (!profile) {
        return res.status(404).json({
          success: false,
          message: "User profile not found.",
        });
      }
      if (!profile._id || !profile.email || !profile.role) {
        return res.status(409).json({
          success: false,
          message: "The application profile is incomplete and cannot be updated.",
        });
      }
      if (!authUsersCollection || !client) {
        return res.status(409).json({
          success: false,
          message: "The linked Better Auth account could not be verified.",
        });
      }

      const authUser = await authUsersCollection.findOne(
        betterAuthUserFilter(req.auth.userId),
        { projection: { _id: 1, email: 1, role: 1 } },
      );
      if (
        !authUser ||
        typeof authUser.email !== "string" ||
        authUser.email.trim().toLowerCase() !== profile.email.trim().toLowerCase()
      ) {
        return res.status(409).json({
          success: false,
          message: "The linked Better Auth account does not match the application profile.",
        });
      }

      const authUpdate = {};
      if (authUser.role !== profile.role) {
        // The authenticated application profile is authoritative for role checks.
        // Repair a stale Better Auth role only after the account ID and normalized
        // email have already been verified to belong to this request.
        authUpdate.role = profile.role;
      }
      if (Object.hasOwn(validation.value, "name")) {
        authUpdate.name = validation.value.name;
      }
      if (Object.hasOwn(validation.value, "image")) {
        authUpdate.image = validation.value.image;
      }

      session = client.startSession();
      await session.withTransaction(async () => {
        const profileResult = await usersCollection.updateOne(
          {
            _id: profile._id,
            authUserId: req.auth.userId,
            role: profile.role,
          },
          { $set: validation.value },
          { session },
        );
        if (profileResult.matchedCount !== 1) {
          const error = new Error("The profile changed during this update.");
          error.code = "PROFILE_CONFLICT";
          throw error;
        }

        if (Object.keys(authUpdate).length > 0) {
          const authResult = await authUsersCollection.updateOne(
            betterAuthUserFilter(req.auth.userId, { email: authUser.email }),
            { $set: authUpdate },
            { session },
          );
          if (authResult.matchedCount !== 1) {
            const error = new Error("The linked Better Auth account changed during this update.");
            error.code = "AUTH_ACCOUNT_MISMATCH";
            throw error;
          }
        }

        if (profile.role === "tutor" && Object.hasOwn(validation.value, "name")) {
          await tuitionsCollection.updateMany(
            { tutorEmail: profile.email },
            { $set: { tutorName: validation.value.name } },
            { session },
          );
        }
      });

      const updatedProfile = await usersCollection.findOne(
        { authUserId: req.auth.userId },
        { projection: profileProjection },
      );
      if (!updatedProfile) {
        return res.status(404).json({
          success: false,
          message: "User profile not found.",
        });
      }
      return res.status(200).json({
        success: true,
        user: safeProfile(updatedProfile),
      });
    } catch (error) {
      if (error?.code === "PROFILE_CONFLICT" || error?.code === "AUTH_ACCOUNT_MISMATCH") {
        return res.status(409).json({ success: false, message: error.message });
      }
      logDatabaseError("Failed to update the authenticated user profile.", error);
      return res.status(500).json({
        success: false,
        message: "Failed to update user profile.",
      });
    } finally {
      await session?.endSession();
    }
  });

  return router;
}
