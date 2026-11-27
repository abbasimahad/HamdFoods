import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * Integration files share one database seeded by the golden workflow. Vitest's default order
 * depends on its results cache (failed files first, then longest first), so it changes from run
 * to run. A few suites assert whole-database figures and must run before suites that seed
 * fixtures directly:
 *
 * - the golden workflow reconciles the receivable and inventory GL against its own ledgers, and
 * - the round-8 backfill test asserts a backfill creates no journal,
 *
 * while the purchase-invoice suite inserts receipts and a valuation balance without journals.
 * Those two run first, the ASI parity suite (which adds documents for its own customers and
 * suppliers) runs last, and every other file keeps the default order.
 */
const FIRST = ["phase27-workflow.integration", "round8-regressions.integration"];
const LAST = ["asi-parity.integration"];

export default class IntegrationSequencer extends BaseSequencer {
  override async sort(files: TestSpecification[]) {
    const sorted = await super.sort(files);
    const rank = (file: TestSpecification, names: readonly string[]) =>
      names.findIndex((name) => file.moduleId.includes(name));
    const first = sorted
      .filter((file) => rank(file, FIRST) >= 0)
      .sort((a, b) => rank(a, FIRST) - rank(b, FIRST));
    const last = sorted.filter((file) => rank(file, LAST) >= 0);
    const middle = sorted.filter((file) => rank(file, FIRST) < 0 && rank(file, LAST) < 0);
    return [...first, ...middle, ...last];
  }
}
