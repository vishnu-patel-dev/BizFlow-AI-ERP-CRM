// Creates (or resets the password of) a REAL platform Super Admin.
//
// Usage (from /backend):
//   node createSuperAdmin.js "Your Name" you@yourcompany.com "StrongPassword@123"
// or
//   npm run create-admin -- "Your Name" you@yourcompany.com "StrongPassword@123"
//
// The Super Admin has no business; they log in at /login and land on
// /super-admin/dashboard, where they add businesses (and the owner logins).
import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import connectDB from "./config/db.js";
import User from "./models/User.js";

const [name, email, password] = process.argv.slice(2);

async function run() {
  if (!name || !email || !password) {
    console.error('Usage: node createSuperAdmin.js "Name" email password');
    process.exit(1);
  }
  if (password.length < 8) {
    console.error("Password must be at least 8 characters.");
    process.exit(1);
  }

  await connectDB();

  const existing = await User.findOne({ email: email.toLowerCase() }).select("+password");

  if (existing) {
    if (existing.role !== "super_admin") {
      console.error(`${email} already exists with role "${existing.role}". Use a different email.`);
      await mongoose.disconnect();
      process.exit(1);
    }
    existing.password = password; // hashed by the model's pre-save hook
    existing.status = "active";
    await existing.save();
    console.log(`Super Admin password reset for ${email}`);
  } else {
    await User.create({
      name,
      email,
      password,
      role: "super_admin",
      status: "active",
    });
    console.log(`Super Admin created: ${email}`);
  }

  await mongoose.disconnect();
  process.exit(0);
}

run().catch((e) => {
  console.error(e.message || e);
  process.exit(1);
});
