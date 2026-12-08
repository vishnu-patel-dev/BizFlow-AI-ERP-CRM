import AIChat from "../models/AIChat.js";
import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import { askAssistant, generateEmail, PLATFORM_EMAIL_TYPES } from "../services/aiService.js";

// @desc    Ask the AI Business Assistant a question about this business's
//          data (e.g. "who are my top 5 customers?"). Retrieves real data
//          via a deterministic query, then phrases it in plain language.
// @route   POST /api/ai/assistant/ask
// @access  Private
// @body    { question, chatId? }
export const askQuestion = asyncHandler(async (req, res) => {
  const { question, chatId, language = "en-IN" } = req.body;

  if (typeof question !== "string" || !question.trim()) {
    res.status(400);
    throw new Error("A question is required");
  }
  if (question.length > 500) {
    res.status(400);
    throw new Error("Please keep your question under 500 characters");
  }
  if (!["en-IN", "hi-IN", "gu-IN"].includes(language)) {
    res.status(400);
    throw new Error("Choose English, Hindi, or Gujarati");
  }

  const { intent, answer, data } = await askAssistant(question.trim(), req.user, language);

  let chat;
  if (chatId && mongoose.isValidObjectId(chatId)) {
    chat = await AIChat.findOne({ _id: chatId, user: req.user._id });
  }
  if (!chat) {
    chat = await AIChat.create({ business: req.user?.business, user: req.user._id, messages: [] });
  }

  chat.messages.push({ role: "user", content: question });
  chat.messages.push({ role: "assistant", content: answer, intent });
  await chat.save();

  res.status(200).json({ success: true, data: { chatId: chat._id, answer, intent, raw: data } });
});

// @desc    List this user's past AI Assistant conversations
// @route   GET /api/ai/assistant/chats
// @access  Private
export const getChats = asyncHandler(async (req, res) => {
  const chats = await AIChat.find({ user: req.user._id }).sort({ updatedAt: -1 }).limit(20);
  res.status(200).json({ success: true, count: chats.length, data: chats });
});

// @desc    Get a single conversation's full message history
// @route   GET /api/ai/assistant/chats/:id
// @access  Private
export const getChat = asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.id)) {
    res.status(404);
    throw new Error("Conversation not found");
  }
  const chat = await AIChat.findOne({ _id: req.params.id, user: req.user._id });
  if (!chat) {
    res.status(404);
    throw new Error("Conversation not found");
  }
  res.status(200).json({ success: true, data: chat });
});

// @desc    Generate a business email (follow-up, payment reminder, invoice,
//          welcome, quotation) from structured fields. Real facts (names,
//          amounts, invoice numbers) come from the request, not the LLM.
// @route   POST /api/ai/email-generator
// @access  Private
// @body    { type: "follow_up"|"payment_reminder"|"invoice"|"welcome"|"quotation", fields: {...} }
export const generateEmailDraft = asyncHandler(async (req, res) => {
  const { type, fields = {} } = req.body;

  if (!type || typeof type !== "string") {
    res.status(400);
    throw new Error("An email type is required");
  }
  // Customers use the assistant, not the staff email writer.
  if (req.user.role === "customer") {
    res.status(403);
    throw new Error("Email drafting is not available for customer accounts");
  }

  // Platform emails (to business owners) are Super Admin only
  if (PLATFORM_EMAIL_TYPES.includes(type) && req.user.role !== "super_admin") {
    res.status(403);
    throw new Error("Only a Super Admin can generate platform emails");
  }

  try {
    const draft = await generateEmail(type, fields);
    res.status(200).json({ success: true, data: draft });
  } catch (err) {
    res.status(400);
    throw err;
  }
});
