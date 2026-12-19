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

    const authContext = await auth.$context;
    const authUser = await authContext.internalAdapter.findUserById(
      existingAdmin.authUserId,
    );
    if (
      !authUser ||
      authUser.role !== "admin" ||
      typeof authUser.email !== "string" ||
      authUser.email.trim().toLowerCase() !== normalizedEmail
    ) {
      throw new Error(
        "The existing Better Auth account does not match the configured Admin profile; refusing to reset another account.",
      );
    }

    const { minPasswordLength, maxPasswordLength } =
      authContext.password.config;
    if (password.length < minPasswordLength) {
      throw new Error(
        "ADMIN_PASSWORD does not meet Better Auth's minimum password length.",
      );
    }
    if (password.length > maxPasswordLength) {
      throw new Error(
        "ADMIN_PASSWORD exceeds Better Auth's maximum password length.",
      );
    }

    const passwordHash = await authContext.password.hash(password);
    const credentialAccount =
      await authContext.internalAdapter.findCredentialAccount(authUser.id);
    if (credentialAccount) {
      await authContext.internalAdapter.updatePassword(
        authUser.id,
        passwordHash,
      );
    } else {
      await authContext.internalAdapter.linkAccount({
        userId: authUser.id,
        providerId: "credential",
        accountId: authUser.id,
        password: passwordHash,
      });
    }

    return { created: false, passwordReset: true };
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
