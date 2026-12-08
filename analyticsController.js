import Sale from "../models/Sale.js";
import Product from "../models/Product.js";
import StockMovement from "../models/StockMovement.js";
import Customer from "../models/Customer.js";
import Transaction from "../models/Transaction.js";
import Business from "../models/Business.js";
import asyncHandler from "../middleware/asyncHandler.js";

const businessFilter = (req) => (req.user?.business ? { business: req.user.business } : {});

/** Simple linear regression: returns { slope, intercept } for y = slope*x + intercept */
export const linearRegression = (points) => {
  const n = points.length;
  if (n === 0) return { slope: 0, intercept: 0 };
  const sumX = points.reduce((s, p) => s + p.x, 0);
  const sumY = points.reduce((s, p) => s + p.y, 0);
  const sumXY = points.reduce((s, p) => s + p.x * p.y, 0);
  const sumXX = points.reduce((s, p) => s + p.x * p.x, 0);
  const denom = n * sumXX - sumX * sumX;
  if (denom === 0) return { slope: 0, intercept: sumY / n };
  const slope = (n * sumXY - sumX * sumY) / denom;
  const intercept = (sumY - slope * sumX) / n;
  return { slope, intercept };
};

// @desc    Sales forecast — linear regression over the last 30 days of revenue,
//          projected forward 7 days. A basic statistical trendline, not a
//          machine-learning model — framed honestly as such.
// @route   GET /api/analytics/sales-forecast
// @access  Private
export const getSalesForecast = asyncHandler(async (req, res) => {
  const since = new Date();
  since.setDate(since.getDate() - 30);

  const daily = await Sale.aggregate([
    { $match: { ...businessFilter(req), createdAt: { $gte: since }, status: { $ne: "cancelled" } } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
        revenue: { $sum: "$totalAmount" },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  if (daily.length < 3) {
    return res.status(200).json({
      success: true,
      data: {
        history: daily,
        forecast: [],
        trend: "insufficient_data",
        message: "Not enough sales history yet to forecast — need at least a few days of data.",
      },
    });
  }

  const points = daily.map((d, i) => ({ x: i, y: d.revenue }));
  const { slope, intercept } = linearRegression(points);

  const lastIndex = points.length - 1;
  const forecast = [];
  for (let i = 1; i <= 7; i++) {
    const x = lastIndex + i;
    const date = new Date(daily[daily.length - 1]._id);
    date.setDate(date.getDate() + i);
    forecast.push({
      date: date.toISOString().slice(0, 10),
      predictedRevenue: Math.max(0, Math.round(slope * x + intercept)),
    });
  }

  const trend = slope > 1 ? "up" : slope < -1 ? "down" : "flat";
  const avgDaily = points.reduce((s, p) => s + p.y, 0) / points.length;

  res.status(200).json({
    success: true,
    data: {
      history: daily,
      forecast,
      trend,
      avgDailyRevenue: Math.round(avgDaily),
      dailyChangeRate: Math.round(slope),
    },
  });
});

// @desc    Inventory prediction — days-to-stockout estimate from recent sales velocity
// @route   GET /api/analytics/inventory-predictions
// @access  Private
export const getInventoryPredictions = asyncHandler(async (req, res) => {
  const since = new Date();
  since.setDate(since.getDate() - 30);

  const products = await Product.find(businessFilter(req));

  const velocity = await StockMovement.aggregate([
    {
      $match: {
        ...businessFilter(req),
        type: "out",
        createdAt: { $gte: since },
      },
    },
    { $group: { _id: "$product", totalOut: { $sum: "$quantity" } } },
  ]);
  const velocityMap = Object.fromEntries(velocity.map((v) => [String(v._id), v.totalOut]));

  const predictions = products
    .map((p) => {
      const totalSold = velocityMap[String(p._id)] || 0;
      const dailyVelocity = totalSold / 30;
      const daysToStockout = dailyVelocity > 0 ? Math.round(p.stock / dailyVelocity) : null;

      let urgency = "none";
      if (p.stock <= 0) urgency = "out_of_stock";
      else if (daysToStockout !== null && daysToStockout <= 7) urgency = "urgent";
      else if (daysToStockout !== null && daysToStockout <= 14) urgency = "soon";
      else if (p.stock <= p.reorderLevel) urgency = "low_stock";

      // Suggested reorder: cover 30 days at the current sales pace, and never
      // less than double the reorder level; order only the shortfall.
      const targetStock = Math.max(Math.ceil(dailyVelocity * 30), p.reorderLevel * 2);
      const suggestedReorderQty = Math.max(0, targetStock - p.stock);

      return {
        productId: p._id,
        name: p.name,
        sku: p.sku,
        currentStock: p.stock,
        reorderLevel: p.reorderLevel,
        dailyVelocity: Math.round(dailyVelocity * 10) / 10,
        daysToStockout,
        urgency,
        suggestedReorderQty,
      };
    })
    .filter((p) => p.urgency !== "none")
    .sort((a, b) => (a.daysToStockout ?? 0) - (b.daysToStockout ?? 0));

  res.status(200).json({ success: true, count: predictions.length, data: predictions });
});

// @desc    Dashboard summary — powers the main Dashboard cards/chart/recent-
//          orders widget. Shape differs by role, computed live from MongoDB
//          (nothing hard-coded):
//            super_admin    → platform-wide Business Owner stats only
//                             (never business-internal data — Rule 5)
//            business_owner
//            /manager       → this business's revenue/orders/customers/
//                             profit, a 6-month sales trend, and its 5 most
//                             recent sales
// @route   GET /api/analytics/dashboard-summary
// @access  Private
export const getDashboardSummary = asyncHandler(async (req, res) => {
  // ---- Super Admin: platform/business-owner-level info only ----
  if (req.user.role === "super_admin") {
    const startOfMonth = new Date();
    startOfMonth.setDate(1);
    startOfMonth.setHours(0, 0, 0, 0);

    const [totalBusinesses, activeBusinesses, newThisMonth, recentBusinesses] =
      await Promise.all([
        Business.countDocuments({}),
        Business.countDocuments({ status: "active" }),
        Business.countDocuments({ createdAt: { $gte: startOfMonth } }),
        Business.find({}).sort({ createdAt: -1 }).limit(5),
      ]);

    return res.status(200).json({
      success: true,
      data: {
        role: "super_admin",
        totalBusinesses,
        activeBusinesses,
        newBusinessesThisMonth: newThisMonth,
        recentBusinesses: recentBusinesses.map((b) => ({
          id: b._id,
          name: b.name,
          ownerName: b.ownerName,
          email: b.email,
          status: b.status,
          createdAt: b.createdAt,
        })),
      },
    });
  }

  // ---- Business Owner / Manager: this business's own operational data ----
  const match = businessFilter(req);
  const now = new Date();
  const last30 = new Date(now);
  last30.setDate(last30.getDate() - 30);
  const prev30 = new Date(now);
  prev30.setDate(prev30.getDate() - 60);

  const sixMonthsAgo = new Date(now);
  sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 5);
  sixMonthsAgo.setDate(1);
  sixMonthsAgo.setHours(0, 0, 0, 0);

  const [
    last30Sales,
    prev30Sales,
    totalCustomers,
    financeLast30,
    monthlySalesRaw,
    recentSales,
  ] = await Promise.all([
    Sale.aggregate([
      { $match: { ...match, createdAt: { $gte: last30 }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]),
    Sale.aggregate([
      { $match: { ...match, createdAt: { $gte: prev30, $lt: last30 }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]),
    Customer.countDocuments(match),
    Transaction.aggregate([
      { $match: { ...match, date: { $gte: last30 } } },
      { $group: { _id: "$type", total: { $sum: "$amount" } } },
    ]),
    Sale.aggregate([
      { $match: { ...match, createdAt: { $gte: sixMonthsAgo }, status: { $ne: "cancelled" } } },
      {
        $group: {
          _id: { year: { $year: "$createdAt" }, month: { $month: "$createdAt" } },
          sales: { $sum: "$totalAmount" },
        },
      },
      { $sort: { "_id.year": 1, "_id.month": 1 } },
    ]),
    Sale.find(match).populate("customer", "name").sort({ createdAt: -1 }).limit(5),
  ]);

  const revenueNow = last30Sales[0]?.revenue || 0;
  const revenuePrev = prev30Sales[0]?.revenue || 0;
  const revenueGrowthPct =
    revenuePrev > 0 ? Math.round(((revenueNow - revenuePrev) / revenuePrev) * 100) : null;

  const ordersNow = last30Sales[0]?.orders || 0;
  const ordersPrev = prev30Sales[0]?.orders || 0;
  const ordersGrowthPct =
    ordersPrev > 0 ? Math.round(((ordersNow - ordersPrev) / ordersPrev) * 100) : null;

  const financeMap = Object.fromEntries(financeLast30.map((t) => [t._id, t.total]));
  const profit = (financeMap.income || 0) - (financeMap.expense || 0);

  const MONTH_LABELS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const monthlySalesMap = Object.fromEntries(
    monthlySalesRaw.map((m) => [`${m._id.year}-${m._id.month}`, m.sales])
  );
  const monthlySales = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now);
    d.setMonth(d.getMonth() - i);
    const key = `${d.getFullYear()}-${d.getMonth() + 1}`;
    monthlySales.push({
      month: MONTH_LABELS[d.getMonth()],
      sales: monthlySalesMap[key] || 0,
    });
  }

  res.status(200).json({
    success: true,
    data: {
      role: req.user.role,
      totalRevenue: revenueNow,
      totalOrders: ordersNow,
      totalCustomers,
      profit,
      revenueGrowthPct,
      ordersGrowthPct,
      monthlySales,
      recentOrders: recentSales.map((s) => ({
        id: s.invoiceNumber,
        customer: s.customer?.name || "—",
        amount: s.totalAmount,
        status: s.status,
      })),
    },
  });
});

// @desc    Rule-based business insights computed from real data (revenue trend,
//          top products, quiet customers, cash flow). Not LLM-generated.
// @route   GET /api/analytics/business-insights
// @access  Private
export const getBusinessInsights = asyncHandler(async (req, res) => {
  const match = businessFilter(req);
  const now = new Date();
  const last30 = new Date(now);
  last30.setDate(last30.getDate() - 30);
  const prev30 = new Date(now);
  prev30.setDate(prev30.getDate() - 60);

  const [last30Sales, prev30Sales, topProducts, quietCustomers, financeTrend] = await Promise.all([
    Sale.aggregate([
      { $match: { ...match, createdAt: { $gte: last30 }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]),
    Sale.aggregate([
      { $match: { ...match, createdAt: { $gte: prev30, $lt: last30 }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]),
    Sale.aggregate([
      { $match: { ...match, createdAt: { $gte: last30 }, status: { $ne: "cancelled" } } },
      { $unwind: "$items" },
      { $group: { _id: "$items.productName", revenue: { $sum: "$items.total" }, qty: { $sum: "$items.quantity" } } },
      { $sort: { revenue: -1 } },
      { $limit: 5 },
    ]),
    Customer.find({ ...match, totalOrders: { $gt: 0 }, updatedAt: { $lt: last30 } })
      .sort({ totalSpent: -1 })
      .limit(5),
    Transaction.aggregate([
      { $match: { ...match, date: { $gte: last30 } } },
      { $group: { _id: "$type", total: { $sum: "$amount" } } },
    ]),
  ]);

  const revenueNow = last30Sales[0]?.revenue || 0;
  const revenuePrev = prev30Sales[0]?.revenue || 0;
  const revenueChangePct = revenuePrev > 0 ? Math.round(((revenueNow - revenuePrev) / revenuePrev) * 100) : null;

  const financeMap = Object.fromEntries(financeTrend.map((t) => [t._id, t.total]));
  const netProfit30 = (financeMap.income || 0) - (financeMap.expense || 0);

  // Plain-language insight strings built directly from the numbers above —
  // computed from this business's own data, not templated filler.
  const insights = [];

  if (revenueChangePct !== null) {
    insights.push({
      type: revenueChangePct >= 0 ? "success" : "warning",
      text:
        revenueChangePct >= 0
          ? `Revenue is up ${revenueChangePct}% over the last 30 days compared to the 30 days before.`
          : `Revenue is down ${Math.abs(revenueChangePct)}% over the last 30 days compared to the 30 days before.`,
    });
  }

  if (topProducts[0]) {
    insights.push({
      type: "info",
      text: `"${topProducts[0]._id}" is your top seller this month — ₹${Math.round(
        topProducts[0].revenue
      ).toLocaleString("en-IN")} from ${topProducts[0].qty} unit(s).`,
    });
  }

  if (quietCustomers.length > 0) {
    insights.push({
      type: "warning",
      text: `${quietCustomers.length} previously active customer(s) haven't ordered in 30+ days — consider reaching out (top: ${quietCustomers[0].name}).`,
    });
  }

  insights.push({
    type: netProfit30 >= 0 ? "success" : "error",
    text:
      netProfit30 >= 0
        ? `Net profit over the last 30 days is ₹${Math.round(netProfit30).toLocaleString("en-IN")}.`
        : `Expenses have exceeded income by ₹${Math.round(Math.abs(netProfit30)).toLocaleString("en-IN")} over the last 30 days.`,
  });

  res.status(200).json({
    success: true,
    data: {
      revenueNow,
      revenuePrev,
      revenueChangePct,
      ordersNow: last30Sales[0]?.orders || 0,
      topProducts,
      quietCustomers: quietCustomers.map((c) => ({
        name: c.name,
        totalSpent: c.totalSpent,
        lastActive: c.updatedAt,
      })),
      netProfit30,
      insights,
    },
  });
});
