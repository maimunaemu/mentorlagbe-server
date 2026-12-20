// Pure, deterministic demo seed data. No randomness, no DB access.
// Dates are fixed ISO strings; scripts/seed.js converts them to Date objects.
// Free-plan slots follow tuitionRoutes.js semantics: slots are 1 and 2,
// a free tutor has at most 2 tuitions in total, and pro tutors have none.

export const DEMO_EMAIL_SUFFIX = "@mentorlagbe.demo";

function img(photoId) {
  return `https://images.unsplash.com/${photoId}?q=80&w=1200&auto=format&fit=crop`;
}

const tutors = [
  { name: "Arif Hasan", email: "tutor1@mentorlagbe.demo", role: "tutor", plan: "pro", phone: "+8801711000001", bio: "Mathematics tutor with 9 years of experience helping SSC and HSC students build strong foundations.", image: null, createdAt: "2026-01-05T09:00:00.000Z" },
  { name: "Nusrat Jahan", email: "tutor2@mentorlagbe.demo", role: "tutor", plan: "pro", phone: "+8801711000002", bio: "Science tutor specialising in Chemistry and Biology for SSC, HSC and A-Level students.", image: null, createdAt: "2026-01-06T09:00:00.000Z" },
  { name: "Tanvir Ahmed", email: "tutor3@mentorlagbe.demo", role: "tutor", plan: "pro", phone: "+8801711000003", bio: "English language tutor and IELTS coach helping students reach their target band scores.", image: null, createdAt: "2026-01-07T09:00:00.000Z" },
  { name: "Sharmin Akter", email: "tutor4@mentorlagbe.demo", role: "tutor", plan: "free", phone: "+8801711000004", bio: "ICT and Mathematics tutor for school students in Sylhet.", image: null, createdAt: "2026-01-08T09:00:00.000Z" },
  { name: "Rakibul Islam", email: "tutor5@mentorlagbe.demo", role: "tutor", plan: "free", phone: "+8801711000005", bio: "Programming and Physics tutor focused on HSC practical concepts and problem solving.", image: null, createdAt: "2026-01-09T09:00:00.000Z" },
  { name: "Farhana Rahman", email: "tutor6@mentorlagbe.demo", role: "tutor", plan: "free", phone: "+8801711000006", bio: "English and Mathematics tutor for Class 8 to HSC students.", image: null, createdAt: "2026-01-10T09:00:00.000Z" },
];

const students = [
  { name: "Mehedi Hasan", email: "student1@mentorlagbe.demo", role: "student", plan: "free", phone: "+8801811000011", bio: "SSC student preparing for board exams.", image: null, createdAt: "2026-01-12T09:00:00.000Z" },
  { name: "Priya Das", email: "student2@mentorlagbe.demo", role: "student", plan: "free", phone: "+8801811000012", bio: "HSC science student interested in online classes.", image: null, createdAt: "2026-01-13T09:00:00.000Z" },
  { name: "Sakib Chowdhury", email: "student3@mentorlagbe.demo", role: "student", plan: "pro", phone: "+8801811000013", bio: "University student learning programming and IELTS.", image: null, createdAt: "2026-01-14T09:00:00.000Z" },
  { name: "Anika Tabassum", email: "student4@mentorlagbe.demo", role: "student", plan: "free", phone: "+8801811000014", bio: "A-Level student looking for subject help.", image: null, createdAt: "2026-01-15T09:00:00.000Z" },
];

function t(tutor, rest) {
  return { tutorName: tutor.name, tutorEmail: tutor.email, ...rest };
}
const [t1, t2, t3, t4, t5, t6] = tutors;

