import { expect, test } from "@playwright/test";

import { login } from "./fixtures";
import { observeRuntime } from "./runtime-observation";

test("simplify: the dashboard opens with the Today list", async ({ page }) => {
  const observation = observeRuntime(page);
  await login(page);
  await page.goto("/dashboard");
  const today = page.getByRole("list", { name: "Today" });
  await expect(today).toBeVisible();
  await expect(today.getByText("Gate passes not invoiced")).toBeVisible();
  await expect(today.getByText("Drafts not posted")).toBeVisible();
  observation.assertClean();
});

test("simplify: Sell Now shows the order lines and the money received", async ({ page }) => {
  const observation = observeRuntime(page);
  await login(page);
  await page.goto("/sales/sell-now");
  await expect(page.getByRole("heading", { name: "Sell Now", exact: true })).toBeVisible();
  await expect(page.getByText("Money received now")).toBeVisible();
  await page.getByLabel("Part paid").check();
  await expect(page.getByLabel("Amount received")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sell and print invoice" })).toBeVisible();
  observation.assertClean();
});

test("simplify: the opening import checks rows before posting anything", async ({ page }) => {
  const observation = observeRuntime(page);
  await login(page);
  await page.goto("/accounting/opening-import");
  await expect(
    page.getByRole("heading", { name: "Import Opening Balances", exact: true }),
  ).toBeVisible();
  await page.getByLabel("Or paste the rows").fill("Code,Balance\nNO-SUCH-CUSTOMER,100\n");
  await page.getByRole("button", { name: "Check", exact: true }).click();
  await expect(page.getByText("Nothing was imported.")).toBeVisible();
  await expect(page.getByText("No customer has code NO-SUCH-CUSTOMER.")).toBeVisible();
  observation.assertClean();
});
