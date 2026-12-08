import Customer from "../models/Customer.js";
import Sale from "../models/Sale.js";
import Quotation from "../models/Quotation.js";
import Product from "../models/Product.js";
import StockMovement from "../models/StockMovement.js";
import Payment from "../models/Payment.js";
import Business from "../models/Business.js";
import crypto from "crypto";
import { PaymentError, applyGatewayPayment } from "../services/paymentService.js";
import { buildReceiptPdf } from "../utils/receiptPdf.js";
import { round2 } from "../utils/money.js";
import { cancelSaleCore } from "./saleController.js";
import { createNumbered, nextInvoiceNumber } from "../utils/docNumber.js";
import { notifyBusinessManagers } from "../utils/notify.js";
import {
  isRazorpayConfigured,
  getPublicKeyId,
  createGatewayOrder,
  verifySignature,
} from "../utils/razorpay.js";
import asyncHandler from "../middleware/asyncHandler.js";

// A customer's email can be linked to at most one Customer record today
// (Customer.email is globally unique), but this stays list-based so it
// keeps working if that constraint is ever loosened to per-business.
const myCustomerIds = async (req, res) => {
  const records = await Customer.find({ user: req.user._id }, "_id");
  if (records.length === 0) {
    res.status(400);
    throw new Error(
      "No customer record is linked to your account yet. Ask the business you ordered from to add your email as a customer."
    );
  }
  return records.map((r) => r._id);
};

// @desc    Get the logged-in customer's dashboard summary
// @route   GET /api/customer-portal/summary
// @access  Private (customer)
export const getPortalSummary = asyncHandler(async (req, res) => {
  const customerIds = await myCustomerIds(req, res);

  const [orders, quotations] = await Promise.all([
    Sale.find({ customer: { $in: customerIds } }),
    Quotation.find({ customer: { $in: customerIds } }),
  ]);

  const totalPaid = orders.reduce((sum, o) => sum + (o.amountPaid || 0), 0);
  // A cancelled order is not money the customer owes.
  const totalDue = orders
    .filter((o) => o.status !== "cancelled")
    .reduce((sum, o) => sum + Math.max(0, o.totalAmount - (o.amountPaid || 0)), 0);

  res.status(200).json({
    success: true,
    data: {
      totalOrders: orders.length,
      totalQuotations: quotations.length,
      quotationsByStatus: {
        sent: quotations.filter((q) => q.status === "sent").length,
        accepted: quotations.filter((q) => q.status === "accepted").length,
        pending: quotations.filter((q) => q.status === "draft").length,
        expired: quotations.filter((q) => q.status === "expired").length,
      },
      totalPaid,
      totalDue,
      recentOrders: orders
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
        .slice(0, 5),
    },
  });
});

// @desc    Get the logged-in customer's orders (used for Orders, Invoices & Payments views)
// @route   GET /api/customer-portal/orders?paymentStatus=
// @access  Private (customer)
export const getMyOrders = asyncHandler(async (req, res) => {
  const customerIds = await myCustomerIds(req, res);

  const query = { customer: { $in: customerIds } };
  if (req.query.paymentStatus) query.paymentStatus = req.query.paymentStatus;

  // Internal fields (staff notes, who created it, gateway internals) stay private.
  const orders = await Sale.find(query).select("-notes -createdBy -gatewayOrder -onlinePayments").sort({ createdAt: -1 });
  res.status(200).json({ success: true, count: orders.length, data: orders });
});

// @desc    Get the logged-in customer's quotations
// @route   GET /api/customer-portal/quotations
// @access  Private (customer)
export const getMyQuotations = asyncHandler(async (req, res) => {
  const customerIds = await myCustomerIds(req, res);
  const quotations = await Quotation.find({ customer: { $in: customerIds } }).sort({
    createdAt: -1,
  });
  res.status(200).json({ success: true, count: quotations.length, data: quotations });
});

// @desc    Accept or reject one of the customer's own quotations
// @route   PUT /api/customer-portal/quotations/:id/respond
// @access  Private (customer)
// @body    { response: "accepted" | "rejected" }
export const respondToQuotation = asyncHandler(async (req, res) => {
  const { response } = req.body;
  if (!["accepted", "rejected"].includes(response)) {
    res.status(400);
    throw new Error("Response must be 'accepted' or 'rejected'");
  }

  const customerIds = await myCustomerIds(req, res);
  const quotation = await Quotation.findOne({
    _id: req.params.id,
    customer: { $in: customerIds },
  });

  if (!quotation) {
    res.status(404);
    throw new Error("Quotation not found");
  }

  quotation.status = response;
  await quotation.save();

  res.status(200).json({ success: true, data: quotation });
});


