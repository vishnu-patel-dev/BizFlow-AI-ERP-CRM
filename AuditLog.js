import mongoose from "mongoose";

// Lightweight, append-only trail of security-relevant events. We deliberately
// keep this schema loose (a free-form `meta` bag) rather than one field per
// possible event, since audit events are heterogeneous by nature.
const auditLogSchema = new mongoose.Schema(
  {
    business: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    action: {
      type: String,
      required: true,
      // e.g. "login", "login_failed", "password_changed",
      // "password_reset_requested", "password_reset_completed",
      // "employee_login_created", "sale_cancelled", "user_deactivated"
    },
    targetType: {
      type: String,
      default: "",
      // e.g. "User", "Sale", "Employee"
    },
    targetId: {
      type: mongoose.Schema.Types.ObjectId,
    },
    ip: {
      type: String,
      default: "",
    },
    meta: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  { timestamps: true }
);

auditLogSchema.index({ business: 1, createdAt: -1 });
auditLogSchema.index({ user: 1, createdAt: -1 });

const AuditLog = mongoose.model("AuditLog", auditLogSchema);

export default AuditLog;
