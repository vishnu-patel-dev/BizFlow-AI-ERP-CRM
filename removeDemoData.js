// Removes the configured demo business and its data. Run only against the
// local/dev database used by `npm run seed`.
// Usage:  npm run remove-demo
import dotenv from "dotenv";
dotenv.config();

import mongoose from "mongoose";
import connectDB from "./config/db.js";

import Business from "./models/Business.js";
import User from "./models/User.js";
import Employee from "./models/Employee.js";
import Customer from "./models/Customer.js";
import Category from "./models/Category.js";
import Supplier from "./models/Supplier.js";
import Product from "./models/Product.js";
import Sale from "./models/Sale.js";
import Purchase from "./models/Purchase.js";
import Transaction from "./models/Transaction.js";
import Lead from "./models/Lead.js";
import Quotation from "./models/Quotation.js";
import Task from "./models/Task.js";

const DEMO_DOMAIN = "@demo.bizflow.local";
const DEMO_EMAILS = {
  super_admin: (process.env.SEED_ADMIN_EMAIL || `superadmin${DEMO_DOMAIN}`).trim().toLowerCase(),
  business_owner: (process.env.SEED_OWNER_EMAIL || `owner${DEMO_DOMAIN}`).trim().toLowerCase(),
  customer: `customer${DEMO_DOMAIN}`,
};

async function run() {
  await connectDB();

  const biz = await Business.findOne({ email: DEMO_EMAILS.business_owner });

  if (biz) {
    const b = biz._id;
    await Promise.all([
      Sale.deleteMany({ business: b }),
      Purchase.deleteMany({ business: b }),
      Transaction.deleteMany({ business: b }),
      Product.deleteMany({ business: b }),
      Category.deleteMany({ business: b }),
      Supplier.deleteMany({ business: b }),
      Customer.deleteMany({ business: b }),
      Employee.deleteMany({ business: b }),
      Lead.deleteMany({ business: b }),
      Quotation.deleteMany({ business: b }),
      Task.deleteMany({ business: b }),
      User.deleteMany({ business: b }),
    ]);
    await Business.deleteOne({ _id: b });
    console.log("Demo business and its data removed.");
  } else {
    console.log("No demo business found.");
  }

  const r = await User.deleteOne({ email: DEMO_EMAILS.customer });
  if (r.deletedCount) console.log("Demo customer removed.");

  // The demo Super Admin is only removed once a separate real
  // Super Admin exists, so you can never lock yourself out. Create one with
  // `npm run create-admin -- "Name" email password`.
  const realAdmins = await User.countDocuments({
    role: "super_admin",
    email: { $ne: DEMO_EMAILS.super_admin },
  });
  if (realAdmins > 0) {
    const d = await User.deleteOne({ email: DEMO_EMAILS.super_admin });
    if (d.deletedCount) console.log("Demo Super Admin removed.");
  } else {
    console.log(
      "NOTE: demo Super Admin kept (no real Super Admin exists yet). " +
        'Run: npm run create-admin -- "Name" email password — then run remove-demo again.'
    );
  }

  await mongoose.disconnect();
  process.exit(0);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
