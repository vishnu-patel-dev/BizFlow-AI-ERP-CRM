import Sale from "../models/Sale.js";
import Purchase from "../models/Purchase.js";
import Product from "../models/Product.js";
import Transaction from "../models/Transaction.js";
import Customer from "../models/Customer.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { sendExport } from "../utils/exportUtils.js";
import { parseDateRange } from "../utils/sanitize.js";

const dateRangeFilter = (from, to, field = "createdAt") => {
  const filter = {};
  if (from || to) filter[field] = parseDateRange(from, to); // invalid → 400; "to" includes the whole day
  return filter;
};

const businessFilter = (req) => (req.user?.business ? { business: req.user.business } : {});

// @desc    Sales report — revenue over time, top products, top customers
// @route   GET /api/reports/sales?from=&to=
// @access  Private
export const getSalesReport = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const dateFilter = dateRangeFilter(from, to);
  const match = { ...dateFilter, ...businessFilter(req), status: { $ne: "cancelled" } };

  const [dailyRevenue, topProducts, topCustomers, totals] = await Promise.all([
    Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          revenue: { $sum: "$totalAmount" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Sale.aggregate([
      { $match: match },
      { $unwind: "$items" },
      {
        // Net of returns: units that came back are not "sold", and their value isn't revenue.
        $addFields: {
          netQty: { $subtract: ["$items.quantity", { $ifNull: ["$items.returnedQty", 0] }] },
        },
      },
      { $match: { netQty: { $gt: 0 } } },
      {
        $group: {
          _id: "$items.productName",
          quantitySold: { $sum: "$netQty" },
          revenue: { $sum: { $multiply: ["$items.unitPrice", "$netQty"] } },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: 10 },
    ]),
    Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$customer",
          totalSpent: { $sum: "$totalAmount" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { totalSpent: -1 } },
      { $limit: 10 },
      {
        $lookup: {
          from: "customers",
          localField: "_id",
          foreignField: "_id",
          as: "customer",
        },
      },
      { $unwind: { path: "$customer", preserveNullAndEmptyArrays: true } },
    ]),
    Sale.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          totalRevenue: { $sum: "$totalAmount" },
          totalOrders: { $sum: 1 },
          avgOrderValue: { $avg: "$totalAmount" },
        },
      },
    ]),
  ]);

  res.status(200).json({
    success: true,
    data: {
      totals: totals[0] || { totalRevenue: 0, totalOrders: 0, avgOrderValue: 0 },
      dailyRevenue,
      topProducts,
      topCustomers: topCustomers.map((c) => ({
        customerName: c.customer?.name || "Unknown",
        totalSpent: c.totalSpent,
        orders: c.orders,
      })),
    },
  });
});

// @desc    Purchase report — spend over time, top suppliers
// @route   GET /api/reports/purchases?from=&to=
// @access  Private
export const getPurchaseReport = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const dateFilter = dateRangeFilter(from, to);
  const match = { ...dateFilter, ...businessFilter(req), status: { $ne: "cancelled" } };

  const [dailySpend, topSuppliers, totals] = await Promise.all([
    Purchase.aggregate([
      { $match: match },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt" } },
          spend: { $sum: "$totalAmount" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Purchase.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$supplier",
          totalSpent: { $sum: "$totalAmount" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { totalSpent: -1 } },
      { $limit: 10 },
      {
        $lookup: {
          from: "suppliers",
          localField: "_id",
          foreignField: "_id",
          as: "supplier",
        },
      },
      { $unwind: { path: "$supplier", preserveNullAndEmptyArrays: true } },
    ]),
    Purchase.aggregate([
      { $match: match },
      { $group: { _id: null, totalSpend: { $sum: "$totalAmount" }, totalOrders: { $sum: 1 } } },
    ]),
  ]);

  res.status(200).json({
    success: true,
    data: {
      totals: totals[0] || { totalSpend: 0, totalOrders: 0 },
      dailySpend,
      topSuppliers: topSuppliers.map((s) => ({
        supplierName: s.supplier?.name || "Unknown",
        totalSpent: s.totalSpent,
        orders: s.orders,
      })),
    },
  });
});

