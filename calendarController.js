import CalendarEvent from "../models/CalendarEvent.js";
import asyncHandler from "../middleware/asyncHandler.js";

const PRIVILEGED_ROLES = ["super_admin", "business_owner", "manager"];

// @desc    Get calendar events for a month/range (own events; managers/owners see everyone's)
// @route   GET /api/calendar?from=&to=
// @access  Private
export const getEvents = asyncHandler(async (req, res) => {
  const { from, to } = req.query;
  const query = {};

  if (req.user?.business) query.business = req.user.business;
  if (!PRIVILEGED_ROLES.includes(req.user.role)) {
    query.owner = req.user._id;
  }

  if (from || to) {
    query.startTime = {};
    if (from) query.startTime.$gte = new Date(from);
    if (to) query.startTime.$lte = new Date(to);
  }

  const events = await CalendarEvent.find(query)
    .populate("owner", "name")
    .sort({ startTime: 1 });

  res.status(200).json({ success: true, count: events.length, data: events });
});

// @desc    Create a calendar event
// @route   POST /api/calendar
// @access  Private
export const createEvent = asyncHandler(async (req, res) => {
  const event = await CalendarEvent.create({
    ...req.body,
    owner: req.user._id,
    business: req.user?.business,
  });
  res.status(201).json({ success: true, data: event });
});

/**
 * Loads an event and enforces both checks every time, regardless of role:
 *  - business match (always, including for privileged roles)
 *  - ownership match (unless the role is privileged)
 * Both existed before but the business check was accidentally skipped
 * entirely for privileged roles, which would have let a manager in one
 * business edit/delete another business's events by guessing an ID.
 */
const loadEventForWrite = async (req, res) => {
  const event = await CalendarEvent.findById(req.params.id);
  if (!event) {
    res.status(404);
    throw new Error("Event not found");
  }

  if (req.user?.business && String(event.business) !== String(req.user.business)) {
    res.status(404);
    throw new Error("Event not found");
  }

  if (!PRIVILEGED_ROLES.includes(req.user.role) && String(event.owner) !== String(req.user._id)) {
    res.status(403);
    throw new Error("You don't have access to this event");
  }

  return event;
};

// @desc    Update a calendar event
// @route   PUT /api/calendar/:id
// @access  Private
export const updateEvent = asyncHandler(async (req, res) => {
  const event = await loadEventForWrite(req, res);

  Object.assign(event, req.body);
  await event.save();

  res.status(200).json({ success: true, data: event });
});

// @desc    Delete a calendar event
// @route   DELETE /api/calendar/:id
// @access  Private
export const deleteEvent = asyncHandler(async (req, res) => {
  const event = await loadEventForWrite(req, res);

  await event.deleteOne();

  res.status(200).json({ success: true, data: {} });
});
