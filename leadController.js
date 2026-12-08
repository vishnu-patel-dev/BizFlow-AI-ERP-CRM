import Lead from "../models/Lead.js";
import Customer from "../models/Customer.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { clean, escapeRegex } from "../utils/sanitize.js";
import { assertBusinessUser } from "../utils/tenantRefs.js";
import { ownQuery, notOwn, isSalesExec } from "../utils/ownScope.js";

// @desc    Get all leads (search + pagination + status filter) plus pipeline summary
// @route   GET /api/leads?search=&page=&limit=&status=
// @access  Private
export const getLeads = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  Object.assign(query, ownQuery(req, "assignedTo")); // sales executives: only leads assigned to them
  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { email: { $regex: escapeRegex(search), $options: "i" } },
      { company: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }
  if (status) query.status = status;

  const total = await Lead.countDocuments(query);

  const leads = await Lead.find(query)
    .populate("assignedTo", "name email")
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  const pipeline = await Lead.aggregate([
    { $match: req.user?.business ? { business: req.user.business } : {} },
    { $group: { _id: "$status", count: { $sum: 1 }, value: { $sum: "$estimatedValue" } } },
  ]);
  const pipelineMap = Object.fromEntries(pipeline.map((p) => [p._id, { count: p.count, value: p.value }]));

  res.status(200).json({
    success: true,
    count: leads.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    pipeline: pipelineMap,
    data: leads,
  });
});

// @desc    Get single lead
// @route   GET /api/leads/:id
// @access  Private
export const getLead = asyncHandler(async (req, res) => {
  const lead = await Lead.findById(req.params.id).populate("assignedTo", "name email");

  if (!lead || notOwn(req, lead, "assignedTo") || (req.user?.business && String(lead.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Lead not found");
  }

  res.status(200).json({ success: true, data: lead });
});

// @desc    Create lead
// @route   POST /api/leads
// @access  Private
export const createLead = asyncHandler(async (req, res) => {
  // A sales executive's new lead is assigned to themselves (they can't hand it to someone else).
  const assignedTo = isSalesExec(req) ? req.user._id : req.body.assignedTo;
  await assertBusinessUser(assignedTo, req.user.business);
  const lead = await Lead.create({ ...clean("lead", req.body), assignedTo, business: req.user?.business });
  res.status(201).json({ success: true, data: lead });
});

// @desc    Update lead (including moving it through pipeline stages)
// @route   PUT /api/leads/:id
// @access  Private
export const updateLead = asyncHandler(async (req, res) => {
  const existing = await Lead.findById(req.params.id);
  if (!existing || notOwn(req, existing, "assignedTo") || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Lead not found");
  }

  const changes = clean("lead", req.body);
  if (isSalesExec(req)) delete changes.assignedTo; // only owners/managers (re)assign leads
  await assertBusinessUser(changes.assignedTo, req.user.business);
  const lead = await Lead.findOneAndUpdate({ _id: req.params.id, business: req.user.business }, changes, {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: lead });
});

// @desc    Delete lead
// @route   DELETE /api/leads/:id
// @access  Private
export const deleteLead = asyncHandler(async (req, res) => {
  const lead = await Lead.findById(req.params.id);

  if (!lead || notOwn(req, lead, "assignedTo") || (req.user?.business && String(lead.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Lead not found");
  }

  await lead.deleteOne();

  res.status(200).json({ success: true, data: {} });
});

// @desc    Convert a won lead into a real Customer record
// @route   POST /api/leads/:id/convert
// @access  Private
export const convertLeadToCustomer = asyncHandler(async (req, res) => {
  const lead = await Lead.findById(req.params.id);

  if (!lead || notOwn(req, lead, "assignedTo") || (req.user?.business && String(lead.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Lead not found");
  }
  if (!lead.email) {
    res.status(400);
    throw new Error("Lead needs an email address before it can be converted to a customer");
  }

  // Scoped to THIS business (a global lookup let another tenant's customer block this
  // conversion and revealed that the email exists elsewhere).
  const existing = await Customer.findOne({ email: lead.email.toLowerCase(), business: lead.business });
  if (existing) {
    res.status(400);
    throw new Error("A customer with this email already exists");
  }

  const customer = await Customer.create({
    name: lead.name,
    email: lead.email,
    phone: lead.phone || "0000000000",
    company: lead.company,
    notes: lead.notes,
    business: req.user?.business,
  });

  lead.status = "won";
  await lead.save();

  res.status(201).json({ success: true, data: { lead, customer } });
});
