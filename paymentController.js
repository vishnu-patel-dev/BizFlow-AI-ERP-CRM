import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import Payment from "../models/Payment.js";
import Sale from "../models/Sale.js";
import Customer from "../models/Customer.js";
import Business from "../models/Business.js";
import User from "../models/User.js";
import { logAudit } from "../utils/audit.js";
import { toCSV, toExcelBuffer } from "../utils/exportUtils.js";
import { buildReceiptPdf } from "../utils/receiptPdf.js";
import { round2 } from "../utils/money.js";
import { isWebhookConfigured, verifyWebhookSignature } from "../utils/razorpay.js";
import {
  PaymentError,
  STAFF_METHODS,
  REFUND_METHODS,
  getPaymentAccess,
  loadBusiness,
  canSeeSale,
  recordPayment,
  approvePayment,
  rejectPayment,
  voidPayment,
  refundPayment,
  applyGatewayPayment,
  recordGatewayFailure,
  buildPaymentQuery,
  paymentSummary,
} from "../services/paymentService.js";

// Turns a PaymentError into the right HTTP status, then lets the global error handler format it.
const handle = (fn) =>
  asyncHandler(async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (e) {
      if (e instanceof PaymentError) res.status(e.status);
      else if (e?.name === "ValidationError") res.status(400);
      else if (e?.name === "CastError") res.status(400);
      throw e;
    }
  });

const context = async (req) => {
  const business = await loadBusiness(req.user.business);
  const access = getPaymentAccess(req.user, business);
  return { business, access };
};

const needView = (access) => {
  if (!access.view) throw new PaymentError("You don't have access to payments.", 403);
};

const PAYMENT_POPULATE = [
  { path: "customer", select: "name email phone" },
  { path: "receivedBy", select: "name role" },
  { path: "approvedBy", select: "name role" },
];

const loadScopedPayment = async (req, id, { populate = false } = {}) => {
  if (!mongoose.isValidObjectId(id)) throw new PaymentError("Payment not found", 404);
  const { business, access } = await context(req);
  needView(access);
  let q = Payment.findOne({ _id: id, business: business._id });
  if (populate) PAYMENT_POPULATE.forEach((p) => (q = q.populate(p)));
  const payment = await q;
  if (!payment) throw new PaymentError("Payment not found", 404);
  if (access.ownOnly) {
    const sale = await Sale.findOne({ _id: payment.sale, business: business._id }).select("createdBy");
    if (!sale || !canSeeSale(req.user, access, sale)) throw new PaymentError("Payment not found", 404);
  }
  return { payment, business, access };
};

