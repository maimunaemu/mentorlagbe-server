import { Router } from "express";
import { logDatabaseError } from "../config/db.js";

function databaseError(res, context, error) {
  logDatabaseError(context, error);
  return res.status(500).json({
    success: false,
    message: "Failed to retrieve dashboard statistics.",
  });
}

async function loadProfile({ usersCollection, req, res, role }) {
  let profile;
  try {
    profile = await usersCollection.findOne(
      { authUserId: req.auth.userId },
      { projection: { _id: 0, email: 1, role: 1, plan: 1 } },
    );
  } catch (error) {
    databaseError(res, `Failed to load the authenticated ${role} profile.`, error);
    return null;
  }

  if (
    !profile ||
    profile.role !== role ||
    typeof profile.email !== "string" ||
    !profile.email
  ) {
    res.status(401).json({
      success: false,
      message: `A valid ${role} profile is required.`,
    });
    return null;
  }

  return profile;
}

function currentPlan(profile) {
  return String(profile.plan ?? "free").toLowerCase() === "pro" ? "Pro" : "Free";
}

export function createDashboardRoutes({
  authenticate,
  requireRole,
  usersCollection,
  tuitionsCollection,
  applicationsCollection,
  paymentsCollection,
}) {
  const router = Router();

  router.get(
    "/student/stats",
    authenticate,
    requireRole("student"),
    async (req, res) => {
      try {
        const profile = await loadProfile({
          usersCollection,
          req,
          res,
          role: "student",
        });
        if (!profile) return;

        const [totalAppliedTuitions, acceptedApplications, pendingApplications] =
          await Promise.all([
            applicationsCollection.countDocuments({
              studentEmail: profile.email,
            }),
            applicationsCollection.countDocuments({
              studentEmail: profile.email,
              status: "accepted",
            }),
            applicationsCollection.countDocuments({
              studentEmail: profile.email,
              status: "pending",
            }),
          ]);

        return res.status(200).json({
          success: true,
          data: {
            totalAppliedTuitions,
            acceptedApplications,
            pendingApplications,
            currentPlan: currentPlan(profile),
          },
        });
      } catch (error) {
        return databaseError(
          res,
          "Failed to retrieve student dashboard statistics.",
          error,
        );
      }
    },
  );

  router.get(
    "/tutor/stats",
    authenticate,
    requireRole("tutor"),
    async (req, res) => {
      try {
        const profile = await loadProfile({
          usersCollection,
          req,
          res,
          role: "tutor",
        });
        if (!profile) return;

        const [totalTuitionsPosted, activeApprovedTuitions, tuitionIds] =
          await Promise.all([
            tuitionsCollection.countDocuments({ tutorEmail: profile.email }),
            tuitionsCollection.countDocuments({
              tutorEmail: profile.email,
              approvalStatus: "approved",
              isActive: true,
            }),
            tuitionsCollection.distinct("_id", {
              tutorEmail: profile.email,
            }),
          ]);
        const tuitionReferences = tuitionIds.flatMap((id) =>
          typeof id?.toString === "function" ? [id.toString(), id] : [id],
        );
        const totalApplicantsReceived = tuitionReferences.length
          ? await applicationsCollection.countDocuments({
              tuitionId: { $in: tuitionReferences },
            })
          : 0;

        return res.status(200).json({
          success: true,
          data: {
            totalTuitionsPosted,
            activeApprovedTuitions,
            totalApplicantsReceived,
            currentPlan: currentPlan(profile),
          },
        });
      } catch (error) {
        return databaseError(
          res,
          "Failed to retrieve tutor dashboard statistics.",
          error,
        );
      }
    },
  );

  router.get(
    "/admin/stats",
    authenticate,
    requireRole("admin"),
    async (_req, res) => {
      try {
        const [
          totalUsers,
          totalTutors,
          pendingTuitions,
          approvedTuitions,
          totalStripeRevenue,
        ] = await Promise.all([
          usersCollection.countDocuments({}),
          usersCollection.countDocuments({ role: "tutor" }),
          tuitionsCollection.countDocuments({ approvalStatus: "pending" }),
          tuitionsCollection.countDocuments({ approvalStatus: "approved" }),
          paymentsCollection
            .aggregate([
              {
                $match: {
                  payment_status: "paid",
                  amount_total: { $type: "number" },
                  currency: { $type: "string" },
                },
              },
              {
                $group: {
                  _id: { $toLower: "$currency" },
                  amountMinor: { $sum: "$amount_total" },
                },
              },
              { $sort: { _id: 1 } },
            ])
            .toArray(),
        ]);

        return res.status(200).json({
          success: true,
          data: {
            totalUsers,
            totalTutors,
            pendingTuitions,
            approvedTuitions,
            totalStripeRevenue: totalStripeRevenue.map(({ _id, amountMinor }) => ({
              currency: _id,
              amountMinor,
            })),
          },
        });
      } catch (error) {
        return databaseError(
          res,
          "Failed to retrieve admin dashboard statistics.",
          error,
        );
      }
    },
  );

  return router;
}
