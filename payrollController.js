import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import Payslip from "../models/Payslip.js";
import Business from "../models/Business.js";
import { notFound } from "../utils/httpError.js";
import { round2 } from "../utils/money.js";
import { buildPayslipPdf } from "../utils/payslipPdf.js";
import {
  currentMonth, assertMonth, generatePayroll, editPayslip, recalculatePayslip,
  approvePayslip, approveAll, payPayslip, cancelPayslip,
} from "../services/payrollService.js";

// ---------------------------------------------------------------- owner side
// @route GET /api/payroll?month=YYYY-MM&status=&search=&page=&limit=
export const list = asyncHandler(async (req, res) => {
  const month = assertMonth(req.query.month || currentMonth());
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const query = { business: req.user.business, month };
  if (["draft", "approved", "paid", "cancelled"].includes(req.query.status)) query.status = req.query.status;
  if (req.query.search) query.employeeName = new RegExp(String(req.query.search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

  const [total, data, agg] = await Promise.all([
    Payslip.countDocuments(query),
    Payslip.find(query).sort({ employeeName: 1 }).skip((page - 1) * limit).limit(limit),
    Payslip.aggregate([
      { $match: { business: new mongoose.Types.ObjectId(String(req.user.business)), month, status: { $ne: "cancelled" } } },
      { $group: { _id: "$status", net: { $sum: "$netPay" }, gross: { $sum: "$grossPay" }, count: { $sum: 1 } } },
    ]),
  ]);
  const by = (s) => agg.find((a) => a._id === s) || { net: 0, gross: 0, count: 0 };
  const all = agg.reduce((t, a) => ({ net: t.net + a.net, gross: t.gross + a.gross, count: t.count + a.count }), { net: 0, gross: 0, count: 0 });
  res.status(200).json({
    success: true,
    data,
    pagination: { page, limit, total, pages: Math.ceil(total / limit) || 1 },
    totals: {
      payslips: all.count,
      gross: round2(all.gross),
      net: round2(all.net),
      paid: round2(by("paid").net),
      toPay: round2(by("approved").net),
      drafts: by("draft").count,
      approved: by("approved").count,
      paidCount: by("paid").count,
    },
  });
});

// @route POST /api/payroll/generate   body { month }
export const generate = asyncHandler(async (req, res) => {
  const out = await generatePayroll({ actor: req.user, month: req.body?.month });
  res.status(201).json({ success: true, data: out });
});

// @route POST /api/payroll/approve-all   body { month }
export const approveAllHandler = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await approveAll({ actor: req.user, month: req.body?.month }) });
});

export const getOne = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Payslip not found");
  const p = await Payslip.findOne({ _id: req.params.id, business: req.user.business });
  if (!p) throw notFound("Payslip not found");
  res.status(200).json({ success: true, data: p });
});

export const edit = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await editPayslip({ actor: req.user, id: req.params.id, body: req.body || {} }) });
});
export const recalculate = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: await recalculatePayslip({ actor: req.user, id: req.params.id }) });
});
export const approve = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: "Payslip approved.", data: await approvePayslip({ actor: req.user, id: req.params.id }) });
});
export const pay = asyncHandler(async (req, res) => {
  const { method, reference, paidAt } = req.body || {};
  res.status(200).json({ success: true, message: "Salary marked as paid.", data: await payPayslip({ actor: req.user, id: req.params.id, method, reference, paidAt }) });
});
export const cancel = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, message: "Payslip cancelled.", data: await cancelPayslip({ actor: req.user, id: req.params.id, reason: req.body?.reason }) });
});

const sendPdf = async (res, payslip) => {
  const business = await Business.findById(payslip.business).select("name address phone email");
  const pdf = await buildPayslipPdf({ payslip, business });
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="payslip-${payslip.month}-${String(payslip.employeeName).replace(/[^\w]+/g, "_")}.pdf"`);
  res.status(200).send(pdf);
};

// @route GET /api/payroll/:id/pdf   (owner: any payslip of the business)
export const ownerPdf = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Payslip not found");
  const p = await Payslip.findOne({ _id: req.params.id, business: req.user.business });
  if (!p) throw notFound("Payslip not found");
  await sendPdf(res, p);
});

// ------------------------------------------------- everyone: their OWN payslips
// Only approved/paid slips are visible to the employee — never drafts or cancelled ones.
const MINE = (req) => ({ user: req.user._id, business: req.user.business, status: { $in: ["approved", "paid"] } });

// @route GET /api/payroll/me
export const mine = asyncHandler(async (req, res) => {
  const data = await Payslip.find(MINE(req)).select("-approvedBy -paidBy -generatedBy -transaction -user -business").sort({ month: -1 }).limit(60);
  res.status(200).json({ success: true, data });
});

// @route GET /api/payroll/me/:id/pdf
export const minePdf = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) throw notFound("Payslip not found");
  const p = await Payslip.findOne({ _id: req.params.id, ...MINE(req) });
  if (!p) throw notFound("Payslip not found");
  await sendPdf(res, p);
});
