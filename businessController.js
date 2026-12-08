import crypto from "crypto";
import User from "../models/User.js";
import logAudit from "../utils/audit.js";
import Business from "../models/Business.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { escapeRegex } from "../utils/sanitize.js";
import { issueOtp } from "../utils/otp.js";

// @desc    Get the current user's business settings
// @route   GET /api/business/me
// @access  Private (business_owner, super_admin)
export const getMyBusiness = asyncHandler(async (req, res) => {
  if (!req.user.business) {
    res.status(404);
    throw new Error("No business is linked to this account");
  }

  const business = await Business.findById(req.user.business);
  if (!business) {
    res.status(404);
    throw new Error("Business not found");
  }

  res.status(200).json({ success: true, data: business });
});

// @desc    Update the current user's business settings
// @route   PUT /api/business/me
// @access  Private (business_owner, super_admin)
export const updateMyBusiness = asyncHandler(async (req, res) => {
  if (!req.user.business) {
    res.status(404);
    throw new Error("No business is linked to this account");
  }

  const allowedFields = [
    "name",
    "ownerName",
    "phone",
    "businessType",
    "gstNumber",
    "address",
  ];
  const updates = {};
  for (const field of allowedFields) {
    if (req.body[field] !== undefined) updates[field] = req.body[field];
  }

  const business = await Business.findByIdAndUpdate(req.user.business, updates, {
    new: true,
    runValidators: true,
  });

  if (!business) {
    res.status(404);
    throw new Error("Business not found");
  }

  res.status(200).json({ success: true, data: business });
});

// @desc    Change a business's plan/billing cycle (renews the plan period —
//          resets planStartDate to now and recalculates planExpiryDate)
// @route   PUT /api/business/:id/plan
// @access  Private (super_admin only)
// @body    { plan: "starter"|"professional"|"enterprise", billingCycle: "monthly"|"yearly" }
export const updateBusinessPlan = asyncHandler(async (req, res) => {
  const { plan, billingCycle, planAmount, paymentStatus } = req.body;

  if (!["starter", "professional", "enterprise"].includes(plan)) {
    res.status(400);
    throw new Error("Plan must be 'starter', 'professional', or 'enterprise'");
  }
  if (!["monthly", "yearly"].includes(billingCycle)) {
    res.status(400);
    throw new Error("Billing cycle must be 'monthly' or 'yearly'");
  }

  const business = await Business.findById(req.params.id);
  if (!business) {
    res.status(404);
    throw new Error("Business not found");
  }

  business.plan = plan;
  business.billingCycle = billingCycle;
  // Treat every plan change as a fresh renewal starting today; the
  // pre-save hook recalculates planExpiryDate from this new start date.
  business.planStartDate = new Date();
  // Clear so the expiry-warning job can notify again ahead of this new date.
  business.planExpiryNotifiedFor = null;
  business.planReminderStage = null;
  if (planAmount !== undefined && Number(planAmount) >= 0) business.planAmount = Number(planAmount);
  if (["paid", "pending", "overdue"].includes(paymentStatus)) business.paymentStatus = paymentStatus;

  await business.save();

  res.status(200).json({ success: true, data: business });
});

// @desc    Get every business on the platform (search + pagination)
// @route   GET /api/business?search=&status=&plan=&page=&limit=
// @access  Private (super_admin only)
export const getAllBusinesses = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";
  const plan = req.query.plan || "";

  const query = {};
  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { ownerName: { $regex: escapeRegex(search), $options: "i" } },
      { email: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }
  if (status) query.status = status;
  if (plan) query.plan = plan;

  const total = await Business.countDocuments(query);

  const businesses = await Business.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: businesses.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: businesses,
  });
});

// @desc    Suspend or reactivate a business (locks out every user in it)
// @route   PUT /api/business/:id/status
// @access  Private (super_admin only)
// @body    { status: "active" | "suspended" }
export const updateBusinessStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;

  if (!["active", "suspended"].includes(status)) {
    res.status(400);
    throw new Error("Status must be 'active' or 'suspended'");
  }

  const business = await Business.findByIdAndUpdate(
    req.params.id,
    { status },
    { new: true, runValidators: true }
  );

  if (!business) {
    res.status(404);
    throw new Error("Business not found");
  }

  res.status(200).json({ success: true, data: business });
});

const generateTempPassword = () =>
  // 10 chars, mixed case + digits; always satisfies typical password rules.
  `Biz${crypto.randomBytes(5).toString("base64url").replace(/[-_]/g, "x")}9`;

