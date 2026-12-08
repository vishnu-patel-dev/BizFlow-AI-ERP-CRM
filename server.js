import "dotenv/config";
import crypto from "crypto";

import connectDB from "./config/db.js";
import app from "./app.js";
import { checkExpiringPlans } from "./utils/planExpiry.js";
import { ensureIndexes } from "./config/ensureIndexes.js";

// JWT_SECRET signs every login token.
//  - production: refuse to start without it.
//  - anywhere else: generate a RANDOM per-process secret (tokens stop working on
//    restart). We deliberately no longer fall back to a fixed, publicly known
//    string: if NODE_ENV was simply left unset on a deployed server, that would
//    let anyone forge a token for any user.
if (!process.env.JWT_SECRET) {
  if (process.env.NODE_ENV === "production") {
    console.error("FATAL: JWT_SECRET is not set. Add JWT_SECRET=<long random text> to backend/.env");
    process.exit(1);
  }
  process.env.JWT_SECRET = crypto.randomBytes(48).toString("hex");
  console.warn(
    "\n[WARNING] JWT_SECRET is missing in backend/.env — using a RANDOM temporary key.\n" +
      "          Logins will be invalidated every time the server restarts.\n" +
      "          Add  JWT_SECRET=some_long_random_text  to backend/.env.\n"
  );
}

connectDB().then(() => ensureIndexes().catch((e) => console.error("[indexes]", e.message)));

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`BizFlow API running on port ${PORT}`);

  // Plan-expiry notifications: check once at startup, then every 6 hours.
  checkExpiringPlans();
  setInterval(checkExpiringPlans, 6 * 60 * 60 * 1000);
});
