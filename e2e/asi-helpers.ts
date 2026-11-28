import { expect, type Page } from "@playwright/test";

import { login } from "./fixtures";
import { observeRuntime } from "./runtime-observation";

export const PERIOD = "from=2026-01-01&to=2026-12-31";

/**
 * ASI parity: each listed page loads, shows its heading, and raises no browser, hydration or
 * server error. The routes are spread over several spec files so that each file starts its own
 * dev server and compiles only a handful of routes.
 */
export async function expectPagesRender(
  page: Page,
  routes: readonly (readonly [string, string])[],
) {
  const observation = observeRuntime(page);
  await login(page);
  for (const [route, heading] of routes) {
    const response = await page.goto(route);
    expect(response?.ok(), route).toBe(true);
    await expect(page.getByRole("heading", { name: heading, exact: true }).first()).toBeVisible();
  }
  observation.assertClean();
}
