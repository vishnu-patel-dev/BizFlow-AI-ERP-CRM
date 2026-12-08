import express from "express";
import rateLimit from "express-rate-limit";
import {
  registerBusinessOwner,
  registerCustomer,
  login,
  verifyLoginOtp,
  resendLoginOtp,
  getMe,
  updateProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  verifyOtp,
  resendOtp,
} from "../controllers/authController.js";
import { protect } from "../middleware/auth.js";

const router = express.Router();
const otpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "test" ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "OTP_RATE_LIMITED", message: "Too many verification attempts. Please try again later." },
});
const otpResendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "test" ? 1000 : 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "OTP_RATE_LIMITED", message: "Too many code requests. Please try again later." },
});
const loginOtpVerifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "test" ? 1000 : 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "LOGIN_OTP_RATE_LIMITED", message: "Too many login code attempts. Please try again later." },
});
const loginOtpResendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "test" ? 1000 : 5,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, code: "LOGIN_OTP_RATE_LIMITED", message: "Too many login code requests. Please try again later." },
});

router.post("/register/business-owner", registerBusinessOwner);
router.post("/register/customer", registerCustomer);
router.post("/login", login);
router.post("/login/verify-otp", loginOtpVerifyLimiter, verifyLoginOtp);
router.post("/login/resend-otp", loginOtpResendLimiter, resendLoginOtp);
router.post("/verify-otp", otpVerifyLimiter, verifyOtp);
router.post("/resend-otp", otpResendLimiter, resendOtp);
router.post("/forgot-password", forgotPassword);
router.post("/reset-password/:token", resetPassword);
router.get("/me", protect, getMe);
router.put("/me", protect, updateProfile);
router.put("/change-password", protect, changePassword);

export default router;