// ---------------------------------------------------------------------------
// Customer shop + online payment
// A customer can only shop from the business that linked their account (the
// Customer record). The business is derived server-side — never taken from
// the request — and prices always come from the database, not the browser.
// ---------------------------------------------------------------------------

const myCustomer = async (req, res) => {
  const customer = await Customer.findOne({ user: req.user._id });
  if (!customer || !customer.business) {
    res.status(400);
    throw new Error(
      "Your account isn't linked to a business yet. Ask the business you buy from to add your email as a customer."
    );
  }
  return customer;
};

const escapeRegex = (str) => String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// @desc    Whether online payment is available
// @route   GET /api/customer-portal/payment-config
// @access  Private (customer)
// Demo gateway = a clearly-labelled test checkout used when no Razorpay keys are
// set, so the whole pay flow can be demonstrated without a payment account.
const demoPaymentsEnabled = () =>
  !isRazorpayConfigured() &&
  // Explicit opt-in only. The demo gateway marks an order PAID without any
  // money moving, so it must never be on by default (previously it was enabled
  // whenever NODE_ENV was merely "not production", e.g. unset on a live server).
  process.env.ALLOW_DEMO_PAYMENTS === "true" &&
  process.env.NODE_ENV !== "production";

export const getPaymentConfig = asyncHandler(async (req, res) => {
  const mode = isRazorpayConfigured() ? "razorpay" : demoPaymentsEnabled() ? "demo" : "none";
  res.status(200).json({ success: true, data: { online: mode !== "none", mode } });
});

// @desc    Browse products of the customer's business
// @route   GET /api/customer-portal/products?search=&category=
// @access  Private (customer)
export const getShopProducts = asyncHandler(async (req, res) => {
  const customer = await myCustomer(req, res);

  const query = { business: customer.business, status: "active", stock: { $gt: 0 } };
  if (req.query.search) query.name = { $regex: escapeRegex(req.query.search), $options: "i" };
  if (req.query.category) query.category = req.query.category;

  const [products, categories] = await Promise.all([
    Product.find(query).select("name sku category description price stock unit image").sort({ name: 1 }).limit(60),
    Product.distinct("category", { business: customer.business, status: "active", stock: { $gt: 0 } }),
  ]);

  res.status(200).json({ success: true, count: products.length, categories, data: products });
});


// Delivery address is mandatory for every online order (COD and online alike).
const validateAddress = (a, res) => {
  const fail = (msg) => {
    res.status(400);
    throw new Error(msg);
  };
  if (!a || typeof a !== "object") fail("Delivery address is required");
  const clean = {
    fullName: String(a.fullName || "").trim(),
    phone: String(a.phone || "").trim(),
    line1: String(a.line1 || "").trim(),
    city: String(a.city || "").trim(),
    state: String(a.state || "").trim(),
    pincode: String(a.pincode || "").trim(),
  };
  if (clean.fullName.length < 2 || clean.fullName.length > 80) fail("Enter the receiver's full name");
  if (!/^[0-9+\-\s]{10,15}$/.test(clean.phone)) fail("Enter a valid phone number (10 digits)");
  if (clean.line1.length < 5 || clean.line1.length > 200) fail("Enter your full address (house, street, area)");
  if (clean.city.length < 2) fail("Enter your city");
  if (clean.state.length < 2) fail("Enter your state");
  if (!/^\d{6}$/.test(clean.pincode)) fail("Enter a valid 6-digit pincode");
  return clean;
};

