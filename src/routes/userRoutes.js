import { Router } from "express";
import { logDatabaseError } from "../config/db.js";

export function createUserRoutes(authenticate, usersCollection) {
  const router = Router();

  router.get("/me", authenticate, async (req, res) => {
    let profile;
    try {
      profile = await usersCollection.findOne(
        { authUserId: req.auth.userId },
        {
          projection: {
            _id: 0,
            name: 1,
            email: 1,
            image: 1,
            role: 1,
            phone: 1,
            bio: 1,
            plan: 1,
            createdAt: 1,
          },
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

    const { name, email, image, role, phone, bio, plan, createdAt } = profile;
    return res.status(200).json({
      success: true,
      user: { name, email, image, role, phone, bio, plan, createdAt },
    });
  });

  return router;
}
