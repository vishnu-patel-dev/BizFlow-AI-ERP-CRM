import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import Sale from "../models/Sale.js";
import SaleReturn from "../models/SaleReturn.js";
import { createReturn, returnableByProduct } from "../services/returnService.js";
import { notFound } from "../utils/httpError.js";

// @route POST /api/returns   body { saleId, items: [{ product, quantity }], reason, restock }
export const create = asyncHandler(async (req, res) => {
  const { saleId, items, reason, restock } = req.body;
  const out = await createReturn({ actor: req.user, saleId, items, reason, restock: restock !== false });
  res.status(201).json({ success: true, message: "Return recorded.", data: out });
});

// @route GET /api/returns?search=&page=&limit=
export const list = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const query = { business: req.user.business };
  if (req.query.search) {
    const rx = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    query.$or = [{ returnNumber: rx }, { creditNoteNumber: rx }, { invoiceNumber: rx }];
  }
  const [total, data] = await Promise.all([
    SaleReturn.countDocuments(query),
    SaleReturn.find(query).populate("customer", "name").populate("createdBy", "name").sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
  ]);
  res.status(200).json({ success: true, data, total, page, pages: Math.ceil(total / limit) || 1 });
});

// @route GET /api/returns/sale/:saleId — what can still be returned on an invoice
export const returnable = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.saleId)) throw notFound("Sale not found");
  const sale = await Sale.findOne({ _id: req.params.saleId, business: req.user.business }).populate("customer", "name");
  if (!sale) throw notFound("Sale not found");
  const left = returnableByProduct(sale);
  const history = await SaleReturn.find({ sale: sale._id, business: req.user.business }).sort({ createdAt: -1 });
  res.status(200).json({
    success: true,
    data: {
      sale: {
        _id: sale._id, invoiceNumber: sale.invoiceNumber, status: sale.status, customer: sale.customer,
        totalAmount: sale.totalAmount, amountPaid: sale.amountPaid, returnedAmount: sale.returnedAmount || 0,
        refundDue: Math.max(0, Math.round((sale.amountPaid - sale.totalAmount) * 100) / 100),
      },
      items: sale.items.map((i) => ({
        product: i.product, productName: i.productName, unitPrice: i.unitPrice, quantity: i.quantity,
        returnedQty: i.returnedQty || 0, returnable: left.get(String(i.product)) ?? 0,
      })),
      history,
    },
  });
});

// @route GET /api/returns/:id
export const getOne = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Return not found");
  const ret = await SaleReturn.findOne({ _id: req.params.id, business: req.user.business }).populate("customer", "name").populate("createdBy", "name");
  if (!ret) throw notFound("Return not found");
  res.status(200).json({ success: true, data: ret });
});
