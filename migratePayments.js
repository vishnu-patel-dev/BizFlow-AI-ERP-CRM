/**
 * Builds the payment ledger from existing sales (run ONCE after upgrading).
 *
 *   cd backend
 *   node migratePayments.js --dry-run   # shows what would be created, changes nothing
 *   node migratePayments.js             # creates the Payment records
 *
 * Safe to run again: sales that already have payment records are skipped.
 * Take a database backup first (mongodump) if this is real data.
 */
import dotenv from "dotenv";
dotenv.config();
import mongoose from "mongoose";
import { migratePayments } from "./services/paymentMigration.js";

const dryRun = process.argv.includes("--dry-run");
const uri = process.env.MONGO_URI || "mongodb://127.0.0.1:27017/bizzflow";

try {
  await mongoose.connect(uri);
  console.log(`Connected to ${mongoose.connection.host}/${mongoose.connection.name}${dryRun ? "  (DRY RUN — nothing will be written)" : ""}`);
  const stats = await migratePayments({ dryRun, log: console.log });
  console.log("\nDone:", stats);
} catch (err) {
  console.error("Migration failed:", err.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
