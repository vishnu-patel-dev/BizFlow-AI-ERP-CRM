import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getAttendance,
  checkIn,
  checkOut,
  markAttendance,
  exportAttendance,
} from "../controllers/attendanceController.js";

const router = express.Router();

router.get("/", getAttendance);
router.post("/check-in", checkIn);
router.post("/check-out", checkOut);
router.post("/mark", authorize("business_owner", "super_admin", "manager"), markAttendance);
router.get("/export", authorize("business_owner", "super_admin", "manager"), exportAttendance);

export default router;
