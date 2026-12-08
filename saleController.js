import Sale from "../models/Sale.js";
import mongoose from "mongoose";
import Customer from "../models/Customer.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { escapeRegex } from "../utils/sanitize.js";
import { EPS } from "../utils/money.js";
import { ownQuery, notOwn } from "../utils/ownScope.js";
import { bad, notFound, conflict } from "../utils/httpError.js";
import { buildLines, computeTotals } from "../utils/lineItems.js";
import { createNumbered, nextInvoiceNumber } from "../utils/docNumber.js";
import { reserveStock, releaseStock, addStock, logMovement, logReserved, notifyLowStock } from "../services/stockService.js";
import { notifyBusinessManagers, notifyUser } from "../utils/notify.js";
import {
  PaymentError,
  recordPayment as recordPaymentCore,
  cancelPendingPayments,
} from "../services/paymentService.js";

// Per-business, atomic (see utils/docNumber.js). Kept as an export for the customer portal.
export const generateInvoiceNumber = (business) => nextInvoiceNumber(business);

// @desc    Get all sales (search + pagination + status filter)
// @route   GET /api/sales?search=&page=&limit=&status=&paymentStatus=
// @access  Private
export const getSales = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";
  const paymentStatus = req.query.paymentStatus || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  Object.assign(query, ownQuery(req)); // sales executives: only their own sales
  if (search) {
    query.invoiceNumber = { $regex: escapeRegex(search), $options: "i" };
  }
  if (status) query.status = status;
  if (paymentStatus) query.paymentStatus = paymentStatus;

  const total = await Sale.countDocuments(query);

  const sales = await Sale.find(query)
    .populate("customer", "name email")
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  // Revenue summary across the whole filtered set (not just this page)
  const revenueAgg = await Sale.aggregate([
    { $match: { ...query, status: { $ne: "cancelled" } } },
    { $group: { _id: null, totalRevenue: { $sum: "$totalAmount" }, totalPaid: { $sum: "$amountPaid" } } },
  ]);
  const revenue = revenueAgg[0] || { totalRevenue: 0, totalPaid: 0 };

  res.status(200).json({
    success: true,
    count: sales.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    summary: {
      totalRevenue: revenue.totalRevenue,
      totalPaid: revenue.totalPaid,
      totalDue: revenue.totalRevenue - revenue.totalPaid,
    },
    data: sales,
  });
});

