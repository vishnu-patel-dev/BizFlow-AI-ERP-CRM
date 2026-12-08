import User from "../models/User.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { escapeRegex } from "../utils/sanitize.js";

const sanitize = (user) => ({
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  business: user.business,
  avatar: user.avatar,
  status: user.status,
  lastLogin: user.lastLogin,
  createdAt: user.createdAt,
});

// @desc    Get portal login accounts (search + pagination + role filter)
// @route   GET /api/users?search=&role=&status=&page=&limit=
// @access  Private (business_owner, super_admin)
// @scope   business_owner only sees users within their own business.
//          super_admin (Rule 5/10: Business-Owner-level info only) is
//          restricted to business_owner accounts — never staff/customer
//          logins belonging to any business.
export const getUsers = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const role = req.query.role || "";
  const status = req.query.status || "";

  const query = {};

  // Business owners are scoped to their own business.
  if (req.user.role === "business_owner") {
    query.business = req.user.business;
  }

  // Super Admin may only ever see Business Owner accounts — this can't be
  // widened by a `role` query param.
  if (req.user.role === "super_admin") {
    query.role = "business_owner";
  } else if (role) {
    query.role = role;
  }

  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { email: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }
  if (status) query.status = status;

  const total = await User.countDocuments(query);

  const users = await User.find(query)
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: users.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: users.map(sanitize),
  });
});

// @desc    Get a single user account
// @route   GET /api/users/:id
// @access  Private (business_owner, super_admin)
export const getUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    res.status(404);
    throw new Error("User not found");
  }

  if (
    req.user.role === "business_owner" &&
    String(user.business) !== String(req.user.business)
  ) {
    res.status(403);
    throw new Error("You don't have access to this account");
  }

  // Super Admin may only view Business Owner accounts.
  if (req.user.role === "super_admin" && user.role !== "business_owner") {
    res.status(403);
    throw new Error("Super Admin can only view Business Owner accounts");
  }

  res.status(200).json({ success: true, data: sanitize(user) });
});

// @desc    Activate or deactivate a user's login access
// @route   PUT /api/users/:id/status
// @access  Private (business_owner, super_admin)
// @body    { status: "active" | "inactive" }
export const updateUserStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;

  if (!["active", "inactive"].includes(status)) {
    res.status(400);
    throw new Error("Status must be 'active' or 'inactive'");
  }

  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error("User not found");
  }

  if (
    req.user.role === "business_owner" &&
    String(user.business) !== String(req.user.business)
  ) {
    res.status(403);
    throw new Error("You don't have access to this account");
  }

  if (req.user.role === "super_admin" && user.role !== "business_owner") {
    res.status(403);
    throw new Error("Super Admin can only manage Business Owner accounts");
  }

  if (String(user._id) === String(req.user._id)) {
    res.status(400);
    throw new Error("You can't change the status of your own account");
  }

  user.status = status;
  await user.save();

  res.status(200).json({ success: true, data: sanitize(user) });
});

// @desc    Delete a user's login account (does not delete linked Employee/Customer records)
// @route   DELETE /api/users/:id
// @access  Private (business_owner, super_admin)
export const deleteUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error("User not found");
  }

  if (
    req.user.role === "business_owner" &&
    String(user.business) !== String(req.user.business)
  ) {
    res.status(403);
    throw new Error("You don't have access to this account");
  }

  if (req.user.role === "super_admin" && user.role !== "business_owner") {
    res.status(403);
    throw new Error("Super Admin can only manage Business Owner accounts");
  }

  if (String(user._id) === String(req.user._id)) {
    res.status(400);
    throw new Error("You can't delete your own account");
  }

  await user.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
