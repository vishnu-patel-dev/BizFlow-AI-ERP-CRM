import mongoose from "mongoose";
import Quotation from "../models/Quotation.js";
import Customer from "../models/Customer.js";
import Sale from "../models/Sale.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { escapeRegex } from "../utils/sanitize.js";
import { bad, notFound, conflict } from "../utils/httpError.js";
import { ownQuery, notOwn } from "../utils/ownScope.js";
import { buildLines, computeTotals } from "../utils/lineItems.js";
import { createNumbered, nextInvoiceNumber, nextQuotationNumber } from "../utils/docNumber.js";
import { reserveStock, releaseStock, logReserved, notifyLowStock } from "../services/stockService.js";

// @desc    Get all quotations (search + pagination + status filter)
// @route   GET /api/quotations?search=&page=&limit=&status=
// @access  Private
export const getQuotations = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  Object.assign(query, ownQuery(req)); // sales executives: only their own quotations
  if (search) query.quotationNumber = { $regex: escapeRegex(search), $options: "i" };
  if (status) query.status = status;

  const total = await Quotation.countDocuments(query);

  const quotations = await Quotation.find(query)
    .populate("customer", "name email")
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: quotations.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: quotations,
  });
});

// @desc    Get single quotation
// @route   GET /api/quotations/:id
// @access  Private
export const getQuotation = asyncHandler(async (req, res) => {
  const quotation = await Quotation.findById(req.params.id).populate("customer");

  if (!quotation || notOwn(req, quotation) || (req.user?.business && String(quotation.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Quotation not found");
  }

  res.status(200).json({ success: true, data: quotation });
});

// @desc    Create quotation (no stock impact — it's just a priced proposal)
// @route   POST /api/quotations
// @access  Private
// @body    { customer, items: [{ product, quantity, unitPrice? }], tax, discount, validUntil, notes }
export const createQuotation = asyncHandler(async (req, res) => {
  const { customer, items, tax, discount, validUntil, notes } = req.body;
  const business = req.user.business;

  if (!customer || !mongoose.isValidObjectId(customer)) throw bad("Customer is required");
  const customerDoc = await Customer.findOne({ _id: customer, business });
  if (!customerDoc) throw notFound("Customer not found");

  const { lines } = await buildLines({ items, business });
  const totals = computeTotals(lines, tax, discount);

  let valid;
  if (validUntil) {
    valid = new Date(validUntil);
    if (Number.isNaN(valid.getTime())) throw bad("Valid-until is not a valid date");
  }

  const quotation = await createNumbered(
    () => nextQuotationNumber(business),
    (quotationNumber) =>
      Quotation.create({
        quotationNumber,
        customer,
        items: lines,
        ...totals,
        validUntil: valid,
        notes,
        createdBy: req.user._id,
        business,
      })
  );

  res.status(201).json({ success: true, data: quotation });
});

// @desc    Update quotation status (draft -> sent -> accepted/rejected/expired)
// @route   PUT /api/quotations/:id/status
// @access  Private
export const updateQuotationStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;
  const validStatuses = ["draft", "sent", "accepted", "rejected", "expired"];

  if (!validStatuses.includes(status)) {
    res.status(400);
    throw new Error("Invalid status");
  }

  const quotation = await Quotation.findById(req.params.id);
  if (!quotation || notOwn(req, quotation) || (req.user?.business && String(quotation.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Quotation not found");
  }

  if (quotation.convertedToSale || quotation.convertingAt) {
    throw conflict("This quotation has been converted to a sale and can no longer change status");
  }

  quotation.status = status;
  await quotation.save();
  res.status(200).json({ success: true, data: quotation });
});

// @desc    Convert an ACCEPTED quotation into a real Sale (takes stock atomically)
// @route   POST /api/quotations/:id/convert
// @access  Private
export const convertQuotationToSale = asyncHandler(async (req, res) => {
  const business = req.user.business;
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Quotation not found");

  // 1) CLAIM the conversion atomically. Two clicks / two users at once: exactly one
  //    gets the claim, the other is told it is already being converted. A stale
  //    claim (crashed request, > 2 minutes old) can be taken over.
  const stale = new Date(Date.now() - 2 * 60 * 1000);
  const quotation = await Quotation.findOneAndUpdate(
    {
      _id: req.params.id,
      business,
      status: "accepted",
      ...ownQuery(req),
      convertedToSale: null,
      $or: [{ convertingAt: null }, { convertingAt: { $lt: stale } }],
    },
    { convertingAt: new Date() },
    { new: true }
  );
  if (!quotation) {
    const q = await Quotation.findOne({ _id: req.params.id, business, ...ownQuery(req) });
    if (!q) throw notFound("Quotation not found");
    if (q.convertedToSale) throw bad("This quotation has already been converted to a sale");
    if (q.status !== "accepted") throw bad(`Only an accepted quotation can be converted (this one is ${q.status})`);
    throw conflict("This quotation is already being converted");
  }

  const abandon = () => Quotation.updateOne({ _id: quotation._id }, { $unset: { convertingAt: 1 } });

  // 2) take the stock (atomic), 3) create the invoice; undo everything on failure
  const qtyByProduct = new Map();
  for (const item of quotation.items) {
    qtyByProduct.set(String(item.product), (qtyByProduct.get(String(item.product)) || 0) + item.quantity);
  }
  let reserved;
  try {
    reserved = await reserveStock(qtyByProduct, business);
  } catch (e) {
    await abandon();
    throw e;
  }

  let sale;
  try {
    sale = await createNumbered(
      () => nextInvoiceNumber(business),
      (invoiceNumber) =>
        Sale.create({
          invoiceNumber,
          customer: quotation.customer,
          items: quotation.items.map((i) => ({
            product: i.product,
            productName: i.productName,
            quantity: i.quantity,
            unitPrice: i.unitPrice,
            total: i.total,
          })),
          subtotal: quotation.subtotal,
          tax: quotation.tax,
          discount: quotation.discount,
          totalAmount: quotation.totalAmount,
          notes: `Converted from quotation ${quotation.quotationNumber}`,
          business,
          createdBy: req.user._id,
        })
    );
  } catch (e) {
    await releaseStock(reserved);
    await abandon();
    throw e;
  }

  await Quotation.updateOne({ _id: quotation._id }, { convertedToSale: sale._id, $unset: { convertingAt: 1 } });

  try {
    await logReserved(reserved, { reason: `Sold via ${sale.invoiceNumber} (from ${quotation.quotationNumber})`, business });
    await Customer.updateOne({ _id: quotation.customer }, { $inc: { totalOrders: 1, totalSpent: sale.totalAmount } });
    await notifyLowStock(reserved, { business, context: `after sale ${sale.invoiceNumber}` });
  } catch (e) {
    console.error("convert post-processing failed:", e.message);
  }

  const fresh = await Quotation.findById(quotation._id);
  res.status(201).json({ success: true, data: { quotation: fresh, sale } });
});

// @desc    Delete quotation (only if not converted)
// @route   DELETE /api/quotations/:id
// @access  Private
export const deleteQuotation = asyncHandler(async (req, res) => {
  const quotation = await Quotation.findById(req.params.id);

  if (!quotation || notOwn(req, quotation) || (req.user?.business && String(quotation.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Quotation not found");
  }
  if (quotation.convertedToSale) {
    res.status(400);
    throw new Error("Cannot delete a quotation that has already been converted to a sale");
  }

  await quotation.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
