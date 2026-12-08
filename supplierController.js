import Supplier from "../models/Supplier.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { clean, escapeRegex } from "../utils/sanitize.js";

// @desc    Get all suppliers (search + pagination)
// @route   GET /api/suppliers?search=&page=&limit=&status=
// @access  Private
export const getSuppliers = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;

  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { email: { $regex: escapeRegex(search), $options: "i" } },
      { contactPerson: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }

  if (status) {
    query.status = status;
  }

  const total = await Supplier.countDocuments(query);

  const suppliers = await Supplier.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: suppliers.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: suppliers,
  });
});

// @desc    Get single supplier
// @route   GET /api/suppliers/:id
// @access  Private
export const getSupplier = asyncHandler(async (req, res) => {
  const supplier = await Supplier.findById(req.params.id);

  if (!supplier || (req.user?.business && String(supplier.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Supplier not found");
  }

  res.status(200).json({ success: true, data: supplier });
});

// @desc    Create supplier
// @route   POST /api/suppliers
// @access  Private
export const createSupplier = asyncHandler(async (req, res) => {
  const supplier = await Supplier.create({ ...clean("supplier", req.body), business: req.user?.business });
  res.status(201).json({ success: true, data: supplier });
});

// @desc    Update supplier
// @route   PUT /api/suppliers/:id
// @access  Private
export const updateSupplier = asyncHandler(async (req, res) => {
  const existing = await Supplier.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Supplier not found");
  }

  const supplier = await Supplier.findOneAndUpdate({ _id: req.params.id, business: existing.business }, clean("supplier", req.body), {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: supplier });
});

// @desc    Delete supplier
// @route   DELETE /api/suppliers/:id
// @access  Private
export const deleteSupplier = asyncHandler(async (req, res) => {
  const existing = await Supplier.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Supplier not found");
  }

  await existing.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
