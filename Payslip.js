import mongoose from "mongoose";

const lineSchema = new mongoose.Schema(
  { label: { type: String, required: true, trim: true, maxlength: 60 }, amount: { type: Number, required: true, min: 0 } },
  { _id: false }
);

// One payslip per employee per month (unique index), built from the employee's
// salary + attendance + approved leave. Money flow: draft → approved → paid.
// "paid" posts a "Salaries" expense to Finance exactly once.
const payslipSchema = new mongoose.Schema(
  {
    business: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true, index: true },
    employee: { type: mongoose.Schema.Types.ObjectId, ref: "Employee", required: true },
    user: { type: mongoose.Schema.Types.ObjectId, ref: "User" }, // the employee's login (to show them their own slips)
    month: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ }, // YYYY-MM

    // snapshot at generation time (so a later edit/rename doesn't rewrite history)
    employeeName: { type: String, required: true },
    designation: { type: String },
    department: { type: String },

    daysInMonth: { type: Number, required: true },
    employedDays: { type: Number, required: true }, // days of the month the person was employed (joiners mid-month)
    baseSalary: { type: Number, required: true, min: 0 }, // full monthly salary
    basicPay: { type: Number, required: true, min: 0 }, // baseSalary × employedDays / daysInMonth

    absentDays: { type: Number, default: 0 },
    halfDays: { type: Number, default: 0 },
    unpaidLeaveDays: { type: Number, default: 0 },
    unpaidDays: { type: Number, default: 0 }, // absent + ½ half-days + unpaid leave
    unpaidDeduction: { type: Number, default: 0 },

    allowances: { type: [lineSchema], default: [] }, // bonus, overtime, allowance …
    deductions: { type: [lineSchema], default: [] }, // tax, advance recovery …

    grossPay: { type: Number, required: true, min: 0 },
    totalDeductions: { type: Number, required: true, min: 0 },
    netPay: { type: Number, required: true, min: 0 },

    status: { type: String, enum: ["draft", "approved", "paid", "cancelled"], default: "draft" },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    approvedAt: { type: Date },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    paidAt: { type: Date },
    paymentMethod: { type: String, enum: ["cash", "bank_transfer", "upi", "cheque", "other"] },
    reference: { type: String, trim: true, maxlength: 100 },
    transaction: { type: mongoose.Schema.Types.ObjectId, ref: "Transaction" },
    cancelReason: { type: String, maxlength: 200 },
    notes: { type: String, trim: true, maxlength: 300 },
    generatedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

payslipSchema.index({ business: 1, employee: 1, month: 1 }, { unique: true });
payslipSchema.index({ business: 1, month: 1, status: 1 });
payslipSchema.index({ user: 1, month: -1 });

const Payslip = mongoose.model("Payslip", payslipSchema);
export default Payslip;
