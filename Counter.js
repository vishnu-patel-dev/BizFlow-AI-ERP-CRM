import mongoose from "mongoose";

// Atomic per-business sequences (receipt numbers, ...). One document per
// `${businessId}:${name}`; incremented with findOneAndUpdate({$inc}) so two
// simultaneous requests can never get the same number.
const counterSchema = new mongoose.Schema({
  _id: { type: String },
  seq: { type: Number, default: 0 },
});

const Counter = mongoose.model("Counter", counterSchema);

export const nextSequence = async (key) => {
  const doc = await Counter.findOneAndUpdate(
    { _id: key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return doc.seq;
};

export default Counter;