// @route GET /api/payments?status=&type=&method=&sale=&customer=&from=&to=&search=&page=&limit=
export const listPayments = handle(async (req, res) => {
  const { business, access } = await context(req);
  needView(access);
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const query = await buildPaymentQuery({ actor: req.user, business, access, filters: req.query });

  const [total, data] = await Promise.all([
    Payment.countDocuments(query),
    Payment.find(query)
      .populate("customer", "name")
      .populate("receivedBy", "name role")
      .sort({ paidAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
  ]);
  res.status(200).json({ success: true, data, pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
});

// @route GET /api/payments/summary?from=&to=
export const getSummary = handle(async (req, res) => {
  const { business, access } = await context(req);
  needView(access);
  const data = await paymentSummary({ actor: req.user, business, access, from: req.query.from, to: req.query.to });
  res.status(200).json({ success: true, data: { ...data, access } });
});

// @route GET /api/payments/me — what THIS user may do (drives the UI)
export const getMyAccess = handle(async (req, res) => {
  const { business, access } = await context(req);
  res.status(200).json({
    success: true,
    data: { access, requireApproval: Boolean(business.paymentSettings?.requireApproval), methods: STAFF_METHODS, refundMethods: REFUND_METHODS },
  });
});

// @route GET /api/payments/sale/:saleId — invoice balance + its full payment history
export const getSalePayments = handle(async (req, res) => {
  const { business, access } = await context(req);
  needView(access);
  if (!mongoose.isValidObjectId(req.params.saleId)) throw new PaymentError("Sale not found", 404);
  const sale = await Sale.findOne({ _id: req.params.saleId, business: business._id }).populate("customer", "name email phone");
  if (!sale || !canSeeSale(req.user, access, sale)) throw new PaymentError("Sale not found", 404);
  const payments = await Payment.find({ sale: sale._id, business: business._id }).populate("receivedBy", "name role").sort({ paidAt: 1, _id: 1 });
  res.status(200).json({
    success: true,
    data: {
      sale: {
        _id: sale._id,
        invoiceNumber: sale.invoiceNumber,
        customer: sale.customer,
        status: sale.status,
        totalAmount: sale.totalAmount,
        amountPaid: sale.amountPaid,
        refundedAmount: sale.refundedAmount || 0,
        balance: Math.max(0, round2(sale.totalAmount - sale.amountPaid)),
        creditDue: sale.status === "cancelled" ? sale.amountPaid : Math.max(0, round2(sale.amountPaid - sale.totalAmount)),
        paymentStatus: sale.paymentStatus,
        refundStatus: sale.refundStatus,
        dueDate: sale.dueDate,
      },
      payments,
    },
  });
});

// @route GET /api/payments/:id
export const getPayment = handle(async (req, res) => {
  const { payment } = await loadScopedPayment(req, req.params.id, { populate: true });
  const refunds = payment.type === "payment" ? await Payment.find({ refundOf: payment._id }).sort({ createdAt: 1 }) : [];
  res.status(200).json({ success: true, data: { payment, refunds } });
});

// @route POST /api/payments   body { saleId, amount, method, reference, note, paidAt }
export const createPayment = handle(async (req, res) => {
  const { saleId, amount, method, reference, note, paidAt } = req.body;
  const { payment, sale, duplicate } = await recordPayment({
    saleId,
    actor: req.user,
    amount,
    method,
    reference,
    note,
    paidAt,
    idempotencyKey: req.get("Idempotency-Key") || undefined,
  });
  res.status(duplicate ? 200 : 201).json({
    success: true,
    duplicate: Boolean(duplicate),
    message: payment.status === "pending" ? "Payment recorded and sent for approval." : "Payment recorded.",
    data: { payment, sale },
  });
});

export const approve = handle(async (req, res) => {
  const out = await approvePayment({ paymentId: req.params.id, actor: req.user });
  res.status(200).json({ success: true, message: "Payment approved.", data: out });
});

export const reject = handle(async (req, res) => {
  const out = await rejectPayment({ paymentId: req.params.id, actor: req.user, reason: req.body?.reason });
  res.status(200).json({ success: true, message: "Payment rejected.", data: out });
});

export const voidIt = handle(async (req, res) => {
  const out = await voidPayment({ paymentId: req.params.id, actor: req.user, reason: req.body?.reason });
  res.status(200).json({ success: true, message: "Payment cancelled.", data: out });
});

export const refund = handle(async (req, res) => {
  const { amount, method, reference, reason } = req.body || {};
  const { payment, sale, duplicate } = await refundPayment({
    paymentId: req.params.id,
    actor: req.user,
    amount,
    method,
    reference,
    reason,
    idempotencyKey: req.get("Idempotency-Key") || undefined,
  });
  res.status(duplicate ? 200 : 201).json({ success: true, duplicate: Boolean(duplicate), message: "Refund recorded.", data: { payment, sale } });
});

// @route GET /api/payments/:id/receipt  → PDF
export const receipt = handle(async (req, res) => {
  const { payment, business } = await loadScopedPayment(req, req.params.id);
  if (payment.status === "pending" || payment.status === "failed") {
    throw new PaymentError("A receipt is only available for completed payments.", 409);
  }
  const [sale, customer, biz] = await Promise.all([
    Sale.findById(payment.sale),
    Customer.findById(payment.customer).select("name"),
    Business.findById(business._id).select("name address phone email gstNumber"),
  ]);
  const pdf = await buildReceiptPdf({ payment, sale, business: biz, customer });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${payment.receiptNumber || "receipt"}.pdf"`);
  res.status(200).send(pdf);
});

// @route GET /api/payments/export?format=csv|xlsx&...same filters as list
export const exportPayments = handle(async (req, res) => {
  const { business, access } = await context(req);
  needView(access);
  const query = await buildPaymentQuery({ actor: req.user, business, access, filters: req.query });
  const rows = (
    await Payment.find(query).populate("customer", "name").populate("receivedBy", "name").sort({ paidAt: -1 }).limit(5000)
  ).map((p) => ({
    receipt: p.receiptNumber,
    date: p.paidAt ? new Date(p.paidAt).toISOString().slice(0, 10) : "",
    invoice: p.invoiceNumber,
    customer: p.customer?.name || "",
    type: p.type,
    status: p.status,
    method: p.method,
    reference: p.reference || p.gateway?.paymentId || "",
    amount: p.amount,
    recordedBy: p.receivedBy?.name || p.receivedByRole || "",
    note: p.reason || p.note || p.failReason || "",
  }));
  const columns = [
    { key: "receipt", label: "Receipt" }, { key: "date", label: "Date" }, { key: "invoice", label: "Invoice" },
    { key: "customer", label: "Customer" }, { key: "type", label: "Type" }, { key: "status", label: "Status" },
    { key: "method", label: "Method" }, { key: "reference", label: "Reference" }, { key: "amount", label: "Amount" },
    { key: "recordedBy", label: "Recorded by" }, { key: "note", label: "Note" },
  ];
  if (req.query.format === "xlsx") {
    const buf = await toExcelBuffer(rows, columns, "Payments");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="payments.xlsx"');
    return res.status(200).send(Buffer.from(buf));
  }
  res.setHeader("Content-Type", "text/csv");
  res.setHeader("Content-Disposition", 'attachment; filename="payments.csv"');
  res.status(200).send(toCSV(rows, columns));
});

// ----------------------------------------------------------- settings (owner)
const SETTING_KEYS = ["managerCanRecord", "managerCanApprove", "managerCanRefund", "salesExecCanRecord", "requireApproval"];

export const getSettings = handle(async (req, res) => {
  const { business, access } = await context(req);
  if (!access.settings) throw new PaymentError("Only the Business Owner can view payment settings.", 403);
  const b = business.paymentSettings?.toObject?.() || business.paymentSettings || {};
  res.status(200).json({ success: true, data: b });
});

export const updateSettings = handle(async (req, res) => {
  const { business, access } = await context(req);
  if (!access.settings) throw new PaymentError("Only the Business Owner can change payment settings.", 403);
  const update = {};
  for (const k of SETTING_KEYS) {
    if (req.body?.[k] !== undefined) {
      if (typeof req.body[k] !== "boolean") throw new PaymentError(`"${k}" must be true or false.`);
      update[`paymentSettings.${k}`] = req.body[k];
    }
  }
  if (!Object.keys(update).length) throw new PaymentError("No valid settings provided.");
  const updated = await Business.findByIdAndUpdate(business._id, { $set: update }, { new: true }).select("paymentSettings");
  await logAudit({ business: business._id, user: req.user._id, action: "payment_settings_changed", targetType: "Business", targetId: business._id, ip: req.ip, meta: update });
  res.status(200).json({ success: true, data: updated.paymentSettings });
});

// Employees only get payment access through an explicit grant from the Owner.
export const listPermissions = handle(async (req, res) => {
  const { business, access } = await context(req);
  if (!access.settings) throw new PaymentError("Only the Business Owner can manage payment permissions.", 403);
  const users = await User.find({ business: business._id, role: "employee", status: "active" }).select("name email role extraPermissions");
  res.status(200).json({ success: true, data: users });
});

export const updatePermissions = handle(async (req, res) => {
  const { business, access } = await context(req);
  if (!access.settings) throw new PaymentError("Only the Business Owner can manage payment permissions.", 403);
  if (!mongoose.isValidObjectId(req.params.userId)) throw new PaymentError("User not found", 404);
  const wanted = Array.isArray(req.body?.permissions) ? req.body.permissions : null;
  const allowed = ["payments.view", "payments.record"];
  if (!wanted || wanted.some((p) => !allowed.includes(p))) throw new PaymentError(`permissions must be a list of: ${allowed.join(", ")}.`);
  const user = await User.findOneAndUpdate(
    { _id: req.params.userId, business: business._id, role: "employee" },
    { extraPermissions: [...new Set(wanted)] },
    { new: true }
  ).select("name email role extraPermissions");
  if (!user) throw new PaymentError("Employee not found", 404);
  await logAudit({ business: business._id, user: req.user._id, action: "payment_permissions_changed", targetType: "User", targetId: user._id, ip: req.ip, meta: { permissions: user.extraPermissions } });
  res.status(200).json({ success: true, data: user });
});

// ------------------------------------------------------- Razorpay webhook
// POST /api/payments/webhook/razorpay  (public — authenticated by HMAC signature)
// Safety net for customers who pay and then close the tab before the browser
// calls /pay/verify. Idempotent with the verify endpoint via gateway.paymentId.
export const razorpayWebhook = async (req, res) => {
  try {
    if (!isWebhookConfigured()) return res.status(503).json({ success: false, message: "Webhook is not configured." });
    if (!verifyWebhookSignature(req.rawBody, req.get("x-razorpay-signature"))) {
      return res.status(400).json({ success: false, message: "Invalid signature" });
    }

    const event = req.body?.event;
    const entity = req.body?.payload?.payment?.entity;
    if (!entity?.id || !["payment.captured", "order.paid", "payment.failed"].includes(event)) {
      return res.status(200).json({ success: true, ignored: true });
    }

    const saleId = entity.notes?.saleId;
    const sale = mongoose.isValidObjectId(saleId) ? await Sale.findById(saleId) : null;
    if (!sale) return res.status(200).json({ success: true, ignored: true, reason: "unknown sale" });

    // The gateway order must be the one WE opened for this sale (or the payment was already applied).
    const known = await Payment.findOne({ "gateway.paymentId": entity.id });
    const openOrder = sale.gatewayOrder?.orderId;
    if (!known && openOrder !== entity.order_id) {
      return res.status(200).json({ success: true, ignored: true, reason: "order does not match an open payment request" });
    }

    const amount = round2((Number(entity.amount) || 0) / 100);
    if (event === "payment.failed") {
      await recordGatewayFailure({
        sale, amount, provider: "razorpay", paymentId: entity.id, orderId: entity.order_id,
        reason: entity.error_description || entity.error_reason || "Payment failed",
      });
      return res.status(200).json({ success: true });
    }

    if (!known) {
      // Amount must equal what we asked the gateway to charge.
      if (Math.abs(amount - Number(sale.gatewayOrder?.amount)) > 0.005) {
        return res.status(200).json({ success: true, ignored: true, reason: "amount mismatch" });
      }
      await applyGatewayPayment({ sale, amount, provider: "razorpay", paymentId: entity.id, orderId: entity.order_id });
    }
    res.status(200).json({ success: true });
  } catch (e) {
    console.error("[razorpay webhook]", e.message);
    // 500 → Razorpay retries later
    res.status(e instanceof PaymentError && e.status < 500 ? 200 : 500).json({ success: false, message: "Webhook processing failed" });
  }
};
