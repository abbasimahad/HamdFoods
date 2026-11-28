import { test } from "@playwright/test";

import { expectPagesRender, PERIOD } from "./asi-helpers";

test("ASI stock and sales reports render cleanly", async ({ page }) => {
  test.setTimeout(180_000);
  await expectPagesRender(page, [
    [`/reports/stocks?${PERIOD}`, "Stocks Report"],
    [`/reports/stocks?${PERIOD}&mode=value`, "Stocks Report"],
    [`/reports/stock-ledger?${PERIOD}`, "Single Product Stock Ledger"],
    [`/reports/sales?${PERIOD}&view=invoices`, "Sales Report — Customer-wise sales invoices"],
    [`/reports/sales?${PERIOD}&view=customers`, "Sales Report — By customer (consolidated)"],
    [`/reports/sales?${PERIOD}&view=products`, "Sales Report — By product (consolidated)"],
    [
      `/reports/sales?${PERIOD}&view=customer-invoices`,
      "Sales Report — Customer / invoice wise (with returns)",
    ],
    [`/reports/sales?${PERIOD}&view=activity`, "Sales Report — Single product sale activity"],
    [`/reports/sales-returns?${PERIOD}`, "Sales Returns"],
  ]);
});
