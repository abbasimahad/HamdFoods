import { test } from "@playwright/test";

import { expectPagesRender, PERIOD } from "./asi-helpers";

test("ASI production and finance reports render cleanly", async ({ page }) => {
  test.setTimeout(180_000);
  await expectPagesRender(page, [
    [`/reports/production?${PERIOD}`, "Production Report"],
    [`/reports/pl-account?${PERIOD}`, "P & L Account"],
    [`/reports/balances?${PERIOD}&scope=CUSTOMERS`, "Balances — Receivables (customers)"],
    [`/reports/balances?${PERIOD}&scope=SUPPLIERS`, "Balances — Payables (suppliers)"],
    [`/reports/balances?${PERIOD}&scope=EXPENSE`, "Balances — Expense accounts"],
    [`/reports/general-ledger?${PERIOD}`, "General Ledger (detail)"],
    [`/reports/cost-vs-sales?${PERIOD}`, "Product-wise Cost vs Sales"],
  ]);
});
