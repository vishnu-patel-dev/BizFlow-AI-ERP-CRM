import express from "express";
import { authorize } from "../middleware/auth.js";
import { requireTenant, skipFor } from "../middleware/tenant.js";
import {
  getSalesForecast,
  getInventoryPredictions,
  getBusinessInsights,
  getDashboardSummary,
} from "../controllers/analyticsController.js";

const router = express.Router();

// Super Admin gets platform-only stats (no business needed); owners/managers
// must belong to a business. Every other role (customers included) is refused —
// these queries fall back to ALL tenants when the user has no business.
router.get(
  "/dashboard-summary",
  authorize("super_admin", "business_owner", "manager"),
  skipFor(["super_admin"], requireTenant),
  getDashboardSummary
);
const ownerManager = [authorize("business_owner", "manager"), requireTenant];
router.get("/sales-forecast", ...ownerManager, getSalesForecast);
router.get("/inventory-predictions", ...ownerManager, getInventoryPredictions);
router.get("/business-insights", ...ownerManager, getBusinessInsights);

export default router;
