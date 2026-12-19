export function getCollections(database) {
  return {
    users: database.collection("users"),
    tuitions: database.collection("tuitions"),
    applications: database.collection("applications"),
    payments: database.collection("payments"),
  };
}

export async function initializeIndexes({ users, tuitions, applications, payments }) {
  await users.createIndex({ email: 1 }, { unique: true });
  await users.createIndex({ role: 1, plan: 1, createdAt: -1 });
  await users.createIndex(
    { role: 1 },
    {
      unique: true,
      partialFilterExpression: { role: "admin" },
      name: "single_admin_role_unique",
    },
  );

  await tuitions.createIndex({ approvalStatus: 1 });
  await tuitions.createIndex({ isActive: 1 });
  await tuitions.createIndex({ subject: 1 });
  await tuitions.createIndex(
    { tutorEmail: 1, freePlanSlot: 1 },
    {
      unique: true,
      partialFilterExpression: { freePlanSlot: { $exists: true } },
      name: "tutor_free_tuition_slot_unique",
    },
  );

  await applications.createIndex(
    { tuitionId: 1, studentEmail: 1 },
    { unique: true },
  );

  await payments.createIndex({ stripeSessionId: 1 }, { unique: true, sparse: true });
  await payments.createIndex({ paymentStatus: 1, paidAt: -1 });
}