// @desc    Inventory report — stock value, low/out-of-stock breakdown, by category
// @route   GET /api/reports/inventory
// @access  Private
export const getInventoryReport = asyncHandler(async (req, res) => {
  const match = businessFilter(req);

  const [byCategory, stockLevels, totals] = await Promise.all([
    Product.aggregate([
      { $match: match },
      {
        $group: {
          _id: "$category",
          products: { $sum: 1 },
          stockValue: { $sum: { $multiply: ["$stock", "$price"] } },
        },
      },
      { $sort: { stockValue: -1 } },
    ]),
    Product.aggregate([
      { $match: match },
      {
        $bucket: {
          groupBy: "$stock",
          boundaries: [0, 1, 10, 50, 100, Infinity],
          default: "other",
          output: { count: { $sum: 1 } },
        },
      },
    ]),
    Product.aggregate([
      { $match: match },
      {
        $group: {
          _id: null,
          totalProducts: { $sum: 1 },
          totalStockValue: { $sum: { $multiply: ["$stock", "$price"] } },
          totalUnits: { $sum: "$stock" },
        },
      },
    ]),
  ]);

  res.status(200).json({
    success: true,
    data: {
      totals: totals[0] || { totalProducts: 0, totalStockValue: 0, totalUnits: 0 },
      byCategory,
      stockLevels,
    },
  });
});

// @desc    Finance report — income vs expense over time, by category
// @route   GET /api/reports/finance?from=&to=
// @access  Private
export const getFinanceReport = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const dateFilter = { ...dateRangeFilter(from, to, "date"), ...businessFilter(req) };

  const [dailyTrend, byCategory, totals] = await Promise.all([
    Transaction.aggregate([
      { $match: dateFilter },
      {
        $group: {
          _id: { date: { $dateToString: { format: "%Y-%m-%d", date: "$date" } }, type: "$type" },
          total: { $sum: "$amount" },
        },
      },
      { $sort: { "_id.date": 1 } },
    ]),
    Transaction.aggregate([
      { $match: dateFilter },
      { $group: { _id: { category: "$category", type: "$type" }, total: { $sum: "$amount" } } },
      { $sort: { total: -1 } },
    ]),
    Transaction.aggregate([
      { $match: dateFilter },
      { $group: { _id: "$type", total: { $sum: "$amount" } } },
    ]),
  ]);

  const totalsMap = Object.fromEntries(totals.map((t) => [t._id, t.total]));

  res.status(200).json({
    success: true,
    data: {
      totals: {
        totalIncome: totalsMap.income || 0,
        totalExpense: totalsMap.expense || 0,
        netProfit: (totalsMap.income || 0) - (totalsMap.expense || 0),
      },
      dailyTrend,
      byCategory,
    },
  });
});

// @desc    High-level overview combining all reports for a summary dashboard
// @route   GET /api/reports/overview
// @access  Private
export const getOverviewReport = asyncHandler(async (req, res) => {
  const match = businessFilter(req);

  const [salesTotals, purchaseTotals, financeTotals, customerCount, productCount] =
    await Promise.all([
      Sale.aggregate([
        { $match: { ...match, status: { $ne: "cancelled" } } },
        { $group: { _id: null, totalRevenue: { $sum: "$totalAmount" }, totalOrders: { $sum: 1 } } },
      ]),
      Purchase.aggregate([
        { $match: { ...match, status: { $ne: "cancelled" } } },
        { $group: { _id: null, totalSpend: { $sum: "$totalAmount" }, totalOrders: { $sum: 1 } } },
      ]),
      Transaction.aggregate([
        { $match: match },
        { $group: { _id: "$type", total: { $sum: "$amount" } } },
      ]),
      Customer.countDocuments(match),
      Product.countDocuments(match),
    ]);

  const financeMap = Object.fromEntries(financeTotals.map((t) => [t._id, t.total]));

  res.status(200).json({
    success: true,
    data: {
      totalRevenue: salesTotals[0]?.totalRevenue || 0,
      totalOrders: salesTotals[0]?.totalOrders || 0,
      totalPurchaseSpend: purchaseTotals[0]?.totalSpend || 0,
      totalIncome: financeMap.income || 0,
      totalExpense: financeMap.expense || 0,
      totalCustomers: customerCount,
      totalProducts: productCount,
    },
  });
});

// @desc    Export sales as CSV / Excel / PDF
// @route   GET /api/reports/sales/export?format=csv|excel|pdf&from=&to=
// @access  Private
export const exportSales = asyncHandler(async (req, res) => {
  const { format, from, to } = req.query;
  const match = { ...businessFilter(req), ...dateRangeFilter(from, to) };

  const sales = await Sale.find(match).populate("customer", "name email").sort({ createdAt: -1 });

  const columns = [
    { key: "invoiceNumber", label: "Invoice #" },
    { key: "date", label: "Date" },
    { key: "customer", label: "Customer" },
    { key: "items", label: "Items" },
    { key: "totalAmount", label: "Total" },
    { key: "amountPaid", label: "Paid" },
    { key: "paymentStatus", label: "Payment Status" },
    { key: "status", label: "Status" },
  ];

  const rows = sales.map((s) => ({
    invoiceNumber: s.invoiceNumber,
    date: s.createdAt.toISOString().slice(0, 10),
    customer: s.customer?.name || "—",
    items: s.items.length,
    totalAmount: s.totalAmount,
    amountPaid: s.amountPaid,
    paymentStatus: s.paymentStatus,
    status: s.status,
  }));

  await sendExport(res, { format, filename: "sales-report", title: "Sales Report", columns, rows });
});

