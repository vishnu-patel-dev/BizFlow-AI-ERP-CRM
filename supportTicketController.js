import SupportTicket from "../models/SupportTicket.js";
import Customer from "../models/Customer.js";
import asyncHandler from "../middleware/asyncHandler.js";
import { notifyUser, notifyBusinessManagers } from "../utils/notify.js";

const privilegedRoles = ["super_admin", "business_owner", "manager", "sales_executive"];

const myCustomerRecords = async (req, res) => {
  const records = await Customer.find({ user: req.user._id });
  if (records.length === 0) {
    res.status(400);
    throw new Error("No customer record is linked to your account yet.");
  }
  return records;
};

// @desc    Get support tickets (customers see their own; business staff see their business's)
// @route   GET /api/support-tickets?status=
// @access  Private
export const getTickets = asyncHandler(async (req, res) => {
  const query = {};

  if (!privilegedRoles.includes(req.user.role)) {
    const records = await myCustomerRecords(req, res);
    query.customer = { $in: records.map((r) => r._id) };
  } else if (req.user?.business) {
    query.business = req.user.business;
  }

  if (req.query.status) query.status = req.query.status;

  const tickets = await SupportTicket.find(query)
    .populate("customer", "name email")
    .populate("replies.from", "name role")
    .sort({ updatedAt: -1 });

  res.status(200).json({ success: true, count: tickets.length, data: tickets });
});

// @desc    Create a support ticket (customer)
// @route   POST /api/support-tickets
// @access  Private (customer)
export const createTicket = asyncHandler(async (req, res) => {
  const records = await myCustomerRecords(req, res);
  const customerRecord = records[0];

  const ticket = await SupportTicket.create({
    customer: customerRecord._id,
    business: customerRecord.business,
    subject: req.body.subject,
    description: req.body.description,
    priority: req.body.priority || "medium",
  });

  await notifyBusinessManagers({
    business: customerRecord.business,
    title: "New support ticket",
    message: `${customerRecord.name} opened a ticket: "${ticket.subject}"`,
    type: "info",
    link: "/admin/support-tickets",
  });

  res.status(201).json({ success: true, data: ticket });
});

// @desc    Add a reply to a ticket (either side)
// @route   POST /api/support-tickets/:id/reply
// @access  Private
export const replyToTicket = asyncHandler(async (req, res) => {
  const ticket = await SupportTicket.findById(req.params.id).populate("customer", "name user business");
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket not found");
  }

  const staffReplied = privilegedRoles.includes(req.user.role);

  if (staffReplied) {
    if (req.user?.business && String(ticket.business) !== String(req.user.business)) {
      res.status(404);
      throw new Error("Ticket not found");
    }
  } else if (String(ticket.customer?.user) !== String(req.user._id)) {
    res.status(403);
    throw new Error("You don't have access to this ticket");
  }

  if (!req.body.message) {
    res.status(400);
    throw new Error("A message is required");
  }

  ticket.replies.push({ from: req.user._id, message: req.body.message });

  if (staffReplied && ticket.status === "open") {
    ticket.status = "in_progress";
  }
  await ticket.save();

  if (staffReplied) {
    if (ticket.customer?.user) {
      await notifyUser({
        userId: ticket.customer.user,
        business: ticket.business,
        title: "Reply to your support ticket",
        message: `New reply on "${ticket.subject}"`,
        type: "info",
        link: "/customer/support-tickets",
      });
    }
  } else {
    await notifyBusinessManagers({
      business: ticket.business,
      title: "Customer replied to a ticket",
      message: `${ticket.customer?.name || "A customer"} replied on "${ticket.subject}"`,
      type: "info",
      link: "/admin/support-tickets",
    });
  }

  res.status(200).json({ success: true, data: ticket });
});

// @desc    Update a ticket's status
// @route   PUT /api/support-tickets/:id/status
// @access  Private (business_owner, super_admin, manager, sales_executive)
export const updateTicketStatus = asyncHandler(async (req, res) => {
  const { status } = req.body;
  if (!["open", "in_progress", "closed"].includes(status)) {
    res.status(400);
    throw new Error("Invalid status");
  }

  const ticket = await SupportTicket.findById(req.params.id).populate("customer", "name user");
  if (!ticket || (req.user?.business && String(ticket.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Ticket not found");
  }

  ticket.status = status;
  await ticket.save();

  if (ticket.customer?.user) {
    await notifyUser({
      userId: ticket.customer.user,
      business: ticket.business,
      title: "Support ticket updated",
      message: `Your ticket "${ticket.subject}" is now ${status.replace("_", " ")}.`,
      type: status === "closed" ? "success" : "info",
      link: "/customer/support-tickets",
    });
  }

  res.status(200).json({ success: true, data: ticket });
});
