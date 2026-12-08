import mongoose from "mongoose";

const businessSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Business name is required"],
      trim: true,
    },
    ownerName: {
      type: String,
      required: [true, "Owner name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      trim: true,
      lowercase: true,
      unique: true,
      match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"],
    },
    phone: {
      type: String,
      trim: true,
      default: "",
      validate: {
        validator: (v) => !v || /^\+?[\d\s-]{7,15}$/.test(v),
        message: "Please enter a valid phone number",
      },
    },
    businessType: {
      type: String,
      trim: true,
      default: "Other",
    },
    gstNumber: {
      type: String,
      trim: true,
      default: "",
    },
    address: {
      type: String,
      trim: true,
      default: "",
    },
    plan: {
      type: String,
      enum: ["starter", "professional", "enterprise"],
      default: "starter",
    },
    // Billing cycle for the current plan — drives how planExpiryDate is
    // calculated (1 month vs 1 year from planStartDate).
    billingCycle: {
      type: String,
      enum: ["monthly", "yearly"],
      default: "monthly",
    },
    planStartDate: {
      type: Date,
      default: Date.now,
    },
    // Auto-calculated from planStartDate + billingCycle (see pre-save hook
    // below) unless explicitly overridden by Super Admin.
    planExpiryDate: {
      type: Date,
    },
    // Tracks which planExpiryDate we last sent an "expiring soon" alert
    // for, so the scheduled check (see utils/planExpiry.js) doesn't spam
    // the same alert every run — only fires again after a renewal moves
    // planExpiryDate forward.
    planExpiryNotifiedFor: {
      type: Date,
      default: null,
    },
    // Subscription details tracked by Super Admin (controlled onboarding).
    planAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    paymentStatus: {
      type: String,
      enum: ["paid", "pending", "overdue"],
      default: "paid",
    },
    // Last expiry-reminder stage already sent for the current period
    // (30, 15, 7, 1 days before, or 0 = expired). Reset on renewal.
    planReminderStage: {
      type: Number,
      default: null,
    },
    status: {
      type: String,
      enum: ["active", "suspended"],
      default: "active",
    },
    // Who may do what with customer payments (Owner can always do everything).
    // Employees get payment access only through an explicit per-user grant.
    paymentSettings: {
      managerCanRecord: { type: Boolean, default: true },
      managerCanApprove: { type: Boolean, default: true },
      managerCanRefund: { type: Boolean, default: false },
      salesExecCanRecord: { type: Boolean, default: true },
      // When true, payments recorded by anyone except the Owner wait as
      // "pending" until the Owner (or an approving Manager) verifies them.
      requireApproval: { type: Boolean, default: false },
    },
  },
  { timestamps: true }
);

// Keep planExpiryDate in sync whenever the plan, its billing cycle, or its
// start date changes — 1 month out for "monthly", 1 year out for "yearly".
businessSchema.pre("save", function (next) {
  if (
    this.isModified("billingCycle") ||
    this.isModified("planStartDate") ||
    this.isModified("plan") ||
    (this.isNew && !this.planExpiryDate)
  ) {
    const start = this.planStartDate || new Date();
    const expiry = new Date(start);
    if (this.billingCycle === "yearly") {
      expiry.setFullYear(expiry.getFullYear() + 1);
    } else {
      expiry.setMonth(expiry.getMonth() + 1);
    }
    this.planExpiryDate = expiry;
  }
  next();
});

const Business = mongoose.model("Business", businessSchema);

export default Business;
