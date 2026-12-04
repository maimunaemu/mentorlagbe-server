import express from "express";
import cors from "cors";
import dotenv from "dotenv";
import { MongoClient } from "mongodb";

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigin = process.env.FRONTEND_URL || "http://localhost:3000";
const MONGODB_URI = process.env.MONGODB_URI;

app.use(cors({ origin: allowedOrigin }));
app.use(express.json());

app.get("/api/health", (req, res) => {
  res.json({
    success: true,
    message: "MentorLagbe server is running",
  });
});

async function startServer() {
  if (!MONGODB_URI) {
    console.error("MongoDB connection failed: MONGODB_URI is not configured. Server was not started.");
    process.exitCode = 1;
    return;
  }

  let mongoClient;

  try {
    mongoClient = new MongoClient(MONGODB_URI);
    await mongoClient.connect();
  } catch (error) {
    const errorType = error instanceof Error ? error.name : "UnknownError";
    console.error(`MongoDB Atlas connection failed (${errorType}). Server was not started.`);

    if (mongoClient) {
      try {
        await mongoClient.close();
      } catch (closeError) {
        const closeErrorType = closeError instanceof Error ? closeError.name : "UnknownError";
        console.error(`MongoDB client cleanup failed (${closeErrorType}).`);
      }
    }

    process.exitCode = 1;
    return;
  }

  app.locals.database = mongoClient.db("MentorLagbe");
  app.listen(PORT, () => {
    console.log(`MentorLagbe server is running on port ${PORT}`);
  });
}

startServer();
