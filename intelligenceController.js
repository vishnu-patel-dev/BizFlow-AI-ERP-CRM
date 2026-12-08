import asyncHandler from "../middleware/asyncHandler.js";
import {
  collect,
  buildWarnings,
  buildHealth,
  buildCashflow,
  buildChurn,
  buildLeadScores,
  buildAnomalies,
  buildReport,
  buildBrief,
} from "../services/intelligenceService.js";

// Thin HTTP layer. The business ALWAYS comes from the authenticated user's
// token (req.user.business) — never from the request body or query.
const load = (req) => collect(req.user.business);

export const getDailyBrief = asyncHandler(async (req, res) => {
  const c = await load(req);
  res.status(200).json({ success: true, data: buildBrief(c, (req.user.name || "").split(" ")[0] || "there") });
});

export const getHealthScore = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: buildHealth(await load(req)) });
});

export const getEarlyWarnings = asyncHandler(async (req, res) => {
  const warnings = buildWarnings(await load(req));
  res.status(200).json({ success: true, data: { warnings, count: warnings.length } });
});

export const getCashflowRisk = asyncHandler(async (req, res) => {
  res.status(200).json({ success: true, data: buildCashflow(await load(req)) });
});

export const getChurnRisk = asyncHandler(async (req, res) => {
  const rows = buildChurn(await load(req));
  res.status(200).json({ success: true, data: { customers: rows.slice(0, 15), count: rows.length } });
});

// Sales Executives only ever see leads assigned to them; Owner/Manager see all.
export const getLeadScores = asyncHandler(async (req, res) => {
  const c = await load(req);
  const assignedTo = req.user.role === "sales_executive" ? req.user._id : undefined;
  const leads = buildLeadScores(c, { assignedTo });
  res.status(200).json({ success: true, data: { leads: leads.slice(0, 25), count: leads.length } });
});

export const getExpenseAnomalies = asyncHandler(async (req, res) => {
  const anomalies = buildAnomalies(await load(req));
  res.status(200).json({ success: true, data: { anomalies, count: anomalies.length } });
});

// ?month=YYYY-MM (defaults to the current month)
export const getBusinessReport = asyncHandler(async (req, res) => {
  const c = await load(req);
  res.status(200).json({ success: true, data: await buildReport(c, req.query.month) });
});
