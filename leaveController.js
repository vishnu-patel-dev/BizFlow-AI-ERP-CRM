import Leave from "../models/Leave.js";
import Employee from "../models/Employee.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { notifyUser } from "../utils/notify.js";

const myEmployeeRecord = async (req, res) => {
  const employee = await Employee.findOne({ user: req.user._id });
  if (!employee) {
    res.status(400);
    throw new Error("No employee record is linked to your account yet.");
  }
  return employee;
};

// @desc    Get leave requests (managers see everyone's; employees see only their own)
// @route   GET /api/leaves?status=&employeeId=
// @access  Private
export const getLeaves = asyncHandler(async (req, res) => {
  const { status, employeeId } = req.query;
  const query = {};

  const privilegedRoles = ["super_admin", "business_owner", "manager"];
  if (!privilegedRoles.includes(req.user.role)) {
    const me = await myEmployeeRecord(req, res);
    query.employee = me._id;
  } else if (employeeId) {
    query.employee = employeeId;
  }

  if (req.user?.business) query.business = req.user.business;
  if (status) query.status = status;

  const leaves = await Leave.find(query)
    .populate("employee", "name email designation department")
    .populate("reviewedBy", "name")
    .sort({ createdAt: -1 });

  res.status(200).json({ success: true, count: leaves.length, data: leaves });
});

// @desc    Request leave (self-service, employee)
// @route   POST /api/leaves
// @access  Private
export const createLeave = asyncHandler(async (req, res) => {
  const me = await myEmployeeRecord(req, res);
  const { leaveType, fromDate, toDate, reason } = req.body;

  const start = new Date(fromDate);
  const end = new Date(toDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    res.status(400);
    throw new Error("Please enter a valid start and end date");
  }
  if (end < start) {
    res.status(400);
    throw new Error("The end date can't be before the start date");
  }
  // No overlapping leave: a pending or approved request already covers some of these days.
  const overlap = await Leave.exists({
    employee: me._id,
    business: req.user.business,
    status: { $in: ["pending", "approved"] },
    fromDate: { $lte: end },
    toDate: { $gte: start },
  });
  if (overlap) {
    res.status(409);
    throw new Error("You already have a pending or approved leave request that overlaps these dates");
  }

  const leave = await Leave.create({
    leaveType,
    fromDate: start,
    toDate: end,
    reason,
    business: req.user.business,
    employee: me._id,
    status: "pending",
  });

  res.status(201).json({ success: true, data: leave });
});

// @desc    Approve or reject a leave request
// @route   PUT /api/leaves/:id/status
// @access  Private (business_owner, super_admin, manager)
// @body    { status: "approved" | "rejected", reviewNote? }
export const updateLeaveStatus = asyncHandler(async (req, res) => {
  const { status, reviewNote } = req.body;

  if (!["approved", "rejected"].includes(status)) {
    res.status(400);
    throw new Error("Status must be 'approved' or 'rejected'");
  }

  const existing = await Leave.findOne({ _id: req.params.id, business: req.user.business });
  if (!existing) {
    res.status(404);
    throw new Error("Leave request not found");
  }
  // Nobody approves their own leave (a manager's own request goes to the Owner).
  const mine = await Employee.findOne({ _id: existing.employee, user: req.user._id });
  if (mine && req.user.role !== "business_owner") {
    res.status(403);
    throw new Error("You can't review your own leave request — ask the Business Owner");
  }

  // Only a PENDING request can be decided, and only once (atomic claim).
  const leave = await Leave.findOneAndUpdate(
    { _id: existing._id, business: req.user.business, status: "pending" },
    { status, reviewNote, reviewedBy: req.user._id },
    { new: true }
  );
  if (!leave) {
    res.status(409);
    throw new Error(`This leave request was already ${existing.status}`);
  }

  const employee = await Employee.findById(leave.employee);
  if (employee?.user) {
    await notifyUser({
      userId: employee.user,
      business: leave.business,
      title: `Leave request ${status}`,
      message: `Your ${leave.leaveType} leave request has been ${status}${reviewNote ? `: ${reviewNote}` : "."}`,
      type: status === "approved" ? "success" : "error",
      link: "/employee/leave",
    });
  }

  res.status(200).json({ success: true, data: leave });
});

// @desc    Delete/withdraw a leave request
// @route   DELETE /api/leaves/:id
// @access  Private
export const deleteLeave = asyncHandler(async (req, res) => {
  const leave = await Leave.findById(req.params.id);
  if (!leave || (req.user?.business && String(leave.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Leave request not found");
  }

  const privilegedRoles = ["super_admin", "business_owner", "manager"];
  if (!privilegedRoles.includes(req.user.role)) {
    const me = await myEmployeeRecord(req, res);
    if (String(leave.employee) !== String(me._id)) {
      res.status(403);
      throw new Error("You don't have access to this leave request");
    }
    if (leave.status !== "pending") {
      res.status(400);
      throw new Error("Only pending leave requests can be withdrawn");
    }
  }

  await leave.deleteOne();
  res.status(200).json({ success: true, data: {} });
});
