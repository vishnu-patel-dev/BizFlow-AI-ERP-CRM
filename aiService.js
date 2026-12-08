import Sale from "../models/Sale.js";
import Product from "../models/Product.js";
import Customer from "../models/Customer.js";
import User from "../models/User.js";
import Transaction from "../models/Transaction.js";
import Business from "../models/Business.js";
import Employee from "../models/Employee.js";
import Attendance from "../models/Attendance.js";
import Leave from "../models/Leave.js";
import Task from "../models/Task.js";
import Lead from "../models/Lead.js";
import Quotation from "../models/Quotation.js";
import { callLLM, keepsNumbers, llmConfigured } from "../utils/llm.js";
import {
  collect as collectIntel,
  buildWarnings,
  buildHealth,
  buildCashflow,
  buildChurn,
  buildLeadScores,
  buildAnomalies,
  buildReport,
  buildBrief,
  inr as inrIntel,
} from "./intelligenceService.js";

/**
 * AI Business Assistant + AI Email Generator
 * ---------------------------------------------------------------------------
 * Design note (kept honest in the README, same as AI Analytics):
 *
 * The Assistant does NOT hand raw business data to an LLM and hope it
 * doesn't hallucinate numbers. Instead it:
 *   1. Classifies the question into a known intent (rule/keyword based).
 *   2. Checks the asking user's ROLE against that intent's allow-list —
 *      an Employee can never trigger a query scoped to "profit" even if
 *      they phrase the question exactly like an Owner would.
 *   3. Runs a real, deterministic MongoDB query, scoped to what that role
 *      is allowed to see (their own record only, their business only, or
 *      platform-wide for Super Admin).
 *   4. Formats the *real* result into a sentence.
 *
 * If GEMINI_API_KEY or OPENAI_API_KEY is set in backend/.env, step 4 is
 * upgraded: the real numbers are handed to the LLM ONLY to phrase them more
 * naturally (never to invent numbers of its own) — see `polishWithLLM`.
 * Without a key, a solid hand-written template is used instead, so the
 * feature works fully offline / without any billing setup.
 *
 *   User Login → Role Check → AI Assistant
 *     Super Admin  → system-wide data (all businesses)
 *     Owner        → their business's data
 *     Manager      → their business's operational data (no raw profit)
 *     Sales Exec   → only leads/customers/sales THEY created
 *     Employee     → only their own tasks/attendance/leave
 *     Customer     → only their own orders/invoices/payments
 */

const businessFilter = (business) => (business ? { business } : {});

/** Employee document (has salary/attendance/etc.) linked to this login, if any. */
const getEmployeeForUser = async (userId) => Employee.findOne({ user: userId });

/** Customer records (there can be more than one across businesses) linked to this login. */
const getCustomerIdsForUser = async (userId) => {
  const records = await Customer.find({ user: userId }, "_id");
  return records.map((r) => r._id);
};

// ---------------------------------------------------------------------------
// Intent registry — each intent declares which roles may trigger it. This
// is the permission check: a question is only ever matched against intents
// already filtered down to the asker's role, so there is no way to phrase
// your way into someone else's data.
// ---------------------------------------------------------------------------

// Business-operational intents are Owner/Manager only. Super Admin is
// deliberately excluded here (Rule 5 / Rule 10: Super Admin only ever sees
// Business Owner-level info via the dedicated `system_overview` intent
// below — never a specific business's own sales/customers/profit/etc.,
// even through the AI Assistant).
const ALL_BUSINESS_ROLES = ["business_owner", "manager"];
const OWNER_AND_ADMIN = ["business_owner"];

