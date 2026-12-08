/**
 * Seeds one fully-populated demo business so an evaluator can log in and
 * immediately see real data instead of empty dashboards.
 *
 * Usage:
 *   cd backend
 *   node seed.js            # adds demo data (safe to re-run — clears old demo data first)
 *
 * NOTE: this script has been syntax-checked (`node --check`) but not run
 * against a live MongoDB instance — there's no database available in the
 * sandbox this was built in. Review it before running against anything
 * other than a disposable local/dev database.
 *
 * NOTE ON INVENTORY CONSISTENCY: seeded Sales and Purchases are inserted
 * directly, not through the real /api/sales and /api/purchases controllers,
 * so they do NOT create matching StockMovement records or adjust
 * Product.stock. Each product's `stock` field is just a fixed, realistic
 * snapshot (some intentionally low/zero to demo low-stock alerts) — it
 * won't algebraically reconcile against the seeded sales/purchase
 * quantities the way stock created through the real app would. If you need
 * a fully self-consistent stock ledger for a demo, create sales/purchases
 * through the actual UI/API after seeding instead of relying on these.
 */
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

const DEMO_EMAIL_DOMAIN = "@demo.bizflow.local";
const DEFAULT_DEMO_EMAILS = {
  super_admin: `superadmin${DEMO_EMAIL_DOMAIN}`,
  business_owner: `owner${DEMO_EMAIL_DOMAIN}`,
  manager: `manager${DEMO_EMAIL_DOMAIN}`,
  employee: `employee${DEMO_EMAIL_DOMAIN}`,
  sales_executive: `sales_executive${DEMO_EMAIL_DOMAIN}`,
  customer: `customer${DEMO_EMAIL_DOMAIN}`,
};
const DEMO_EMAILS = {
  super_admin: (process.env.SEED_ADMIN_EMAIL || DEFAULT_DEMO_EMAILS.super_admin).trim().toLowerCase(),
  business_owner: (process.env.SEED_OWNER_EMAIL || DEFAULT_DEMO_EMAILS.business_owner).trim().toLowerCase(),
  manager: (process.env.SEED_MANAGER_EMAIL || DEFAULT_DEMO_EMAILS.manager).trim().toLowerCase(),
  employee: DEFAULT_DEMO_EMAILS.employee,
  sales_executive: (process.env.SEED_SALES_EXECUTIVE_EMAIL || DEFAULT_DEMO_EMAILS.sales_executive).trim().toLowerCase(),
  customer: DEFAULT_DEMO_EMAILS.customer,
};
const PASSWORD = process.env.SEED_DEFAULT_PASSWORD;
const DEMO_BUSINESS_NAME = "TechNova Solutions Pvt. Ltd.";

const rand = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;
const pick = (arr) => arr[rand(0, arr.length - 1)];
const daysAgo = (n) => new Date(Date.now() - n * 24 * 60 * 60 * 1000);

async function clearPreviousDemoData() {
  const ownerEmails = [...new Set([
    DEMO_EMAILS.business_owner,
    DEFAULT_DEMO_EMAILS.business_owner,
  ])];

  for (const email of ownerEmails) {
    const oldBusiness = await Business.findOne({ email });
    if (!oldBusiness) continue;
    if (email === DEMO_EMAILS.business_owner && oldBusiness.name !== DEMO_BUSINESS_NAME) {
      throw new Error("The configured seed owner email belongs to a different business; refusing to remove it.");
    }

    const bizId = oldBusiness._id;
    await Promise.all([
      Sale.deleteMany({ business: bizId }),
      Purchase.deleteMany({ business: bizId }),
      Transaction.deleteMany({ business: bizId }),
      Product.deleteMany({ business: bizId }),
      Category.deleteMany({ business: bizId }),
      Supplier.deleteMany({ business: bizId }),
      Customer.deleteMany({ business: bizId }),
      Employee.deleteMany({ business: bizId }),
      Lead.deleteMany({ business: bizId }),
      Quotation.deleteMany({ business: bizId }),
      Task.deleteMany({ business: bizId }),
      User.deleteMany({ business: bizId }),
    ]);
    await Business.deleteOne({ _id: bizId });
  }

  // The demo Customer portal login (role "customer") isn't tied to a
  // business (customers can, in principle, shop across businesses), so the
  // business-scoped cleanup above never catches it. Remove it explicitly by
  // email — otherwise re-running this script hits a duplicate-key error on
  // customer@demo.bizflow.local instead of cleanly reseeding.
  await User.deleteOne({ email: DEMO_EMAILS.customer });
  if (DEMO_EMAILS.super_admin !== DEFAULT_DEMO_EMAILS.super_admin) {
    await User.deleteOne({ email: DEFAULT_DEMO_EMAILS.super_admin, role: "super_admin" });
  }

  console.log("Cleared previous demo data.");
}

