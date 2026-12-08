import express from "express";
import {
  askQuestion,
  getChats,
  getChat,
  generateEmailDraft,
} from "../controllers/aiController.js";
import {
  getDecisionSimulatorData,
  simulateDecision,
} from "../controllers/decisionSimulatorController.js";

const router = express.Router();

router.post("/assistant/ask", askQuestion);
router.get("/assistant/chats", getChats);
router.get("/assistant/chats/:id", getChat);
router.post("/email-generator", generateEmailDraft);
router.get("/decision-simulator", getDecisionSimulatorData);
router.post("/decision-simulator", simulateDecision);

export default router;
