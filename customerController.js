import Customer from "../models/Customer.js";
import { clean, escapeRegex } from "../utils/sanitize.js";
import User from "../models/User.js";
import asyncHandler from "../middleware/asyncHandler.js";

// @desc    Get all customers (search + pagination)
// @route   GET /api/customers?search=&page=&limit=&status=
// @access  Private
export const getCustomers = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";

  const query = {};
  if (req.user?.business) query.business = req.user.business;

  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { email: { $regex: escapeRegex(search), $options: "i" } },
      { company: { $regex: escapeRegex(search), $options: "i" } },
      { phone: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }

  if (status) {
    query.status = status;
  }

  const total = await Customer.countDocuments(query);

  const customers = await Customer.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: customers.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: customers,
  });
});

// @desc    Get single customer
// @route   GET /api/customers/:id
// @access  Private
export const getCustomer = asyncHandler(async (req, res) => {
  const customer = await Customer.findById(req.params.id);

  if (!customer || (req.user?.business && String(customer.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Customer not found");
  }

  res.status(200).json({ success: true, data: customer });
});

// @desc    Create customer
// @route   POST /api/customers
// @access  Private
export const createCustomer = asyncHandler(async (req, res) => {
  // Link to an existing customer login only when that login's email is VERIFIED
  // (an unverified signup could belong to someone who doesn't own the address).
  const existingUser = req.body.email
    ? await User.findOne({ email: String(req.body.email).toLowerCase(), role: "customer", emailVerified: { $ne: false } })
    : null;

  const customer = await Customer.create({
    ...clean("customer", req.body),
    business: req.user?.business,
    user: existingUser?._id,
  });
  res.status(201).json({ success: true, data: customer });
});

// @desc    Update customer
// @route   PUT /api/customers/:id
// @access  Private
export const updateCustomer = asyncHandler(async (req, res) => {
  const existing = await Customer.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Customer not found");
  }

  const customer = await Customer.findOneAndUpdate({ _id: req.params.id, business: existing.business }, clean("customer", req.body), {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: customer });
});

// @desc    Delete customer
// @route   DELETE /api/customers/:id
// @access  Private
export const deleteCustomer = asyncHandler(async (req, res) => {
  const existing = await Customer.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Customer not found");
  }

  await existing.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
