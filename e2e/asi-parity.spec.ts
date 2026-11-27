import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import type { Phase27WorkflowState } from "../src/test/phase27-golden-workflow";
import { login } from "./fixtures";
import { observeRuntime } from "./runtime-observation";
import { e2eStatePath } from "./state";

// ASI parity: every new report and screen renders without a browser, hydration or server error.
test("every ASI parity report renders cleanly", async ({ page }) => {
  test.setTimeout(240_000);
  const observation = observeRuntime(page);
  await login(page);
  const period = "from=2026-01-01&to=2026-12-31";
  for (const [route, heading] of [
    [`/reports/stocks?${period}`, "Stocks Report"],
    [`/reports/stocks?${period}&mode=value`, "Stocks Report"],
    [`/reports/stock-ledger?${period}`, "Single Product Stock Ledger"],
    [`/reports/sales?${period}&view=invoices`, "Sales Report — Customer-wise sales invoices"],
    [`/reports/sales?${period}&view=customers`, "Sales Report — By customer (consolidated)"],
    [`/reports/sales?${period}&view=products`, "Sales Report — By product (consolidated)"],
    [
      `/reports/sales?${period}&view=customer-invoices`,
      "Sales Report — Customer / invoice wise (with returns)",
    ],
    [`/reports/sales?${period}&view=activity`, "Sales Report — Single product sale activity"],
    [`/reports/sales-returns?${period}`, "Sales Returns"],
    [
      `/reports/purchases?${period}&view=invoices`,
      "Purchase Reports — Invoice-wise summary (by date)",
    ],
    [
      `/reports/purchases?${period}&view=products`,
      "Purchase Reports — Product-wise summary (raw / packing)",
    ],
    [`/reports/purchases?${period}&view=detail`, "Purchase Reports — Purchase detail"],
    [`/reports/expenses?${period}`, "Expenses Report"],
    [`/reports/expenses?${period}&detail=1`, "Expenses Report"],
    [`/reports/expenses?to=2026-12-31&sixMonths=1`, "Expenses — Six Months Comparison"],
    [`/reports/sales-vs-expense?${period}`, "Sales vs Expense Analysis"],
    [`/reports/production?${period}`, "Production Report"],
    [`/reports/pl-account?${period}`, "P & L Account"],
    [`/reports/balances?${period}&scope=CUSTOMERS`, "Balances — Receivables (customers)"],
    [`/reports/balances?${period}&scope=SUPPLIERS`, "Balances — Payables (suppliers)"],
    [`/reports/balances?${period}&scope=EXPENSE`, "Balances — Expense accounts"],
    [`/reports/general-ledger?${period}`, "General Ledger (detail)"],
    [`/reports/cost-vs-sales?${period}`, "Product-wise Cost vs Sales"],
    ["/reports/receipts-vs-vouchers", "Receipts vs Vouchers"],
    ["/reports/gate-pass-vs-invoices", "Gate Pass vs Invoices"],
    ["/accounting/party-vouchers", "Party Vouchers"],
    ["/accounting/expense-groups", "Expense Groups"],
  ] as const) {
    const response = await page.goto(route);
    expect(response?.ok(), route).toBe(true);
    await expect(page.getByRole("heading", { name: heading, exact: true }).first()).toBeVisible();
  }
  observation.assertClean();
});

test("the invoice prints in all three ASI layouts and the product list exports", async ({
  page,
}) => {
  const state = JSON.parse(readFileSync(e2eStatePath, "utf8")) as Phase27WorkflowState;
  const observation = observeRuntime(page);
  await login(page);
  for (const layout of ["", "?layout=named", "?layout=tax"]) {
    await page.goto(`/sales/invoices/${state.invoiceId}/print${layout}`);
    await expect(page.getByRole("heading", { name: /^Sales (Tax )?Invoice$/ })).toBeVisible();
  }
  await expect(page.getByText("Sales Tax Invoice", { exact: true }).first()).toBeVisible();
  const csv = await page.request.get("/inventory/items-export?type=finished-goods");
  expect(csv.ok()).toBe(true);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(await csv.text()).toContain("Pieces per carton");
  await page.goto(`/production/batches/new?copyFrom=${state.batchId}`);
  await expect(page.getByText(/Copied from batch|cannot be copied/)).toBeVisible();
  observation.assertClean();
});
