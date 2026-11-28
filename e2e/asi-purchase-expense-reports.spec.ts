import { test } from "@playwright/test";

import { expectPagesRender, PERIOD } from "./asi-helpers";

test("ASI purchase and expense reports render cleanly", async ({ page }) => {
  test.setTimeout(180_000);
  await expectPagesRender(page, [
    [
      `/reports/purchases?${PERIOD}&view=invoices`,
      "Purchase Reports — Invoice-wise summary (by date)",
    ],
    [
      `/reports/purchases?${PERIOD}&view=products`,
      "Purchase Reports — Product-wise summary (raw / packing)",
    ],
    [`/reports/purchases?${PERIOD}&view=detail`, "Purchase Reports — Purchase detail"],
    [`/reports/expenses?${PERIOD}`, "Expenses Report"],
    [`/reports/expenses?${PERIOD}&detail=1`, "Expenses Report"],
    ["/reports/expenses?to=2026-12-31&sixMonths=1", "Expenses — Six Months Comparison"],
    [`/reports/sales-vs-expense?${PERIOD}`, "Sales vs Expense Analysis"],
  ]);
});
