# Priority 2 – Payment module

## Upgrading an existing database (do this once)
```
cd backend
npm run migrate-payments -- --dry-run   # preview, writes nothing
npm run migrate-payments                # creates payment records for existing invoices
```
Safe to re-run. Take a backup first (`mongodump`). Run it again after `npm run seed`
(the seeder writes sales directly, so they have no payment records until migrated).

## How it works
* **Payment collection = ledger.** Every payment, refund, rejected/failed/cancelled attempt is a row
  (receipt number, method, reference, who recorded/approved it, gateway ids).
* `Sale.amountPaid` is the **net** received amount (payments − refunds), changed only by atomic
  conditional updates in `services/paymentService.js`:
  `Remaining = Invoice Total − Successful Payments + Refunds = totalAmount − amountPaid`.
* Works on a standalone MongoDB (no transactions needed): claim → apply → compensate.

## Workflow & rules
| Case | Behaviour |
|---|---|
| Partial / multiple payments | Allowed until the balance is 0; overpayment rejected; concurrent requests can never overpay |
| Duplicate protection | Same UPI/bank/cheque reference once per business; `Idempotency-Key` header; gateway payment id globally unique |
| Pending approval | Optional (Owner setting): staff payments wait, don't count, then approved/rejected by someone else |
| Cancel a payment | Owner only, reason required, reverses balance + finance; not allowed once refunded |
| Refund | Against one payment, capped per payment (atomic), reason required, posts an expense; manager only if Owner enables |
| Cancel an order | Money received stays as income until refunded (no double deduction); refund status pending → partial → done |
| Online payments | Verified server-side (signature + server amount); webhook records payments if the browser is closed; excess/failed captures are flagged for refund |
| Receipts | PDF for staff and for the customer's own payments/refunds |

## Who can do what
| | View | Record | Approve | Refund | Cancel payment | Settings |
|---|---|---|---|---|---|---|
| Super Admin | – | – | – | – | – | – |
| Business Owner | all | yes | yes | yes | yes | yes |
| Manager | all | setting (default on) | setting (default on) | setting (default off) | no | no |
| Sales Executive | own invoices | setting (default on), own invoices | no | no | no | no |
| Employee | only with grant | only with grant, own invoices | no | no | no | no |
| Customer | own history + receipts (portal) | online only | – | – | – | – |

## New API
`/api/payments` (list, summary, export, me, sale/:id, :id, :id/receipt, :id/approve|reject|void|refund, settings, permissions),
`POST /api/payments/webhook/razorpay` (public, HMAC-verified),
`GET /api/customer-portal/payments`, `GET /api/customer-portal/payments/:id/receipt`.
Legacy `PUT /api/sales/:id/payment` still works and uses the same ledger.

## Not implemented (be aware)
* Refunds are **recorded**, not sent to Razorpay automatically — issue the refund in the Razorpay dashboard too.
* Credit notes / sales returns (stock) are Priority 3.

## Tests
`npm test` runs without a database (110 tests). With a real MongoDB (database name must contain "test"):
`MONGO_TEST_URI=mongodb://127.0.0.1:27017/bizflow_test npm test` → 171 tests incl. concurrency, approval, refund, webhook, migration.
