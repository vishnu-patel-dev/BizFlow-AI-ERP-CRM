import mongoose from "mongoose";

const customerSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Customer name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"],
    },
    phone: {
      type: String,
      required: [true, "Phone number is required"],
      trim: true,
      match: [/^\+?[\d\s-]{7,15}$/, "Please enter a valid phone number"],
    },
    company: {
      type: String,
      trim: true,
      default: "",
    },
    gstNumber: {
      type: String,
      trim: true,
      default: "",
    },
    address: {
      line1: { type: String, trim: true, default: "" },
      city: { type: String, trim: true, default: "" },
      state: { type: String, trim: true, default: "" },
      country: { type: String, trim: true, default: "India" },
      pincode: { type: String, trim: true, default: "" },
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },
    totalOrders: {
      type: Number,
      default: 0,
    },
    totalSpent: {
      type: Number,
      default: 0,
    },
    notes: {
      type: String,
      trim: true,
      default: "",
    },
    // Which business/tenant this customer belongs to (multi-tenant ERP)
    business: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
    },
    // Linked portal login account (role: "customer"), if they've signed up
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  { timestamps: true }
);

customerSchema.index({ name: "text", email: "text", company: "text" });
// Unique per business, not globally — two different businesses can each
// have a customer at the same email address.
customerSchema.index({ email: 1, business: 1 }, { unique: true });

const Customer = mongoose.model("Customer", customerSchema);

export default Customer;
