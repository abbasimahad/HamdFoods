# ASI parity: features from the original A.S.I software (Club Foods)

Source documents: `original-asi-functional-spec.md` and `original-asi-software-notes.md` (a read-only
walk-through of the client's legacy Visual FoxPro system). This plan compares them with this ERP and
lists what is added, what already exists, and what is deliberately not copied.

Work branch: `feat/asi-parity`. Each task is committed locally when it passes its checks. `main`
is not touched until the final gate passes.

## Resume protocol (for "continue" after an interruption)

1. `git checkout feat/asi-parity` and `git status`.
2. Find the first task below whose status is not `DONE`. Any uncommitted changes in the tree belong
   to that task: finish them, run the task checks, then commit.
3. Each task's checks are: `corepack pnpm prisma validate`, `corepack pnpm prisma generate`,
   `corepack pnpm typecheck`, `corepack pnpm lint`, the focused `vitest` tests, and (for migrations)
   `corepack pnpm test:db:migrate` against the disposable test cluster.
4. Update the task's status line here in the same commit.

## A. Already present in this ERP (no work needed)

| ASI feature                                                                                     | Where it exists here                                                                             |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Products form (finished / raw / packing), stock code, name, group, active                       | Inventory -> Raw Materials, Packaging Materials, Finished Goods; Categories                      |
| Pack size (pieces per carton), unit pack (kg/ltr per piece)                                     | Finished-good profile: pieces per carton, net content + unit                                     |
| Opening stock                                                                                   | Inventory -> Stock Adjustments (opening balance mode)                                            |
| Product groups                                                                                  | Inventory -> Categories                                                                          |
| Customer type                                                                                   | Sales -> Customer Groups                                                                         |
| Salesman, Area                                                                                  | Sales -> Salespersons, Areas (plus Routes)                                                       |
| Users with rights                                                                               | Administration -> Users, Roles & Permissions (fine-grained RBAC, hashed passwords)               |
| Chart of accounts with types; balance sheet that balances                                       | Accounting -> Chart of Accounts; Balance Sheet built from account types                          |
| Batch: recipe lines, packing lines, finished goods, batch cost, piece cost, carton/loose output | Production -> Recipes/BOM, Batches, Material Issues, Packaging Consumption, Output, Costing      |
| Batch raw-material rate = average cost at batch date (ASI open question 1)                      | Moving weighted-average valuation                                                                |
| Batch print                                                                                     | Production batch print page                                                                      |
| Re-process link and damaged returns not returning to saleable stock                             | Sales-return inspection (GOOD_RESALE / QUARANTINE / REPROCESS / DAMAGED / EXPIRED) and Reprocess |
| Sales order, sales invoice, sales return with carton + loose quantity and per-piece rate        | Sales -> Orders, Dispatches, Invoices, Returns                                                   |
| Customer discount % on lines, GST/tax on lines                                                  | Line discount 1 / discount 2 / tax %                                                             |
| Free samples (invoice to a free-sample customer at 100% discount)                               | Supported: discounts up to 100%                                                                  |
| Purchase invoice and purchase return                                                            | Purchasing -> Purchase Orders, Goods Receiving, QC, Purchase Invoices, Purchase Returns          |
| Journal voucher for expenses, receipts, payments, transfers                                     | Expenses, Customer Payments, Supplier Payments, Treasury Transfers, Manual Journals              |
| Separate number sequences per document                                                          | Database-backed document sequences                                                               |
| General ledger with opening line and running balance                                            | Accounting -> General Ledger                                                                     |
| P&L, Balance Sheet, Trial Balance, Receivables/Payables aging                                   | Accounting -> Financial Reports                                                                  |
| Product-wise profitability (sales, returns, COGS, gross profit)                                 | Sales & Product Profitability report                                                             |
| Production costing per batch                                                                    | WIP & Production Costing report                                                                  |
| Customer / supplier statements                                                                  | Customer and supplier statement pages                                                            |
| Backup, Log off                                                                                 | Backups (operations), sign-out                                                                   |

## B. Gaps to implement

| #   | Gap (from the ASI documents)                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Status |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| T1  | Customer and supplier opening balances (Opening Dr / Opening Cr in ASI Chart of Account)                                                                                                                                                                                                                                                                                                                                                                                                | DONE   |
| T2  | Trade scheme "X+Y" on sales lines (scheme per carton = rate x Y / (X+Y), or a flat amount per carton), discount applied after the scheme, scheme shown separately; customer default discount %; finished-good sales defaults (sale rate per carton, scheme X+Y, MRP, sales tax %) that pre-fill order lines                                                                                                                                                                             | DONE   |
| T3  | Sales invoice "Less freight" (receivable = net + GST - freight, freight posted to a Freight Out expense); bilty number on dispatch; invoice print with total weight, scheme column, bilty/transporter, previous and current customer balance, "with name" and sales-tax layouts                                                                                                                                                                                                         | DONE   |
| T4  | Manual receipt-book number on customer receipts; Receipts vs Vouchers audit report (range, missing slips, duplicates)                                                                                                                                                                                                                                                                                                                                                                   | DONE   |
| T5  | Expense groups with budget % of net sales; expense accounts assigned to a group                                                                                                                                                                                                                                                                                                                                                                                                         | DONE   |
| T6  | Customer pays our supplier directly (one settlement voucher: Dr supplier / Cr customer), with reversal                                                                                                                                                                                                                                                                                                                                                                                  | DONE   |
| T7  | Stocks Report (period movement summary per item grouped by category: opening, purchases, production, consumption, returns, damage, reprocess, sales, purchase returns, closing, closing value); Single Product Stock Ledger (opening line, in/out/balance, movement filter)                                                                                                                                                                                                             | DONE   |
| T8  | Sales reports: Customer-wise Sales Invoices; by customer consolidated; by product consolidated; customer/invoice-wise (returns as negative rows); single product sale activity; Sales Returns report grouped by customer                                                                                                                                                                                                                                                                | DONE   |
| T9  | Purchase reports: detail; invoice-wise summary grouped by date; product-wise summary (raw / packing, average rate); single product detail; supplier filter                                                                                                                                                                                                                                                                                                                              | DONE   |
| T10 | Expenses report (summary by group -> account, detail transactions, six-month comparison, single-account filter); Sales vs Expense Analysis (budget % vs actual, damage line, variance)                                                                                                                                                                                                                                                                                                  | DONE   |
| T11 | Production Report (batch, date, product, weight, pieces, per-piece, packing, material, total, batch subtotals, group filter); P&L Account statement with gross sales, discounts, scheme, returns, net sales, COGS, GP %, damages, expenses, freight out and NP %; Receivables/Payables balances by account type (opening, debit, credit, balance); Gate Pass (dispatch) vs Invoices audit with gaps; General Ledger narration, source, totals, account range, bracketed credit balances | DONE   |
| T12 | Small items: product list CSV (Excel) export; "Copy batch" to start a new batch from an earlier one; duplicate-name warning for customers and suppliers; Area local/upcountry; salesperson address                                                                                                                                                                                                                                                                                      | DONE   |
| T13 | Documentation, workflow inventory, full gate (verify, integration, e2e)                                                                                                                                                                                                                                                                                                                                                                                                                 | DONE   |

## C. Deliberately not copied (and why)

- **One batch producing several pack sizes with a shared per-kg cost.** This ERP's batch, lot,
  genealogy and costing engines are one finished good per batch (certified in phases 10-14 and 21).
  Run one batch per pack size from the same recipe. Changing this is a separate design phase.
- **Purchase invoice that receives stock directly (no PO / GRN / QC), free-standing purchase and
  sales returns.** The controlled PO -> GRN -> QC -> invoice chain and the dispatch-linked returns
  give lot traceability and correct valuation. These are kept.
- **Negative stock.** The ledger blocks it (the ASI documents list it as a bug, item 10.7).
- **Whole-rupee rounding of ledger postings.** Amounts stay exact to the paisa.
- **Raw stock valued at the last purchase price.** Weighted average is used throughout.
- **A single debit/credit "journal voucher" for everything.** Dedicated vouchers already exist, and
  control accounts (receivables/payables) stay protected. The one real ASI use the existing vouchers
  could not cover (customer pays our supplier) is added as T6.
- **Quotation, delivery note, packing list, deposit invoice, purchase order from sales order.** The
  ASI home screen draws them but they were never built. Dispatch already plays the delivery-note role.
- **The bugs in section 10 of the spec** (unbalanced balance sheet, stored totals that disagree with
  lines, inconsistent openings and returns between reports, debug pop-ups, `*****` overflow,
  duplicate accounts, raw users table, fiddly dates).

## Verification (T13, 2026-11-29)

- `prettier --check`, `eslint`, `prisma validate`, `tsc`: pass.
- Unit tests: 570 passed, 2 skipped.
- Production build (`NEXT_VERIFY_DIST_DIR=.next-verify next build`): pass.
- Integration (`pnpm test:integration`, disposable DB): 84 passed, 1 intentional skip, run twice.
  Two fixes to existing test infrastructure:
  - The reprocess suite's clock is pinned. Its fixture child lot expired on 2026-11-12, so the
    suite was failing on `main` too.
  - Integration file order is now deterministic.
- E2E (`pnpm test:e2e:batched`, one dev server per spec file): all 23 spec files pass.
  - The ASI pages, the 62-page sidebar sweep and the mobile workflows are all included.
  - On the final full run, `round8-output-expiry` timed out waiting for the output form while the
    dev server compiled that page for the first time. It passed in the previous full batched run
    and again on its own.
  - The plain `pnpm test:e2e` (one dev server for every spec) crashed this machine's `next dev` with
    out-of-memory (0xC0000409) because commit memory was nearly exhausted by other running apps.
    The batched runner exists for that reason.
