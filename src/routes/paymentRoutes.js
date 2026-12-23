import { Router } from "express";
import express from "express";
import { logDatabaseError } from "../config/db.js";

const PLAN_BY_ROLE = {
  tutor: { amount: 15, planName: "Pro Tutor", productName: "MentorLagbe Pro Tutor" },
  student: { amount: 10, planName: "Pro Student", productName: "MentorLagbe Pro Student" },
};

function notConfigured(res) {
  return res.status(503).json({ success: false, message: "Payments are not configured." });
}

export function createPaymentRoutes({
  stripe,
  webhookSecret,
  clientUrl,
  usersCollection,
  paymentsCollection,
  authenticate,
  requireRole,
}) {
  const router = Router();
  const requireStudentOrTutor = requireRole("student", "tutor");
  if (typeof clientUrl !== "string" || !clientUrl.trim()) {
    throw new Error("CLIENT_URL is required for payment redirect URLs.");
  }
  const baseUrl = clientUrl.trim().replace(/\/+$/, "");

  async function fulfillCheckoutSession(session) {
    const metadata = session.metadata || {};
    const email = (
      metadata.userEmail ||
      session.customer_email ||
      session.customer_details?.email ||
      ""
    ).trim();

    let user = null;
    if (email) {
      user = await usersCollection.findOne({ email });
    }

    const userRole = metadata.userRole || user?.role || "student";
    const planInfo = PLAN_BY_ROLE[userRole] || PLAN_BY_ROLE.student;
    const planName = metadata.planName || planInfo.planName;
    const amount =
      typeof session.amount_total === "number"
        ? session.amount_total / 100
        : planInfo.amount;
    const currency = (session.currency || "usd").toUpperCase();
    const paymentIntent = session.payment_intent;
    const transactionId =
      typeof paymentIntent === "string"
        ? paymentIntent
        : paymentIntent?.id || session.id;

    const ensurePro = async () => {
      if (email) {
        await usersCollection.updateOne({ email }, { $set: { plan: "pro" } });
      }
    };

    const existing = await paymentsCollection.findOne({ stripeSessionId: session.id });
    if (existing) {
      await ensurePro();
      return existing;
    }

    const doc = {
      userEmail: email,
      userName: user?.name || metadata.userName || "",
      userRole,
      planName,
      amount,
      currency,
      transactionId,
      stripeSessionId: session.id,
      paymentStatus: "paid",
      paidAt: new Date(),
    };

    try {
      await paymentsCollection.insertOne(doc);
    } catch (error) {
      if (error?.code !== 11000) throw error;
      // Race: another delivery inserted first. Still ensure pro below.
    }
    await ensurePro();
    return doc;
  }

  router.post("/checkout", authenticate, requireStudentOrTutor, async (req, res) => {
    if (!stripe) return notConfigured(res);
    try {
      let user =
        (await usersCollection.findOne({ authUserId: req.auth.userId })) ||
        (req.auth.email ? await usersCollection.findOne({ email: req.auth.email }) : null);
      if (!user) {
        return res.status(404).json({ success: false, message: "User profile not found." });
      }
      if (user.plan === "pro") {
        return res.status(409).json({
          success: false,
          message: "You already have the Pro plan.",
        });
      }
      const role = req.auth.role;
      const planInfo = PLAN_BY_ROLE[role];
      if (!planInfo) {
        return res.status(403).json({ success: false, message: "This plan is not available for your role." });
      }
      const email = user.email || req.auth.email;
      const session = await stripe.checkout.sessions.create({
        mode: "payment",
        customer_email: email,
        line_items: [
          {
            price_data: {
              currency: "usd",
              unit_amount: planInfo.amount * 100,
              product_data: { name: planInfo.productName },
            },
            quantity: 1,
          },
        ],
        metadata: {
          userEmail: email,
          userRole: role,
          planName: planInfo.planName,
        },
        success_url: `${baseUrl}/payment/success?session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${baseUrl}/payment/cancel`,
      });
      return res.status(200).json({ success: true, url: session.url, sessionId: session.id });
    } catch (error) {
      logDatabaseError("Stripe checkout session creation failed.", error);
      return res.status(502).json({ success: false, message: "Failed to create checkout session." });
    }
  });

  router.post(
    "/webhook",
    express.raw({ type: "application/json" }),
    async (req, res) => {
      if (!stripe || !webhookSecret) return notConfigured(res);
      const signature = req.get("stripe-signature");
      let event;
      try {
        const payload = Buffer.isBuffer(req.body) ? req.body : Buffer.from(JSON.stringify(req.body || {}));
        event = stripe.webhooks.constructEvent(payload, signature, webhookSecret);
      } catch (error) {
        return res.status(400).json({ success: false, message: "Webhook signature verification failed." });
      }
      try {
        if (event.type === "checkout.session.completed") {
          const session = event.data.object;
          if (session?.payment_status === "paid") {
            await fulfillCheckoutSession(session);
          }
        }
        return res.status(200).json({ success: true, received: true });
      } catch (error) {
        logDatabaseError("Stripe webhook fulfilment failed.", error);
        return res.status(500).json({ success: false, message: "Webhook processing failed." });
      }
    },
  );

  router.get("/verify", authenticate, requireStudentOrTutor, async (req, res) => {
    if (!stripe) return notConfigured(res);
    const sessionId = req.query.session_id;
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      return res.status(400).json({ success: false, message: "session_id is required." });
    }
    try {
      const session = await stripe.checkout.sessions.retrieve(sessionId.trim());
      const ownerEmail = (
        session.metadata?.userEmail ||
        session.customer_email ||
        session.customer_details?.email ||
        ""
      ).trim().toLowerCase();
      if (!ownerEmail || ownerEmail !== (req.auth.email || "").trim().toLowerCase()) {
        return res.status(403).json({
          success: false,
          message: "This payment session does not belong to you.",
        });
      }
      if (session.payment_status !== "paid") {
        return res.status(402).json({
          success: false,
          message: "Payment has not been completed for this session.",
        });
      }
      await fulfillCheckoutSession(session);
      return res.status(200).json({ success: true, plan: "pro" });
    } catch (error) {
      if (error?.statusCode === 404 || error?.code === "resource_missing" || /no such/i.test(error?.message || "")) {
        return res.status(404).json({ success: false, message: "Checkout session not found." });
      }
      logDatabaseError("Stripe checkout verification failed.", error);
      return res.status(502).json({ success: false, message: "Failed to verify payment." });
    }
  });

  return router;
}
