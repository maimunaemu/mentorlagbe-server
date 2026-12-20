import { buildSeedData, tuitionKey, DEMO_EMAIL_SUFFIX } from "../src/seed/seedData.js";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const force = args.includes("--force");

function summarize(data) {
  const approved = data.tuitions.filter((t) => t.approvalStatus === "approved" && t.isActive).length;
  return [
    `tutors: ${data.tutors.length}`,
    `students: ${data.students.length}`,
    `tuitions: ${data.tuitions.length} (${approved} approved+active)`,
    `applications: ${data.applications.length}`,
  ].join(", ");
}

async function seed() {
  if (process.env.NODE_ENV === "production" && !force) {
    throw new Error("Refusing to seed in production without --force.");
  }
  const data = buildSeedData();

  if (dryRun) {
    console.info(`Dry run (no database writes): ${summarize(data)}`);
    return;
  }

  const { closeDatabase, connectToDatabase } = await import("../src/config/db.js");
  const { getCollections, initializeIndexes } = await import("../src/config/collections.js");

  try {
    const databases = await connectToDatabase();
    // Only the application database is touched; the auth database is never written.
    const collections = getCollections(databases.applicationDatabase);
    await initializeIndexes(collections);
    const { users, tuitions, applications } = collections;

    const demoUsers = [...data.tutors, ...data.students];
    for (const user of demoUsers) {
      if (!user.email.endsWith(DEMO_EMAIL_SUFFIX)) {
        throw new Error("Seed data contains a non-demo email; aborting.");
      }
      const existing = await users.findOne({ email: user.email }, { projection: { role: 1 } });
      if (existing?.role === "admin") {
        throw new Error(`Demo email ${user.email} has the admin role; aborting.`);
      }
    }

    for (const user of demoUsers) {
      const doc = { ...user, createdAt: new Date(user.createdAt) };
      await users.updateOne({ email: user.email }, { $set: doc }, { upsert: true });
    }

    const tuitionIdByKey = new Map();
    for (const tuition of data.tuitions) {
      const filter = { title: tuition.title, tutorEmail: tuition.tutorEmail };
      const doc = { ...tuition, createdAt: new Date(tuition.createdAt) };
      const update = { $set: doc };
      if (!("freePlanSlot" in doc)) update.$unset = { freePlanSlot: "" };
      await tuitions.updateOne(filter, update, { upsert: true });
      const saved = await tuitions.findOne(filter, { projection: { _id: 1 } });
      tuitionIdByKey.set(tuitionKey(tuition), saved._id);
    }

    const tuitionByKey = new Map(data.tuitions.map((t) => [tuitionKey(t), t]));
    for (const application of data.applications) {
      const tuitionId = tuitionIdByKey.get(application.tuitionKey);
      const tuition = tuitionByKey.get(application.tuitionKey);
      if (!tuitionId || !tuition) throw new Error("Application references an unknown tuition.");
      const doc = {
        tuitionId,
        tuitionTitle: tuition.title,
        subject: tuition.subject,
        monthlyFee: tuition.monthlyFee,
        tutorEmail: tuition.tutorEmail,
        studentName: application.studentName,
        studentEmail: application.studentEmail,
        studentPhone: application.studentPhone,
        preferredSchedule: application.preferredSchedule,
        studentNote: application.studentNote,
        status: application.status,
        appliedAt: new Date(application.appliedAt),
      };
      await applications.updateOne(
        { tuitionId, studentEmail: application.studentEmail },
        { $set: doc },
        { upsert: true },
      );
    }

    console.info(`Seed complete: ${summarize(data)}`);
  } finally {
    await closeDatabase();
  }
}

seed().catch((error) => {
  const message = error instanceof Error ? error.message : "Unknown seed error.";
  console.error(`Seed failed. ${message}`);
  process.exitCode = 1;
});