const INTENTS = [
  // ---- AI Copilot: proactive intelligence (specific patterns, so they are
  // checked before the basic intents below). Business Owner / Manager only,
  // except lead_conversion which Sales Executives can use for their own leads.
  {
    id: "daily_priorities",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /priorit|daily brief|today'?s brief|what should i (do|focus)|good morning|my brief/.test(q),
  },
  {
    id: "at_risk_customers",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /at.?risk|churn|stop(ped)? buying|inactive customer|lost customer|customers? .*(leaving|slipping)/.test(q),
  },
  {
    id: "cash_flow",
    roles: OWNER_AND_ADMIN,
    test: (q) => /cash.?flow|expected (income|expenses)|run out of (cash|money)/.test(q),
  },
  {
    id: "profit_why",
    roles: OWNER_AND_ADMIN,
    test: (q) => /why.*(profit|margin)|(profit|margin).*(decrease|drop|down|fell|lower|reduc)/.test(q),
  },
  {
    id: "overdue_invoices",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /overdue|late payment|past due/.test(q),
  },
  {
    id: "expense_anomaly",
    roles: OWNER_AND_ADMIN,
    test: (q) => /anomal|unusual (expense|spend)|expense.*(spike|odd|suspicious)/.test(q),
  },
  {
    id: "business_report",
    roles: OWNER_AND_ADMIN,
    test: (q) => /(summary|report).*(month|business)|monthly (report|summary)|business summary/.test(q),
  },
  {
    id: "health_score",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /health score|business health|how is my business|how.*business doing/.test(q),
  },
  {
    id: "early_warnings",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /warning|alerts?|any problems|what.*wrong|risks?\b/.test(q),
  },
  {
    id: "lead_conversion",
    roles: [...ALL_BUSINESS_ROLES, "sales_executive"],
    test: (q) => /conversion|likely to (convert|close)|hot leads?|best leads?|lead.*(probab|chance|score)/.test(q),
  },

  // ---- Business-wide operational data (Owner / Manager / Super Admin) ----
  {
    id: "sales_this_month",
    roles: ALL_BUSINESS_ROLES,
    test: (q) =>
      /sales?.*(this month|month|report)|revenue.*(this month|month)|इस महीने.*(बिक्री|सेल)|बिक्री.*इस महीने|આ મહિને.*(વેચાણ|સેલ્સ)|વેચાણ.*મહિને|સેલ્સ રિપોર્ટ|बिक्री रिपोर्ट/.test(
        q
      ),
  },
  {
    id: "sales_today",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /(sales?|revenue).*today|today.*(sales?|revenue)/.test(q),
  },
  {
    id: "low_stock",
    roles: ALL_BUSINESS_ROLES,
    test: (q) =>
      /low.?stock|running low|reorder|need(s)? restock|about to run out|कम स्टॉक|कम मात्रा|कम इन्वेंट्री|स्टॉक कम|ઓછા સ્ટોક|ઓછો સ્ટોક|ઓછો જથ્થો|ઓછી ઇન્વેન્ટરી/.test(
        q
      ),
  },
  {
    id: "out_of_stock",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /out of stock|zero stock|stockout/.test(q),
  },
  {
    id: "top_customers",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /top.*customer|best customer|highest spending customer/.test(q),
  },
  {
    id: "top_products",
    roles: [...ALL_BUSINESS_ROLES, "sales_executive", "customer"],
    test: (q) => /top.*(product|selling)|best.?sell(ing|er)|most sold/.test(q),
  },
  {
    id: "top_salesperson",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /salesperson|sales executive|who sold|generated the most sales|best performer/.test(q),
  },
  {
    id: "pending_payments",
    roles: ALL_BUSINESS_ROLES,
    test: (q) =>
      /pending payment|overdue|unpaid|outstanding|who owes|लंबित भुगतान|बकाया भुगतान|भुगतान बाकी|किसका भुगतान|બાકી ચુકવણી|બાકી પેમેન્ટ|પેમેન્ટ બાકી|કોનું પેમેન્ટ/.test(
        q
      ),
  },
  {
    id: "profit",
    // Financial P&L is Owner-only — a Manager (and Super Admin) can see
    // sales volume but not the business's bottom-line profit.
    roles: OWNER_AND_ADMIN,
    test: (q) => /profit|margin/.test(q),
  },
  {
    id: "customer_count",
    roles: ALL_BUSINESS_ROLES,
    test: (q) => /how many customers|number of customers|total customers/.test(q),
  },

  // ---- Super Admin: platform-wide, cross-business data ----
  {
    id: "system_overview",
    roles: ["super_admin"],
    test: (q) => /system overview|platform|how many businesses|total businesses|total users|across all businesses/.test(q),
  },

  // ---- Sales Executive: only what THEY created/were assigned ----
  {
    id: "my_leads",
    roles: ["sales_executive"],
    test: (q) => /my leads|my follow.?ups|leads assigned to me|leads.*me\b/.test(q),
  },
  {
    id: "my_customers",
    roles: ["sales_executive"],
    test: (q) => /my customers|customers.*i (sold|handle|manage)/.test(q),
  },
  {
    id: "my_sales",
    roles: ["sales_executive"],
    test: (q) => /my sales|sales i (made|closed)|how much have i sold/.test(q),
  },

  // ---- Employee: only their own record ----
  {
    id: "my_tasks",
    roles: ["employee", "sales_executive", "manager"],
    test: (q) => /my tasks|tasks assigned to me|what (do|should) i work on|pending tasks/.test(q),
  },
  {
    id: "my_attendance",
    roles: ["employee"],
    test: (q) => /my attendance|days? (present|absent)|attendance.*(this month|record)/.test(q),
  },
  {
    id: "my_leave",
    roles: ["employee"],
    test: (q) => /my leave|leave balance|leave request|days? off/.test(q),
  },

  // ---- Customer: only their own orders/invoices ----
  {
    id: "my_orders",
    roles: ["customer"],
    test: (q) => /my orders?|order status|order history/.test(q),
  },
  {
    id: "my_invoices",
    roles: ["customer"],
    test: (q) => /my invoices?|invoice status/.test(q),
  },
  {
    id: "my_payment_status",
    roles: ["customer"],
    test: (q) => /do i owe|my (payments?|dues?|balance)|have i paid/.test(q),
  },
];

export const classifyQuestion = (question, role) => {
  const q = (question || "").toLowerCase();
  const allowedForRole = INTENTS.filter((i) => i.roles.includes(role));

  const match = allowedForRole.find((i) => i.test(q));
  if (match) return { intentId: match.id, denied: false };

  // If it matched an intent that exists but isn't allowed for this role,
  // say so plainly instead of silently falling through to "unknown" —
  // that's a clearer, more honest answer than pretending the topic
  // doesn't exist.
  const deniedMatch = INTENTS.find((i) => !i.roles.includes(role) && i.test(q));
  if (deniedMatch) return { intentId: deniedMatch.id, denied: true };

  return { intentId: "unknown", denied: false };
};

// ---------------------------------------------------------------------------
// Date helpers
// ---------------------------------------------------------------------------

const startOfMonth = () => {
  const d = new Date();
  d.setDate(1);
  d.setHours(0, 0, 0, 0);
  return d;
};

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};

