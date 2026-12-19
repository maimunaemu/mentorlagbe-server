import {
  closeDatabase,
  connectToDatabase,
} from "../src/config/db.js";
import { getCollections, initializeIndexes } from "../src/config/collections.js";
import { createAuth } from "../src/config/auth.js";
import { provisionAdminAccount } from "../src/config/adminProvisioning.js";

async function provisionAdmin() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD before provisioning.");
  }

  try {
    const databases = await connectToDatabase();
    const collections = getCollections(databases.applicationDatabase);
    await initializeIndexes(collections);

    const { auth } = createAuth({
      client: databases.client,
      authDatabase: databases.authDatabase,
      applicationUsers: collections.users,
      allowAdminProvisioning: true,
    });

    const result = await provisionAdminAccount({
      auth,
      usersCollection: collections.users,
      email,
      password,
    });

    console.info(
      result.created
        ? "Admin account provisioned successfully."
        : "Admin account password reset successfully.",
    );
  } finally {
    await closeDatabase();
  }
}

provisionAdmin().catch((error) => {
  const message =
    error instanceof Error ? error.message : "Unknown provisioning error.";
  console.error(`Admin provisioning failed. ${message}`);
  process.exitCode = 1;
});
