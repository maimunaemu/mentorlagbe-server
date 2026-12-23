import assert from "node:assert/strict";
import { createServer } from "node:http";
import { test } from "node:test";
import express from "express";
import { ObjectId } from "mongodb";
import { requireRole } from "../src/middleware/auth.js";
import { createPaymentRoutes } from "../src/routes/paymentRoutes.js";

function matches(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    if (v instanceof ObjectId || doc[k] instanceof ObjectId) return String(doc[k]) === String(v);
    return doc[k] === v;
  });
}

class FakeCollection {
  constructor(docs = []) { this.documents = docs; }
  async findOne(filter) { return this.documents.find((d) => matches(d, filter)) || null; }
  async insertOne(doc) {
    if (doc.stripeSessionId && this.documents.some((d) => d.stripeSessionId === doc.stripeSessionId)) {
      const e = new Error("dup"); e.code = 11000; throw e;
    }
    const inserted = { ...doc, _id: new ObjectId() };
    this.documents.push(inserted);
    return { insertedId: inserted._id };
  }
  async updateOne(filter, update) {
    const doc = this.documents.find((d) => matches(d, filter));
    if (!doc) return { matchedCount: 0 };
    Object.assign(doc, update.$set);
    return { matchedCount: 1 };
  }
}

function makeUser(overrides = {}) {
  return { authUserId: "auth-tutor", email: "tutor@example.invalid", name: "Tutor A", role: "tutor", plan: "free", ...overrides };
}

function paidSession(overrides = {}) {
  return {
    id: "cs_test_1",
    payment_status: "paid",
    amount_total: 1500,
    currency: "usd",
    payment_intent: "pi_123",
    customer_email: "tutor@example.invalid",
    metadata: { userEmail: "tutor@example.invalid", userRole: "tutor", planName: "Pro Tutor" },
    ...overrides,
  };
}

function fakeStripe({ retrieveSession } = {}) {
  const created = [];
  return {
    created,
    checkout: {
      sessions: {
        create: async (params) => { created.push(params); return { id: "cs_test_1", url: "https://checkout.stripe.com/pay/cs_test_1" }; },
        retrieve: async () => retrieveSession || paidSession(),
      },
    },
    webhooks: {
      constructEvent: (payload, sig) => {
        if (sig !== "valid-sig") throw new Error("bad signature");
        return { type: "checkout.session.completed", data: { object: paidSession() } };
      },
    },
  };
}

async function createHarness({ users, stripe } = {}) {
  const usersCollection = new FakeCollection(users || [makeUser()]);
  const paymentsCollection = new FakeCollection();
  const tokens = new Map(usersCollection.documents.map((u) => [`test-${u.authUserId}`, u]));
  const authenticate = (req, res, next) => {
    const token = req.get("authorization")?.replace(/^Bearer\s+/i, "");
    const user = tokens.get(token);
    if (!user) return res.status(401).json({ success: false, message: "Authentication is required." });
    req.auth = { userId: user.authUserId, role: user.role, email: user.email };
    return next();
  };
  const app = express();
  // Mount before express.json(), exactly like server.js (webhook needs raw body).
  app.use("/api/payments", createPaymentRoutes({
    stripe: stripe === undefined ? fakeStripe() : stripe,
    webhookSecret: "whsec_test",
    clientUrl: "https://client.example.test",
    usersCollection,
    paymentsCollection,
    authenticate,
    requireRole,
  }));
  app.use(express.json());
  const server = createServer(app);
  server.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  return {
    usersCollection, paymentsCollection,
    baseUrl: `http://127.0.0.1:${server.address().port}/api/payments`,
    close: () => new Promise((res, rej) => server.close((e) => (e ? rej(e) : res()))),
  };
}