// ---------------------------------------------------------------------------
// Handlers — ctx = { user, business, employee, customerIds }
// `business` is undefined for Super Admin, which naturally makes every
// businessFilter() below platform-wide (no filter) instead of erroring.
// ---------------------------------------------------------------------------

const handlers = {
  // ---- AI Copilot handlers (all tenant-scoped via ctx.business) ----
  daily_priorities: async ({ business, user }) => {
    const c = await collectIntel(business);
    const b = buildBrief(c, (user?.name || "").split(" ")[0] || "there");
    return {
      answer: `${b.greeting}. ${b.highlights.map((h) => h.text).join(" ")} Today's priorities: ${b.priorities
        .map((p, i) => `${i + 1}. ${p}`)
        .join(" ")}`,
      data: b,
    };
  },

  at_risk_customers: async ({ business }) => {
    const rows = buildChurn(await collectIntel(business));
    return {
      answer: rows.length
        ? `${rows.length} customer(s) may stop buying. Top risks: ${rows
            .slice(0, 5)
            .map((r) => `${r.name} (${r.risk} risk — last order ${r.lastOrderDaysAgo} days ago, usually every ~${r.usualGapDays} days)`)
            .join("; ")}.`
        : "No repeat customers look at risk — everyone is buying on their usual schedule.",
      data: rows.slice(0, 10),
    };
  },

  cash_flow: async ({ business }) => {
    const r = buildCashflow(await collectIntel(business));
    return {
      answer: `Cash-flow risk: ${r.level}. Expected income next 30 days ${inrIntel(r.expectedIncome)}, expected expenses ${inrIntel(
        r.expectedExpenses
      )}, ${r.gap < 0 ? "expected gap -" : "expected surplus "}${inrIntel(Math.abs(r.gap))}. ${r.advice[0]}`,
      data: r,
    };
  },

  profit_why: async ({ business }) => {
    const c = await collectIntel(business);
    const rep = await buildReport(c);
    const m = rep.metrics;
    const parts = rep.summary.filter((l) => /margin|Revenue/i.test(l));
    return {
      answer: `${rep.title}: revenue ${inrIntel(m.revenue)} (prev ${inrIntel(m.prevRevenue)}), expenses ${inrIntel(m.expense)} (prev ${inrIntel(
        m.prevExpense
      )}). ${parts.join(" ")}`,
      data: rep.metrics,
    };
  },

  overdue_invoices: async ({ business }) => {
    const c = await collectIntel(business);
    const names = await Customer.find({ _id: { $in: c.overdue.map((s) => s.customer) } }, "name");
    const nameOf = Object.fromEntries(names.map((n) => [String(n._id), n.name]));
    const rows = c.overdue
      .slice()
      .sort((a, b) => b.totalAmount - b.amountPaid - (a.totalAmount - a.amountPaid))
      .slice(0, 10)
      .map((s) => ({ invoiceNumber: s.invoiceNumber, customer: nameOf[String(s.customer)] || "Unknown", due: s.totalAmount - s.amountPaid }));
    return {
      answer: c.overdue.length
        ? `${c.overdue.length} invoice(s) are overdue, totalling ${inrIntel(c.overdueAmount)}: ${rows
            .slice(0, 5)
            .map((r) => `${r.invoiceNumber} (${r.customer}, ${inrIntel(r.due)})`)
            .join(", ")}.`
        : "No overdue invoices — all payments are on time.",
      data: rows,
    };
  },

  expense_anomaly: async ({ business }) => {
    const a = buildAnomalies(await collectIntel(business));
    return {
      answer: a.length ? `${a.length} unusual expense pattern(s): ${a.slice(0, 3).map((x) => x.text).join(" ")}` : "No unusual expenses detected — spending is in line with your normal patterns.",
      data: a.slice(0, 10),
    };
  },

  business_report: async ({ business }) => {
    const rep = await buildReport(await collectIntel(business));
    return { answer: `${rep.title}. ${rep.summary.join(" ")} Recommended actions: ${rep.actions.join(" ")}`, data: rep };
  },

  health_score: async ({ business }) => {
    const h = buildHealth(await collectIntel(business));
    return {
      answer: `Your business health score is ${h.score}/100 (${h.grade}). ${h.components.map((c) => `${c.name}: ${c.score}/${c.max} — ${c.detail}`).join("; ")}.`,
      data: h,
    };
  },

  early_warnings: async ({ business }) => {
    const w = buildWarnings(await collectIntel(business));
    return {
      answer: w.length ? `${w.length} warning(s): ${w.map((x) => `${x.area} — ${x.text}`).join(" ")}` : "No warnings right now — nothing needs urgent attention.",
      data: w,
    };
  },

  lead_conversion: async ({ business, user }) => {
    const leads = buildLeadScores(await collectIntel(business), {
      assignedTo: user?.role === "sales_executive" ? user._id : undefined,
    });
    return {
      answer: leads.length
        ? `Top leads by conversion probability: ${leads
            .slice(0, 5)
            .map((l) => `${l.name} ${l.probability}% (${l.action})`)
            .join("; ")}.`
        : "No open leads to score right now.",
      data: leads.slice(0, 10).map(({ factors, ...rest }) => rest),
    };
  },

  sales_this_month: async ({ business }) => {
    const rows = await Sale.aggregate([
      { $match: { ...businessFilter(business), createdAt: { $gte: startOfMonth() }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]);
    const revenue = rows[0]?.revenue || 0;
    const orders = rows[0]?.orders || 0;
    return {
      answer:
        orders > 0
          ? `${business ? "You've" : "The platform has"} made ₹${revenue.toLocaleString("en-IN")} in sales this month across ${orders} order(s).`
          : `No sales recorded yet this month.`,
      data: { revenue, orders },
    };
  },

  sales_today: async ({ business }) => {
    const rows = await Sale.aggregate([
      { $match: { ...businessFilter(business), createdAt: { $gte: startOfToday() }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]);
    const revenue = rows[0]?.revenue || 0;
    const orders = rows[0]?.orders || 0;
    return {
      answer:
        orders > 0
          ? `Today so far: ₹${revenue.toLocaleString("en-IN")} from ${orders} order(s).`
          : `No sales recorded yet today.`,
      data: { revenue, orders },
    };
  },

  low_stock: async ({ business }) => {
    const products = await Product.find({
      ...businessFilter(business),
      $expr: { $lte: ["$stock", "$reorderLevel"] },
      stock: { $gt: 0 },
    })
      .sort({ stock: 1 })
      .limit(10);
    return {
      answer:
        products.length > 0
          ? `${products.length} product(s) are at or below their reorder level: ${products
              .map((p) => `${p.name} (${p.stock} left)`)
              .join(", ")}.`
          : `Nothing is currently below its reorder level — inventory looks healthy.`,
      data: products.map((p) => ({ name: p.name, sku: p.sku, stock: p.stock, reorderLevel: p.reorderLevel })),
    };
  },

  out_of_stock: async ({ business }) => {
    const products = await Product.find({ ...businessFilter(business), stock: { $lte: 0 } }).limit(10);
    return {
      answer:
        products.length > 0
          ? `${products.length} product(s) are completely out of stock: ${products.map((p) => p.name).join(", ")}.`
          : `Nothing is out of stock right now.`,
      data: products.map((p) => ({ name: p.name, sku: p.sku })),
    };
  },

  top_customers: async ({ business }) => {
    const customers = await Customer.find(businessFilter(business))
      .sort({ totalSpent: -1 })
      .limit(5);
    return {
      answer:
        customers.length > 0
          ? `Top customers by spend: ${customers
              .map((c, i) => `${i + 1}. ${c.name} (₹${(c.totalSpent || 0).toLocaleString("en-IN")})`)
              .join(", ")}.`
          : `No customer purchase history yet.`,
      data: customers.map((c) => ({ name: c.name, totalSpent: c.totalSpent, totalOrders: c.totalOrders })),
    };
  },

  top_products: async ({ business }) => {
    const since = startOfMonth();
    const rows = await Sale.aggregate([
      { $match: { ...businessFilter(business), createdAt: { $gte: since }, status: { $ne: "cancelled" } } },
      { $unwind: "$items" },
      { $group: { _id: "$items.productName", revenue: { $sum: "$items.total" }, qty: { $sum: "$items.quantity" } } },
      { $sort: { revenue: -1 } },
      { $limit: 5 },
    ]);
    return {
      answer:
        rows.length > 0
          ? `Top-selling products this month: ${rows
              .map((r, i) => `${i + 1}. ${r._id} (${r.qty} units, ₹${Math.round(r.revenue).toLocaleString("en-IN")})`)
              .join(", ")}.`
          : `No sales recorded yet this month.`,
      data: rows,
    };
  },

  top_salesperson: async ({ business }) => {
    const since = startOfMonth();
    const rows = await Sale.aggregate([
      {
        $match: {
          ...businessFilter(business),
          createdAt: { $gte: since },
          status: { $ne: "cancelled" },
          createdBy: { $ne: null },
        },
      },
      { $group: { _id: "$createdBy", revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
      { $sort: { revenue: -1 } },
      { $limit: 5 },
    ]);
    const userIds = rows.map((r) => r._id);
    const users = await User.find({ _id: { $in: userIds } }, "name role");
    const userMap = Object.fromEntries(users.map((u) => [String(u._id), u.name]));
    return {
      answer:
        rows.length > 0
          ? `Top performers this month by revenue: ${rows
              .map((r, i) => `${i + 1}. ${userMap[String(r._id)] || "Unknown"} (₹${Math.round(r.revenue).toLocaleString("en-IN")} from ${r.orders} order(s))`)
              .join(", ")}.`
          : `No sales have been attributed to a staff member yet this month.`,
      data: rows.map((r) => ({ name: userMap[String(r._id)], revenue: r.revenue, orders: r.orders })),
    };
  },

  pending_payments: async ({ business }) => {
    const sales = await Sale.find({
      ...businessFilter(business),
      paymentStatus: { $in: ["unpaid", "partial"] },
      status: { $ne: "cancelled" },
    })
      .populate("customer", "name")
      .sort({ createdAt: -1 })
      .limit(10);
    const totalDue = sales.reduce((s, sale) => s + (sale.totalAmount - sale.amountPaid), 0);
    return {
      answer:
        sales.length > 0
          ? `${sales.length} invoice(s) have pending payments totaling ₹${Math.round(totalDue).toLocaleString("en-IN")}: ${sales
              .map((s) => `${s.invoiceNumber} (${s.customer?.name || "Unknown"})`)
              .join(", ")}.`
          : `No pending payments — everything is settled.`,
      data: sales.map((s) => ({
        invoiceNumber: s.invoiceNumber,
        customer: s.customer?.name,
        due: s.totalAmount - s.amountPaid,
      })),
    };
  },

  profit: async ({ business }) => {
    const since = startOfMonth();
    const rows = await Transaction.aggregate([
      { $match: { ...businessFilter(business), date: { $gte: since } } },
      { $group: { _id: "$type", total: { $sum: "$amount" } } },
    ]);
    const map = Object.fromEntries(rows.map((r) => [r._id, r.total]));
    const income = map.income || 0;
    const expense = map.expense || 0;
    const profit = income - expense;
    return {
      answer: `This month: ₹${income.toLocaleString("en-IN")} income − ₹${expense.toLocaleString(
        "en-IN"
      )} expenses = ₹${profit.toLocaleString("en-IN")} profit.`,
      data: { income, expense, profit },
    };
  },

  customer_count: async ({ business }) => {
    const count = await Customer.countDocuments(businessFilter(business));
    return { answer: `${business ? "You have" : "The platform has"} ${count} customer(s) on record.`, data: { count } };
  },

  system_overview: async () => {
    const [totalBusinesses, activeBusinesses, usersByRole, revenueRows] = await Promise.all([
      Business.countDocuments(),
      Business.countDocuments({ status: "active" }),
      User.aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }]),
      Sale.aggregate([
        { $match: { status: { $ne: "cancelled" } } },
        { $group: { _id: null, revenue: { $sum: "$totalAmount" } } },
      ]),
    ]);
    const roleMap = Object.fromEntries(usersByRole.map((r) => [r._id, r.count]));
    const totalRevenue = revenueRows[0]?.revenue || 0;
    return {
      answer: `Platform-wide: ${totalBusinesses} business(es) (${activeBusinesses} active), ${
        roleMap.business_owner || 0
      } owners, ${roleMap.customer || 0} customer accounts, and ₹${Math.round(totalRevenue).toLocaleString(
        "en-IN"
      )} in total sales recorded across all businesses.`,
      data: { totalBusinesses, activeBusinesses, roleMap, totalRevenue },
    };
  },

  my_leads: async ({ user }) => {
    const leads = await Lead.find({ assignedTo: user._id }).sort({ createdAt: -1 }).limit(20);
    const byStatus = leads.reduce((acc, l) => {
      acc[l.status] = (acc[l.status] || 0) + 1;
      return acc;
    }, {});
    const statusSummary = Object.entries(byStatus)
      .map(([s, c]) => `${c} ${s}`)
      .join(", ");
    return {
      answer:
        leads.length > 0
          ? `You have ${leads.length} lead(s) assigned to you: ${statusSummary}.`
          : `You have no leads assigned to you right now.`,
      data: leads.map((l) => ({ name: l.name, status: l.status, followUpDate: l.followUpDate })),
    };
  },

  my_customers: async ({ user, business }) => {
    const customerIds = await Sale.distinct("customer", { createdBy: user._id, ...businessFilter(business) });
    const quotationCustomerIds = await Quotation.distinct("customer", { createdBy: user._id, ...businessFilter(business) });
    const allIds = [...new Set([...customerIds, ...quotationCustomerIds].map(String))];
    const customers = await Customer.find({ _id: { $in: allIds } }, "name totalSpent").limit(20);
    return {
      answer:
        customers.length > 0
          ? `You've handled ${customers.length} customer(s): ${customers.map((c) => c.name).join(", ")}.`
          : `You haven't recorded any sales or quotations for a customer yet.`,
      data: customers.map((c) => ({ name: c.name, totalSpent: c.totalSpent })),
    };
  },

  my_sales: async ({ user, business }) => {
    const since = startOfMonth();
    const rows = await Sale.aggregate([
      { $match: { createdBy: user._id, ...businessFilter(business), createdAt: { $gte: since }, status: { $ne: "cancelled" } } },
      { $group: { _id: null, revenue: { $sum: "$totalAmount" }, orders: { $sum: 1 } } },
    ]);
    const revenue = rows[0]?.revenue || 0;
    const orders = rows[0]?.orders || 0;
    return {
      answer:
        orders > 0
          ? `You've closed ₹${revenue.toLocaleString("en-IN")} in sales this month across ${orders} order(s).`
          : `You haven't recorded any sales yet this month.`,
      data: { revenue, orders },
    };
  },

  my_tasks: async ({ user }) => {
    const tasks = await Task.find({ assignedTo: user._id, status: { $ne: "completed" } })
      .sort({ dueDate: 1 })
      .limit(10);
    return {
      answer:
        tasks.length > 0
          ? `You have ${tasks.length} open task(s): ${tasks
              .map((t) => `${t.title} (${t.status}${t.dueDate ? `, due ${new Date(t.dueDate).toLocaleDateString("en-IN")}` : ""})`)
              .join(", ")}.`
          : `You have no open tasks — you're all caught up.`,
      data: tasks.map((t) => ({ title: t.title, status: t.status, dueDate: t.dueDate, priority: t.priority })),
    };
  },

  my_attendance: async ({ employee }) => {
    if (!employee) {
      return { answer: `No employee record is linked to your account yet.`, data: null };
    }
    const since = startOfMonth();
    const records = await Attendance.find({ employee: employee._id, date: { $gte: since } });
    const present = records.filter((r) => r.status === "present").length;
    const absent = records.filter((r) => r.status === "absent").length;
    return {
      answer: `This month you've been marked present ${present} day(s) and absent ${absent} day(s), out of ${records.length} recorded day(s).`,
      data: { present, absent, total: records.length },
    };
  },

  my_leave: async ({ employee }) => {
    if (!employee) {
      return { answer: `No employee record is linked to your account yet.`, data: null };
    }
    const leaves = await Leave.find({ employee: employee._id }).sort({ createdAt: -1 }).limit(10);
    const pending = leaves.filter((l) => l.status === "pending").length;
    const approved = leaves.filter((l) => l.status === "approved").length;
    return {
      answer:
        leaves.length > 0
          ? `You have ${leaves.length} leave request(s) on record: ${approved} approved, ${pending} pending.`
          : `You haven't submitted any leave requests yet.`,
      data: { pending, approved, total: leaves.length },
    };
  },

  my_orders: async ({ customerIds }) => {
    if (!customerIds?.length) {
      return { answer: `No customer profile is linked to your account yet.`, data: null };
    }
    const sales = await Sale.find({ customer: { $in: customerIds } }).sort({ createdAt: -1 }).limit(10);
    return {
      answer:
        sales.length > 0
          ? `You have ${sales.length} order(s): ${sales
              .map((s) => `${s.invoiceNumber} — ₹${s.totalAmount.toLocaleString("en-IN")} (${s.status})`)
              .join(", ")}.`
          : `You don't have any orders yet.`,
      data: sales.map((s) => ({ invoiceNumber: s.invoiceNumber, totalAmount: s.totalAmount, status: s.status })),
    };
  },

  my_invoices: async ({ customerIds }) => {
    if (!customerIds?.length) {
      return { answer: `No customer profile is linked to your account yet.`, data: null };
    }
    const sales = await Sale.find({ customer: { $in: customerIds } }).sort({ createdAt: -1 }).limit(10);
    return {
      answer:
        sales.length > 0
          ? `Your invoices: ${sales
              .map((s) => `${s.invoiceNumber} (${s.paymentStatus})`)
              .join(", ")}.`
          : `You don't have any invoices yet.`,
      data: sales.map((s) => ({ invoiceNumber: s.invoiceNumber, paymentStatus: s.paymentStatus })),
    };
  },

  my_payment_status: async ({ customerIds }) => {
    if (!customerIds?.length) {
      return { answer: `No customer profile is linked to your account yet.`, data: null };
    }
    // A cancelled order is not a balance the customer owes (even after its refund resets it to "unpaid").
    const sales = await Sale.find({ customer: { $in: customerIds }, paymentStatus: { $ne: "paid" }, status: { $ne: "cancelled" } });
    const totalDue = sales.reduce((s, sale) => s + (sale.totalAmount - sale.amountPaid), 0);
    return {
      answer:
        sales.length > 0
          ? `You have ${sales.length} invoice(s) with a balance due, totaling ₹${Math.round(totalDue).toLocaleString("en-IN")}.`
          : `You're all paid up — no outstanding balance.`,
      data: { count: sales.length, totalDue },
    };
  },

  unknown: async ({ role }) => {
    const examplesByRole = {
      super_admin: "system overview, total businesses, total users, platform-wide sales",
      business_owner: "sales this month, low stock, top customers, at-risk customers, overdue invoices, cash-flow risk, why profit decreased, today's priorities, business health score, monthly business summary, profit",
      manager: "sales this month, low stock, top-selling products, top salespeople, pending payments",
      sales_executive: "my leads, which leads are likely to convert, my customers, my sales this month, my tasks, top-selling products",
      employee: "my tasks, my attendance, my leave requests",
      customer: "my orders, my invoices, whether I owe any payment, top-selling products",
    };
    return {
      answer: `I can answer questions about: ${examplesByRole[role] || examplesByRole.employee}. Try asking one of those.`,
      data: null,
    };
  },

  denied: async () => ({
    answer: `That's outside what your role can see. Try asking about something from your own dashboard instead.`,
    data: null,
  }),
};

// ---------------------------------------------------------------------------
// Optional real-LLM polish (Gemini or OpenAI) — numbers are already final;
// the LLM is only asked to phrase them naturally, never to compute them.
// ---------------------------------------------------------------------------

const polishWithLLM = async (question, factualAnswer) => {
  if (!llmConfigured()) return factualAnswer; // no key configured — use the template as-is

  const q = String(question).slice(0, 300).replace(/["\n\r]+/g, " ");
  const prompt = `You are a business assistant. A user asked: "${q}"\nHere are the ONLY facts you may use, already computed from the real database — do not invent or change any numbers: "${factualAnswer}"\nRewrite this as a friendly, concise 1-2 sentence answer. Do not add any numbers not present above.`;

  const text = await callLLM(prompt, { maxTokens: 150 });
  // The model may only rephrase. A number that wasn't in the facts means it made something up
  // (or was talked into it by the question): keep the deterministic, database-backed answer.
  return text && keepsNumbers(factualAnswer, text) ? text : factualAnswer;
};

const formatVoiceMoney = (value) => `₹${Math.round(value || 0).toLocaleString("en-IN")}`;

const localizeVoiceAnswer = (language, intent, data, fallback) => {
  if (language === "hi-IN") {
    if (intent === "sales_this_month") {
      return data.orders
        ? `इस महीने आपकी बिक्री ${formatVoiceMoney(data.revenue)} रही, कुल ${data.orders} ऑर्डर से।`
        : "इस महीने अभी तक कोई बिक्री दर्ज नहीं हुई है।";
    }
    if (intent === "low_stock") {
      return data.length
        ? `कम स्टॉक वाले उत्पाद: ${data.map((product) => `${product.name} (${product.stock} उपलब्ध)`).join(", ")}।`
        : "किसी उत्पाद का स्टॉक रीऑर्डर स्तर से नीचे नहीं है।";
    }
    if (intent === "pending_payments") {
      const total = data.reduce((sum, invoice) => sum + invoice.due, 0);
      return data.length
        ? `${data.length} इनवॉइस का भुगतान बाकी है, कुल ${formatVoiceMoney(total)}: ${data
            .map((invoice) => `${invoice.invoiceNumber} (${invoice.customer || "अज्ञात ग्राहक"})`)
            .join(", ")}।`
        : "कोई बकाया भुगतान नहीं है।";
    }
    if (intent === "unknown") {
      return "मैं बिक्री, कम स्टॉक वाले उत्पादों और बकाया भुगतानों के बारे में जवाब दे सकता हूँ।";
    }
    if (intent === "denied") {
      return "यह जानकारी आपके खाते की अनुमति के दायरे में नहीं है।";
    }
  }
  if (language === "gu-IN") {
    if (intent === "sales_this_month") {
      return data.orders
        ? `આ મહિને તમારું વેચાણ ${formatVoiceMoney(data.revenue)} થયું, કુલ ${data.orders} ઓર્ડરમાંથી.`
        : "આ મહિને હજુ સુધી કોઈ વેચાણ નોંધાયું નથી.";
    }
    if (intent === "low_stock") {
      return data.length
        ? `ઓછા સ્ટોકવાળા ઉત્પાદનો: ${data.map((product) => `${product.name} (${product.stock} ઉપલબ્ધ)`).join(", ")}.`
        : "કોઈ ઉત્પાદનનો સ્ટોક રીઑર્ડર સ્તરથી ઓછો નથી.";
    }
    if (intent === "pending_payments") {
      const total = data.reduce((sum, invoice) => sum + invoice.due, 0);
      return data.length
        ? `${data.length} ઇન્વૉઇસનું પેમેન્ટ બાકી છે, કુલ ${formatVoiceMoney(total)}: ${data
            .map((invoice) => `${invoice.invoiceNumber} (${invoice.customer || "અજ્ઞાત ગ્રાહક"})`)
            .join(", ")}.`
        : "કોઈ બાકી પેમેન્ટ નથી.";
    }
    if (intent === "unknown") {
      return "હું વેચાણ, ઓછા સ્ટોકવાળા ઉત્પાદનો અને બાકી પેમેન્ટ વિશે જવાબ આપી શકું છું.";
    }
    if (intent === "denied") {
      return "આ માહિતી તમારા ખાતાની પરવાનગીના ક્ષેત્રમાં નથી.";
    }
  }
  return fallback;
};

/**
 * Public entry point used by aiController. Every role in the system
 * (Super Admin, Business Owner, Manager, Sales Executive, Employee,
 * Customer) can call this — the role itself decides both which questions
 * are recognized and which data they resolve to.
 */
export const askAssistant = async (question, user, language = "en-IN") => {
  const role = user?.role;
  const { intentId, denied } = classifyQuestion(question || "", role);

  const [employee, customerIds] = await Promise.all([
    role === "employee" || role === "manager" ? getEmployeeForUser(user._id) : Promise.resolve(null),
    role === "customer" ? getCustomerIdsForUser(user._id) : Promise.resolve(null),
  ]);

  // Which business(es) may this caller's questions read?
  //  • staff            → their own business
  //  • Super Admin      → undefined = platform-wide (only the platform intents are open to them)
  //  • a customer       → ONLY the businesses where they are a customer (it used to be "no filter",
  //                       so "top selling products" returned EVERY business's sales)
  //  • anyone else      → nothing (an empty set never matches)
  let business = user?.business;
  if (!business && role !== "super_admin") {
    const ids = role === "customer" ? await Customer.distinct("business", { user: user._id }) : [];
    business = { $in: ids };
  }

  const ctx = { user, role, business, employee, customerIds, intentId };

  const handler = denied ? handlers.denied : handlers[intentId] || handlers.unknown;
  const { answer, data } = await handler(ctx);
  const voiceAnswer = localizeVoiceAnswer(language, intentId, data, answer);
  const polished = language === "en-IN" ? await polishWithLLM(question, voiceAnswer) : voiceAnswer;
  return { intent: intentId, denied, answer: polished, rawAnswer: answer, data };
};

// ---------------------------------------------------------------------------
// AI Email Generator
// ---------------------------------------------------------------------------

const EMAIL_TEMPLATES = {
  follow_up: ({ customerName, businessName, context }) => ({
    subject: `Following up${customerName ? `, ${customerName}` : ""}`,
    body: `Hi ${customerName || "there"},

I wanted to follow up${context ? ` on ${context}` : " on our last conversation"}. Please let me know if you have any questions or if there's anything I can help with.

Looking forward to hearing from you.

Best regards,
${businessName || "The Team"}`,
  }),
  payment_reminder: ({ customerName, businessName, invoiceNumber, amountDue, dueDate }) => ({
    subject: `Payment reminder${invoiceNumber ? ` — Invoice ${invoiceNumber}` : ""}`,
    body: `Hi ${customerName || "there"},

This is a friendly reminder that invoice ${invoiceNumber || "(number)"} for ₹${amountDue ?? "(amount)"}${
      dueDate ? ` was due on ${dueDate}` : " is currently outstanding"
    }. Could you please arrange payment at your earliest convenience?

If you've already paid, please disregard this message. Let us know if you have any questions.

Best regards,
${businessName || "The Team"}`,
  }),
  invoice: ({ customerName, businessName, invoiceNumber, totalAmount }) => ({
    subject: `Your invoice${invoiceNumber ? ` ${invoiceNumber}` : ""} from ${businessName || "us"}`,
    body: `Hi ${customerName || "there"},

Please find attached invoice ${invoiceNumber || "(number)"} for a total of ₹${totalAmount ?? "(amount)"}. Let us know if you have any questions about the charges.

Thank you for your business!

Best regards,
${businessName || "The Team"}`,
  }),
  welcome: ({ customerName, businessName }) => ({
    subject: `Welcome, ${customerName || "there"}!`,
    body: `Hi ${customerName || "there"},

Welcome to ${businessName || "our business"}! We're excited to have you as a customer. If you ever have questions or need support, just reply to this email.

Best regards,
${businessName || "The Team"}`,
  }),
  quotation: ({ customerName, businessName, quotationNumber, totalAmount }) => ({
    subject: `Your quotation${quotationNumber ? ` ${quotationNumber}` : ""}`,
    body: `Hi ${customerName || "there"},

Thank you for your interest. Please find your quotation ${quotationNumber || "(number)"} for a total of ₹${
      totalAmount ?? "(amount)"
    } attached. This quotation is valid for the period noted on the document.

Let us know if you'd like to proceed or have any questions.

Best regards,
${businessName || "The Team"}`,
  }),
  // ---- Platform (Super Admin -> Business Owner) emails ----
  platform_welcome: ({ customerName, businessName, planName }) => ({
    subject: `Welcome to BizFlow${businessName ? `, ${businessName}` : ""}!`,
    body: `Hi ${customerName || "there"},

Welcome to BizFlow! Your business${businessName ? ` "${businessName}"` : ""} is now set up on our platform${
      planName ? ` on the ${planName} plan` : ""
    }. You can log in any time to manage customers, inventory, sales and more.

If you need any help getting started, just reply to this email.

Best regards,
The BizFlow Team`,
  }),
  plan_renewal: ({ customerName, businessName, planName, dueDate }) => ({
    subject: `Your BizFlow plan${dueDate ? ` expires on ${dueDate}` : " is due for renewal"}`,
    body: `Hi ${customerName || "there"},

This is a reminder that the ${planName || "current"} plan for${
      businessName ? ` ${businessName}` : " your business"
    } ${dueDate ? `is due to expire on ${dueDate}` : "is due for renewal soon"}. Please renew to avoid any interruption to your account.

Let us know if you'd like to change your plan or have any questions.

Best regards,
The BizFlow Team`,
  }),
  account_notice: ({ customerName, businessName, context }) => ({
    subject: `Important notice about your BizFlow account`,
    body: `Hi ${customerName || "there"},

We're writing regarding your BizFlow account${businessName ? ` for ${businessName}` : ""}.${
      context ? `\n\n${context}` : ""
    }

Please get in touch if you have any questions.

Best regards,
The BizFlow Team`,
  }),
  announcement: ({ customerName, context }) => ({
    subject: `Update from BizFlow`,
    body: `Hi ${customerName || "there"},

${context || "We have an update to share with you about the BizFlow platform."}

Thank you for being part of BizFlow.

Best regards,
The BizFlow Team`,
  }),
};

/**
 * Generate an email. If an LLM key is configured, ask the LLM to write a
 * more natural version *seeded with the same facts* (never inventing new
 * amounts/dates/numbers); otherwise return the hand-written template.
 */
export const PLATFORM_EMAIL_TYPES = ["platform_welcome", "plan_renewal", "account_notice", "announcement"];

// Only plain text/number values, length-limited — `fields` comes straight from the request.
const cleanFields = (fields) => {
  const out = {};
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) return out;
  for (const [k, v] of Object.entries(fields).slice(0, 20)) {
    if (typeof v === "string") out[k] = v.trim().slice(0, k === "context" ? 1000 : 200);
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
  }
  return out;
};

export const generateEmail = async (type, rawFields = {}) => {
  const fields = cleanFields(rawFields);
  const templateFn = Object.hasOwn(EMAIL_TEMPLATES, type) ? EMAIL_TEMPLATES[type] : undefined;
  if (!templateFn) {
    throw new Error(
      `Unknown email type "${type}". Valid types: ${Object.keys(EMAIL_TEMPLATES).join(", ")}`
    );
  }
  const template = templateFn(fields);

  if (!llmConfigured()) return { ...template, source: "template" };

  const prompt = `Rewrite this business email to be warm, professional, and concise. Keep the EXACT same facts (names, amounts, invoice numbers, dates) — do not invent or change any of them. Return only the rewritten body text, no subject line, no preamble.\n\nSubject: ${template.subject}\n\nBody:\n${template.body}`;

  const text = await callLLM(prompt, { maxTokens: 400 });
  if (text && keepsNumbers(`${template.subject} ${template.body}`, text)) {
    return { subject: template.subject, body: text, source: "llm" };
  }
  return { ...template, source: "template" };
};

export default { askAssistant, generateEmail };