const tuitions = [
  // --- 12 approved + active ---
  t(t1, { title: "SSC Higher Mathematics Crash Batch", subject: "Mathematics", classLevel: "SSC", mode: "Offline", location: "Dhanmondi, Dhaka", monthlyFee: 8000, daysPerWeek: 3, bannerImage: img("photo-1509228468518-180dd4864904"), description: "Complete SSC Higher Mathematics coverage with board-question practice, weekly tests and personal feedback on weak topics.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-01T09:00:00.000Z" }),
  t(t1, { title: "HSC Physics 1-on-1 Mentorship", subject: "Physics", classLevel: "HSC", mode: "Online", location: "Online", monthlyFee: 12000, daysPerWeek: 3, bannerImage: img("photo-1636466497217-26a8cbeaf0aa"), description: "One-to-one HSC Physics mentoring covering mechanics, optics and modern physics with problem-solving practice every week.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-02T09:00:00.000Z" }),
  t(t1, { title: "University Programming with C and Python", subject: "Programming", classLevel: "University", mode: "Online", location: "Online", monthlyFee: 15000, daysPerWeek: 2, bannerImage: img("photo-1516321318423-f06f85e504b3"), description: "Practical programming for undergraduates: C fundamentals, Python scripting, data structures basics and small project work.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-03T09:00:00.000Z" }),
  t(t2, { title: "SSC Chemistry Foundation Batch", subject: "Chemistry", classLevel: "SSC", mode: "Offline", location: "Chattogram", monthlyFee: 7000, daysPerWeek: 3, bannerImage: img("photo-1532094349884-543bc11b234d"), description: "Chemistry made simple for SSC students: periodic table, chemical equations, acids and bases, and organic chemistry basics.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-04T09:00:00.000Z" }),
  t(t2, { title: "HSC Biology Complete Course", subject: "Biology", classLevel: "HSC", mode: "Online", location: "Online", monthlyFee: 9000, daysPerWeek: 3, bannerImage: img("photo-1456513080510-7bf3a84b82f8"), description: "Full HSC Biology syllabus with diagrams, MCQ practice and revision tests tailored to the national curriculum.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-05T09:00:00.000Z" }),
  t(t2, { title: "IELTS Academic Intensive", subject: "IELTS", classLevel: "University", mode: "Online", location: "Online", monthlyFee: 18000, daysPerWeek: 4, bannerImage: img("photo-1434030216411-0b793f4b4173"), description: "Intensive IELTS Academic preparation with writing correction, speaking practice and weekly mock tests for all four modules.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-06T09:00:00.000Z" }),
  t(t3, { title: "A-Level English Language Support", subject: "English", classLevel: "A-Level", mode: "Online", location: "Online", monthlyFee: 14000, daysPerWeek: 2, bannerImage: img("photo-1488190211105-8b0e65b80b4e"), description: "A-Level English Language help with essay structure, comprehension strategies and past-paper practice.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-07T09:00:00.000Z" }),
  t(t3, { title: "HSC Accounting Batch", subject: "Accounting", classLevel: "HSC", mode: "Offline", location: "Uttara, Dhaka", monthlyFee: 6500, daysPerWeek: 3, bannerImage: img("photo-1454165804606-c3d57bc86b40"), description: "HSC Accounting with double-entry practice, financial statements and board exam question solving.", approvalStatus: "approved", isActive: true, createdAt: "2026-02-08T09:00:00.000Z" }),
  t(t4, { title: "Class 8-10 ICT Complete Course", subject: "ICT", classLevel: "Class 8-10", mode: "Offline", location: "Sylhet", monthlyFee: 4000, daysPerWeek: 2, bannerImage: img("photo-1509062522246-3755977927d7"), description: "ICT for Class 8-10 students covering number systems, HTML basics, programming concepts and database fundamentals.", approvalStatus: "approved", isActive: true, freePlanSlot: 1, createdAt: "2026-02-09T09:00:00.000Z" }),
  t(t4, { title: "SSC General Mathematics Batch", subject: "Mathematics", classLevel: "SSC", mode: "Offline", location: "Sylhet", monthlyFee: 5000, daysPerWeek: 3, bannerImage: img("photo-1509228468518-180dd4864904"), description: "SSC General Mathematics with step-by-step geometry, algebra and trigonometry practice plus monthly progress tests.", approvalStatus: "approved", isActive: true, freePlanSlot: 2, createdAt: "2026-02-10T09:00:00.000Z" }),
  t(t5, { title: "HSC ICT Programming Basics", subject: "Programming", classLevel: "HSC", mode: "Online", location: "Online", monthlyFee: 6000, daysPerWeek: 2, bannerImage: img("photo-1522202176988-66273c2fd55f"), description: "HSC ICT support including C programming, flowcharts and logic building for board practical exams.", approvalStatus: "approved", isActive: true, freePlanSlot: 1, createdAt: "2026-02-11T09:00:00.000Z" }),
  t(t5, { title: "Class 9-10 Physics Fundamentals", subject: "Physics", classLevel: "Class 8-10", mode: "Offline", location: "Rajshahi", monthlyFee: 4500, daysPerWeek: 2, bannerImage: img("photo-1636466497217-26a8cbeaf0aa"), description: "Physics fundamentals for Class 9-10: motion, force, light and electricity explained with everyday examples and numerical practice.", approvalStatus: "approved", isActive: true, freePlanSlot: 2, createdAt: "2026-02-12T09:00:00.000Z" }),
  // --- 2 pending + 1 rejected (admin testing) ---
  t(t1, { title: "A-Level Chemistry Revision Batch", subject: "Chemistry", classLevel: "A-Level", mode: "Offline", location: "Dhanmondi, Dhaka", monthlyFee: 16000, daysPerWeek: 2, bannerImage: img("photo-1532094349884-543bc11b234d"), description: "A-Level Chemistry revision batch focusing on physical and organic chemistry past papers. Awaiting admin approval.", approvalStatus: "pending", isActive: true, createdAt: "2026-02-13T09:00:00.000Z" }),
  t(t6, { title: "Class 8-10 English Grammar Batch", subject: "English", classLevel: "Class 8-10", mode: "Online", location: "Online", monthlyFee: 3500, daysPerWeek: 2, bannerImage: img("photo-1457369804613-52c61a468e7d"), description: "English grammar and writing for Class 8-10 students, covering tenses, voice change, narration and paragraph writing. Awaiting admin approval.", approvalStatus: "pending", isActive: true, freePlanSlot: 1, createdAt: "2026-02-14T09:00:00.000Z" }),
  t(t6, { title: "HSC Higher Mathematics Problem Solving", subject: "Mathematics", classLevel: "HSC", mode: "Online", location: "Online", monthlyFee: 5500, daysPerWeek: 2, bannerImage: img("photo-1497633762265-9d179a990aa6"), description: "Advanced HSC Higher Mathematics problem solving sessions. This listing was rejected during moderation review.", approvalStatus: "rejected", isActive: true, freePlanSlot: 2, createdAt: "2026-02-15T09:00:00.000Z" }),
];

