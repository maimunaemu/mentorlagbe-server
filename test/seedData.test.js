import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSeedData, tuitionKey } from "../src/seed/seedData.js";

test("seed data has expected counts and subject coverage", () => {
  const data = buildSeedData();
  assert.equal(data.tutors.length, 6);
  assert.equal(data.students.length, 4);
  const approved = data.tuitions.filter((t) => t.approvalStatus === "approved" && t.isActive);
  assert.equal(approved.length, 12);
  assert.equal(data.tuitions.filter((t) => t.approvalStatus === "pending").length, 2);
  assert.equal(data.tuitions.filter((t) => t.approvalStatus === "rejected").length, 1);
  for (const subject of ["Mathematics", "Physics", "Chemistry", "Programming", "IELTS", "English", "Accounting", "Biology", "ICT"]) {
    assert.ok(approved.some((t) => t.subject === subject), `missing subject ${subject}`);
  }
  assert.equal(data.tutors.filter((u) => u.plan === "pro").length, 3);
  assert.equal(data.tutors.filter((u) => u.plan === "free").length, 3);
  assert.ok(data.applications.length >= 3);
  assert.ok(new Set(data.applications.map((a) => a.status)).size >= 3);
});

test("all demo emails use the demo domain and nobody is an admin", () => {
  const data = buildSeedData();
  for (const user of [...data.tutors, ...data.students]) {
    assert.ok(user.email.endsWith("@mentorlagbe.demo"), user.email);
    assert.notEqual(user.role, "admin");
    assert.ok(["tutor", "student"].includes(user.role));
    assert.ok(["free", "pro"].includes(user.plan));
  }
  for (const application of data.applications) {
    assert.ok(application.studentEmail.endsWith("@mentorlagbe.demo"));
  }
});

test("tuitions are valid: fees, offline locations, https banners, modes", () => {
  const data = buildSeedData();
  const tutorEmails = new Set(data.tutors.map((t) => t.email));
  for (const tuition of data.tuitions) {
    assert.ok(tuition.monthlyFee > 0);
    assert.ok(["Online", "Offline"].includes(tuition.mode));
    if (tuition.mode === "Offline") assert.ok(tuition.location.trim().length > 0);
    assert.ok(tuition.bannerImage.startsWith("https://"));
    assert.ok(tuition.daysPerWeek >= 1 && tuition.daysPerWeek <= 7);
    assert.ok(tutorEmails.has(tuition.tutorEmail));
  }
});

test("free tutors respect the 2-post limit with slots 1 and 2; pro tutors have no slot", () => {
  const data = buildSeedData();
  const planByEmail = new Map(data.tutors.map((t) => [t.email, t.plan]));
  const byTutor = new Map();
  for (const tuition of data.tuitions) {
    if (!byTutor.has(tuition.tutorEmail)) byTutor.set(tuition.tutorEmail, []);
    byTutor.get(tuition.tutorEmail).push(tuition);
  }
  for (const [email, list] of byTutor) {
    if (planByEmail.get(email) === "free") {
      assert.ok(list.length <= 2, `${email} has ${list.length} tuitions`);
      const slots = list.map((t) => t.freePlanSlot).sort();
      assert.deepEqual(slots, list.map((_, i) => i + 1));
    } else {
      assert.ok(list.every((t) => !("freePlanSlot" in t)));
    }
  }
});

test("applications reference valid seeded tuitions and uniqueness holds", () => {
  const data = buildSeedData();
  const keys = new Set(data.tuitions.map(tuitionKey));
  const pairs = new Set();
  for (const application of data.applications) {
    assert.ok(keys.has(application.tuitionKey), application.tuitionKey);
    const pair = `${application.tuitionKey}::${application.studentEmail}`;
    assert.ok(!pairs.has(pair), `duplicate application ${pair}`);
    pairs.add(pair);
  }
  // Tuition stable keys are unique too.
  assert.equal(keys.size, data.tuitions.length);
});

test("buildSeedData is deterministic and returns independent copies", () => {
  assert.deepEqual(buildSeedData(), buildSeedData());
  const first = buildSeedData();
  first.tuitions[0].title = "mutated";
  assert.notEqual(buildSeedData().tuitions[0].title, "mutated");
});