// @desc    Controlled onboarding — Super Admin provisions a new business and
//          its Business Owner login in one step. The owner gets a temporary
//          password and must change it on first login.
// @route   POST /api/business
// @access  Private (super_admin only)
// @body    { businessName, ownerName, email, phone, businessType, gstNumber, address,
//            plan, billingCycle, planAmount, paymentStatus }
export const createBusinessWithOwner = asyncHandler(async (req, res) => {
  const {
    businessName,
    ownerName,
    email,
    phone,
    businessType,
    gstNumber,
    address,
    plan = "starter",
    billingCycle = "monthly",
    planAmount = 0,
    paymentStatus = "paid",
  } = req.body;

  if (!businessName || !ownerName || !email) {
    res.status(400);
    throw new Error("Business name, owner name and owner email are required");
  }
  if (!["starter", "professional", "enterprise"].includes(plan)) {
    res.status(400);
    throw new Error("Plan must be 'starter', 'professional', or 'enterprise'");
  }
  if (!["monthly", "yearly"].includes(billingCycle)) {
    res.status(400);
    throw new Error("Billing cycle must be 'monthly' or 'yearly'");
  }

  const normalizedEmail = String(email).toLowerCase().trim();
  if (await User.findOne({ email: normalizedEmail })) {
    res.status(409);
    throw new Error("An account with this email already exists");
  }
  if (await Business.findOne({ email: normalizedEmail })) {
    res.status(409);
    throw new Error("A business with this email already exists");
  }

  const tempPassword = generateTempPassword();

  const business = await Business.create({
    name: businessName,
    ownerName,
    email: normalizedEmail,
    phone,
    businessType,
    gstNumber,
    address,
    plan,
    billingCycle,
    planAmount: Math.max(0, Number(planAmount) || 0),
    paymentStatus: ["paid", "pending", "overdue"].includes(paymentStatus) ? paymentStatus : "paid",
    planStartDate: new Date(),
  });

  const owner = await User.create({
    name: ownerName,
    email: normalizedEmail,
    phone,
    password: tempPassword,
    role: "business_owner",
    business: business._id,
    mustChangePassword: true,
    emailVerified: false,
  });

  try {
    await issueOtp(owner, "email");
  } catch (error) {
    await Promise.all([
      User.deleteOne({ _id: owner._id }),
      Business.deleteOne({ _id: business._id }),
    ]);
    throw error;
  }

  await logAudit({
    business: business._id,
    user: req.user._id,
    action: "business_provisioned",
    targetType: "Business",
    targetId: business._id,
    ip: req.ip,
    meta: { plan, billingCycle },
  });

  // Temporary credentials are returned ONCE to the Super Admin so they can
  // hand them to the owner. Only the bcrypt hash is stored.
  res.status(201).json({
    success: true,
    requiresVerification: true,
    data: {
      business,
      owner: { _id: owner._id, name: owner.name, email: owner.email },
      credentials: { email: normalizedEmail, temporaryPassword: tempPassword },
    },
  });
});

// @desc    Subscription overview for Super Admin — per-business plan,
//          amount, start/expiry, days remaining and a computed state,
//          plus platform-level totals.
// @route   GET /api/business/subscriptions
// @access  Private (super_admin only)
export const getSubscriptions = asyncHandler(async (req, res) => {
  const businesses = await Business.find({}).sort({ planExpiryDate: 1 });
  const now = Date.now();
  const DAY = 24 * 60 * 60 * 1000;

  const rows = businesses.map((b) => {
    const daysRemaining = b.planExpiryDate
      ? Math.ceil((new Date(b.planExpiryDate).getTime() - now) / DAY)
      : null;
    let state = "active";
    if (b.status === "suspended") state = "suspended";
    else if (daysRemaining !== null && daysRemaining < 0) state = "expired";
    else if (daysRemaining !== null && daysRemaining <= 7) state = "expiring_soon";
    return {
      id: b._id,
      business: b.name,
      owner: b.ownerName,
      email: b.email,
      plan: b.plan,
      billingCycle: b.billingCycle,
      planAmount: b.planAmount,
      paymentStatus: b.paymentStatus,
      planStartDate: b.planStartDate,
      planExpiryDate: b.planExpiryDate,
      daysRemaining,
      state,
    };
  });

  const summary = {
    total: rows.length,
    active: rows.filter((r) => r.state === "active").length,
    expiringSoon: rows.filter((r) => r.state === "expiring_soon").length,
    expired: rows.filter((r) => r.state === "expired").length,
    suspended: rows.filter((r) => r.state === "suspended").length,
    pendingPayments: rows.filter((r) => r.paymentStatus !== "paid").length,
    recurringRevenue: rows
      .filter((r) => r.state !== "expired" && r.state !== "suspended")
      .reduce((s, r) => s + (r.billingCycle === "yearly" ? r.planAmount / 12 : r.planAmount), 0),
  };

  res.status(200).json({ success: true, data: { summary, subscriptions: rows } });
});
