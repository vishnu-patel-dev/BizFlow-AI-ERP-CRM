# Priority 1 – security, authorization, tenant isolation, email verification

## Fixed
| Issue | Fix | File(s) |
|---|---|---|
| Business-less users (every customer login) bypassed all `if (req.user?.business)` filters and read/wrote ALL tenants' data | Fail-closed `requireTenant` + explicit role allow-list on every tenant route; `business` stripped from request bodies | `middleware/tenant.js`, `app.js` |
| Customer could record payments on any invoice | Payment route restricted to owner/manager/sales_executive (interim, full permission model in Priority 2); employees/customers refused | `routes/saleRoutes.js` |
| Analytics endpoints unscoped | Owner/manager only (+ tenant required) | `routes/analyticsRoutes.js` |
| Demo gateway marked orders paid for free when `NODE_ENV` unset | Explicit opt-in `ALLOW_DEMO_PAYMENTS=true`, never in production | `controllers/customerPortalController.js`, `.env.example` |
| Cross-tenant product/customer/supplier IDs accepted in sales, quotations, POs | Lookups scoped to the business | sale/quotation/purchase controllers |
| Signup logged in instantly; any email could be claimed; customer linking by bare email | Signup sends verification email, issues no token; login refused until verified; linking to Customer records only after verification | `controllers/authController.js`, `models/User.js` |
| Reset link/token returned in API response whenever `NODE_ENV !== production` | Only when `NODE_ENV=development` and no email was actually sent | `utils/authEmails.js` |
| Forgot/reset password weaknesses | Hashed tokens, 30 min expiry, 1/min throttle, same password rules as signup, old login tokens invalidated after reset | `authController.js`, `middleware/auth.js` |
| Known fallback JWT secret when `NODE_ENV` unset | Random per-process secret instead | `server.js` |

## New endpoints
`POST /api/auth/verify-email/:token`, `POST /api/auth/resend-verification`
New page `/verify-email/:token`.

## Behaviour notes
* Existing accounts already in your database keep working: `emailVerified` defaults to `true` for them.
* NEW logins are unverified until the emailed link is clicked: self-service signups (business owner, customer) AND staff logins created from Employees → Create Login (manager, sales executive, employee). Staff can use "Resend" on the login screen if the email was missed.
* Owners created by the Super Admin (Add Business) are still pre-verified: the Super Admin hands them a temporary password and they must change it on first login.
* `server.js` is now a thin launcher; the Express app lives in `app.js` so tests can exercise the real route wiring.
* Not changed yet (Priority 2/3): Payment model, refunds, webhook, receipts, invoice numbering, atomic stock/payment updates, mass-assignment of non-`business` fields on update endpoints.
