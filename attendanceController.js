import Attendance from "../models/Attendance.js";
import Employee from "../models/Employee.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { bad } from "../utils/httpError.js";

// Attendance days are whole days (midnight UTC). Mongoose casts "YYYY-MM-DD" to that Date, so a
// date-only range includes both end days. Bad input is now a 400 instead of a 500 (Invalid Date).
const dayRange = (from, to) => {
  const range = {};
  for (const [key, op] of [["from", "$gte"], ["to", "$lte"]]) {
    const v = key === "from" ? from : to;
    if (!v) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw bad(`'${key}' must look like 2026-03-31`);
    range[op] = String(v);
  }
  return range;
};
import { sendExport } from "../utils/exportUtils.js";

const todayStr = () => new Date().toISOString().slice(0, 10);
const nowTime = () => new Date().toTimeString().slice(0, 5);

// Helper: resolve the Employee record linked to the logged-in user
const myEmployeeRecord = async (req, res) => {
  const employee = await Employee.findOne({ user: req.user._id });
  if (!employee) {
    res.status(400);
    throw new Error("No employee record is linked to your account yet.");
  }
  return employee;
};

// @desc    Get attendance records (managers see everyone in their business; employees see only their own)
// @route   GET /api/attendance?employeeId=&from=&to=&status=
// @access  Private
export const getAttendance = asyncHandler(async (req, res) => {
  const { employeeId, from, to, status } = req.query;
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
  if (from || to) query.date = dayRange(from, to);

  const records = await Attendance.find(query)
    .populate("employee", "name email designation department")
    .sort({ date: -1 });

  res.status(200).json({ success: true, count: records.length, data: records });
});

// @desc    Check in for today (self-service, employee)
// @route   POST /api/attendance/check-in
// @access  Private
export const checkIn = asyncHandler(async (req, res) => {
  const me = await myEmployeeRecord(req, res);
  const date = todayStr();

  let record = await Attendance.findOne({ employee: me._id, date });
  if (record && record.checkIn) {
    res.status(400);
    throw new Error("You've already checked in today.");
  }

  if (!record) {
    record = await Attendance.create({
      business: req.user.business,
      employee: me._id,
      date,
      checkIn: nowTime(),
      status: "present",
    });
  } else {
    record.checkIn = nowTime();
    record.status = "present";
    await record.save();
  }

  res.status(200).json({ success: true, data: record });
});

// @desc    Check out for today (self-service, employee)
// @route   POST /api/attendance/check-out
// @access  Private
export const checkOut = asyncHandler(async (req, res) => {
  const me = await myEmployeeRecord(req, res);
  const date = todayStr();

  const record = await Attendance.findOne({ employee: me._id, date });
  if (!record || !record.checkIn) {
    res.status(400);
    throw new Error("You need to check in before you can check out.");
  }
  if (record.checkOut) {
    res.status(400);
    throw new Error("You've already checked out today.");
  }

  record.checkOut = nowTime();
  await record.save();

  res.status(200).json({ success: true, data: record });
});

// @desc    Manually mark/update an employee's attendance for a date (manager/owner)
// @route   POST /api/attendance/mark
// @access  Private (business_owner, super_admin, manager)
// @body    { employeeId, date, status, checkIn?, checkOut? }
export const markAttendance = asyncHandler(async (req, res) => {
  const { employeeId, date, status, checkIn, checkOut, notes } = req.body;

  if (!employeeId || !date || !status) {
    res.status(400);
    throw new Error("employeeId, date, and status are required");
  }

  const record = await Attendance.findOneAndUpdate(
    { employee: employeeId, date },
    { business: req.user.business, status, checkIn, checkOut, notes },
    { new: true, upsert: true, runValidators: true }
  );

  res.status(200).json({ success: true, data: record });
});

// @desc    Export attendance as CSV / Excel / PDF
// @route   GET /api/attendance/export?format=csv|excel|pdf&employeeId=&from=&to=
// @access  Private (business_owner, super_admin, manager)
export const exportAttendance = asyncHandler(async (req, res) => {
  const { format, employeeId, from, to } = req.query;
  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (employeeId) query.employee = employeeId;
  if (from || to) query.date = dayRange(from, to);

  const records = await Attendance.find(query)
    .populate("employee", "name email designation")
    .sort({ date: -1 });

  const columns = [
    { key: "employee", label: "Employee" },
    { key: "date", label: "Date" },
    { key: "checkIn", label: "Check In" },
    { key: "checkOut", label: "Check Out" },
    { key: "status", label: "Status" },
  ];

  const rows = records.map((r) => ({
    employee: r.employee?.name || "—",
    date: new Date(r.date).toISOString().slice(0, 10),
    checkIn: r.checkIn || "—",
    checkOut: r.checkOut || "—",
    status: r.status,
  }));

  await sendExport(res, { format, filename: "attendance-report", title: "Attendance Report", columns, rows });
});
