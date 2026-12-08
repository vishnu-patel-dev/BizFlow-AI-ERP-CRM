import mongoose from "mongoose";

const employeeSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, "Employee name is required"],
      trim: true,
    },
    email: {
      type: String,
      required: [true, "Email is required"],
      trim: true,
      lowercase: true,
      match: [/^\S+@\S+\.\S+$/, "Please enter a valid email"],
    },
    phone: {
      type: String,
      required: [true, "Phone number is required"],
      trim: true,
      match: [/^\+?[\d\s-]{7,15}$/, "Please enter a valid phone number"],
    },
    designation: {
      type: String,
      trim: true,
      default: "Employee",
    },
    department: {
      type: String,
      trim: true,
      default: "General",
    },
    salary: {
      type: Number,
      default: 0,
      min: 0,
    },
    joiningDate: {
      type: Date,
      default: Date.now,
    },
    status: {
      type: String,
      enum: ["active", "inactive"],
      default: "active",
    },
    // Optional linked login account (created separately via "Create Login" action)
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    business: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
    },
  },
  { timestamps: true }
);

employeeSchema.index({ name: "text", email: "text", designation: "text" });
employeeSchema.index({ email: 1, business: 1 }, { unique: true });

const Employee = mongoose.model("Employee", employeeSchema);

export default Employee;
