import Product from "../models/Product.js";
import StockMovement from "../models/StockMovement.js";
import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import { escapeRegex } from "../utils/sanitize.js";
import { bad, notFound } from "../utils/httpError.js";
import { notifyBusinessManagers } from "../utils/notify.js";

// @desc    Get inventory overview (all products with stock info + summary counts)
// @route   GET /api/inventory?search=&page=&limit=&stockStatus=
// @access  Private
export const getInventory = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const stockStatus = req.query.stockStatus || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { sku: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }

  if (stockStatus === "out_of_stock") {
    query.stock = { $lte: 0 };
  } else if (stockStatus === "low_stock") {
    query.$expr = { $and: [{ $gt: ["$stock", 0] }, { $lte: ["$stock", "$reorderLevel"] }] };
  }

  const total = await Product.countDocuments(query);

  const products = await Product.find(query)
    .sort({ stock: 1 })
    .skip((page - 1) * limit)
    .limit(limit);

  // Summary counts across the WHOLE catalog for this business, not just this page
  const businessMatch = req.user?.business ? { business: req.user.business } : {};
  const [inStock, lowStock, outOfStock] = await Promise.all([
    Product.countDocuments({ ...businessMatch, $expr: { $gt: ["$stock", "$reorderLevel"] } }),
    Product.countDocuments({
      ...businessMatch,
      $expr: { $and: [{ $gt: ["$stock", 0] }, { $lte: ["$stock", "$reorderLevel"] }] },
    }),
    Product.countDocuments({ ...businessMatch, stock: { $lte: 0 } }),
  ]);

  res.status(200).json({
    success: true,
    count: products.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    summary: { inStock, lowStock, outOfStock, totalProducts: total },
    data: products,
  });
});

// @desc    Adjust stock for a product (in / out / set exact quantity), logs a movement.
//          Every change is one atomic update, so it can't lose a concurrent sale.
// @route   POST /api/inventory/:productId/adjust
// @access  Private
// @body    { type: "in" | "out" | "adjustment", quantity: number, reason: string }
//          "adjustment" sets the stock to exactly `quantity` (0 is allowed: e.g. after a stock-take).
export const adjustStock = asyncHandler(async (req, res) => {
  const { type, quantity, reason } = req.body;
  const business = req.user.business;

  if (!["in", "out", "adjustment"].includes(type)) throw bad("Invalid adjustment type");

  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 0 || qty > 10000000 || (type !== "adjustment" && qty < 1)) {
    throw bad(
      type === "adjustment"
        ? "The new stock level must be a whole number, 0 or more"
        : "Quantity must be a whole number greater than 0"
    );
  }
  if (!mongoose.isValidObjectId(req.params.productId)) throw notFound("Product not found");

  const filter = { _id: req.params.productId, business };
  let product;
  if (type === "in") {
    product = await Product.findOneAndUpdate(filter, { $inc: { stock: qty } }, { new: true });
  } else if (type === "out") {
    product = await Product.findOneAndUpdate({ ...filter, stock: { $gte: qty } }, { $inc: { stock: -qty } }, { new: true });
    if (!product && (await Product.exists(filter))) throw bad("Cannot remove more stock than currently available");
  } else {
    product = await Product.findOneAndUpdate(filter, { $set: { stock: qty } }, { new: true });
  }
  if (!product) throw notFound("Product not found");

  const movement = await StockMovement.create({
    product: product._id,
    type,
    quantity: qty,
    reason: reason ? String(reason).slice(0, 200) : "",
    stockAfter: product.stock,
    business,
  });

  if (product.stock <= product.reorderLevel) {
    await notifyBusinessManagers({
      business,
      title: product.stock <= 0 ? "Product out of stock" : "Low stock alert",
      message: `"${product.name}" is down to ${product.stock} unit(s) (reorder level: ${product.reorderLevel}).`,
      type: "warning",
      link: "/admin/inventory",
    });
  }

  res.status(200).json({ success: true, data: { product, movement } });
});

// @desc    Get stock movement history for a product
// @route   GET /api/inventory/:productId/movements
// @access  Private
export const getStockMovements = asyncHandler(async (req, res) => {
  const query = { product: req.params.productId };
  if (req.user?.business) query.business = req.user.business;

  const movements = await StockMovement.find(query)
    .sort({ createdAt: -1 })
    .limit(50);

  res.status(200).json({ success: true, data: movements });
});
