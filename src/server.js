import express from "express";
import cors from "cors";
import {
  closeDatabase,
  connectToDatabase,
  logDatabaseError,
} from "./config/db.js";
import { getCollections, initializeIndexes } from "./config/collections.js";

const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigin = process.env.FRONTEND_URL || "http://localhost:3000";

app.use(cors({ origin: allowedOrigin }));
app.use(express.json());

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "MentorLagbe server is running",
  });
});

async function handleStartupFailure(context, error) {
  logDatabaseError(context, error);

  try {
    await closeDatabase();
  } catch (closeError) {
    logDatabaseError("MongoDB client cleanup failed.", closeError);
  }

  process.exitCode = 1;
}

async function startServer() {
  let database;
  try {
    database = await connectToDatabase();
  } catch (error) {
    await handleStartupFailure("MongoDB Atlas connection failed.", error);
    return;
  }

  const collections = getCollections(database);
  try {
    await initializeIndexes(collections);
  } catch (error) {
    await handleStartupFailure("MongoDB index initialization failed.", error);
    return;
  }

  app.locals.collections = collections;
  console.log("MongoDB connected and required indexes are initialized.");

  app.listen(PORT, () => {
    console.log(`MentorLagbe server is running on port ${PORT}`);
  });
}

void startServer();
