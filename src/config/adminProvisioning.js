export async function provisionAdminAccount({
  auth,
  usersCollection,
  email,
  password,
}) {
  if (typeof email !== "string" || !email.trim()) {
    throw new Error("ADMIN_EMAIL must be configured.");
  }
  if (typeof password !== "string" || !password) {
    throw new Error("ADMIN_PASSWORD must be configured.");
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existingAdmin = await usersCollection.findOne({ role: "admin" });

  if (existingAdmin) {
    if (
      existingAdmin.email !== normalizedEmail ||
      typeof existingAdmin.authUserId !== "string"
    ) {
      throw new Error(
        "A different or incomplete Admin profile already exists; refusing to create another.",
      );
    }

    try {
      const result = await auth.api.signInEmail({
        body: { email: normalizedEmail, password },
      });
      if (result.user?.role !== "admin") {
        throw new Error("The existing account does not have the Admin role.");
      }
    } catch {
      throw new Error(
        "The existing Admin account does not match ADMIN_PASSWORD. Resolve the password through Better Auth before provisioning again.",
      );
    }

    return { created: false };
  }

  const existingProfile = await usersCollection.findOne({
    email: normalizedEmail,
  });
  if (existingProfile) {
    throw new Error(
      "ADMIN_EMAIL is already assigned to a non-Admin profile; refusing to change its role.",
    );
  }

  try {
    const result = await auth.api.signUpEmail({
      body: {
        name: "MentorLagbe Admin",
        email: normalizedEmail,
        password,
        role: "admin",
      },
    });

    if (result.user?.role !== "admin") {
      throw new Error("Better Auth did not create an Admin account.");
    }
  } catch {
    throw new Error(
      "Better Auth could not provision the configured Admin account.",
    );
  }

  const profile = await usersCollection.findOne({ email: normalizedEmail });
  if (
    !profile ||
    profile.role !== "admin" ||
    typeof profile.authUserId !== "string" ||
    profile.plan !== "free"
  ) {
    throw new Error(
      "The Admin account was created but its application profile could not be verified.",
    );
  }

  return { created: true };
}
