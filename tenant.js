import Business from "../models/Business.js";
import asyncHandler from "./asyncHandler.js";

// Rule 5 / Rule 10 of the project spec: Super Admin is a platform-level
// administrator who must ONLY see Business Owner-level information
// (name, business, contact, status — via /api/business) and must NEVER
// read or write a specific business's internal operational data:
// customers, leads, products, inventory, sales, purchases, finance,
// employees, tasks, attendance, leave, reports, support tickets, etc.
//
// Super Admin has no `business` field on their account, which previously
// made every `if (req.user?.business) query.business = ...` filter in the
// controllers silently no-op for them — returning EVERY business's records
// combined. This middleware closes that hole at the route level: it is
// mounted on every business-scoped route group so a Super Admin token can
// never reach those controllers at all, regardless of what any individual
// controller does or doesn't filter.
export const blockSuperAdmin = (req, res, next) => {
  if (req.user?.role === "super_admin") {
    res.status(403);
    return next(
      new Error(
        "Super Admin does not have access to a business's internal data. Only Business Owner-level information is available via /api/business."
      )
    );
  }
  next();
};

// ---------------------------------------------------------------------------
// requireTenant — FAIL-CLOSED tenant guard.
//
// Every controller scopes with `if (req.user?.business) query.business = …`.
// That is fail-OPEN: a logged-in user with NO business (e.g. a customer
// self-signup, or any future account type) skips the filter and sees every
// tenant's data. This middleware makes the business mandatory at the route
// level so those filters can never silently no-op:
//   • the user must belong to a business that still exists and isn't suspended
//   • `business` is stripped from the request body so a client can never move
//     a record into another tenant through `findByIdAndUpdate(id, req.body)`
// ---------------------------------------------------------------------------
export const requireTenant = asyncHandler(async (req, res, next) => {
  if (!req.user?.business) {
    res.status(403);
    throw new Error("Your account is not linked to a business, so it cannot access this resource.");
  }

  const business = await Business.findById(req.user.business).select("status");
  if (!business) {
    res.status(403);
    throw new Error("The business for this account no longer exists.");
  }
  if (business.status === "suspended") {
    res.status(403);
    throw new Error("This business account has been suspended. Contact support.");
  }

  if (req.body && typeof req.body === "object" && !Array.isArray(req.body)) {
    delete req.body.business;
  }
  next();
});

/** Runs `middleware` for every role EXCEPT the listed ones (which pass straight through). */
export const skipFor = (roles, middleware) => (req, res, next) =>
  roles.includes(req.user?.role) ? next() : middleware(req, res, next);
