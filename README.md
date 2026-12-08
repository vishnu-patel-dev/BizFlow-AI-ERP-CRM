# BizFlow — AI-Powered ERP + CRM

A multi-tenant ERP/CRM platform built with React (Vite) on the frontend and
Node.js/Express/MongoDB on the backend. Supports six roles — Super Admin,
Business Owner, Manager, Employee, Sales Executive, and Customer — each with
their own portal and permissions, and each business's data is isolated from
every other business's.

## Tech Stack

- **Frontend:** React 19, Vite, React Router, Axios, Recharts
- **Backend:** Node.js, Express, MongoDB (Mongoose), JWT authentication
- **File uploads:** Multer (employee documents — payslips, ID proofs, etc.),
  downloaded through an authenticated endpoint rather than served as public
  static files
- **Exports:** ExcelJS, PDFKit, and a hand-rolled CSV writer

## Features

- **Auth & RBAC** — JWT-based login, role-gated routes on both frontend
  (`ProtectedRoute`) and backend (`authorize` middleware + per-record
  business-ownership checks), business-scoped multi-tenancy
- **Sales & CRM** — Leads, Quotations (accept/reject, convert to a Sale),
  Sales/Orders with stock deduction and payment tracking, a sales Calendar
- **Catalog & Inventory** — Products, Categories, Suppliers, Purchases,
  stock adjustments with movement history, automatic low-stock notifications
- **People** — Employees, Managers, Sales Executives, Attendance
  (check-in/out), Leave requests (with approval workflow), Documents
- **Customer Portal** — self-service Orders, Quotations, Invoices, Payments,
  Support Tickets (threaded replies)
- **Finance & Reports** — Sales and Purchases automatically post income/
  expense entries to Finance (a payment or a received PO shows up in
  Reports and AI Analytics without any manual re-entry); Sales/Purchase/
  Inventory/Finance/Customer reports export to **CSV, Excel, and PDF**
- **AI Analytics** — a sales forecast (linear regression over the last 30
  days), inventory stockout predictions (from real sales velocity), and
  rule-based business insights — all computed directly from your data, not
  an LLM