// @desc    Place an order (creates an invoice, deducts stock)
// @route   POST /api/customer-portal/orders
// @access  Private (customer)
// @body    { items: [{ product, quantity }], notes }
export const placeOrder = asyncHandler(async (req, res) => {
  const customer = await myCustomer(req, res);
  const { items, notes, paymentMethod, deliveryAddress } = req.body;

  if (!["cod", "online"].includes(paymentMethod)) {
    res.status(400);
    throw new Error("Choose a payment method: Cash on Delivery or Online Payment");
  }
  const address = validateAddress(deliveryAddress, res);

  if (!Array.isArray(items) || items.length === 0 || items.length > 50) {
    res.status(400);
    throw new Error("Add between 1 and 50 products to your order");
  }

  // Merge duplicates + validate quantities
  const wanted = new Map();
  for (const it of items) {
    const qty = Number(it?.quantity);
    if (!it?.product || !Number.isInteger(qty) || qty < 1 || qty > 1000) {
      res.status(400);
      throw new Error("Each item needs a product and a whole-number quantity (1–1000)");
    }
    wanted.set(String(it.product), (wanted.get(String(it.product)) || 0) + qty);
  }

  // Reserve stock atomically (a conditional decrement can't oversell even if
  // two customers order the last unit at the same moment). Undo on any failure.
  const reserved = [];
  const undo = async () => {
    for (const r of reserved) await Product.updateOne({ _id: r.product._id }, { $inc: { stock: r.qty } });
  };

  let sale = null;
  try {
    for (const [productId, qty] of wanted) {
      const updated = await Product.findOneAndUpdate(
        { _id: productId, business: customer.business, status: "active", stock: { $gte: qty } },
        { $inc: { stock: -qty } },
        { new: true }
      );
      if (!updated) {
        const p = await Product.findOne({ _id: productId, business: customer.business, status: "active" });
        res.status(409);
        throw new Error(
          p ? `Not enough stock for "${p.name}" (available: ${p.stock + 0})` : "A product in your cart is no longer available"
        );
      }
      reserved.push({ product: updated, qty });
    }

    const builtItems = reserved.map(({ product, qty }) => ({
      product: product._id,
      productName: product.name,
      quantity: qty,
      unitPrice: product.price,
      total: qty * product.price,
    }));
    const subtotal = builtItems.reduce((s, i) => s + i.total, 0);

    sale = await createNumbered(
      () => nextInvoiceNumber(customer.business),
      (invoiceNumber) =>
        Sale.create({
          invoiceNumber,
          customer: customer._id,
          items: builtItems,
          subtotal,
          tax: 0,
          discount: 0,
          totalAmount: subtotal,
          notes: notes ? String(notes).slice(0, 500) : "Online order",
          status: "confirmed", // placing an order confirms it — no manual approval step
          paymentMethod,
          deliveryAddress: address,
          business: customer.business,
          createdBy: req.user._id,
        })
    );

    // The order now exists. Bookkeeping/notification problems must not undo
    // it or fail the customer's order, so they are logged instead.
    try {
      for (const { product, qty } of reserved) {
        await StockMovement.create({
          product: product._id,
          type: "out",
          quantity: qty,
          reason: `Online order ${sale.invoiceNumber}`,
          stockAfter: product.stock,
          business: customer.business,
        });
        if (product.stock <= product.reorderLevel) {
          await notifyBusinessManagers({
            business: customer.business,
            title: product.stock <= 0 ? "Product out of stock" : "Low stock alert",
            message: `"${product.name}" is down to ${product.stock} unit(s) after online order ${sale.invoiceNumber}.`,
            type: "warning",
            link: "/admin/inventory",
          });
        }
      }

      await Customer.findByIdAndUpdate(customer._id, { $inc: { totalOrders: 1, totalSpent: sale.totalAmount } });

      await notifyBusinessManagers({
        business: customer.business,
        title: "New online order",
        message: `${customer.name} placed order ${sale.invoiceNumber} for ₹${sale.totalAmount.toLocaleString("en-IN")}.`,
        type: "info",
        link: "/admin/sales",
      });
    } catch (sideEffectErr) {
      console.error("placeOrder post-processing failed:", sideEffectErr.message);
    }

    res.status(201).json({ success: true, data: sale });
  } catch (err) {
    // Stock was reserved but the order wasn't created — give it back.
    if (!sale) await undo();
    throw err;
  }
});

const findMyOrder = async (req, res) => {
  const customerIds = await myCustomerIds(req, res);
  const sale = await Sale.findOne({ _id: req.params.id, customer: { $in: customerIds } });
  if (!sale) {
    res.status(404);
    throw new Error("Order not found");
  }
  if (sale.status === "cancelled") {
    res.status(400);
    throw new Error("This order was cancelled");
  }
  return sale;
};

