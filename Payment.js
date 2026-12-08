import mongoose from "mongoose";

// The payment LEDGER. Every rupee that is received, refunded, reversed or
// attempted against an invoice is a row here — Sale.amountPaid / paymentStatus
// are only a denormalised cache that is updated atomically together with it.
//
//   type "payment"  money received from the customer
//   type "refund"   money returned to the customer (refundOf → original payment)
//
//   status "succeeded"  counted in Sale.amountPaid
//          "pending"    recorded by staff who need approval — NOT counted yet
//          "failed"     gateway failure / rejected by approver — never counted
//          "cancelled"  voided after the fact (reason + who in `voidedBy`)
const paymentSchema = new mongoose.Schema(
  {
    business: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true, index: true },
    sale: { type: mongoose.Schema.Types.ObjectId, ref: "Sale", required: true, index: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", index: true },
    invoiceNumber: { type: String },

    receiptNumber: { type: String },
    type: { type: String, enum: ["payment", "refund"], default: "payment", required: true },
    status: {
      type: String,
      enum: ["succeeded", "pending", "failed", "cancelled"],
      default: "succeeded",
      required: true,
    },
    amount: { type: Number, required: true, min: [0.01, "Amount must be greater than 0"] },
    method: {
      type: String,
      enum: ["cash", "upi", "card", "bank_transfer", "cheque", "online", "other"],
      required: true,
    },
    // Bank / UPI / cheque reference entered by staff (unique per business+method
    // while the payment counts, so the same transfer can't be recorded twice).
    reference: { type: String, trim: true },
    note: { type: String, trim: true, maxlength: 300 },
    paidAt: { type: Date, default: Date.now },

    // Online gateway data. paymentId is globally unique → the same gateway
    // payment can never be applied twice (verify endpoint + webhook race).
    gateway: {
      provider: { type: String },
      orderId: { type: String },
      paymentId: { type: String },
    },
    // If a gateway charged more than the invoice still owed (e.g. cash was
    // recorded meanwhile), the excess is recorded here and must be refunded.
    excessAmount: { type: Number, default: 0 },
    failReason: { type: String },

    // Refund bookkeeping
    refundOf: { type: mongoose.Schema.Types.ObjectId, ref: "Payment" },
    refundedTotal: { type: Number, default: 0 }, // on a payment: sum of refunds issued against it
    reason: { type: String, trim: true, maxlength: 300 }, // refund / void reason

    receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    receivedByRole: { type: String },
    approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    approvedAt: { type: Date },
    voidedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
    voidedAt: { type: Date },

    // Linked Finance entry (income for payments, expense for refunds)
    transaction: { type: mongoose.Schema.Types.ObjectId, ref: "Transaction" },
    // Optional client-supplied key so a double-clicked / retried request is recorded once.
    idempotencyKey: { type: String },
    // Created by the migration from pre-ledger Sale.amountPaid data.
    legacyImport: { type: Boolean, default: false },
  },
  { timestamps: true }
);

paymentSchema.index({ business: 1, paidAt: -1 });
paymentSchema.index({ business: 1, status: 1, type: 1 });
paymentSchema.index({ business: 1, receiptNumber: 1 }, { unique: true, partialFilterExpression: { receiptNumber: { $type: "string" } } });
paymentSchema.index({ "gateway.paymentId": 1 }, { unique: true, partialFilterExpression: { "gateway.paymentId": { $type: "string" } } });
paymentSchema.index(
  { business: 1, method: 1, reference: 1 },
  {
    unique: true,
    partialFilterExpression: { reference: { $type: "string" }, type: "payment", status: { $in: ["succeeded", "pending"] } },
  }
);
paymentSchema.index(
  { business: 1, idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: "string" } } }
);

const Payment = mongoose.model("Payment", paymentSchema);

export default Payment;