- **AI Business Assistant** — ask plain-language questions ("what were my
  sales this month?", "who are my top 5 customers?") and get answers backed
  by a real, deterministic query against your data — not a hallucination.
  Conversation history is saved per user. Optionally polishes phrasing with
  Gemini/OpenAI if a key is configured, but never invents the numbers
- **Business Decision Simulator** — business owners can estimate the effect
  of price changes, discounts, lower sales, and additional stock using their
  tenant's last 90 days of sales and current product costs. Outputs are
  scenario estimates, not guaranteed forecasts; assumptions are shown.
- **Voice Business Assistant** — ask supported sales, low-stock, and pending
  payment questions in English, Hindi, or Gujarati using browser speech
  recognition. The assistant continues to use the existing role-scoped,
  database-backed queries; voice support requires a browser with Web Speech
  APIs and microphone permission.
- **AI Email Generator** — generates follow-up, payment reminder, invoice,
  welcome, and quotation emails from real customer/invoice details, editable
  before copying or opening in your mail client
- **Authentication verification** — registration and every login require a hashed,
  single-use six-digit email OTP (5-minute expiry,
  five-attempt limit, resend cooldown); unverified users cannot log in or
  access protected APIs
- **Forgot / Reset Password** — token-based reset flow, emailed via Nodemailer;
  resetting a password does not activate an unverified account
- **Forced first-login password change** — logins created by an Owner/
  Manager for an employee must set their own password before doing anything
  else
- **Audit log** — login, failed login, password change/reset, and
  employee-login-creation events are recorded to an `AuditLogs` collection
- **Security hardening** — Helmet, and rate limiting (general API + a
  stricter limit on `/api/auth`)
- **Notifications** — event-driven: low stock, leave approved/rejected,
  task assigned, support ticket activity — not just a static inbox
- **Toasts, not alerts** — in-app toast notifications for success/error
  feedback throughout, instead of browser `alert()` dialogs

## Project Structure

```
Bizz-Flow/
├── frontend/          # React + Vite app
│   └── src/
│       ├── pages/     # Admin, Manager, Employee, SalesExecutive, Customer, Auth
│       ├── components/
│       ├── services/  # one file per API resource
│       ├── routes/     # AppRoutes.jsx + ProtectedRoute.jsx
│       └── context/    # AuthContext, ToastContext
└── backend/
    ├── models/        # Mongoose schemas
    ├── controllers/    # business logic
    ├── routes/         # Express routers
    ├── middleware/      # auth (JWT + RBAC), error handling, upload
    ├── utils/           # notify.js, exportUtils.js
    └── server.js
```

## Getting Started

### Backend

```bash
cd backend
npm install
# Windows PowerShell:
Copy-Item .env.example .env
# Fill in MONGO_URI, JWT_SECRET and SMTP settings in .env
npm run dev             # http://localhost:5000
```

### Frontend

```bash
npm install              # from the repo root
npm run dev               # http://localhost:5173
```

### Environment Variables (`backend/.env`)

For source distribution, include `backend/.env.example` only. Exclude every
real `.env`, `node_modules`, generated `dist`/`build` output, and duplicate
project copies from archives; `.gitignore` does not filter files from a
manually created ZIP. Rotate any credentials that were included in a shared
archive.

| Variable      | Description                                  |
|---------------|-----------------------------------------------|
| `PORT`        | API port (default 5000)                       |
| `MONGO_URI`   | MongoDB connection string                      |
| `JWT_SECRET`  | Secret used to sign auth tokens — set a long, random value in production |
| `CLIENT_URL`  | Frontend origin, used for CORS                 |
| `NODE_ENV`    | `development` or `production`                  |
| `SMTP_HOST`, `SMTP_PORT` | SMTP server and port (587 for STARTTLS, 465 for implicit TLS) |
| `SMTP_USER`, `SMTP_PASS` | SMTP account credentials; use an app password where supported |
| `SMTP_FROM` | Verified sender, e.g. `BizFlow <no-reply@example.com>` |
| `OTP_HASH_SECRET` | Optional distinct random secret for HMAC-hashing OTPs; falls back to `JWT_SECRET` |
| `SMS_PROVIDER` | Optional SMS provider; set to `twilio` to enable SMS verification |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | Twilio credentials and sender number (E.164) |

### Configure email OTP

Set SMTP credentials in `backend/.env`; for Gmail, use an app password, and
ensure `SMTP_FROM` is authorized by the SMTP provider. For local development
only, if SMTP is blank the generated OTP is printed to the backend console.
A configured SMTP delivery error does not verify the account. Production
never uses the console fallback.

Every successful password check sends a fresh login OTP to the account email;
the login code must be verified before BizFlow issues a JWT. Twilio SMS remains an optional registration-verification channel when
configured, but the login OTP is email-only. Never commit `.env` or provider
credentials.

### Database Setup

Run `npm run seed` (see Demo Data below) for an instant fully-populated
business, or start from scratch: business-owner registration creates a
`Business` and pending owner `User`, then sends a verification code. The
owner must verify before logging in.
From there, use the Admin panel to add Employees (promote to Manager/Sales
Executive by creating a login with that role), Categories, Customers, etc.
Managers can manage the product catalog, and Sales Executives can add products.
Customers can also self-register via `/register/customer`; if a business
already added them by the same email, their portal links to that business's
records only after OTP verification.
Super Admin-provisioned Business Owner accounts also receive an email OTP and
cannot log in until the owner verifies the account.

## User Roles & Where They Land

| Role | Route prefix | Can do |
|------|---------------|--------|
| Super Admin | `/super-admin/*` | Platform-wide: view businesses, suspend/reactivate businesses, manage Business Owner accounts |
| Business Owner | `/admin/*` | Manage categories; view products; sales, purchases, finance, HR, settings |
| Manager | `/manager/*` | Manage products, customers, inventory, employees, team tasks and reports |
| Employee | `/employee/*` | Own dashboard, attendance, leave requests, assigned tasks, documents |
| Sales Executive | `/sales/*` | Leads, Quotations, Orders, Calendar; add products and images to products they created |
| Customer | `/customer/*` | Self-service: their own orders, invoices, payments, quotations, support tickets |

Catalog write access is enforced by backend role checks: only Business Owners
can create, edit, or delete categories; Managers can create, edit, delete, and
upload images for products; Sales Executives can add products and upload images
only for products they created. Business Owners can view products but cannot
add, edit, or delete them. Customers see active, in-stock products from their
linked business, including uploaded product images.

Other write access is enforced on the backend (not just hidden in the UI):
creating/editing Purchases, cancelling a Sale, and manually adjusting stock
are restricted to Manager/Business Owner/Super Admin.
Recording a sale or taking a payment is open to any authenticated staff
member, since that's normal day-to-day work.

## API Overview

All routes are mounted under `/api` and require a `Bearer` JWT except
`/api/auth/*`. Key resource groups: `auth`, `users`, `business`,
`customers`, `products`, `categories`, `suppliers`, `sales`, `purchases`,
`inventory`, `quotations`, `leads`, `tasks`, `employees`, `attendance`,
`leaves`, `documents`, `notifications`, `calendar`, `customer-portal`,
`support-tickets`, `reports` (including `/export?format=csv|excel|pdf`),
`analytics`.

## Demo Data

```bash
cd backend
npm run seed
```

Seeds one fully-populated demo business plus a platform Super Admin login — 6 portal logins (one per role), 10
products, 6 customers, 12 sales, 6 purchases, matching Finance transactions,
a few leads/quotations/tasks. Safe to re-run — it clears its own previous
demo data first by looking up the configured seed owner email. Set
`SEED_DEFAULT_PASSWORD` in the ignored `backend/.env` before running it; the
seed script never prints the password. Optional `SEED_ADMIN_EMAIL`,
`SEED_OWNER_EMAIL`, `SEED_MANAGER_EMAIL`, and `SEED_SALES_EXECUTIVE_EMAIL`
variables override those demo login emails. Seed accounts require email OTP
on every login, so use inboxes you can access.

**Caveat:** demo Sales/Purchases are inserted directly rather than through
the real API, so they don't produce matching `StockMovement` records or
adjust `Product.stock` — each product's stock is just a realistic fixed
snapshot (some intentionally low to demo low-stock alerts), not something
that algebraically reconciles against the seeded sales/purchase
quantities. Create sales/purchases through the actual UI after seeding if
you need a fully self-consistent stock ledger. This script has been
syntax-checked but not run against a live database — there's no MongoDB
available in the sandbox it was built in.

## Testing

```bash
cd backend
npm test
```

The built-in Node test runner (`node:test`) requires no extra test framework.
Since this environment can't run a live MongoDB
instance, these are unit tests against real controller/middleware logic
with the Mongoose model calls mocked (`node:test`'s `mock.method`), plus
fully real (unmocked) tests for pure logic — JWT sign/verify, bcrypt
hashing, CSV/Excel/PDF export generation, email/phone validation, and the
sales-forecast linear regression math. Covers: JWT auth (valid/invalid/
expired/deactivated-user tokens), RBAC (`authorize()` role gating),
business isolation (a record from another business returns 404, `super_admin`
is exempt), document access control (an employee cannot open another
employee's document by changing the ID; a manager can, within their own
business only), payment logic, and OTP auth (hashed registration/login codes,
expiry, attempt limits, single-use verification, resend cooldown, SMTP
failures, unverified login/protected-route rejection, and all six roles).

Run this locally against a real browser + database to complete the loop:
`npm install && npm run dev` in both `backend/` and the repo root, then
walk through the workflows in each role's portal.

## Known Limitations

- Tests are unit-level (mocked models), not integration tests against a
  real database — see Testing above
- Product/Category/Customer/Employee/Supplier uniqueness (email, SKU,
  name) is scoped per-business, but the auto-generated invoice/quotation/
  PO number sequences are still global across all businesses (cosmetic
  numbering gap — not a data-isolation issue)
- Cancelling a sale removes its linked income transaction rather than
  recording a formal refund entry
- The AI Business Assistant and AI Email Generator retrieve real data via
  deterministic MongoDB queries / templates by default (no LLM required to
  work). If `GEMINI_API_KEY` or `OPENAI_API_KEY` is set in `backend/.env`,
  responses are additionally polished for phrasing by that model — but the
  underlying numbers always come from the database, never the LLM
- Registration/login OTP and password-reset emails are delivered via Nodemailer if
  `SMTP_*` is configured in `backend/.env`. Without SMTP, only development/test
  can preview OTP mail in the backend console; production fails closed. Optional
  SMS OTP uses the configured Twilio credentials.
- Product image uploads go to Cloudinary if `CLOUDINARY_*` is configured;
  otherwise they're stored inline as a base64 data URL on the product
  document (fine for a demo, not recommended at scale)


### Demo Super Admin

After `npm run seed`, use the `SEED_ADMIN_EMAIL` and `SEED_DEFAULT_PASSWORD`
values from your local `backend/.env` for the Super Admin. The owner uses
`SEED_OWNER_EMAIL` and the same locally configured seed password. Each login
also requires the email OTP sent to that account.

## Platform & AI Business Intelligence (added)

**Controlled onboarding** — Super Admin → *Business Management → Add Business* creates the business and its owner login in one step (`POST /api/business`). A temporary password is shown once; the owner must change it on first login. Set `ALLOW_PUBLIC_OWNER_REGISTRATION=false` in `backend/.env` to make onboarding invite-only (default: public signup still works).

**Subscription management** — Super Admin → *Subscriptions* (`GET /api/business/subscriptions`): plan, amount, payment status, start/expiry, days remaining, state. Owners and Super Admins get automatic reminders at 30, 15, 7 and 1 day before expiry, and when the plan expires (job runs at startup and every 6 hours).

**AI Business Intelligence** — Owner → *AI Business Health* (`/api/intelligence/*`, Owner/Manager only, tenant-scoped): daily AI brief, 0–100 health score (5 explainable components), early-warning alerts, 30-day cash-flow risk, and customer churn risk. All rule-based/statistical on the business's own MongoDB data; every result includes its reasons.

### AI Copilot & more intelligence (added)
- **Lead Conversion Prediction** — transparent score per open lead with ✓/✗ reasons and a recommended action. Owner: *AI Business Health*; Sales Executive: *AI Lead Insights* (own assigned leads only). `GET /api/intelligence/lead-scores`
- **Expense Anomaly Detection** — unusually large expenses and category spending spikes vs the business's own history. `GET /api/intelligence/expense-anomalies`
- **AI Management Report** — Owner → *AI Report*: plain-English monthly summary + recommended actions, month picker, Print / Save as PDF. `GET /api/intelligence/report?month=YYYY-MM`
- **Restock suggestions** — *AI Analytics* inventory table now shows a suggested reorder quantity (30-day cover, at least 2× reorder level).
- **AI Copilot** — the existing AI Assistant now also answers: today's priorities, at-risk customers, overdue invoices, why profit decreased, cash-flow risk, health score, warnings, expense anomalies, monthly summary and lead conversion. A "Today's AI Business Brief" card also appears on the Owner dashboard. All answers use only the signed-in user's own business data.
- **Decision Simulator** — Owner → *Decision Simulator* (`GET/POST /api/ai/decision-simulator`). Revenue and gross-profit results are estimates based on the last 90 days; the interface states assumptions about demand, historical costs, taxes, discounts, and cash collection.
- **Multilingual voice questions** — Owner/Manager AI Assistant supports English, Hindi, and Gujarati voice input for monthly sales, low-stock products, and pending payments. Recognition is handled by the browser; language selection is sent to the backend for deterministic intent matching and localized factual responses.

## Customer Shop & Online Payment (added)
Customers (linked to a business) can open **Shop** in the Customer Portal, add products to a cart and place an order. The server takes prices from the database, reserves stock atomically (no overselling), creates the invoice, logs the stock movement and notifies the business. When Razorpay is configured, the customer can pay the balance online (UPI / cards / netbanking) — immediately after ordering or later via **Pay Now** in *My Orders* / *Payments*.

Security: the browser never decides the amount or marks anything paid. The server creates the Razorpay order for the exact balance, and only after verifying Razorpay's HMAC signature does it record the payment (once, even if verify is called twice), add the income to Finance and notify the business.

Setup: create free test keys at https://dashboard.razorpay.com → Settings → API Keys, then in `backend/.env` set `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` and restart the backend. Use test keys and Razorpay test cards to verify the integration; only switch to live keys after the Razorpay account is activated for live payments. Never put keys in frontend code or share them in chat. Without keys, ordering still works and online payment is unavailable.

## Order flow (customer ↔ sales executive)
1. **Shop** – customer browses products (with images) and adds to cart.
2. **Cart** (separate page) – review items, enter delivery address, choose **Cash on Delivery** or **Online Payment**, place order.
3. Placing an order **confirms it automatically** → *Order confirmed* page. Stock is reserved atomically and the invoice is created.
4. **Online payment** uses Razorpay when `RAZORPAY_KEY_ID/SECRET` are set. The no-money-moving demo gateway is available only when `ALLOW_DEMO_PAYMENTS=true` (never in production); otherwise online payment stays unavailable until Razorpay keys are configured. COD orders are marked paid when the order is delivered.
5. **My Orders** – customer sees status (Confirmed → On the way → Delivered), can **Pay now** (online, unpaid) or **Cancel** before it ships (stock is restored; paid orders are flagged for refund).
6. **Sales Executive → Orders** – live counts (pending, arriving, completed, cancelled, payment pending/completed) and actions: Ship, Delivered, Cancel. **Sales Executive → Products** – add products with an optional image; only Managers can edit/delete products.


## GitHub upload and security notes

- Keep `backend/.env` private. Commit only `backend/.env.example`.
- Do not upload `node_modules`, `dist`, build output, generated files, or local credentials.
- Configure your own MongoDB, SMTP, AI-provider, Cloudinary, and payment credentials locally.
- Never publish API keys, passwords, tokens, or database connection strings.
