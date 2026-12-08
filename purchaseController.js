import Purchase from "../models/Purchase.js";
import mongoose from "mongoose";
import Supplier from "../models/Supplier.js";
import Transaction from "../models/Transaction.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { escapeRegex } from "../utils/sanitize.js";
import { bad, notFound, conflict } from "../utils/httpError.js";
import { buildLines, computeTotals } from "../utils/lineItems.js";
import { createNumbered, nextPurchaseNumber } from "../utils/docNumber.js";
import { addStock, logMovement } from "../services/stockService.js";
import { round2 } from "../utils/money.js";

// @desc    Get all purchase orders (search + pagination + status filter)
// @route   GET /api/purchases?search=&page=&limit=&status=
// @access  Private
export const getPurchases = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (search) {
    query.purchaseNumber = { $regex: escapeRegex(search), $options: "i" };
  }
  if (status) {
    query.status = status;
  }

  const total = await Purchase.countDocuments(query);

  const purchases = await Purchase.find(query)
    .populate("supplier", "name email")
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: purchases.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: purchases,
  });
});

// @desc    Get single purchase order
// @route   GET /api/purchases/:id
// @access  Private
export const getPurchase = asyncHandler(async (req, res) => {
  const purchase = await Purchase.findById(req.params.id).populate("supplier");

  if (!purchase || (req.user?.business && String(purchase.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Purchase order not found");
  }

  res.status(200).json({ success: true, data: purchase });
});

// @desc    Create purchase order
// @route   POST /api/purchases
// @access  Private
// @body    { supplier, items: [{ product, quantity, unitCost? }], tax, expectedDate, notes }
export const createPurchase = asyncHandler(async (req, res) => {
  const { supplier, items, tax, expectedDate, notes } = req.body;
  const business = req.user.business;

  if (!supplier || !mongoose.isValidObjectId(supplier)) throw bad("Supplier is required");
  const supplierDoc = await Supplier.findOne({ _id: supplier, business });
  if (!supplierDoc) throw notFound("Supplier not found");

  const { lines } = await buildLines({ items, business, priceField: "unitCost", defaultPrice: (p) => p.costPrice ?? 0 });
  const totals = computeTotals(lines, tax, 0);

  let expected;
  if (expectedDate) {
    expected = new Date(expectedDate);
    if (Number.isNaN(expected.getTime())) throw bad("Expected date is not a valid date");
  }

  const purchase = await createNumbered(
    () => nextPurchaseNumber(business),
    (purchaseNumber) =>
      Purchase.create({
        purchaseNumber,
        supplier,
        items: lines,
        subtotal: totals.subtotal,
        tax: totals.tax,
        totalAmount: totals.totalAmount,
        expectedDate: expected,
        notes,
        business,
      })
  );

  res.status(201).json({ success: true, data: purchase });
});

// Allowed moves: pending → ordered → received, and pending/ordered → cancelled.
// "received" and "cancelled" are final (a cancelled PO can NOT be received later).
const NEXT = {
  pending: ["pending", "ordered", "received", "cancelled"],
  ordered: ["ordered", "received", "cancelled"],
  received: ["received"],
  cancelled: ["cancelled"],
};

// @desc    Update purchase order status (pending -> ordered -> received / cancelled)
// @route   PUT /api/purchases/:id/status
// @access  Private
// @body    { status: "pending" | "ordered" | "received" | "cancelled" }
export const updatePurchaseStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!Object.keys(NEXT).includes(status)) throw bad("Invalid status");

  const business = req.user.business;
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Purchase order not found");
  const existing = await Purchase.findOne({ _id: req.params.id, business });
  if (!existing) throw notFound("Purchase order not found");
  if (!NEXT[existing.status].includes(status)) {
    throw bad(`A ${existing.status} purchase order cannot be changed to ${status}`);
  }

  if (status !== "received") {
    // Atomic: only if it is still in the state we validated against.
    const updated = await Purchase.findOneAndUpdate(
      { _id: existing._id, business, status: existing.status },
      { status },
      { new: true }
    );
    if (!updated) throw conflict("This purchase order was just changed by someone else. Refresh and try again.");
    return res.status(200).json({ success: true, data: updated });
  }

  if (existing.status === "received") return res.status(200).json({ success: true, data: existing });

  // RECEIVING. Claim it atomically (pending/ordered → received) — two clicks or
  // two users can't both receive it, so stock and the expense are booked exactly once.
  const purchase = await Purchase.findOneAndUpdate(
    { _id: existing._id, business, status: { $in: ["pending", "ordered"] } },
    { status: "received", receivedDate: new Date() },
    { new: true }
  );
  if (!purchase) throw conflict("This purchase order was already received or cancelled.");

  const added = [];
  try {
    for (const item of purchase.items) {
      const product = await addStock({ productId: item.product, business, qty: item.quantity });
      if (product) {
        added.push(item);
        await logMovement({ product, type: "in", quantity: item.quantity, reason: `Received from PO ${purchase.purchaseNumber}`, business });
      }
    }

    await Supplier.updateOne({ _id: purchase.supplier, business }, { $inc: { totalPurchases: 1, totalSpent: purchase.totalAmount } });

    // Receiving stock is a real expense — record it so Finance/Reports reflect actual purchase spend.
    await Transaction.create({
      type: "expense",
      category: "Purchases",
      amount: round2(purchase.totalAmount),
      date: new Date(),
      description: `Purchase order ${purchase.purchaseNumber}`,
      referenceType: "purchase",
      referenceId: purchase._id,
      business,
    });
  } catch (e) {
    // Put everything back so the PO can be received again cleanly.
    for (const item of added) await addStock({ productId: item.product, business, qty: -item.quantity });
    await Purchase.updateOne({ _id: purchase._id }, { status: existing.status, $unset: { receivedDate: 1 } });
    throw e;
  }

  res.status(200).json({ success: true, data: purchase });
});

// @desc    Delete purchase order (only if not yet received)
// @route   DELETE /api/purchases/:id
// @access  Private
export const deletePurchase = asyncHandler(async (req, res) => {
  const purchase = await Purchase.findById(req.params.id);

  if (!purchase || (req.user?.business && String(purchase.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Purchase order not found");
  }

  if (purchase.status === "received") {
    res.status(400);
    throw new Error("Cannot delete a received purchase order (it already affected stock)");
  }

  await purchase.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