// @desc    Export purchases as CSV / Excel / PDF
// @route   GET /api/reports/purchases/export?format=csv|excel|pdf&from=&to=
// @access  Private
export const exportPurchases = asyncHandler(async (req, res) => {
  const { format, from, to } = req.query;
  const match = { ...businessFilter(req), ...dateRangeFilter(from, to) };

  const purchases = await Purchase.find(match).populate("supplier", "name").sort({ createdAt: -1 });

  const columns = [
    { key: "purchaseNumber", label: "PO #" },
    { key: "date", label: "Date" },
    { key: "supplier", label: "Supplier" },
    { key: "items", label: "Items" },
    { key: "totalAmount", label: "Total" },
    { key: "status", label: "Status" },
  ];

  const rows = purchases.map((p) => ({
    purchaseNumber: p.purchaseNumber,
    date: p.createdAt.toISOString().slice(0, 10),
    supplier: p.supplier?.name || "—",
    items: p.items.length,
    totalAmount: p.totalAmount,
    status: p.status,
  }));

  await sendExport(res, { format, filename: "purchase-report", title: "Purchase Report", columns, rows });
});

// @desc    Export inventory as CSV / Excel / PDF
// @route   GET /api/reports/inventory/export?format=csv|excel|pdf
// @access  Private
export const exportInventory = asyncHandler(async (req, res) => {
  const { format } = req.query;
  const products = await Product.find(businessFilter(req)).sort({ stock: 1 });

  const columns = [
    { key: "sku", label: "SKU" },
    { key: "name", label: "Product" },
    { key: "category", label: "Category" },
    { key: "stock", label: "Stock" },
    { key: "reorderLevel", label: "Reorder Level" },
    { key: "price", label: "Price" },
    { key: "stockValue", label: "Stock Value" },
  ];

  const rows = products.map((p) => ({
    sku: p.sku,
    name: p.name,
    category: p.category,
    stock: p.stock,
    reorderLevel: p.reorderLevel,
    price: p.price,
    stockValue: Math.round(p.stock * p.price),
  }));

  await sendExport(res, { format, filename: "inventory-report", title: "Inventory Report", columns, rows });
});

// @desc    Export customers as CSV / Excel / PDF
// @route   GET /api/reports/customers/export?format=csv|excel|pdf
// @access  Private
export const exportCustomers = asyncHandler(async (req, res) => {
  const { format } = req.query;
  const customers = await Customer.find(businessFilter(req)).sort({ totalSpent: -1 });

  const columns = [
    { key: "name", label: "Name" },
    { key: "email", label: "Email" },
    { key: "phone", label: "Phone" },
    { key: "company", label: "Company" },
    { key: "totalOrders", label: "Total Orders" },
    { key: "totalSpent", label: "Total Spent" },
    { key: "status", label: "Status" },
  ];

  const rows = customers.map((c) => ({
    name: c.name,
    email: c.email,
    phone: c.phone,
    company: c.company || "—",
    totalOrders: c.totalOrders || 0,
    totalSpent: c.totalSpent || 0,
    status: c.status,
  }));

  await sendExport(res, { format, filename: "customers-report", title: "Customers Report", columns, rows });
});

// @desc    Export finance transactions as CSV / Excel / PDF
// @route   GET /api/reports/finance/export?format=csv|excel|pdf&from=&to=
// @access  Private
export const exportFinance = asyncHandler(async (req, res) => {
  const { format, from, to } = req.query;
  const dateFilter = { ...dateRangeFilter(from, to, "date"), ...businessFilter(req) };

  const transactions = await Transaction.find(dateFilter).sort({ date: -1 });

  const columns = [
    { key: "date", label: "Date" },
    { key: "type", label: "Type" },
    { key: "category", label: "Category" },
    { key: "description", label: "Description" },
    { key: "amount", label: "Amount" },
  ];

  const rows = transactions.map((t) => ({
    date: t.date.toISOString().slice(0, 10),
    type: t.type,
    category: t.category,
    description: t.description || "—",
    amount: t.amount,
  }));

  await sendExport(res, { format, filename: "finance-report", title: "Finance Report", columns, rows });
});
