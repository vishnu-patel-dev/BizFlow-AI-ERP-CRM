import express from "express";
import { authorize } from "../middleware/auth.js";
import {
  getCategories,
  getCategory,
  createCategory,
  updateCategory,
  deleteCategory,
} from "../controllers/categoryController.js";

const router = express.Router();

const ownerOnly = authorize("business_owner");

router.route("/").get(getCategories).post(ownerOnly, createCategory);

router.route("/:id").get(getCategory).put(ownerOnly, updateCategory).delete(ownerOnly, deleteCategory);

export default router;
