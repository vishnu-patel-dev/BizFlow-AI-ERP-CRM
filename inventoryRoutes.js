import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getInventory,
  adjustStock,
  getStockMovements,
} from "../controllers/inventoryController.js";

const router = express.Router();

router.route("/").get(getInventory);
// Manually adjusting stock counts (including "set exact quantity") can hide
// shrinkage or errors — restrict to managers+. Selling/receiving stock
// through Sales/Purchases stays open to all staff.
router
  .route("/:productId/adjust")
  .post(authorize("business_owner", "super_admin", "manager"), adjustStock);
router.route("/:productId/movements").get(getStockMovements);

export default router;