async function req(h, method, path, { token, body, headers } = {}) {
  const hdrs = { ...(headers || {}) };
  if (body !== undefined && typeof body === "string") hdrs["content-type"] = "application/json";
  else if (body !== undefined) hdrs["content-type"] = "application/json";
  if (token) hdrs.authorization = `Bearer ${token}`;
  const res = await fetch(`${h.baseUrl}${path}`, { method, headers: hdrs, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
  const text = await res.text();
  let parsed; try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

test("checkout creates tutor session with correct price/metadata/urls", async (t) => {
  const stripe = fakeStripe();
  const h = await createHarness({ stripe }); t.after(() => h.close());
  const r = await req(h, "POST", "/checkout", { token: "test-auth-tutor", body: {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.url, "https://checkout.stripe.com/pay/cs_test_1");
  const p = stripe.created[0];
  assert.equal(p.mode, "payment");
  assert.equal(p.customer_email, "tutor@example.invalid");
  assert.equal(p.line_items[0].price_data.unit_amount, 1500);
  assert.equal(p.line_items[0].price_data.currency, "usd");
  assert.equal(p.line_items[0].price_data.product_data.name, "MentorLagbe Pro Tutor");
  assert.deepEqual(p.metadata, { userEmail: "tutor@example.invalid", userRole: "tutor", planName: "Pro Tutor" });
  assert.equal(p.success_url, "https://client.example.test/payment/success?session_id={CHECKOUT_SESSION_ID}");
  assert.equal(p.cancel_url, "https://client.example.test/payment/cancel");
});

test("checkout creates student session at $10", async (t) => {
  const stripe = fakeStripe();
  const student = makeUser({ authUserId: "auth-student", email: "student@example.invalid", name: "Student", role: "student" });
  const h = await createHarness({ users: [student], stripe }); t.after(() => h.close());
  const r = await req(h, "POST", "/checkout", { token: "test-auth-student", body: { amount: 1 } });
  assert.equal(r.status, 200);
  assert.equal(stripe.created[0].line_items[0].price_data.unit_amount, 1000);
  assert.equal(stripe.created[0].line_items[0].price_data.product_data.name, "MentorLagbe Pro Student");
  assert.equal(stripe.created[0].metadata.planName, "Pro Student");
});

test("admin checkout is 403 and already-pro is 409", async (t) => {
  const admin = makeUser({ authUserId: "auth-admin", role: "admin", email: "admin@example.invalid" });
  const pro = makeUser({ authUserId: "auth-pro", plan: "pro", email: "pro@example.invalid" });
  const h = await createHarness({ users: [admin, pro] }); t.after(() => h.close());
  assert.equal((await req(h, "POST", "/checkout", { token: "test-auth-admin", body: {} })).status, 403);
  const r = await req(h, "POST", "/checkout", { token: "test-auth-pro", body: {} });
  assert.equal(r.status, 409);
  assert.match(r.body.message, /already/i);
  assert.equal((await req(h, "POST", "/checkout", { body: {} })).status, 401);
});

test("webhook signature failure is 400", async (t) => {
  const h = await createHarness(); t.after(() => h.close());
  const r = await req(h, "POST", "/webhook", { body: JSON.stringify({}), headers: { "stripe-signature": "bad" } });
  assert.equal(r.status, 400);
});

test("webhook success creates payment and upgrades plan; duplicate is idempotent", async (t) => {
  const h = await createHarness(); t.after(() => h.close());
  const payload = JSON.stringify({ type: "checkout.session.completed" });
  const r1 = await req(h, "POST", "/webhook", { body: payload, headers: { "stripe-signature": "valid-sig" } });
  assert.equal(r1.status, 200);
  assert.equal(h.paymentsCollection.documents.length, 1);
  const p = h.paymentsCollection.documents[0];
  assert.equal(p.userEmail, "tutor@example.invalid");
  assert.equal(p.userName, "Tutor A");
  assert.equal(p.userRole, "tutor");
  assert.equal(p.planName, "Pro Tutor");
  assert.equal(p.amount, 15);
  assert.equal(p.transactionId, "pi_123");
  assert.equal(p.stripeSessionId, "cs_test_1");
  assert.equal(p.paymentStatus, "paid");
  assert.equal(h.usersCollection.documents[0].plan, "pro");

  const r2 = await req(h, "POST", "/webhook", { body: payload, headers: { "stripe-signature": "valid-sig" } });
  assert.equal(r2.status, 200);
  assert.equal(h.paymentsCollection.documents.length, 1);
});

test("verify succeeds for owner, 403 for foreign session, fails when unpaid", async (t) => {
  const h = await createHarness(); t.after(() => h.close());
  const ok = await req(h, "GET", "/verify?session_id=cs_test_1", { token: "test-auth-tutor" });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.plan, "pro");
  assert.equal(h.usersCollection.documents[0].plan, "pro");
  assert.equal(h.paymentsCollection.documents.length, 1);

  const foreign = paidSession({ metadata: { userEmail: "other@example.invalid", userRole: "tutor", planName: "Pro Tutor" }, customer_email: "other@example.invalid" });
  const h2 = await createHarness({ stripe: fakeStripe({ retrieveSession: foreign }) }); t.after(() => h2.close());
  assert.equal((await req(h2, "GET", "/verify?session_id=cs_test_1", { token: "test-auth-tutor" })).status, 403);
  assert.equal(h2.usersCollection.documents[0].plan, "free");

  const unpaid = paidSession({ payment_status: "unpaid" });
  const h3 = await createHarness({ stripe: fakeStripe({ retrieveSession: unpaid }) }); t.after(() => h3.close());
  const r3 = await req(h3, "GET", "/verify?session_id=cs_test_1", { token: "test-auth-tutor" });
  assert.ok([402, 409].includes(r3.status));
  assert.equal(h3.usersCollection.documents[0].plan, "free");
});

test("unconfigured stripe returns 503 on checkout", async (t) => {
  const h = await createHarness({ stripe: null }); t.after(() => h.close());
  const r = await req(h, "POST", "/checkout", { token: "test-auth-tutor", body: {} });
  assert.equal(r.status, 503);
});
