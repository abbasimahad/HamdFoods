import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

import type { Phase27WorkflowState } from "../src/test/phase27-golden-workflow";
import { login } from "./fixtures";
import { observeRuntime } from "./runtime-observation";
import { e2eStatePath } from "./state";

test("round-10: empty or short boxes get a red message beside them and keep what was typed", async ({
  page,
}) => {
  const observation = observeRuntime(page);
  await login(page);

  await page.goto("/sales/customers");
  await page.getByText("Create customer", { exact: true }).first().click();
  await page.getByLabel("Customer / business name").fill("Typed and kept");
  await page.getByRole("button", { name: "Create customer" }).click();
  await expect(page.getByText("Phone is needed").first()).toBeVisible();
  await expect(page.getByText("Customer code is needed").first()).toBeVisible();
  await expect(page.getByLabel("Customer / business name")).toHaveValue("Typed and kept");

  await page.goto("/purchasing/suppliers");
  await page.getByText("Create supplier", { exact: true }).first().click();
  await page.getByLabel("Contact person").fill("A");
  await page.getByRole("button", { name: "Create supplier" }).click();
  await expect(page.getByText("Contact person needs at least 2 letters").first()).toBeVisible();

  await page.goto("/sales/orders/new");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText(/Customer is needed/).first()).toBeVisible();
  observation.assertClean();
});

test("round-10: a sales return loads its invoice in place with a dispatch dropdown", async ({
  page,
}) => {
  const state = JSON.parse(readFileSync(e2eStatePath, "utf8")) as Phase27WorkflowState;
  const observation = observeRuntime(page);
  await login(page);
  await page.goto("/sales/returns/new");
  await page.getByRole("combobox", { name: /^Invoice/ }).selectOption(state.invoiceId);
  await expect(page).toHaveURL(new RegExp(`/sales/returns/new\\?.*source=${state.invoiceId}`));
  await expect(page.getByRole("combobox", { name: /^Dispatch on this invoice/ })).toBeVisible();
  await expect(page.getByText("?type=INVOICED_RETURN")).toHaveCount(0);
  observation.assertClean();
});

test("round-10: Close Month shows the checklist", async ({ page }) => {
  const observation = observeRuntime(page);
  await login(page);
  await page.goto("/accounting/month-close");
  await expect(page.getByRole("heading", { name: "Close Month", exact: true })).toBeVisible();
  await expect(page.getByText("Drafts not posted:").first()).toBeVisible();
  observation.assertClean();
});

test("round-10: typing a code and pressing Enter picks it and moves to the next box", async ({
  page,
}) => {
  const observation = observeRuntime(page);
  await login(page);
  await page.goto("/sales/orders/new");
  const customer = page.getByRole("combobox", { name: "Customer", exact: true });
  await customer.click();
  await customer.fill("P27-CUST");
  await customer.press("Enter");
  await expect(customer).toHaveValue(/P27-CUST/);
  await expect(customer).not.toBeFocused();
  const product = page.getByRole("combobox", { name: "Line 1 product" });
  await product.click();
  await product.fill("P27-FG");
  await product.press("Enter");
  await expect(product).toHaveValue(/P27-FG/);
  observation.assertClean();
});
