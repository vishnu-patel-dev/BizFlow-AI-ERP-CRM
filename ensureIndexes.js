import Sale from "../models/Sale.js";
import Quotation from "../models/Quotation.js";
import Purchase from "../models/Purchase.js";
import Payment from "../models/Payment.js";
import SaleReturn from "../models/SaleReturn.js";

// Invoice / quotation / PO numbers used to be unique across the WHOLE database.
// They are now unique per business, so the old single-field unique indexes must
// go (Mongoose never drops indexes by itself) before the new compound ones are built.
const LEGACY = [
  [Sale, "invoiceNumber_1"],
  [Quotation, "quotationNumber_1"],
  [Purchase, "purchaseNumber_1"],
];

export const ensureIndexes = async (log = console) => {
  for (const [Model, name] of LEGACY) {
    try {
      const idx = await Model.collection.indexes();
      if (idx.some((i) => i.name === name)) {
        await Model.collection.dropIndex(name);
        log.log(`[indexes] dropped legacy index ${Model.collection.collectionName}.${name}`);
      }
    } catch (e) {
      if (e?.codeName !== "NamespaceNotFound") log.error(`[indexes] ${name}: ${e.message}`);
    }
  }
  await Promise.all([Sale, Quotation, Purchase, Payment, SaleReturn].map((M) => M.init()));
};
