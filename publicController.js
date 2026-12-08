import Business from "../models/Business.js";
import Customer from "../models/Customer.js";
import Product from "../models/Product.js";
import Sale from "../models/Sale.js";

// Seeded demo businesses (see seed.js) must never be counted as real usage.
const DEMO_EMAIL_REGEX = /@demo\.bizflow\.local$/i;

const CACHE_MS = 5 * 60 * 1000;
let cache = { at: 0, data: null };

// @desc   Public, aggregate-only platform numbers for the landing / login
//         pages. No business names, no personal data, no amounts.
// @route  GET /api/public/stats
// @access Public
export const getPublicStats = async (req, res, next) => {
  try {
    if (cache.data && Date.now() - cache.at < CACHE_MS) {
      return res.status(200).json({ success: true, data: cache.data });
    }

    const demo = await Business.find({ email: DEMO_EMAIL_REGEX }).select("_id").lean();
    const demoIds = demo.map((b) => b._id);
    const notDemo = demoIds.length ? { business: { $nin: demoIds } } : {};

    const since = new Date();
    since.setMonth(since.getMonth() - 5, 1);
    since.setHours(0, 0, 0, 0);

    const [businesses, customers, products, orders, monthly] = await Promise.all([
      Business.countDocuments({
        status: "active",
        ...(demoIds.length ? { _id: { $nin: demoIds } } : {}),
      }),
      Customer.countDocuments(notDemo),
      Product.countDocuments(notDemo),
      Sale.countDocuments(notDemo),
      Sale.aggregate([
        { $match: { createdAt: { $gte: since }, ...notDemo } },
        {
          $group: {
            _id: { y: { $year: "$createdAt" }, m: { $month: "$createdAt" } },
            orders: { $sum: 1 },
          },
        },
        { $sort: { "_id.y": 1, "_id.m": 1 } },
      ]),
    ]);

    const data = {
      businesses,
      customers,
      products,
      orders,
      ordersByMonth: monthly.map((r) => ({
        month: `${r._id.y}-${String(r._id.m).padStart(2, "0")}`,
        orders: r.orders,
      })),
    };

    cache = { at: Date.now(), data };
    res.status(200).json({ success: true, data });
  } catch (err) {
    next(err);
  }
};
