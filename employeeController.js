import Employee from "../models/Employee.js";
import User from "../models/User.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { clean, escapeRegex } from "../utils/sanitize.js";

// Salaries are visible to the Business Owner only (payroll is owner-only too).
const salaryFields = (req) => (req.user?.role === "business_owner" ? "" : "-salary");
import logAudit from "../utils/audit.js";
import { issueOtp } from "../utils/otp.js";

// @desc    Get all employees (search + pagination + optional login-role filter)
// @route   GET /api/employees?search=&page=&limit=&status=&department=&role=
// @access  Private
// @note    `role` filters by the role of the employee's linked login account
//          (manager | sales_executive | employee) — used by the Managers and
//          SalesExecutives pages, which are just filtered views of Employees.
export const getEmployees = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 10));
  const search = req.query.search || "";
  const status = req.query.status || "";
  const department = req.query.department || "";
  const role = req.query.role || "";

  const query = {};

  // Scope to the caller's business, except for the platform-level super_admin.
  if (req.user?.business) {
    query.business = req.user.business;
  }

  if (search) {
    query.$or = [
      { name: { $regex: escapeRegex(search), $options: "i" } },
      { email: { $regex: escapeRegex(search), $options: "i" } },
      { designation: { $regex: escapeRegex(search), $options: "i" } },
    ];
  }
  if (status) query.status = status;
  if (department) query.department = department;

  if (role) {
    const matchingUsers = await User.find({ role }, "_id");
    query.user = { $in: matchingUsers.map((u) => u._id) };
  }

  const total = await Employee.countDocuments(query);

  const employees = await Employee.find(query)
    .select(salaryFields(req))
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit);

  res.status(200).json({
    success: true,
    count: employees.length,
    total,
    page,
    pages: Math.ceil(total / limit) || 1,
    data: employees,
  });
});

// @desc    Get single employee
// @route   GET /api/employees/:id
// @access  Private
export const getEmployee = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id).select(salaryFields(req));

  // Tenant isolation: an employee record belonging to another business must
  // 404 exactly like a non-existent one — never reveal that it exists.
  if (
    !employee ||
    (req.user?.business && String(employee.business) !== String(req.user.business))
  ) {
    res.status(404);
    throw new Error("Employee not found");
  }

  res.status(200).json({ success: true, data: employee });
});

// @desc    Create employee (record only — no login access yet)
// @route   POST /api/employees
// @access  Private
export const createEmployee = asyncHandler(async (req, res) => {
  const body = clean("employee", req.body);
  if (req.user.role !== "business_owner") delete body.salary; // only the Owner sets pay
  const employee = await Employee.create({ ...body, business: req.user?.business });
  res.status(201).json({ success: true, data: await Employee.findById(employee._id).select(salaryFields(req)) });
});

// @desc    Update employee
// @route   PUT /api/employees/:id
// @access  Private
export const updateEmployee = asyncHandler(async (req, res) => {
  // Look up first (rather than findByIdAndUpdate directly) so we can verify
  // tenant ownership before applying the update.
  const existing = await Employee.findById(req.params.id);

  if (
    !existing ||
    (req.user?.business && String(existing.business) !== String(req.user.business))
  ) {
    res.status(404);
    throw new Error("Employee not found");
  }

  // Never let a payload move a record into a different business.
  // (and never let it re-point the linked login, or let a non-Owner change anyone's salary)
  const safeUpdates = clean("employee", req.body);
  if (req.user.role !== "business_owner") delete safeUpdates.salary;

  const employee = await Employee.findOneAndUpdate({ _id: req.params.id, business: existing.business }, safeUpdates, {
    new: true,
    runValidators: true,
  }).select(salaryFields(req));

  res.status(200).json({ success: true, data: employee });
});

// @desc    Delete employee
// @route   DELETE /api/employees/:id
// @access  Private
export const deleteEmployee = asyncHandler(async (req, res) => {
  const employee = await Employee.findById(req.params.id);

  if (
    !employee ||
    (req.user?.business && String(employee.business) !== String(req.user.business))
  ) {
    res.status(404);
    throw new Error("Employee not found");
  }

  // Deactivate the linked login rather than orphaning it
  if (employee.user) {
    await User.findByIdAndUpdate(employee.user, { status: "inactive" });
  }

  await employee.deleteOne();

  res.status(200).json({ success: true, data: {} });
});

// @desc    Create a login account for this employee (role: employee, manager, or sales_executive)
// @route   POST /api/employees/:id/create-login
// @access  Private
// @body    { password, role }
export const createLoginForEmployee = asyncHandler(async (req, res) => {
  const { password, role = "employee" } = req.body;

  if (!password || password.length < 6) {
    res.status(400);
    throw new Error("Password must be at least 6 characters");
  }
  if (!["employee", "manager", "sales_executive"].includes(role)) {
    res.status(400);
    throw new Error("Invalid role for an employee login");
  }

  const employee = await Employee.findById(req.params.id);
  if (
    !employee ||
    (req.user?.business && String(employee.business) !== String(req.user.business))
  ) {
    res.status(404);
    throw new Error("Employee not found");
  }
  if (employee.user) {
    res.status(400);
    throw new Error("This employee already has a login account");
  }

  const existingUser = await User.findOne({ email: employee.email });
  if (existingUser) {
    res.status(400);
    throw new Error("A user account with this email already exists");
  }

  // Rule: a business may have only ONE manager. Enforced here, not just on
  // the frontend, so it can't be bypassed by calling the API directly.
  if (role === "manager" && req.user?.business) {
    const existingManager = await User.findOne({
      business: req.user.business,
      role: "manager",
      status: "active",
    });
    if (existingManager) {
      res.status(409);
      throw new Error(
        "This business already has a Manager. Only one Manager is allowed per business."
      );
    }
  }

  const user = await User.create({
    name: employee.name,
    email: employee.email,
    phone: employee.phone,
    password,
    role,
    business: req.user?.business,
    // This is a temporary password chosen by the Owner/Manager, not the
    // employee — force them to set their own on first login.
    mustChangePassword: true,
    // The login only works after the employee clicks the link emailed to them,
    // proving the address is theirs.
    emailVerified: false,
  });

  employee.user = user._id;
  await employee.save();

  await logAudit({
    business: req.user?.business,
    user: req.user?._id,
    action: "employee_login_created",
    targetType: "User",
    targetId: user._id,
    ip: req.ip,
    meta: { employeeId: employee._id, role },
  });

  const issued = await issueOtp(user);

  res.status(201).json({
    success: true,
    data: {
      employee,
      message: `Login account created. A verification code was sent to ${issued.channel === "sms" ? user.phone : user.email}; they must verify it before their first login.`,
      verification: {
        channel: issued.channel,
        delivery: issued.delivery,
        otpExpiresInSeconds: issued.otpExpiresInSeconds,
      },
    },
  });
});
