# ASI parity: design record

The client (Club Foods) is moving from its legacy Visual FoxPro system "A.S.I" (Sn Software
Services). A read-only walk-through of that system produced a functional spec. The gap analysis
and task list live in `docs/plans/2026-11-27-asi-parity.md`. This file records the domain
contracts the work added or changed, so later work can rely on them.

## Contracts added or changed

### Party vouchers (T1, T6)

`PartyVoucher` (`/accounting/party-vouchers`) is posted on save and corrected only by reversal.
A database trigger blocks rewrite and delete. It has three kinds:

| Kind                                      | Journal                           | Customer ledger        | Supplier ledger                                 |
| ----------------------------------------- | --------------------------------- | ---------------------- | ----------------------------------------------- |
| Customer opening balance, debit           | Dr AR / Cr Opening Balance Equity | + (`OPENING_BALANCE`)  | —                                               |
| Customer opening balance, credit          | Dr OBE / Cr AR                    | −                      | —                                               |
| Supplier opening balance, credit (we owe) | Dr OBE / Cr AP                    | —                      | + (`OPENING_BALANCE`, an open payable document) |
| Supplier opening balance, debit (advance) | Dr AP / Cr OBE                    | —                      | −                                               |
| Customer paid our supplier                | Dr AP / Cr AR                     | − (`PAID_TO_SUPPLIER`) | − (`PAID_BY_CUSTOMER`)                          |

- A party can have one live opening balance.
- A supplier opening balance cannot be reversed while supplier payments are allocated to it.
- Reversed supplier openings drop out of open payable documents everywhere, through
  `openPayableDocumentWhere()`.
- Journals use the new `PARTY_VOUCHER` / `PARTY_VOUCHER_REVERSAL` source types.
- Customer opening balances count in the customer's balance and statement, but they are not
  invoice documents, so receivables aging (which is invoice based) does not list them.

### Trade scheme (T2)

Sales order, invoice and return lines carry `schemeQty`, `schemeBonus`, `schemePerCarton` and
`schemeAmount`. The calculation lives in `calculateSalesOrderLine` / `schemePerCartonFor`:

- Scheme per carton = round2(carton rate × Y ÷ (X + Y)). With 0+0, it is a flat amount typed in.
- The scheme amount is pro-rated on loose pieces: scheme per carton × (cartons + loose ÷ pack).
- The first and second discounts apply to gross − scheme.
- `discountAmount` includes the scheme. Totals, receivables and journals therefore keep their
  shape: the scheme posts to Sales Discounts. Reports split it back out using `schemeAmount`.

These were verified against ASI invoices 17108 and 17106 and sales order 1542.

Defaults:

- `Customer.defaultDiscountPercent` pre-fills the first discount on order lines.
- The finished-good profile's `saleRatePerCarton`, `schemeQty`/`schemeBonus`, `mrp` and
  `salesTaxPercent` pre-fill rate, scheme and tax.

### Invoice freight (T3)

`SalesInvoice.freightAmount` ("less freight") is paid by the customer to the transporter and
deducted from the bill.

- `grandTotal` (the receivable) = subtotal − discount + tax − freight.
- The revenue journal adds a debit to the new `FREIGHT_OUT` mapping. A migration seeds expense
  account 6100 "Freight Out" only when that code is free.
- `SalesDispatch.biltyNumber` holds the transporter's consignment number.
- The invoice print has three layouts: the normal invoice, the invoice with names, and the sales
  tax invoice. The normal invoice shows total weight (pieces × net content in kg/ltr) and the
  previous and current customer balance.

### Receipt-book numbers (T4)

`CustomerPayment.manualReceiptNumber` and `PartyVoucher.manualReceiptNumber` hold the manual
receipt-book slip number. A slip on a live (non-cancelled, non-reversed) receipt or posted voucher
cannot be used again.

### Expense groups (T5)

`ExpenseGroup` has a code, a name and `budgetPercent` (% of net sales).
`AccountingAccount.expenseGroupId` assigns each EXPENSE account to a group.

### Master-data details (T12)

- `SalesArea.scope` is `LOCAL` or `UPCOUNTRY`.
- `Salesperson.address` is a new free-text field.
- A customer or supplier with the same name and the same city as an existing one is refused.

## Reports (`/reports/*`)

All reports are read-only and server-rendered, with GET filters, so each one is a printable URL.
They share `src/components/reports/report-kit.tsx`, and their data comes from
`src/server/reports/*`. Each report is consistent with an existing authoritative figure, and the
integration suite checks the following:

| Report                                          | Source                                                                                  | Must agree with                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Stocks Report, Single Product Stock Ledger      | FINAL valuation entries (business-dated)                                                | Inventory Valuation, owned quantity                      |
| Sales reports (5 views), Sales Returns          | POSTED invoice lines, COMPLETED invoiced-return lines                                   | Invoice gross; net = gross − scheme − discount − returns |
| Purchase reports (4 views)                      | Posted GRN lines at the PO price, pro-rated on quantity received                        | PO gross for fully received lines                        |
| Expenses (summary / detail / 6 months)          | POSTED journal lines on expense accounts except COGS, sales discounts and sales returns | P&L operating expenses                                   |
| Sales vs Expense Analysis                       | GL sales accounts; expense groups                                                       | P&L net sales                                            |
| Production Report                               | Finalized batch cost snapshots                                                          | Batch cost pool                                          |
| P & L Account                                   | Profit & Loss calculation plus invoice scheme, Freight Out and Inventory Loss accounts  | P&L net profit                                           |
| Balances (customers / suppliers / account type) | Subledgers and GL                                                                       | Subledger totals                                         |
| General Ledger (account range)                  | POSTED journal lines                                                                    | GL balance                                               |
| Receipts vs Vouchers, Gate Pass vs Invoices     | Receipt-book numbers, dispatch numbers (`DN-yyyy-nnnnnn`)                               | Gap / duplicate audit                                    |

## Not copied on purpose

See section C of `docs/plans/2026-11-27-asi-parity.md`:

- multi-pack-size batches
- direct purchase invoices without PO/GRN/QC
- free-standing returns
- negative stock
- whole-rupee ledger rounding
- last-purchase-price valuation
- the ASI bugs
