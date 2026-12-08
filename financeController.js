import Transaction from "../models/Transaction.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { parseDateRange } from "../utils/sanitize.js";
import { conflict, bad } from "../utils/httpError.js";

// Entries created by the system (payments, refunds, purchases, salaries) are the books of record:
// they can only change through the document that created them (refund / cancel payment / ...),
// never by editing or deleting the Finance row.
const MANUAL_FIELDS = ["type", "category", "amount", "date", "paymentMethod", "description"];
const pick = (body) => Object.fromEntries(MANUAL_FIELDS.filter((k) => body?.[k] !== undefined).map((k) => [k, body[k]]));
const assertManual = (t) => {
  if (t.referenceType && t.referenceType !== "manual") {
    throw conflict(
      "This entry was created automatically (" + t.referenceType + "). Change it from the original record — e.g. refund or cancel the payment — not here."
    );
  }
};
import { escapeRegex } from "../utils/sanitize.js";

// @desc    Get all transactions (search + pagination + type/category filter + date range)
// @route   GET /api/finance?search=&page=&limit=&type=&category=&from=&to=
// @access  Private
export const getTransactions = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const { search = "", type = "", category = "", from, to } = req.query;

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (search) {
    query.$or = [
      { category: { $regex: escapeRegex(search), $options: "i" } },
      { description: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }
  if (type) query.type = type;
  if (category) query.category = category;
  if (from || to) query.date = parseDateRange(from, to);

  const total = await Transaction.countDocuments(query);

  const transactions = await Transaction.find(query)
    .sort({ date: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  // Summary across the WHOLE filtered range, not just the current page
  const summaryAgg = await Transaction.aggregate([
    { $match: query },
    { $group: { _id: "$type", total: { $sum: "$amount" } } },
  ]);
  const totals = Object.fromEntries(summaryAgg.map((s) => [s._id, s.total]));
  const totalIncome = totals.income || 0;
  const totalExpense = totals.expense || 0;

  res.status(200).json({
    success: true,
    count: transactions.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    summary: {
      totalIncome,
      totalExpense,
      netProfit: totalIncome - totalExpense,
    },
    data: transactions,
  });
});

// @desc    Get single transaction
// @route   GET /api/finance/:id
// @access  Private
export const getTransaction = asyncHandler(async (req, res) => {
  const transaction = await Transaction.findById(req.params.id);

  if (!transaction || (req.user?.business && String(transaction.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Transaction not found");
  }

  res.status(200).json({ success: true, data: transaction });
});

// @desc    Create a transaction (manual income or expense entry)
// @route   POST /api/finance
// @access  Private
export const createTransaction = asyncHandler(async (req, res) => {
  const data = pick(req.body);
  if (!data.type) throw bad("Transaction type is required");
  const transaction = await Transaction.create({ ...data, referenceType: "manual", business: req.user?.business });
  res.status(201).json({ success: true, data: transaction });
});

// @desc    Update a transaction
// @route   PUT /api/finance/:id
// @access  Private
export const updateTransaction = asyncHandler(async (req, res) => {
  const existing = await Transaction.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Transaction not found");
  }

  assertManual(existing);
  const transaction = await Transaction.findOneAndUpdate({ _id: existing._id, business: existing.business }, pick(req.body), {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: transaction });
});

// @desc    Delete a transaction
// @route   DELETE /api/finance/:id
// @access  Private
export const deleteTransaction = asyncHandler(async (req, res) => {
  const existing = await Transaction.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Transaction not found");
  }

  assertManual(existing);
  await existing.deleteOne();

  res.status(200).json({ success: true, data: {} });
});

// @desc    Monthly income vs expense breakdown for the last 6 months (for charts)
// @route   GET /api/finance/monthly-summary
// @access  Private
export const getMonthlySummary = asyncHandler(async (req, res) => {
  const sixMonthsAgo = new Date();
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
  sixMonthsAgo.setDate(1);
  sixMonthsAgo.setHours(0, 0, 0, 0);

  const match = { date: { $gte: sixMonthsAgo } };
  if (req.user?.business) match.business = req.user.business;

  const results = await Transaction.aggregate([
    { $match: match },
    {
      $group: {
        _id: { year: { $year: "$date" }, month: { $month: "$date" }, type: "$type" },
        total: { $sum: "$amount" },
      },
    },
    { $sort: { "_id.year": 1, "_id.month": 1 } },
  ]);

  res.status(200).json({ success: true, data: results });
});
