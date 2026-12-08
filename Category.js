import mongoose from "mongoose";

const categorySchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Category name is required"],
      trim: true,
    },
    description: {
      type: String,
      trim: true,
      default: "",
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },
    business: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
    },
  },
  { timestamps: true }
);

// Virtual: number of products in this category (populated on demand in controller)
categorySchema.virtual("productCount", {
  ref: "Product",
  localField: "name",
  foreignField: "category",
  count: true,
});

categorySchema.set("toJSON", { virtuals: true });
categorySchema.set("toObject", { virtuals: true });
categorySchema.index({ name: 1, business: 1 }, { unique: true });

const Category = mongoose.model("Category", categorySchema);

export default Category;
