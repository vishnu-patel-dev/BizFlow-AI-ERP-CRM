# Priority 4 – role-specific functionality

Covered by `payroll.db.test.js` (19 tests) and `roleScope.db.test.js` (4 tests) against a real MongoDB
(`MONGO_TEST_URI=mongodb://127.0.0.1:27017/bizflow_test npm test`; the database name must contain "test").

## Payroll (new) — Employee → Attendance → Leave → Payroll
| Role | What they can do |
|---|---|
| Business Owner | **Payroll** page: generate a month's payslips, adjust (bonus / overtime / tax / advance), recalculate from attendance, approve (one or all), pay (method + reference), cancel, download payslip PDFs |
| Manager / Sales Executive / Employee | **My Payslips**: their OWN approved/paid payslips + PDF. Never drafts, never anyone else's |
| Super Admin / Customer | no access |

Pay policy (per calendar day): unpaid days = **absent** days + ½ per **half-day** + days of approved **unpaid** leave; paid leave types
(casual/sick/earned/other) are never deducted; days without an attendance record are *not* treated as absent. Deduction = salary ÷ days in month × unpaid days;
mid-month joiners are paid from their joining date; net pay is never negative. Overlaps (absent *and* on unpaid leave) count once.

Safety: one payslip per employee per month (unique index, safe under simultaneous runs); every status change is an atomic claim, so a payslip can't be approved twice,
edited after approval, or **paid twice** — paying books exactly one "Salaries" expense in Finance (and is undone cleanly if that fails). Audit-logged.
Generating again replaces a *cancelled* payslip with a fresh draft.

Salary privacy: **managers can no longer see salaries** in the employee APIs and can't set them; only the Owner can. Creating/editing an employee can no longer re-point its login (`user`) or change its business.

## Sales Executive scope
A sales executive now sees only **their own** sales (list, detail, cancel, delivery, dashboard stats), **their own** quotations (list, view, status, convert, delete) and the
**leads assigned to them** (new leads are self-assigned; they can't reassign). Owners/managers see everything. Customers stay shared across the business so a rep can sell to anyone.

## Still not done
* **Expense approval** — expenses are recorded immediately by Owner/Manager.
* **Supplier payments / accounts payable** — a PO is booked as an expense when received.
* **Super Admin pages** — only partly reviewed (platform routes are blocked from tenant data; the screens themselves weren't audited).
* **AI assistant** — role-based intents exist; its answers weren't tested against a model.
* **Browser/UI testing** — frontend is built and linted only.
* Payroll has no tax/PF statutory rules (use "Other deductions"), no multi-month bulk edit, no bank-file export.
