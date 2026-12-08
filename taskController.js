import Task from "../models/Task.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { notifyUser } from "../utils/notify.js";
import { assertBusinessUser } from "../utils/tenantRefs.js";
import { bad, notFound } from "../utils/httpError.js";
import { HttpError } from "../utils/httpError.js";

const MANAGES_TASKS = ["business_owner", "manager"];
const TASK_FIELDS = ["title", "description", "assignedTo", "dueDate", "priority", "status"];
const pick = (body, keys) => Object.fromEntries(keys.filter((k) => body?.[k] !== undefined).map((k) => [k, body[k]]));

// @desc    Get tasks assigned to the current user (or all, for managers/owners)
// @route   GET /api/tasks?status=&priority=&mine=true
// @access  Private
export const getTasks = asyncHandler(async (req, res) => {
  const { status = "", priority = "", mine } = req.query;

  const query = {};
  if (req.user?.business) query.business = req.user.business;
  if (status) query.status = status;
  if (priority) query.priority = priority;

  // Managers/owners can see everyone's tasks; everyone else only sees their own
  const privilegedRoles = ["super_admin", "business_owner", "manager"];
  if (mine === "true" || !privilegedRoles.includes(req.user.role)) {
    query.assignedTo = req.user._id;
  }

  const tasks = await Task.find(query)
    .populate("assignedTo", "name email")
    .populate("assignedBy", "name email")
    .sort({ dueDate: 1, createdAt: -1 });

  res.status(200).json({ success: true, count: tasks.length, data: tasks });
});

// @desc    Create a task. Owners/managers may assign it to anyone in their business;
//          everyone else can only create tasks for themselves.
// @route   POST /api/tasks
// @access  Private
export const createTask = asyncHandler(async (req, res) => {
  const data = pick(req.body, TASK_FIELDS);
  if (!MANAGES_TASKS.includes(req.user.role)) {
    if (data.assignedTo && String(data.assignedTo) !== String(req.user._id)) {
      throw new HttpError("You can only create tasks for yourself", 403);
    }
    data.assignedTo = req.user._id;
  }
  if (!data.assignedTo) throw bad("Assign the task to someone");
  await assertBusinessUser(data.assignedTo, req.user.business);

  const task = await Task.create({ ...data, assignedBy: req.user._id, business: req.user.business });

  if (String(task.assignedTo) !== String(req.user._id)) {
    await notifyUser({
      userId: task.assignedTo,
      business: req.user.business,
      title: "New task assigned",
      message: `"${task.title}" was assigned to you${task.dueDate ? ` — due ${new Date(task.dueDate).toLocaleDateString()}` : ""}.`,
      type: "info",
    });
  }

  res.status(201).json({ success: true, data: task });
});

// @desc    Update a task. Owners/managers can edit everything; everyone else can only
//          move THEIR OWN tasks along (status) — they can't reassign or rewrite tasks.
// @route   PUT /api/tasks/:id
// @access  Private
export const updateTask = asyncHandler(async (req, res) => {
  const existing = await Task.findOne({ _id: req.params.id, business: req.user.business });
  if (!existing) throw notFound("Task not found");

  let changes;
  if (MANAGES_TASKS.includes(req.user.role)) {
    changes = pick(req.body, TASK_FIELDS);
    await assertBusinessUser(changes.assignedTo, req.user.business);
  } else {
    if (String(existing.assignedTo) !== String(req.user._id)) throw new HttpError("You can only update tasks assigned to you", 403);
    changes = pick(req.body, ["status"]);
  }
  if (!Object.keys(changes).length) throw bad("Nothing to update");

  const task = await Task.findOneAndUpdate({ _id: existing._id, business: existing.business }, changes, {
    new: true,
    runValidators: true,
  });

  res.status(200).json({ success: true, data: task });
});

// @desc    Delete a task
// @route   DELETE /api/tasks/:id
// @access  Private
export const deleteTask = asyncHandler(async (req, res) => {
  const existing = await Task.findById(req.params.id);
  if (!existing || (req.user?.business && String(existing.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Task not found");
  }

  await existing.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
