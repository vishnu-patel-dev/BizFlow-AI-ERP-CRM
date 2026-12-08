import express from "express";
import cors from "cors";
import morgan from "morgan";
import helmet from "helmet";
import rateLimit from "express-rate-limit";

import { notFound, errorHandler } from "./middleware/errorHandler.js";
import { protect, authorize } from "./middleware/auth.js";
import { blockSuperAdmin, requireTenant, skipFor } from "./middleware/tenant.js";

import authRoutes from "./routes/authRoutes.js";
import customerRoutes from "./routes/customerRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import categoryRoutes from "./routes/categoryRoutes.js";
import inventoryRoutes from "./routes/inventoryRoutes.js";
import supplierRoutes from "./routes/supplierRoutes.js";
import purchaseRoutes from "./routes/purchaseRoutes.js";
import saleRoutes from "./routes/saleRoutes.js";
import employeeRoutes from "./routes/employeeRoutes.js";
import financeRoutes from "./routes/financeRoutes.js";
import reportRoutes from "./routes/reportRoutes.js";
import businessRoutes from "./routes/businessRoutes.js";
import leadRoutes from "./routes/leadRoutes.js";
import quotationRoutes from "./routes/quotationRoutes.js";
import taskRoutes from "./routes/taskRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import attendanceRoutes from "./routes/attendanceRoutes.js";
import leaveRoutes from "./routes/leaveRoutes.js";
import documentRoutes from "./routes/documentRoutes.js";
import customerPortalRoutes from "./routes/customerPortalRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import returnRoutes from "./routes/returnRoutes.js";
import payrollRoutes from "./routes/payrollRoutes.js";
import { razorpayWebhook } from "./controllers/paymentController.js";
import supportTicketRoutes from "./routes/supportTicketRoutes.js";
import calendarRoutes from "./routes/calendarRoutes.js";
import analyticsRoutes from "./routes/analyticsRoutes.js";
import aiRoutes from "./routes/aiRoutes.js";
import publicRoutes from "./routes/publicRoutes.js";
import intelligenceRoutes from "./routes/intelligenceRoutes.js";

import path from "path";
import { fileURLToPath } from "url";
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();
// Behind a reverse proxy / PaaS (Render, Railway, Nginx...) set TRUST_PROXY=1 so rate limits
// use each visitor's real IP instead of the proxy's (otherwise everyone shares one limit).
if (process.env.TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.TRUST_PROXY) ? Number(process.env.TRUST_PROXY) : process.env.TRUST_PROXY);

// Core middleware
app.use(helmet());
// CORS: CLIENT_URL (comma-separated list allowed) is always accepted. Outside
// production, any localhost / 127.0.0.1 port is accepted too, so the app still
// works when Vite picks another port (5174...) or you open it via 127.0.0.1.
const allowedOrigins = (process.env.CLIENT_URL || "http://localhost:5173")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const isLocalOrigin = (o) => /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      if (process.env.NODE_ENV !== "production" && isLocalOrigin(origin)) return cb(null, true);
      return cb(null, false);
    },
    credentials: true,
  })
);
// Keep the raw bytes of webhook bodies: the HMAC signature is computed over them.
app.use(
  express.json({
    verify: (req, _res, buf) => {
      if (req.originalUrl.startsWith("/api/payments/webhook")) req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true }));

// General API rate limit — generous enough for normal dashboard use, but
// stops brute-force/scripted abuse. 300 requests / 15 min / IP.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many requests, please try again later." },
});
app.use("/api", apiLimiter);

// AI endpoints cost real money when an LLM key is configured: limit them per USER (not per IP,
// so a shared office network isn't throttled together) — 20 requests / minute.
const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === "test" ? 10000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?._id || "anonymous"),
  validate: { keyGeneratorIpFallback: false },
  message: { success: false, message: "You're asking too quickly — please wait a minute and try again." },
});

// Tighter limit specifically on auth endpoints (login, register, forgot-password)
// to slow down credential-stuffing / brute-force attempts. In production this
// is a strict 10 requests / 15 min / IP; in development it's relaxed to 100
// so testing/demoing the app repeatedly doesn't lock you out of your own login.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: process.env.NODE_ENV === "production" ? 10 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: "Too many auth attempts, please try again later." },
});

if (process.env.NODE_ENV !== "production") {
  app.use(morgan("dev"));
}

