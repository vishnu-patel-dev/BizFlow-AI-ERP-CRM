import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import Product from "../models/Product.js";
import Sale from "../models/Sale.js";
import { buildDecisionSimulatorData, runDecisionSimulation } from "../services/decisionSimulatorService.js";

const PERIOD_DAYS = 90;

const loadBusinessData = async (business) => {
  const since = new Date(Date.now() - PERIOD_DAYS * 24 * 60 * 60 * 1000);
  const [products, sales] = await Promise.all([
    Product.find({ business, status: "active" }, "name sku price costPrice stock").sort({ name: 1 }).lean(),
    Sale.aggregate([
      { $match: { business, createdAt: { $gte: since }, status: { $ne: "cancelled" } } },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.product",
          units: {
            $sum: {
              $max: [0, { $subtract: ["$items.quantity", { $ifNull: ["$items.returnedQty", 0] }] }],
            },
          },
          revenue: {
            $sum: {
              $multiply: [
                { $max: [0, { $subtract: ["$items.quantity", { $ifNull: ["$items.returnedQty", 0] }] }] },
                "$items.unitPrice",
              ],
            },
          },
        },
      },
    ]),
  ]);
  return { products, sales };
};

const requireOwner = (req, res) => {
  if (req.user?.role !== "business_owner" || !req.user?.business) {
    res.status(403);
    throw new Error("The decision simulator is available to business owners only");
  }
};

export const getDecisionSimulatorData = asyncHandler(async (req, res) => {
  requireOwner(req, res);
  const { products, sales } = await loadBusinessData(req.user.business);
  const data = buildDecisionSimulatorData(products, sales, PERIOD_DAYS);
  res.status(200).json({ success: true, data });
});

export const simulateDecision = asyncHandler(async (req, res) => {
  requireOwner(req, res);
  const { scenario, value, productId } = req.body;
  const allowedScenarios = ["price_increase", "discount", "sales_decrease", "purchase"];

  if (!allowedScenarios.includes(scenario)) {
    res.status(400);
    throw new Error("Choose a supported scenario");
  }
  if (!Number.isFinite(value) || value <= 0 || (scenario === "purchase" ? value > 100000 : value > 100)) {
    res.status(400);
    throw new Error(scenario === "purchase" ? "Purchase quantity must be between 1 and 100000" : "Percentage must be greater than 0 and no more than 100");
  }
  if (scenario === "purchase" && (!Number.isInteger(value) || !mongoose.isValidObjectId(productId))) {
    res.status(400);
    throw new Error("Choose a valid product and a whole-number purchase quantity");
  }

  const { products, sales } = await loadBusinessData(req.user.business);
  if (scenario === "purchase" && !products.some((product) => String(product._id) === productId)) {
    res.status(404);
    throw new Error("Product not found in your active inventory");
  }
  const data = runDecisionSimulation({ products, sales, periodDays: PERIOD_DAYS, scenario, value, productId });
  res.status(200).json({ success: true, data });
});
