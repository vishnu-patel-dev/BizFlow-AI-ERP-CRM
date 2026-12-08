import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
} from "../controllers/customerController.js";

const router = express.Router();

router.route("/").get(getCustomers).post(createCustomer);

router
  .route("/:id")
  .get(getCustomer)
  .put(updateCustomer)
  .delete(authorize("business_owner", "super_admin", "manager"), deleteCustomer);

export default router;