async function seed() {
  if (!PASSWORD || PASSWORD.length < 8) {
    throw new Error("Set a strong SEED_DEFAULT_PASSWORD (at least 8 characters) in backend/.env before seeding.");
  }
  for (const [role, email] of Object.entries(DEMO_EMAILS)) {
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      throw new Error(`The configured seed email for ${role} is invalid.`);
    }
  }

  await connectDB();
  await clearPreviousDemoData();

  // --- Business + owner --------------------------------------------------
  const owner = await User.create({
    name: "Rahul Sharma",
    email: DEMO_EMAILS.business_owner,
    password: PASSWORD,
    role: "business_owner",
    phone: "9876500001",
    status: "active",
  });

  const business = await Business.create({
    name: "TechNova Solutions Pvt. Ltd.",
    ownerName: owner.name,
    email: DEMO_EMAILS.business_owner,
    phone: "9876500001",
    businessType: "Electronics Retail & Services",
    plan: "professional",
    status: "active",
  });
  owner.business = business._id;
  await owner.save();

  // --- Super admin (platform-level, no business) --------------------------
  const existingSuperAdmin = await User.findOne({ email: DEMO_EMAILS.super_admin });
  if (existingSuperAdmin && existingSuperAdmin.role !== "super_admin") {
    throw new Error("The configured seed admin email already belongs to a non-admin account.");
  }
  if (existingSuperAdmin) {
    existingSuperAdmin.name = "Platform Admin";
    existingSuperAdmin.password = PASSWORD;
    existingSuperAdmin.status = "active";
    await existingSuperAdmin.save();
  } else {
    await User.create({
      name: "Platform Admin",
      email: DEMO_EMAILS.super_admin,
      password: PASSWORD,
      role: "super_admin",
      status: "active",
    });
  }

  // --- Staff: manager, employee, sales executive (each with a login) ------
  const staffDefs = [
    { name: "Priya Nair", role: "manager", designation: "Operations Manager", department: "Operations" },
    { name: "Arjun Mehta", role: "employee", designation: "Warehouse Associate", department: "Operations" },
    { name: "Sneha Kapoor", role: "sales_executive", designation: "Sales Executive", department: "Sales" },
  ];

  const staffUsers = {};
  for (const [i, def] of staffDefs.entries()) {
    const email = DEMO_EMAILS[def.role];
    const user = await User.create({
      name: def.name,
      email,
      password: PASSWORD,
      role: def.role,
      business: business._id,
      phone: `98765000${10 + i}`,
      status: "active",
    });
    const employee = await Employee.create({
      name: def.name,
      email,
      phone: `98765000${10 + i}`,
      designation: def.designation,
      department: def.department,
      joiningDate: daysAgo(rand(60, 500)),
      salary: rand(35000, 75000),
      status: "active",
      business: business._id,
      user: user._id,
    });
    staffUsers[def.role] = { user, employee };
  }

  // --- Demo customer login -------------------------------------------------
  const customerUser = await User.create({
    name: "Demo Customer",
    email: DEMO_EMAILS.customer,
    password: PASSWORD,
    role: "customer",
    status: "active",
  });

  // --- Categories & Suppliers ----------------------------------------------
  const categoryNames = ["Electronics", "Accessories", "Office Supplies"];
  await Category.insertMany(
    categoryNames.map((name) => ({ name, business: business._id, status: "active" }))
  );

  const supplierDefs = [
    { name: "Global Tech Distributors", email: "sales@globaltech-demo.local", phone: "9123456780" },
    { name: "Prime Office Supplies", email: "orders@primeoffice-demo.local", phone: "9123456781" },
  ];
  const suppliers = await Supplier.insertMany(
    supplierDefs.map((s) => ({ ...s, business: business._id, status: "active" }))
  );

  // --- Products --------------------------------------------------------------
  const productDefs = [
    { name: "Wireless Mouse", category: "Accessories", price: 799, costPrice: 450, stock: 5, reorderLevel: 10 },
    { name: "USB-C Keyboard", category: "Accessories", price: 1499, costPrice: 900, stock: 40, reorderLevel: 15 },
    { name: "27\" Monitor", category: "Electronics", price: 15999, costPrice: 11500, stock: 12, reorderLevel: 5 },
    { name: "Laptop Stand", category: "Accessories", price: 1299, costPrice: 700, stock: 30, reorderLevel: 10 },
    { name: "Bluetooth Speaker", category: "Electronics", price: 2499, costPrice: 1600, stock: 3, reorderLevel: 8 },
    { name: "HDMI Cable 2m", category: "Accessories", price: 399, costPrice: 180, stock: 60, reorderLevel: 20 },
    { name: "A4 Paper Ream", category: "Office Supplies", price: 349, costPrice: 220, stock: 100, reorderLevel: 25 },
    { name: "Whiteboard Markers (Set of 4)", category: "Office Supplies", price: 249, costPrice: 130, stock: 50, reorderLevel: 15 },
    { name: "Webcam 1080p", category: "Electronics", price: 3299, costPrice: 2200, stock: 0, reorderLevel: 6 },
    { name: "Desk Organizer", category: "Office Supplies", price: 599, costPrice: 320, stock: 22, reorderLevel: 10 },
  ];
  const products = [];
  for (const [i, p] of productDefs.entries()) {
    const product = await Product.create({
      name: p.name,
      sku: `SKU-${String(i + 1).padStart(4, "0")}`,
      category: p.category,
      price: p.price,
      costPrice: p.costPrice,
      stock: p.stock,
      reorderLevel: p.reorderLevel,
      unit: "pcs",
      status: "active",
      business: business._id,
    });
    products.push(product);
  }

  // --- Customers ---------------------------------------------------------
  const customerDefs = [
    { name: "Acme Corporation", company: "Acme Corp", email: "contact@acme-demo.local" },
    { name: "Beta Infotech", company: "Beta Infotech", email: "hello@beta-demo.local" },
    { name: "Gamma Solutions", company: "Gamma Solutions", email: "info@gamma-demo.local" },
    { name: "Delta Enterprises", company: "Delta Enterprises", email: "sales@delta-demo.local" },
    { name: "Epsilon Pvt. Ltd.", company: "Epsilon Pvt. Ltd.", email: "team@epsilon-demo.local" },
    // This one's email matches the demo customer login, so it auto-links
    { name: "Demo Customer", company: "Individual", email: `customer${DEMO_EMAIL_DOMAIN}` },
  ];
  const customers = [];
  for (const [i, c] of customerDefs.entries()) {
    const customer = await Customer.create({
      name: c.name,
      email: c.email,
      phone: `98765001${10 + i}`,
      company: c.company,
      status: "active",
      business: business._id,
      user: c.email === `customer${DEMO_EMAIL_DOMAIN}` ? customerUser._id : undefined,
    });
    customers.push(customer);
  }

  // --- Sales (with matching Finance income, mirroring what the real
  //     recordPayment flow would produce) ----------------------------------
  let saleCount = 0;
  for (let i = 0; i < 12; i++) {
    const customer = pick(customers);
    const lineItems = [];
    const itemCount = rand(1, 3);
    let subtotal = 0;
    for (let j = 0; j < itemCount; j++) {
      const product = pick(products);
      const quantity = rand(1, 4);
      const total = quantity * product.price;
      subtotal += total;
      lineItems.push({
        product: product._id,
        productName: product.name,
        quantity,
        unitPrice: product.price,
        total,
      });
    }
    const tax = Math.round(subtotal * 0.05);
    const totalAmount = subtotal + tax;
    const paymentStatus = pick(["paid", "paid", "partial", "unpaid"]);
    const amountPaid =
      paymentStatus === "paid" ? totalAmount : paymentStatus === "partial" ? Math.round(totalAmount * 0.5) : 0;

    saleCount += 1;
    const sale = await Sale.create({
      invoiceNumber: `INV-2026-${String(saleCount).padStart(4, "0")}`,
      customer: customer._id,
      items: lineItems,
      subtotal,
      tax,
      totalAmount,
      amountPaid,
      paymentStatus,
      status: i === 11 ? "cancelled" : "delivered",
      business: business._id,
      createdAt: daysAgo(rand(0, 45)),
    });

    if (amountPaid > 0 && sale.status !== "cancelled") {
      await Transaction.create({
        type: "income",
        category: "Sales",
        amount: amountPaid,
        date: sale.createdAt,
        description: `Payment for ${sale.invoiceNumber}`,
        referenceType: "sale",
        referenceId: sale._id,
        business: business._id,
      });
    }
  }

  // --- Purchases (received ones bump the matching Finance expense) --------
  let poCount = 0;
  for (let i = 0; i < 6; i++) {
    const supplier = pick(suppliers);
    const lineItems = [];
    const itemCount = rand(1, 3);
    let subtotal = 0;
    for (let j = 0; j < itemCount; j++) {
      const product = pick(products);
      const quantity = rand(10, 40);
      const total = quantity * product.costPrice;
      subtotal += total;
      lineItems.push({
        product: product._id,
        productName: product.name,
        quantity,
        unitCost: product.costPrice,
        total,
      });
    }
    const tax = Math.round(subtotal * 0.05);
    const totalAmount = subtotal + tax;
    const status = i < 4 ? "received" : pick(["pending", "ordered"]);

    poCount += 1;
    const purchase = await Purchase.create({
      purchaseNumber: `PO-2026-${String(poCount).padStart(4, "0")}`,
      supplier: supplier._id,
      items: lineItems,
      subtotal,
      tax,
      totalAmount,
      status,
      receivedDate: status === "received" ? daysAgo(rand(0, 30)) : undefined,
      business: business._id,
      createdAt: daysAgo(rand(10, 60)),
    });

    if (status === "received") {
      await Transaction.create({
        type: "expense",
        category: "Purchases",
        amount: totalAmount,
        date: purchase.createdAt,
        description: `Purchase order ${purchase.purchaseNumber}`,
        referenceType: "purchase",
        referenceId: purchase._id,
        business: business._id,
      });
    }
  }

  // --- A few manual finance entries (rent, salaries, misc.) ----------------
  const manualTransactions = [
    { type: "expense", category: "Rent", amount: 25000, description: "Office rent" },
    { type: "expense", category: "Salary", amount: 145000, description: "Monthly payroll" },
    { type: "expense", category: "Utilities", amount: 6200, description: "Electricity & internet" },
    { type: "income", category: "Services", amount: 18000, description: "Consulting engagement" },
  ];
  for (const t of manualTransactions) {
    await Transaction.create({ ...t, business: business._id, date: daysAgo(rand(1, 30)) });
  }

  // --- CRM: leads, quotations, tasks ---------------------------------------
  const leadDefs = [
    { name: "Kiran Rao", company: "NextGen Retail", status: "new" },
    { name: "Meera Iyer", company: "Bluewave Logistics", status: "contacted" },
    { name: "Vikram Shah", company: "Orbit Manufacturing", status: "qualified" },
  ];
  for (const l of leadDefs) {
    await Lead.create({
      ...l,
      email: `${l.name.split(" ")[0].toLowerCase()}@${l.company.split(" ")[0].toLowerCase()}-demo.local`,
      phone: `98765002${rand(10, 99)}`,
      assignedTo: staffUsers.sales_executive.user._id,
      estimatedValue: rand(20000, 200000),
      business: business._id,
    });
  }

  const quoteCustomer = pick(customers);
  const quoteProduct = pick(products);
  await Quotation.create({
    quotationNumber: "QT-2026-0001",
    customer: quoteCustomer._id,
    items: [
      {
        product: quoteProduct._id,
        productName: quoteProduct.name,
        quantity: 5,
        unitPrice: quoteProduct.price,
        total: 5 * quoteProduct.price,
      },
    ],
    subtotal: 5 * quoteProduct.price,
    tax: Math.round(5 * quoteProduct.price * 0.05),
    totalAmount: Math.round(5 * quoteProduct.price * 1.05),
    status: "sent",
    validUntil: daysAgo(-14), // 14 days in the future
    createdBy: staffUsers.sales_executive.user._id,
    business: business._id,
  });

  await Task.create({
    title: "Follow up with Beta Infotech",
    description: "Discuss renewal terms",
    assignedTo: staffUsers.sales_executive.user._id,
    assignedBy: staffUsers.manager.user._id,
    dueDate: daysAgo(-3),
    priority: "high",
    status: "pending",
    business: business._id,
  });
  await Task.create({
    title: "Restock low-inventory items",
    description: "Wireless Mouse and Bluetooth Speaker are below reorder level",
    assignedTo: staffUsers.employee.user._id,
    assignedBy: staffUsers.manager.user._id,
    dueDate: daysAgo(-1),
    priority: "medium",
    status: "in_progress",
    business: business._id,
  });

  console.log("\n✅ Demo data seeded successfully.\n");
  console.log("Login emails (all use the password stored locally as SEED_DEFAULT_PASSWORD):");
  console.log(`  Super Admin:      ${DEMO_EMAILS.super_admin}`);
  console.log(`  Business Owner:   ${DEMO_EMAILS.business_owner}`);
  console.log(`  Manager:          ${DEMO_EMAILS.manager}`);
  console.log(`  Employee:         ${DEMO_EMAILS.employee}`);
  console.log(`  Sales Executive:  ${DEMO_EMAILS.sales_executive}`);
  console.log(`  Customer:         ${DEMO_EMAILS.customer}`);
  console.log("\nBusiness: TechNova Solutions Pvt. Ltd.");
  console.log(`Products: ${products.length}, Customers: ${customers.length}, Sales: ${saleCount}, Purchases: ${poCount}\n`);

  await mongoose.connection.close();
  process.exit(0);
}

seed().catch((err) => {
  console.error("Seed failed:", err);
  process.exit(1);
});
