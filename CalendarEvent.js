import mongoose from "mongoose";

const calendarEventSchema = new mongoose.Schema(
  {
    business: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Business",
    },
    owner: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    title: {
      type: String,
      required: [true, "Event title is required"],
      trim: true,
    },
    type: {
      type: String,
      enum: ["call", "meeting", "demo", "follow_up", "other"],
      default: "other",
    },
    relatedTo: {
      // Free-text label, e.g. a lead or customer name — kept simple rather
      // than a polymorphic ref, since it's just a display hint on the card.
      type: String,
      trim: true,
      default: "",
    },
    startTime: {
      type: Date,
      required: true,
    },
    notes: {
      type: String,
      trim: true,
      default: "",
    },
  },
  { timestamps: true }
);

calendarEventSchema.index({ owner: 1, startTime: 1 });

const CalendarEvent = mongoose.model("CalendarEvent", calendarEventSchema);

export default CalendarEvent;
