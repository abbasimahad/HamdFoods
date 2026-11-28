import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import type { Phase27WorkflowState } from "../src/test/phase27-golden-workflow";
import { expectPagesRender } from "./asi-helpers";
import { login } from "./fixtures";
import { observeRuntime } from "./runtime-observation";
import { e2eStatePath } from "./state";

test("ASI party vouchers, expense groups and audit reports render cleanly", async ({ page }) => {
  await expectPagesRender(page, [
    ["/accounting/party-vouchers", "Party Vouchers"],
    ["/accounting/expense-groups", "Expense Groups"],
    ["/reports/receipts-vs-vouchers", "Receipts vs Vouchers"],
    ["/reports/gate-pass-vs-invoices", "Gate Pass vs Invoices"],
  ]);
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
