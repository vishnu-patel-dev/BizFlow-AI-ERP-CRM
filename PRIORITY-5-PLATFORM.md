# Priority 5 – AI, reports, Finance integrity, Super Admin boundaries

Tests: `llm.test.js` (12, no DB) and `platform.db.test.js` (15, real MongoDB). Whole suite: 122 without a DB, 269 with one
(`MONGO_TEST_URI=mongodb://127.0.0.1:27017/bizflow_test npm test`).

## Security bug found and fixed
**The AI assistant leaked other businesses' data to customer accounts.** A customer asking "top selling products" got the sales of EVERY business
(the business filter was "none" for anyone without a business). A customer's AI scope is now only the businesses where they are a customer; any other
business-less role gets nothing; only Super Admin is platform-wide (and only for platform questions).

## Other fixes
| Area | Problem | Fix |
|---|---|---|
| Business profile | `PUT /api/business/me` had no role check — any staff login (employee, sales exec…) could rename the business / change GST & address | Business Owner only |
| Finance | Auto-created entries (payments, refunds, purchases, salaries) could be edited or deleted by hand, breaking the books; `req.body` could forge `referenceType` / `business` | System entries are locked (409 — change them via the original record); manual entries take only whitelisted fields |
| Search | Typing `(`, `[`, `a+` … in any search box crashed the query (500) or could hang it (regex DoS) | All searches escape the text (`escapeRegex`) |
| Paging | `?limit=1000000` returned everything; negative `page` crashed | `limit` capped at 100, safe defaults for bad values |
| Date filters | `to=2026-03-31` dropped the whole last day; invalid dates caused a 500 | Date-only `to` includes the day; invalid dates → 400 |
| Reports | "Top products" ignored returns | Net of returned units; fully-returned products drop out |
| AI / LLM | No timeout (a slow provider hung requests), API key in the URL, HTTP errors parsed as answers, model could invent numbers | `utils/llm.js`: timeout, key in a header, clean fallback, and **number-integrity guard** — a rewrite containing a number that wasn't in the facts is discarded |
| AI inputs | Unlimited question length; bad chat ids → 500; any role could use the email writer; object/array `fields` | 500-char limit, safe ids, customers can't draft staff emails, fields cleaned & truncated |
| AI cost | No limit on LLM calls | 20 requests / minute / user |
| Deployment | Rate limits behind a proxy would be shared by all visitors | `TRUST_PROXY=1` (see `.env.example`) |

Verified: Super Admin sees only Business Owner accounts, can't reach any tenant module (403), suspended businesses lock out their users immediately
(existing tokens too) and reactivating restores access.

## Honest limits
* **Real LLM answers, real SMTP mail and real Razorpay were not exercised** (no keys / network). The LLM path is tested with a mocked provider.
* Customer / product dropdowns in forms load at most 100 records (the API cap) — a business with more needs a search-as-you-type picker.
* "Stock value" in the inventory report uses the selling price, not cost.
* **Expense approval** and **supplier payments (accounts payable)** are still not implemented.
* The Super Admin *screens* were not opened in a browser (the API boundaries above are tested). No browser/UI testing was possible for any screen.
