import dotenv from "dotenv";
import { MongoClient } from "mongodb";

dotenv.config();

const mongoUri = process.env.MONGODB_URI;
const applicationDatabaseName = "MentorLagbe";
const authDatabaseName = "MentorLagbeAuth";

let mongoClient;

export async function connectToDatabase() {
  if (!mongoUri) {
    throw new Error("MONGODB_URI is not configured.");
  }

  if (!mongoClient) {
    mongoClient = new MongoClient(mongoUri);
    await mongoClient.connect();
  }

  return {
    client: mongoClient,
    applicationDatabase: mongoClient.db(applicationDatabaseName),
    authDatabase: mongoClient.db(authDatabaseName),
  };
}

export async function closeDatabase() {
  if (!mongoClient) {
    return;
  }

  const client = mongoClient;
  mongoClient = undefined;
  await client.close();
}

function redactMongoSecrets(value) {
  const secrets = new Set();
  const addSecret = (secret) => {
    if (!secret) {
      return;
    }

    secrets.add(secret);
    try {
      secrets.add(decodeURIComponent(secret));
    } catch {
      // The raw value is still redacted if a URI component has invalid encoding.
    }
  };

  addSecret(mongoUri);
  const authority = mongoUri?.match(/^mongodb(?:\+srv)?:\/\/([^/?#]+)/i)?.[1];
  if (authority) {
    addSecret(authority);
    const credentialsEnd = authority.lastIndexOf("@");
    if (credentialsEnd !== -1) {
      const credentials = authority.slice(0, credentialsEnd);
      addSecret(credentials);
      const passwordStart = credentials.indexOf(":");
      if (passwordStart !== -1) {
        addSecret(credentials.slice(0, passwordStart));
        addSecret(credentials.slice(passwordStart + 1));
      }
      addSecret(authority.slice(credentialsEnd + 1));
    }
  }

  let safeValue = String(value ?? "Unknown error");
  for (const secret of secrets) {
    safeValue = safeValue.split(secret).join("[REDACTED]");
  }
  return safeValue.replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "[MongoDB URI redacted]");
}

export function logDatabaseError(context, error) {
  const errorName = error instanceof Error ? error.name : "UnknownError";
  const errorCode =
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (typeof error.code === "number" || typeof error.code === "string")
      ? error.code
      : "N/A";
  const errorMessage =
    error instanceof Error
      ? error.message
      : typeof error === "object" && error !== null && "message" in error
        ? error.message
        : error;

  console.error(
    `${context} Name: ${redactMongoSecrets(errorName)}; ` +
      `Code: ${redactMongoSecrets(errorCode)}; ` +
      `Message: ${redactMongoSecrets(errorMessage)}`,
  );
}