export function tuitionKey(tuition) {
  return `${tuition.tutorEmail}::${tuition.title}`;
}

// Application templates: tuitionId/title/subject/fee/tutorEmail are resolved
// from the seeded tuition document by the seed script at insert time.
const applications = [
  { tuitionKey: tuitionKey(tuitions[0]), studentName: students[0].name, studentEmail: students[0].email, studentPhone: students[0].phone, preferredSchedule: "Saturday and Monday, 5-7pm", studentNote: "I want extra practice in geometry before the SSC board exam.", status: "accepted", appliedAt: "2026-02-20T09:00:00.000Z" },
  { tuitionKey: tuitionKey(tuitions[0]), studentName: students[1].name, studentEmail: students[1].email, studentPhone: students[1].phone, preferredSchedule: "Weekday evenings after 6pm", studentNote: "Looking for a small batch with weekly tests.", status: "pending", appliedAt: "2026-02-21T09:00:00.000Z" },
  { tuitionKey: tuitionKey(tuitions[2]), studentName: students[2].name, studentEmail: students[2].email, studentPhone: students[2].phone, preferredSchedule: "Friday morning, 10am-12pm", studentNote: "I want to build project-ready Python skills this semester.", status: "pending", appliedAt: "2026-02-22T09:00:00.000Z" },
  { tuitionKey: tuitionKey(tuitions[4]), studentName: students[3].name, studentEmail: students[3].email, studentPhone: students[3].phone, preferredSchedule: "Sunday and Tuesday, 4-6pm", studentNote: "Please share the chapter-wise revision plan.", status: "accepted", appliedAt: "2026-02-23T09:00:00.000Z" },
  { tuitionKey: tuitionKey(tuitions[5]), studentName: students[1].name, studentEmail: students[1].email, studentPhone: students[1].phone, preferredSchedule: "Monday to Thursday, 8-9:30pm", studentNote: "Targeting band 7.0 for my Canada study permit.", status: "rejected", appliedAt: "2026-02-24T09:00:00.000Z" },
  { tuitionKey: tuitionKey(tuitions[9]), studentName: students[0].name, studentEmail: students[0].email, studentPhone: students[0].phone, preferredSchedule: "Saturday morning, 9-11am", studentNote: "My younger brother needs SSC maths support.", status: "pending", appliedAt: "2026-02-25T09:00:00.000Z" },
];

export function buildSeedData() {
  return structuredClone({ tutors, students, tuitions, applications });
}
