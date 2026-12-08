import Category from "../models/Category.js";
import Product from "../models/Product.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { clean, escapeRegex } from "../utils/sanitize.js";

// @desc    Get all categories (with live product counts)
// @route   GET /api/categories?search=&page=&limit=
// @access  Private
export const getCategories = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (search) {
    query.name = { $regex: escapeRegex(search), $options: "i" };
  }

  const total = await Category.countDocuments(query);

  const categories = await Category.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();

  // Attach live product counts per category name (scoped to the same business)
  const productMatch = req.user?.business ? { business: req.user.business } : {};
  const counts = await Product.aggregate([
    { $match: productMatch },
    { $group: { _id: "$category", count: { $sum: 1 } } },
  ]);
  const countMap = Object.fromEntries(counts.map((c) => [c._id, c.count]));

  const data = categories.map((c) => ({
    ...c,
    productCount: countMap[c.name] || 0,
  }));

  res.status(200).json({
    success: true,
    count: data.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data,
  });
});

// @desc    Get single category
// @route   GET /api/categories/:id
// @access  Private
export const getCategory = asyncHandler(async (req, res) => {
  const category = await Category.findById(req.params.id);

  if (!category || (req.user?.business && String(category.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Category not found");
  }

  res.status(200).json({ success: true, data: category });
});

// @desc    Create category
// @route   POST /api/categories
// @access  Private
export const createCategory = asyncHandler(async (req, res) => {
  const category = await Category.create({ ...clean("category", req.body), business: req.user?.business });
  res.status(201).json({ success: true, data: category });
});

// @desc    Update category
// @route   PUT /api/categories/:id
// @access  Private
export const updateCategory = asyncHandler(async (req, res) => {
  const existing = await Category.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Category not found");
  }

  const category = await Category.findOneAndUpdate({ _id: req.params.id, business: existing.business }, clean("category", req.body), {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: category });
});

// @desc    Delete category
// @route   DELETE /api/categories/:id
// @access  Private
export const deleteCategory = asyncHandler(async (req, res) => {
  const category = await Category.findById(req.params.id);

  if (!category || (req.user?.business && String(category.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Category not found");
  }

  const productsUsingIt = await Product.countDocuments({ category: category.name });
  if (productsUsingIt > 0) {
    res.status(400);
    throw new Error(
      `Cannot delete: ${productsUsingIt} product(s) still use this category`
    );
  }

  await category.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
