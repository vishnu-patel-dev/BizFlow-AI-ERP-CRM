import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getTransactions,
  getTransaction,
  createTransaction,
  updateTransaction,
  deleteTransaction,
  getMonthlySummary,
} from "../controllers/financeController.js";

const router = express.Router();

// Finance records are visible to whoever can view the module (UI already
// restricts the Finance page to owners/admins/managers), but writes are
// enforced here too so the rule holds even if called directly.
const canManage = authorize("business_owner", "super_admin", "manager");

router.route("/").get(getTransactions).post(canManage, createTransaction);
router.route("/monthly-summary").get(getMonthlySummary);
router
  .route("/:id")
  .get(getTransaction)
  .put(canManage, updateTransaction)
  .delete(canManage, deleteTransaction);

export default router;
