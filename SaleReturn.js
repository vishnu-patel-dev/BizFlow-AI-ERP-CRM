import mongoose from "mongoose";

// A customer returns goods from an invoice. It reduces the invoice (credit note),
// optionally puts the goods back in stock, and leaves a "refund due" if the
// customer had already paid more than the reduced invoice total.
const returnItemSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId, ref: "Product", required: true },
    productName: { type: String, required: true },
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 }, // quantity × unitPrice (before proportional tax/discount)
  },
  { _id: false }
);

const saleReturnSchema = new mongoose.Schema(
  {
    business: { type: mongoose.Schema.Types.ObjectId, ref: "Business", required: true, index: true },
    sale: { type: mongoose.Schema.Types.ObjectId, ref: "Sale", required: true, index: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer" },
    invoiceNumber: { type: String },
    returnNumber: { type: String, required: true },
    creditNoteNumber: { type: String, required: true },
    items: { type: [returnItemSchema], validate: [(a) => a.length > 0, "A return needs at least one item"] },
    reason: { type: String, trim: true, required: true, maxlength: 300 },
    restock: { type: Boolean, default: true }, // false for damaged / unsellable goods
    // value credited to the invoice (includes the proportional share of tax and discount)
    creditAmount: { type: Number, required: true, min: 0 },
    // money the customer has paid beyond the reduced invoice total — to be refunded via Payments → Refund
    refundDue: { type: Number, default: 0 },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true }
);

saleReturnSchema.index({ business: 1, returnNumber: 1 }, { unique: true });
saleReturnSchema.index({ business: 1, creditNoteNumber: 1 }, { unique: true });

const SaleReturn = mongoose.model("SaleReturn", saleReturnSchema);
export default SaleReturn;
