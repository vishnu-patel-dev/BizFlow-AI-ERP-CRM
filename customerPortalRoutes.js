import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getPortalSummary,
  getMyOrders,
  getMyQuotations,
  respondToQuotation,
  getPaymentConfig,
  getShopProducts,
  placeOrder,
  startOnlinePayment,
  verifyOnlinePayment,
  setPaymentMethod,
  cancelMyOrder,
  payWithDemoGateway,
  getMyPayments,
  getMyReceipt,
} from "../controllers/customerPortalController.js";

const router = express.Router();

// This whole module is customer-only — a business's own staff manage
// orders/quotations through the regular /api/sales and /api/quotations routes.
router.use(authorize("customer"));

router.get("/summary", getPortalSummary);
router.get("/orders", getMyOrders);
router.post("/orders", placeOrder);
router.post("/orders/:id/pay", startOnlinePayment);
router.post("/orders/:id/pay/demo", payWithDemoGateway);
router.put("/orders/:id/cancel", cancelMyOrder);
router.post("/orders/:id/pay/verify", verifyOnlinePayment);
router.put("/orders/:id/payment-method", setPaymentMethod);
router.get("/payments", getMyPayments);
router.get("/payments/:id/receipt", getMyReceipt);
router.get("/products", getShopProducts);
router.get("/payment-config", getPaymentConfig);
router.get("/quotations", getMyQuotations);
router.put("/quotations/:id/respond", respondToQuotation);

export default router;
