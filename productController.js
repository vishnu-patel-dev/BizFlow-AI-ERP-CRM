import Product from "../models/Product.js";
import StockMovement from "../models/StockMovement.js";
import { clean, escapeRegex } from "../utils/sanitize.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { isCloudinaryConfigured, uploadBufferToCloudinary } from "../config/cloudinary.js";

const storeProductImage = async (file) => {
  if (isCloudinaryConfigured()) {
    const result = await uploadBufferToCloudinary(file.buffer, "bizflow/products");
    return result.secure_url;
  }
  return `data:${file.mimetype};base64,${file.buffer.toString("base64")}`;
};

// @desc    Get all products (search + pagination + stock filter)
// @route   GET /api/products?search=&page=&limit=&status=&stockStatus=
// @access  Private
export const getProducts = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";
  const stockStatus = req.query.stockStatus || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { sku: { $regex: escapeRegex(search), $options: "i" } },
      { category: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }

  if (status) {
    query.status = status;
  }

  if (stockStatus === "out_of_stock") {
    query.stock = { $lte: 0 };
  } else if (stockStatus === "low_stock") {
    query.$expr = { $and: [{ $gt: ["$stock", 0] }, { $lte: ["$stock", "$reorderLevel"] }] };
  }

  const total = await Product.countDocuments(query);

  const products = await Product.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: products.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: products,
  });
});

// @desc    Get single product
// @route   GET /api/products/:id
// @access  Private
export const getProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id);

  if (!product || (req.user?.business && String(product.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Product not found");
  }

  res.status(200).json({ success: true, data: product });
});

// @desc    Create product
// @route   POST /api/products
// @access  Private
export const createProduct = asyncHandler(async (req, res) => {
  // Opening stock is allowed on creation only (and is logged); afterwards stock moves
  // through Inventory adjustments, purchases and sales.
  const opening = req.body.stock === undefined || req.body.stock === "" ? 0 : Number(req.body.stock);
  if (!Number.isInteger(opening) || opening < 0) {
    res.status(400);
    throw new Error("Stock must be a whole number, 0 or more");
  }
  const productData = clean("product", req.body);
  delete productData.image;
  if (req.file) productData.image = await storeProductImage(req.file);
  const product = await Product.create({
    ...productData,
    stock: opening,
    business: req.user.business,
  });
  if (opening > 0) {
    await StockMovement.create({
      product: product._id, type: "in", quantity: opening, reason: "Opening stock", stockAfter: opening, business: product.business,
    });
  }
  res.status(201).json({ success: true, data: product });
});

// @desc    Update product
// @route   PUT /api/products/:id
// @access  Private
export const updateProduct = asyncHandler(async (req, res) => {
  const existing = await Product.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Product not found");
  }

  // `stock` and `business` are never taken from the request here (see utils/sanitize.js).
  const product = await Product.findOneAndUpdate({ _id: req.params.id, business: existing.business }, clean("product", req.body), {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: product });
});

// @desc    Delete product
// @route   DELETE /api/products/:id
// @access  Private
export const deleteProduct = asyncHandler(async (req, res) => {
  const existing = await Product.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Product not found");
  }

  await existing.deleteOne();

  res.status(200).json({ success: true, data: {} });
});

// @desc    Upload/replace a product's image. Uses Cloudinary when configured
//          (CLOUDINARY_* env vars) for CDN delivery; otherwise stores the
//          image as a base64 data URL directly on the product document so
//          the feature still works with zero extra setup in dev/demo.
// @route   POST /api/products/:id/image
// @access  Private (canManage — same as create/update)
export const uploadProductImage = asyncHandler(async (req, res) => {
  const existing = await Product.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Product not found");
  }

  if (!req.file) {
    res.status(400);
    throw new Error("An image file is required");
  }

  existing.image = await storeProductImage(req.file);
  await existing.save();

  res.status(200).json({ success: true, data: existing });
});