// @desc    Get single sale
// @route   GET /api/sales/:id
// @access  Private
export const getSale = asyncHandler(async (req, res) => {
  const sale = await Sale.findById(req.params.id).populate("customer");

  if (!sale || notOwn(req, sale) || (req.user?.business && String(sale.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Sale not found");
  }

  res.status(200).json({ success: true, data: sale });
});

// @desc    Create a sale (takes stock atomically, logs movement, updates customer stats)
// @route   POST /api/sales
// @access  Private
// @body    { customer, items: [{ product, quantity, unitPrice? }], tax, discount, notes, dueDate }
export const createSale = asyncHandler(async (req, res) => {
  const { customer, items, tax, discount, notes, dueDate } = req.body;
  const business = req.user.business;

  if (!customer || !mongoose.isValidObjectId(customer)) throw bad("Customer is required");
  const customerDoc = await Customer.findOne({ _id: customer, business });
  if (!customerDoc) throw notFound("Customer not found");

  // Everything is validated and priced on the server: quantities must be whole
  // numbers, prices/tax/discount can't be negative, products must be this business's.
  const { lines, qtyByProduct } = await buildLines({ items, business });
  const totals = computeTotals(lines, tax, discount);

  let due;
  if (dueDate) {
    due = new Date(dueDate);
    if (Number.isNaN(due.getTime())) throw bad("Due date is not a valid date");
  }

  // Take the stock first (atomic: can't oversell), then create the invoice; if the
  // invoice can't be created the stock goes back.
  const reserved = await reserveStock(qtyByProduct, business);
  let sale;
  try {
    sale = await createNumbered(
      () => nextInvoiceNumber(business),
      (invoiceNumber) =>
        Sale.create({
          invoiceNumber,
          customer,
          items: lines,
          ...totals,
          notes,
          dueDate: due,
          business,
          createdBy: req.user._id,
        })
    );
  } catch (e) {
    await releaseStock(reserved);
    throw e;
  }

  // The sale exists now: bookkeeping problems are logged, never undo it.
  try {
    await logReserved(reserved, { reason: `Sold via ${sale.invoiceNumber}`, business });
    await Customer.updateOne({ _id: customer }, { $inc: { totalOrders: 1, totalSpent: sale.totalAmount } });
    await notifyLowStock(reserved, { business, context: `after sale ${sale.invoiceNumber}` });
  } catch (e) {
    console.error("createSale post-processing failed:", e.message);
  }

  res.status(201).json({ success: true, data: sale });
});

// @desc    Record a payment against a sale
// @route   PUT /api/sales/:id/payment
// @access  Private
// @body    { amount }
export const recordPayment = asyncHandler(async (req, res) => {
  try {
    const { amount, method, reference, note, paidAt } = req.body;
    const { payment, sale } = await recordPaymentCore({
      saleId: req.params.id,
      actor: req.user,
      amount,
      method,
      reference,
      note,
      paidAt,
      idempotencyKey: req.get("Idempotency-Key") || undefined,
    });
    res.status(200).json({ success: true, data: sale, payment });
  } catch (e) {
    if (e instanceof PaymentError) res.status(e.status);
    throw e;
  }
});

// Shared cancellation logic (staff cancel, sales-executive cancel, customer cancel).
// The cancel is CLAIMED with one atomic update first, so two simultaneous cancels
// can never both restock the items. Then: restock what was not already returned,
// reverse customer stats, void pending payments, flag a refund if money was paid.
export const cancelSaleCore = async (sale, { by, reason } = {}) => {
  const before = await Sale.findOneAndUpdate(
    { _id: sale._id, business: sale.business, status: { $ne: "cancelled" } },
    [
      {
        $set: {
          status: "cancelled",
          cancelledAt: "$$NOW",
          cancelledBy: { $literal: by },
          cancelReason: reason ? { $literal: String(reason).slice(0, 200) } : "$$REMOVE",
          refundStatus: { $cond: [{ $gt: ["$amountPaid", EPS] }, "pending", "$refundStatus"] },
          gatewayOrder: "$$REMOVE",
          updatedAt: "$$NOW",
        },
      },
    ],
    { new: false, updatePipeline: true, timestamps: false }
  );
  if (!before) throw conflict("Sale is already cancelled");

  for (const item of before.items) {
    const qty = item.quantity - (item.returnedQty || 0); // returned units are already back in stock
    if (qty <= 0) continue;
    const product = await addStock({ productId: item.product, business: before.business, qty });
    if (product) {
      await logMovement({ product, type: "in", quantity: qty, reason: `Cancelled sale ${before.invoiceNumber}`, business: before.business });
    }
  }

  await Customer.updateOne({ _id: before.customer }, { $inc: { totalOrders: -1, totalSpent: -before.totalAmount } });

  // Money that was actually received stays in Finance as income until it is
  // REFUNDED (a refund posts a matching expense). Deleting the income here and
  // posting a refund expense later would deduct the same money twice.
  // Payments still waiting for approval can never be received now — void them.
  await cancelPendingPayments(before._id);

  const updated = await Sale.findById(before._id);
  try {
    await notifyBusinessManagers({
      business: updated.business,
      title: "Order cancelled",
      message: `${updated.invoiceNumber} was cancelled by ${String(by || "staff").replace("_", " ")}.${
        updated.refundStatus === "pending" ? ` ₹${updated.amountPaid.toLocaleString("en-IN")} must be refunded.` : ""
      }`,
      type: "warning",
      link: "/admin/sales",
    });
    if (by !== "customer") {
      const cust = await Customer.findById(updated.customer).select("user");
      if (cust?.user) {
        await notifyUser({
          userId: cust.user,
          business: updated.business,
          title: "Your order was cancelled",
          message: `Order ${updated.invoiceNumber} was cancelled by the business.${
            updated.refundStatus === "pending" ? " Your refund will be processed." : ""
          }`,
          type: "warning",
          link: "/customer/orders",
        });
      }
    }
  } catch (e) {
    console.error("cancel notification failed:", e.message);
  }
  return updated;
};

// @desc    Cancel a sale (staff). Sales Executives can cancel until delivery.
// @route   PUT /api/sales/:id/cancel
// @access  Private (business_owner, manager, sales_executive)
export const cancelSale = asyncHandler(async (req, res) => {
  const sale = await Sale.findById(req.params.id);

  if (!sale || notOwn(req, sale) || (req.user?.business && String(sale.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Sale not found");
  }
  if (sale.status === "cancelled") {
    res.status(400);
    throw new Error("Sale is already cancelled");
  }
  if (sale.status === "delivered" && req.user.role === "sales_executive") {
    res.status(400);
    throw new Error("A delivered order can't be cancelled");
  }

  const updated = await cancelSaleCore(sale, { by: req.user.role, reason: req.body?.reason });
  res.status(200).json({ success: true, data: updated });
});

// @desc    Move an order along its delivery: confirmed → shipped → delivered.
//          Delivering a Cash-on-Delivery order records the cash payment.
// @route   PUT /api/sales/:id/delivery
// @access  Private (business_owner, manager, sales_executive)
// @body    { status: "shipped" | "delivered" }
export const updateDelivery = asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!["shipped", "delivered"].includes(status)) {
    res.status(400);
    throw new Error("Status must be 'shipped' or 'delivered'");
  }

  const sale = await Sale.findById(req.params.id);
  if (!sale || notOwn(req, sale) || (req.user?.business && String(sale.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Order not found");
  }
  if (sale.status === "cancelled") {
    res.status(400);
    throw new Error("This order was cancelled");
  }
  if (sale.status === "delivered") {
    res.status(400);
    throw new Error("This order is already delivered");
  }
  if (status === "shipped" && sale.status === "shipped") {
    res.status(400);
    throw new Error("This order is already shipped");
  }

  sale.status = status;
  if (status === "delivered") sale.deliveredAt = new Date();
  await sale.save();

  // Cash on delivery: the customer hands over the money now. It goes through the
  // payment ledger (receipt, finance entry, audit) like any other cash payment.
  // If the person delivering isn't allowed to record payments (or approval is
  // required) the delivery still succeeds and the payment follows the normal rules.
  let codNote;
  if (status === "delivered" && sale.paymentMethod === "cod" && sale.paymentStatus !== "paid") {
    const balance = Math.round((sale.totalAmount - sale.amountPaid) * 100) / 100;
    if (balance > 0) {
      try {
        const out = await recordPaymentCore({
          saleId: sale._id,
          actor: req.user,
          amount: balance,
          method: "cash",
          note: "Cash on delivery",
          idempotencyKey: `cod:${sale._id}`,
        });
        sale.amountPaid = out.sale.amountPaid;
        sale.paymentStatus = out.sale.paymentStatus;
        if (out.payment.status === "pending") codNote = "Delivered. The cash payment is waiting for approval.";
      } catch (e) {
        if (!(e instanceof PaymentError)) throw e;
        codNote = `Delivered, but the cash payment was not recorded: ${e.message}`;
      }
    }
  }

  try {
    const cust = await Customer.findById(sale.customer).select("user");
    if (cust?.user) {
      await notifyUser({
        userId: cust.user,
        business: sale.business,
        title: status === "shipped" ? "Your order is on the way" : "Order delivered",
        message:
          status === "shipped"
            ? `Order ${sale.invoiceNumber} has been shipped and will arrive soon.`
            : `Order ${sale.invoiceNumber} was delivered. Thank you for shopping with us!`,
        type: "success",
        link: "/customer/orders",
      });
    }
  } catch (e) {
    console.error("delivery notification failed:", e.message);
  }

  res.status(200).json({ success: true, data: sale, ...(codNote ? { message: codNote } : {}) });
});

// @desc    Order & payment counts for the staff dashboard
// @route   GET /api/sales/stats/orders
// @access  Private (staff)
export const getOrderStats = asyncHandler(async (req, res) => {
  const match = { business: req.user.business, ...ownQuery(req) };
  const [byStatus, byPayment] = await Promise.all([
    Sale.aggregate([{ $match: match }, { $group: { _id: "$status", count: { $sum: 1 } } }]),
    Sale.aggregate([
      { $match: { ...match, status: { $ne: "cancelled" } } },
      {
        $group: {
          _id: "$paymentStatus",
          count: { $sum: 1 },
          paid: { $sum: "$amountPaid" },
          due: { $sum: { $subtract: ["$totalAmount", "$amountPaid"] } },
          total: { $sum: "$totalAmount" },
        },
      },
    ]),
  ]);
  const c = Object.fromEntries(byStatus.map((r) => [r._id, r.count]));
  const pay = Object.fromEntries(byPayment.map((r) => [r._id, r]));
  const pendingPay = [pay.unpaid, pay.partial].filter(Boolean);
  const total = byStatus.reduce((n, r) => n + r.count, 0);

  res.status(200).json({
    success: true,
    data: {
      total,
      pending: (c.confirmed || 0) + (c.draft || 0),
      arriving: c.shipped || 0,
      completed: c.delivered || 0,
      cancelled: c.cancelled || 0,
      payment: {
        pendingCount: pendingPay.reduce((n, r) => n + r.count, 0),
        pendingAmount: pendingPay.reduce((n, r) => n + r.due, 0),
        completedCount: pay.paid?.count || 0,
        completedAmount: pay.paid?.total || 0,
      },
    },
  });
});
