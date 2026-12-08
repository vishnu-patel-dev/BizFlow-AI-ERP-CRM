import mongoose from "mongoose";

const saleItemSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    productName: { type: String, required: true }, // snapshot at time of sale
    quantity: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    total: { type: Number, required: true, min: 0 },
    returnedQty: { type: Number, default: 0, min: 0 }, // units already returned by the customer
  },
  { _id: false }
);

const saleSchema = new mongoose.Schema(
  {
    invoiceNumber: {
      type: String,
      required: true,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Customer",
      required: true,
    },
    items: {
      type: [saleItemSchema],
      validate: {
        validator: (arr) => arr.length > 0,
        message: "A sale needs at least one item",
      },
    },
    subtotal: { type: Number, required: true, default: 0 },
    tax: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    totalAmount: { type: Number, required: true, default: 0 },
    paymentStatus: {
      type: String,
      enum: ["unpaid", "partial", "paid"],
      default: "unpaid",
    },
    // NET money received = successful payments − successful refunds. It is a
    // cache of the Payment ledger and is only ever changed by the atomic
    // updates in services/paymentService.js, so
    //   balance due = totalAmount − amountPaid
    // equals  Invoice Total − Successful Payments + Refunds.
    amountPaid: { type: Number, default: 0 },
    refundedAmount: { type: Number, default: 0 }, // total refunded so far (informational)
    // Sales returns: bumped on every return so two simultaneous returns can't both
    // consume the same returnable quantity (optimistic concurrency).
    returnsVersion: { type: Number, default: 0 },
    returnedAmount: { type: Number, default: 0 }, // value credited back by returns (totalAmount is reduced by this)
    // When payment is due (overdue = past this date and not fully paid).
    dueDate: { type: Date },
    // Legacy: orders cancelled BEFORE the payment ledger existed had their
    // income Finance entries deleted at cancel time. A later refund on those
    // must not post an expense (it would deduct twice).
    incomeReversedAtCancel: { type: Boolean, default: false },
    // How the customer chose to pay: "online" (Razorpay), "cod" (cash on
    // delivery / pay at store) or "later". Only a preference — an order is
    // marked paid by a verified online payment or by the business.
    // Where an online order is delivered to (required for customer orders).
    deliveryAddress: {
      fullName: { type: String, trim: true },
      phone: { type: String, trim: true },
      line1: { type: String, trim: true },
      city: { type: String, trim: true },
      state: { type: String, trim: true },
      pincode: { type: String, trim: true },
    },
    deliveredAt: { type: Date },
    cancelledAt: { type: Date },
    cancelledBy: { type: String }, // role that cancelled: customer / sales_executive / ...
    cancelReason: { type: String, trim: true },
    // Set when an already-paid order is cancelled — business must refund.
    refundStatus: { type: String, enum: ["pending", "partial", "done"] },
    paymentMethod: {
      type: String,
      enum: ["online", "cod", "later"],
      default: "later",
    },
    status: {
      type: String,
      enum: ["draft", "confirmed", "shipped", "delivered", "cancelled"],
      default: "confirmed",
    },
    notes: { type: String, trim: true, default: "" },
    // Online payments (Razorpay). `gatewayOrder` is the currently open
    // payment attempt (created server-side with the amount we expect);
    // `onlinePayments` is the permanent record of verified payments and also
    // guards against the same payment being applied twice.
    gatewayOrder: {
      orderId: { type: String },
      amount: { type: Number },
    },
    onlinePayments: [
      {
        paymentId: { type: String },
        orderId: { type: String },
        amount: { type: Number },
        paidAt: { type: Date, default: Date.now },
      },
    ],
    business: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
    },
    // Who recorded this sale (staff member) — lets Reports/AI Assistant
    // answer "which salesperson generated the most sales" style queries.
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  { timestamps: true }
);

// Numbers are unique PER BUSINESS (each business has its own INV-/QT-/PO- sequence).
saleSchema.index({ business: 1, invoiceNumber: 1 }, { unique: true });

const Sale = mongoose.model("Sale", saleSchema);

export default Sale;
