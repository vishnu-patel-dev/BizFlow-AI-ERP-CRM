import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getMyBusiness,
  updateMyBusiness,
  getAllBusinesses,
  updateBusinessStatus,
  updateBusinessPlan,
  createBusinessWithOwner,
  getSubscriptions,
} from "../controllers/businessController.js";

const router = express.Router();

// Anyone with a business can read it; only the Business Owner may change it
// (the controller documented this, but the route had no role check).
router.route("/me").get(getMyBusiness).put(authorize("business_owner"), updateMyBusiness);

// Platform-wide business management — super_admin only.
router.get("/", authorize("super_admin"), getAllBusinesses);
router.post("/", authorize("super_admin"), createBusinessWithOwner);
router.get("/subscriptions", authorize("super_admin"), getSubscriptions);
router.put("/:id/status", authorize("super_admin"), updateBusinessStatus);
router.put("/:id/plan", authorize("super_admin"), updateBusinessPlan);

export default router;
