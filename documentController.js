import Document from "../models/Document.js";
import Employee from "../models/Employee.js";
import asyncHandler from "../middleware/asyncHandler.js";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const uploadDir = path.join(__dirname, "..", "uploads");

const myEmployeeRecord = async (req, res) => {
  const employee = await Employee.findOne({ user: req.user._id });
  if (!employee) {
    res.status(400);
    throw new Error("No employee record is linked to your account yet.");
  }
  return employee;
};

const PRIVILEGED_ROLES = ["super_admin", "business_owner", "manager"];

/** Loads a document and enforces the same access rule everywhere it's needed. */
export const loadDocumentForAccess = async (req, res) => {
  const document = await Document.findById(req.params.id);
  if (!document || (req.user?.business && String(document.business) !== String(req.user.business))) {
    res.status(404);
    throw new Error("Document not found");
  }

  if (!PRIVILEGED_ROLES.includes(req.user.role)) {
    const me = await myEmployeeRecord(req, res);
    if (String(document.employee) !== String(me._id)) {
      res.status(403);
      throw new Error("You don't have access to this document");
    }
  }

  return document;
};

// @desc    Get documents (managers see everyone's; employees see only their own)
// @route   GET /api/documents?employeeId=&category=
// @access  Private
export const getDocuments = asyncHandler(async (req, res) => {
  const { employeeId, category } = req.query;
  const query = {};

  const privilegedRoles = ["super_admin", "business_owner", "manager"];
  if (!privilegedRoles.includes(req.user.role)) {
    const me = await myEmployeeRecord(req, res);
    query.employee = me._id;
  } else if (employeeId) {
    query.employee = employeeId;
  }

  if (req.user?.business) query.business = req.user.business;
  if (category) query.category = category;

  const documents = await Document.find(query)
    .populate("employee", "name email")
    .populate("uploadedBy", "name")
    .sort({ createdAt: -1 });

  res.status(200).json({ success: true, count: documents.length, data: documents });
});

// @desc    Upload a document for an employee
// @route   POST /api/documents
// @access  Private (multipart/form-data — fields: title, category, employeeId?)
export const uploadDocument = asyncHandler(async (req, res) => {
  if (!req.file) {
    res.status(400);
    throw new Error("No file was uploaded");
  }

  const { title, category, employeeId } = req.body;
  const privilegedRoles = ["super_admin", "business_owner", "manager"];

  let targetEmployeeId = employeeId;
  if (!privilegedRoles.includes(req.user.role)) {
    // Employees can only upload documents to their own record
    const me = await myEmployeeRecord(req, res);
    targetEmployeeId = me._id;
  }

  if (!targetEmployeeId) {
    res.status(400);
    throw new Error("employeeId is required");
  }

  const document = await Document.create({
    business: req.user.business,
    employee: targetEmployeeId,
    title: title || req.file.originalname,
    category: category || "other",
    fileName: req.file.originalname,
    fileUrl: `/uploads/${req.file.filename}`,
    fileSize: req.file.size,
    uploadedBy: req.user._id,
  });

  res.status(201).json({ success: true, data: document });
});

// @desc    Download a document (auth required — replaces public static file serving)
// @route   GET /api/documents/:id/download
// @access  Private
export const downloadDocument = asyncHandler(async (req, res) => {
  const document = await loadDocumentForAccess(req, res);

  const filename = path.basename(document.fileUrl); // strip any path components defensively
  const filePath = path.join(uploadDir, filename);

  res.download(filePath, document.fileName, (err) => {
    if (err && !res.headersSent) {
      res.status(404).json({ success: false, message: "File not found on disk" });
    }
  });
});

// @desc    Delete a document
// @route   DELETE /api/documents/:id
// @access  Private
export const deleteDocument = asyncHandler(async (req, res) => {
  const document = await loadDocumentForAccess(req, res);

  await document.deleteOne();
  res.status(200).json({ success: true, data: {} });
});
