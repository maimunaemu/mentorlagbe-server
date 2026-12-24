import "dotenv/config";
import express from "express";
import cors from "cors";
import { toNodeHandler } from "better-auth/node";
import { createAuth } from "./config/auth.js";
import {
  closeDatabase,
  connectToDatabase,
  logDatabaseError,
} from "./config/db.js";
import { getCollections, initializeIndexes } from "./config/collections.js";
import { createAuthMiddleware, requireRole } from "./middleware/auth.js";
import { createUserRoutes } from "./routes/userRoutes.js";
import { createTuitionRoutes } from "./routes/tuitionRoutes.js";
import { createDashboardRoutes } from "./routes/dashboardRoutes.js";
import { createAdminRoutes } from "./routes/adminRoutes.js";
import { createApplicationRoutes } from "./routes/applicationRoutes.js";
import { createBookmarkRoutes } from "./routes/bookmarkRoutes.js";
import { createUploadRoutes } from "./routes/uploadRoutes.js";
import { createPaymentRoutes } from "./routes/paymentRoutes.js";
import Stripe from "stripe";
import { createVercelHandler } from "./utils/vercelHandler.js";

const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigins = (process.env.CLIENT_URL || process.env.FRONTEND_URL || "")
  .split(",")
  .map((value) => value.trim().replace(/\/+$/, ""))
  .filter(Boolean);

app.use(
  cors({
    origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)),
    credentials: true,
    allowedHeaders: ["Authorization", "Content-Type"],
    exposedHeaders: ["set-auth-token"],
  }),
);

app.get("/api/health", (_req, res) => {
  res.json({ success: true });
});

async function handleStartupFailure(context, error) {
  logDatabaseError(context, error);

  try {
    await closeDatabase();
  } catch (closeError) {
    logDatabaseError("MongoDB client cleanup failed.", closeError);
  }

  throw error;
}

async function initializeApp() {
  if (app.locals.initializationPromise) return app.locals.initializationPromise;
  app.locals.initializationPromise = initializeAppOnce().catch((error) => {
    app.locals.initializationPromise = undefined;
    throw error;
  });
  return app.locals.initializationPromise;
}

async function initializeAppOnce() {
  let databases;
  try {
    databases = await connectToDatabase();
  } catch (error) {
    await handleStartupFailure("MongoDB Atlas connection failed.", error);
    return;
  }

  const collections = getCollections(databases.applicationDatabase);
  try {
    await initializeIndexes(collections);
  } catch (error) {
    await handleStartupFailure("MongoDB index initialization failed.", error);
    return;
  }

  let auth;
  let baseURL;
  let googleOAuthEnabled;
  try {
    ({ auth, baseURL, googleOAuthEnabled } = createAuth({
      client: databases.client,
      authDatabase: databases.authDatabase,
      applicationUsers: collections.users,
    }));
  } catch (error) {
    await handleStartupFailure("Better Auth initialization failed.", error);
    return;
  }

  app.locals.collections = collections;
  app.locals.auth = auth;
  app.locals.googleOAuthEnabled = googleOAuthEnabled;
  app.locals.authenticate = createAuthMiddleware({
    baseURL,
    usersCollection: collections.users,
  });
  app.locals.requireRole = requireRole;

  app.get("/api/auth/config", (_req, res) => {
    res.json({ googleOAuthEnabled: app.locals.googleOAuthEnabled });
  });
  app.all("/api/auth/*splat", toNodeHandler(auth));

  const stripeClient = process.env.STRIPE_SECRET_KEY
    ? new Stripe(process.env.STRIPE_SECRET_KEY)
    : null;
  app.use(
    "/api/payments",
    createPaymentRoutes({
      stripe: stripeClient,
      webhookSecret: process.env.STRIPE_WEBHOOK_SECRET || null,
      clientUrl: allowedOrigins[0],
      usersCollection: collections.users,
      paymentsCollection: collections.payments,
      authenticate: app.locals.authenticate,
      requireRole: app.locals.requireRole,
    }),
  );

  app.use(express.json());
  app.use(
    "/api/users",
    createUserRoutes(app.locals.authenticate, collections.users, {
      authUsersCollection: databases.authDatabase.collection("user"),
      tuitionsCollection: collections.tuitions,
      client: databases.client,
    }),
  );
  app.use(
    "/api/applications",
    createApplicationRoutes({
      authenticate: app.locals.authenticate,
      requireRole: app.locals.requireRole,
      applicationsCollection: collections.applications,
      tuitionsCollection: collections.tuitions,
      usersCollection: collections.users,
    }),
  );
  app.use(
    "/api/bookmarks",
    createBookmarkRoutes({
      authenticate: app.locals.authenticate,
      requireRole: app.locals.requireRole,
      usersCollection: collections.users,
      tuitionsCollection: collections.tuitions,
    }),
  );
  app.use(
    "/api/uploads",
    createUploadRoutes(app.locals.authenticate),
  );
  app.use(
    "/api/tuitions",
    createTuitionRoutes({
      authenticate: app.locals.authenticate,
      requireRole: app.locals.requireRole,
      tuitionsCollection: collections.tuitions,
      applicationsCollection: collections.applications,
      usersCollection: collections.users,
    }),
  );
  app.use(
    "/api/dashboard",
    createDashboardRoutes({
      authenticate: app.locals.authenticate,
      requireRole: app.locals.requireRole,
      usersCollection: collections.users,
      tuitionsCollection: collections.tuitions,
      applicationsCollection: collections.applications,
      paymentsCollection: collections.payments,
    }),
  );
  app.use(
    "/api/admin",
    createAdminRoutes({
      authenticate: app.locals.authenticate,
      requireRole: app.locals.requireRole,
      usersCollection: collections.users,
      tuitionsCollection: collections.tuitions,
      paymentsCollection: collections.payments,
      authUsersCollection: databases.authDatabase.collection("user"),
      client: databases.client,
    }),
  );

  console.log("MongoDB connected and required indexes are initialized.");
  console.log("Better Auth is initialized with its database in MentorLagbeAuth.");
  return app;
}

export const vercelHandler = createVercelHandler({
  app,
  initialize: initializeApp,
  logFailure: (error) => logDatabaseError("Vercel app initialization failed.", error),
});

export default vercelHandler;

if (process.env.VERCEL !== "1") {
  void initializeApp().then(() => {
    app.listen(PORT, () => {
      console.log(`MentorLagbe server is running on port ${PORT}`);
    });
  });
}