// @desc    Start an online payment for the unpaid balance of an order
// @route   POST /api/customer-portal/orders/:id/pay
// @access  Private (customer)
export const startOnlinePayment = asyncHandler(async (req, res) => {
  if (!isRazorpayConfigured()) {
    res.status(503);
    throw new Error("Online payment isn't enabled for this platform yet.");
  }
  const sale = await findMyOrder(req, res);

  const balance = Math.round((sale.totalAmount - sale.amountPaid) * 100) / 100;
  if (balance <= 0) {
    res.status(400);
    throw new Error("This order is already fully paid");
  }

  const order = await createGatewayOrder({
    amountPaise: Math.round(balance * 100),
    receipt: sale.invoiceNumber,
    notes: { saleId: String(sale._id), invoice: sale.invoiceNumber },
  });

  sale.gatewayOrder = { orderId: order.id, amount: balance };
  sale.paymentMethod = "online";
  await sale.save();

  res.status(200).json({
    success: true,
    data: {
      keyId: getPublicKeyId(),
      orderId: order.id,
      amountPaise: order.amount,
      currency: order.currency,
      invoiceNumber: sale.invoiceNumber,
    },
  });
});

// @desc    Verify a Razorpay payment and record it against the order
// @route   POST /api/customer-portal/orders/:id/pay/verify
// @access  Private (customer)
// @body    { razorpay_order_id, razorpay_payment_id, razorpay_signature }
export const verifyOnlinePayment = asyncHandler(async (req, res) => {
  if (!isRazorpayConfigured()) {
    res.status(503);
    throw new Error("Online payment isn't enabled for this platform yet.");
  }
  const { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature } = req.body;

  const existing = await findMyOrder(req, res);

  // The order id must be the one WE created for this sale, and the signature
  // must be genuine — otherwise nobody can mark an invoice paid by calling this.
  if (!existing.gatewayOrder?.orderId || existing.gatewayOrder.orderId !== orderId) {
    // Idempotent: a retry of an already-applied payment is a success.
    if (paymentId && (await Payment.exists({ "gateway.paymentId": paymentId, sale: existing._id }))) {
      return res.status(200).json({ success: true, data: existing, alreadyRecorded: true });
    }
    res.status(400);
    throw new Error("This payment doesn't match an open payment request for the order");
  }
  if (!verifySignature(orderId, paymentId, signature)) {
    res.status(400);
    throw new Error("Payment verification failed");
  }

  // Recorded through the ledger: atomic, idempotent on the gateway payment id
  // (shared with the webhook), clamps to the balance and flags any excess.
  try {
    const { sale: updated, duplicate, payment } = await applyGatewayPayment({
      sale: existing,
      amount: existing.gatewayOrder.amount,
      provider: "razorpay",
      paymentId,
      orderId,
    });
    if (!duplicate && payment.status === "succeeded") {
      await notifyBusinessManagers({
        business: updated.business,
        title: "Payment received",
        message: `₹${payment.amount.toLocaleString("en-IN")} received online for ${updated.invoiceNumber}.`,
        type: "success",
        link: "/admin/payments",
      });
    }
    res.status(200).json({ success: true, data: updated, ...(duplicate ? { alreadyRecorded: true } : {}) });
  } catch (e) {
    if (e instanceof PaymentError) res.status(e.status);
    throw e;
  }
});

// @desc    Customer picks how they will pay for an order (cash on delivery / pay later)
// @route   PUT /api/customer-portal/orders/:id/payment-method
// @access  Private (customer)
// @body    { method: "cod" | "later" }   ("online" is set automatically when paying via Razorpay)
export const setPaymentMethod = asyncHandler(async (req, res) => {
  const { method } = req.body;
  if (!["cod", "later"].includes(method)) {
    res.status(400);
    throw new Error("Choose a valid payment option");
  }
  const sale = await findMyOrder(req, res);
  if (sale.paymentStatus === "paid") {
    res.status(400);
    throw new Error("This order is already fully paid");
  }

  sale.paymentMethod = method;
  await sale.save();

  if (method === "cod") {
    try {
      await notifyBusinessManagers({
        business: sale.business,
        title: "Cash on delivery selected",
        message: `Customer will pay ₹${(sale.totalAmount - sale.amountPaid).toLocaleString("en-IN")} in cash for ${sale.invoiceNumber}.`,
        type: "info",
        link: "/admin/sales",
      });
    } catch (e) {
      console.error("setPaymentMethod notify failed:", e.message);
    }
  }

  res.status(200).json({ success: true, data: sale });
});


