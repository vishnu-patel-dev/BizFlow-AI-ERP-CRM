import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getEmployees,
  getEmployee,
  createEmployee,
  updateEmployee,
  deleteEmployee,
  createLoginForEmployee,
} from "../controllers/employeeController.js";

const router = express.Router();

const canManage = authorize("business_owner", "super_admin", "manager");

router.route("/").get(getEmployees).post(canManage, createEmployee);
router.route("/:id").get(getEmployee).put(canManage, updateEmployee).delete(canManage, deleteEmployee);
router.route("/:id/create-login").post(canManage, createLoginForEmployee);

export default router;
