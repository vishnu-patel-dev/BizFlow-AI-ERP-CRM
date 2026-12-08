import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getEarlyWarnings,
  getHealthScore,
  getCashflowRisk,
  getChurnRisk,
  getDailyBrief,
  getLeadScores,
  getExpenseAnomalies,
  getBusinessReport,
} from "../controllers/intelligenceController.js";

const router = express.Router();

const ownerManager = authorize("business_owner", "manager");

// Computed from the signed-in user's own business data only.
router.get("/daily-brief", ownerManager, getDailyBrief);
router.get("/health-score", ownerManager, getHealthScore);
router.get("/early-warnings", ownerManager, getEarlyWarnings);
router.get("/cashflow-risk", ownerManager, getCashflowRisk);
router.get("/churn-risk", ownerManager, getChurnRisk);
router.get("/expense-anomalies", ownerManager, getExpenseAnomalies);
router.get("/report", ownerManager, getBusinessReport);

// Sales Executive sees only their assigned leads.
router.get("/lead-scores", authorize("business_owner", "manager", "sales_executive"), getLeadScores);

export default router;
