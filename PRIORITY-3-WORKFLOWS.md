# Priority 3 – ERP / CRM workflows

All of this is covered by `backend/tests/workflow.db.test.js` (48 tests against a real MongoDB).
Run with `MONGO_TEST_URI=mongodb://127.0.0.1:27017/bizflow_test npm test` (database name must contain "test").

## What changed
| Area | Before | Now |
|---|---|---|
| Invoice / quotation / PO numbers | `count of ALL documents + 1`, global unique: collided under load, repeated after deletes, leaked platform totals | Atomic per-business, per-year sequence (`INV-2026-0001` in every business). Seeded from your highest existing number, so old numbers are never reused. Unique **per business**. |
| Old unique indexes | – | `config/ensureIndexes.js` drops the legacy database-wide indexes automatically at server start. |
| Selling stock | check, then `save()` → two buyers could take the last unit | One atomic conditional decrement per product; all-or-nothing across lines; undone if the invoice can't be created |
| Sale input | client totals/prices trusted, negative/decimal/NaN accepted | Validated on the server: whole-number quantities, no negative price/tax/discount, discount ≤ invoice, total > 0, products/customers must belong to your business |
| Cancel order | two cancels both restocked | Cancel is claimed atomically (restocks once); returned units are not restocked twice |
| Quotation → sale | double click = two sales + stock taken twice; any status could convert | Only **accepted** quotations convert; atomic claim; stock reserved atomically; converting user recorded; status locked afterwards |
| Purchase order | double "received" = stock and expense doubled; cancelled PO could be received | Receive is an atomic one-time claim; strict transitions (pending→ordered→received, →cancelled; both final) |
| Inventory adjust | read-modify-write could lose sales; "set to 0" impossible | Atomic `$inc`/`$set`; stock-take to exactly 0 allowed |
| Product edit form | re-saving a product reset stock to the stale value shown in the form | Stock is no longer editable on the form (set at creation only, logged); change it in Inventory |
| Mass assignment | clients could set `business`, `totalSpent`, `totalOrders`, linked `user`, supplier totals, product stock | Stripped server-side (`utils/sanitize.js`) |
| Customer ↔ login auto-link | staff-created customer linked to any login with that email | Only to a login whose email is verified |
| Lead conversion | looked up customers across ALL businesses | Scoped to your business |
| Tasks | any staff could edit/reassign any task and assign to other businesses' users | Owner/manager manage; everyone else only creates for self and moves their own task's status; assignee must be an active user of the same business |
| Leave | no date checks, overlapping requests, self-approval, re-deciding | Valid dates, no overlaps, nobody approves their own (Owner can), a request is decided once |
| Error responses | stack traces returned unless `NODE_ENV=production` | Only with `NODE_ENV=development` |

## New: Sales returns → stock → credit note → refund
`/api/returns` (owner + manager) and **Returns** page (also a *Return* button on each sale).
* A customer can never return more than they bought, even with simultaneous returns (optimistic concurrency).
* Returned goods go back into stock (untick for damaged goods) with a stock movement.
* The invoice total is reduced by the goods' value **including their share of tax and discount**; a **credit note** (`CN-2026-0001`) and **return number** (`RET-…`) are issued.
* If the customer already paid more than the new total, the difference is a **refund due** — shown in Payments and settled with Payments → Refund (capped per payment, finance nets correctly).
* Cancelling an order after a partial return restocks only what was not returned.

## Still missing / not done (be aware)
* **Payroll does not exist** (only `salary` on the employee record). Employee → Attendance → Leave works; Payroll is a new module → Priority 4.
* **Expense approval** is not implemented (expenses are recorded immediately by Owner/Manager).
* **Supplier payments / accounts payable**: a purchase order is booked as an expense when received; paying suppliers in instalments isn't tracked.
* Credit notes are numbered records, **no PDF yet**. Customers can't request returns themselves.
* Sales Executives can still *list* all of the business's sales (payments are already limited to their own).