// @desc    Customer cancels their own order (only before it is shipped)
// @route   PUT /api/customer-portal/orders/:id/cancel
// @access  Private (customer)
export const cancelMyOrder = asyncHandler(async (req, res) => {
  const sale = await findMyOrder(req, res); // 404 if not theirs, 400 if already cancelled
  if (sale.status !== "confirmed") {
    res.status(400);
    throw new Error(
      `This order is already ${sale.status} and can no longer be cancelled. Please contact the business.`
    );
  }
  const updated = await cancelSaleCore(sale, { by: "customer", reason: req.body?.reason });
  res.status(200).json({ success: true, data: updated });
});

// @desc    Pay the balance using the built-in DEMO gateway (test mode only —
//          available when Razorpay keys aren't configured).
// @route   POST /api/customer-portal/orders/:id/pay/demo
// @access  Private (customer)
export const payWithDemoGateway = asyncHandler(async (req, res) => {
  if (!demoPaymentsEnabled()) {
    res.status(403);
    throw new Error("Demo payments are disabled");
  }
  const sale = await findMyOrder(req, res);
  const balance = Math.round((sale.totalAmount - sale.amountPaid) * 100) / 100;
  if (balance <= 0) {
    res.status(400);
    throw new Error("This order is already fully paid");
  }

  const paymentId = `demo_${crypto.randomBytes(6).toString("hex")}`;
  try {
    const { sale: updated } = await applyGatewayPayment({
      sale,
      amount: balance,
      provider: "demo",
      paymentId,
      orderId: "demo_gateway",
    });
    await Sale.updateOne({ _id: sale._id }, { paymentMethod: "online" });
    await notifyBusinessManagers({
      business: updated.business,
      title: "Payment received",
      message: `₹${balance.toLocaleString("en-IN")} received online (demo gateway) for ${updated.invoiceNumber}.`,
      type: "success",
      link: "/admin/payments",
    });
    res.status(200).json({ success: true, data: updated });
  } catch (e) {
    if (e instanceof PaymentError) res.status(e.status);
    throw e;
  }
});

// ---------------------------------------------------------------- my payments
// @desc    The customer's own payment history (payments + refunds) — never anyone else's
// @route   GET /api/customer-portal/payments?status=&type=&page=&limit=
// @access  Private (customer)
export const getMyPayments = asyncHandler(async (req, res) => {
  const customerIds = await myCustomerIds(req, res);
  const query = { customer: { $in: customerIds }, status: { $in: ["succeeded", "cancelled"] } };
  if (["payment", "refund"].includes(req.query.type)) query.type = req.query.type;

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const [total, data] = await Promise.all([
    Payment.countDocuments(query),
    Payment.find(query)
      // Whitelist: customers never see internal staff ids, notes or gateway internals.
      .select("receiptNumber invoiceNumber sale type status amount method reference paidAt reason createdAt")
      .sort({ paidAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
  ]);
  const [agg] = await Payment.aggregate([
    { $match: { customer: { $in: customerIds }, status: "succeeded" } },
    { $group: { _id: "$type", total: { $sum: "$amount" } } },
  ]).then((rows) => [Object.fromEntries(rows.map((r) => [r._id, round2(r.total)]))]);
  res.status(200).json({
    success: true,
    data,
    totals: { paid: agg?.payment || 0, refunded: agg?.refund || 0 },
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  });
});

// @desc    Download a receipt PDF for one of the customer's own payments
// @route   GET /api/customer-portal/payments/:id/receipt
// @access  Private (customer)
export const getMyReceipt = asyncHandler(async (req, res) => {
  const customerIds = await myCustomerIds(req, res);
  const payment = await Payment.findOne({
    _id: req.params.id,
    customer: { $in: customerIds },
    status: "succeeded",
  });
  if (!payment) {
    res.status(404);
    throw new Error("Receipt not found");
  }
  const [sale, customer, business] = await Promise.all([
    Sale.findById(payment.sale),
    Customer.findById(payment.customer).select("name"),
    Business.findById(payment.business).select("name address phone email gstNumber"),
  ]);
  const pdf = await buildReceiptPdf({ payment, sale, business, customer });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${payment.receiptNumber || "receipt"}.pdf"`);
  res.status(200).send(pdf);
});