// Employee documents (payslips, ID proofs, etc.) are downloaded through the
// authenticated GET /api/documents/:id/download endpoint, not served
// publicly here — anyone who guessed/leaked a filename used to be able to
// pull these files with zero authentication.

// Health check
app.get("/api/health", (req, res) => {
  res.status(200).json({ success: true, message: "BizFlow API is running" });
});

// Public routes
app.use("/api/auth", authLimiter, authRoutes);
app.use("/api/public", publicRoutes);
// Razorpay server-to-server webhook: public, authenticated by its HMAC signature.
app.post("/api/payments/webhook/razorpay", razorpayWebhook);

// Protected routes — every route below requires a valid JWT.
//
// Tenant routes are fail-CLOSED. Each one runs:
//   protect        → valid JWT, active user
//   blockSuperAdmin→ platform admin never reads a tenant's internal data
//   requireTenant  → the user MUST belong to a business (a customer login or
//                    any other business-less account used to bypass every
//                    `if (req.user?.business)` filter and see ALL tenants)
//   authorize(...) → explicit role allow-list for the module
// NOTE: add new module routes here following the same pattern.
const OWNER = "business_owner";
const MANAGER = "manager";
const SALES = "sales_executive";
const EMPLOYEE = "employee";
const tenant = (...roles) => [protect, blockSuperAdmin, requireTenant, authorize(...roles)];

app.use("/api/customers", ...tenant(OWNER, MANAGER, SALES), customerRoutes);
app.use("/api/products", ...tenant(OWNER, MANAGER, SALES), productRoutes);
app.use("/api/categories", ...tenant(OWNER, MANAGER, SALES), categoryRoutes);
app.use("/api/inventory", ...tenant(OWNER, MANAGER), inventoryRoutes);
app.use("/api/suppliers", ...tenant(OWNER, MANAGER), supplierRoutes);
app.use("/api/purchases", ...tenant(OWNER, MANAGER), purchaseRoutes);
app.use("/api/sales", ...tenant(OWNER, MANAGER, SALES), saleRoutes);
// Payments: who may do what is decided inside paymentService (settings + explicit grants).
app.use("/api/payments", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), paymentRoutes);
// Sales returns (stock back in, credit note, refund due): owner + manager.
app.use("/api/returns", ...tenant(OWNER, MANAGER), returnRoutes);
// Payroll: the Owner manages it; every staff login can read their OWN payslips (checked in the router).
app.use("/api/payroll", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), payrollRoutes);
app.use("/api/employees", ...tenant(OWNER, MANAGER), employeeRoutes);
app.use("/api/finance", ...tenant(OWNER, MANAGER), financeRoutes);
app.use("/api/reports", ...tenant(OWNER, MANAGER), reportRoutes);
app.use("/api/leads", ...tenant(OWNER, MANAGER, SALES), leadRoutes);
app.use("/api/quotations", ...tenant(OWNER, MANAGER, SALES), quotationRoutes);
app.use("/api/tasks", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), taskRoutes);
app.use("/api/attendance", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), attendanceRoutes);
app.use("/api/leaves", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), leaveRoutes);
app.use("/api/documents", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), documentRoutes);
app.use("/api/calendar", ...tenant(OWNER, MANAGER, SALES, EMPLOYEE), calendarRoutes);
app.use("/api/intelligence", ...tenant(OWNER, MANAGER, SALES), intelligenceRoutes);

// Support tickets are shared with customers: customers are scoped by their own
// linked Customer records in the controller, so they skip requireTenant;
// staff must still belong to a business.
app.use(
  "/api/support-tickets",
  protect,
  blockSuperAdmin,
  authorize(OWNER, MANAGER, SALES, "customer"),
  skipFor(["customer"], requireTenant),
  supportTicketRoutes
);

// Routes that handle their own per-role scoping
app.use("/api/business", protect, businessRoutes);
app.use("/api/users", protect, userRoutes);
app.use("/api/notifications", protect, notificationRoutes);
app.use("/api/customer-portal", protect, customerPortalRoutes);
app.use("/api/analytics", protect, analyticsRoutes);
app.use("/api/ai", protect, aiLimiter, aiRoutes);

// 404 + error handling (must be last)
app.use(notFound);
app.use(errorHandler);

export default app;
