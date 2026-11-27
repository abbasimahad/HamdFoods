// Runs selected integration test files against the disposable Phase 27 test cluster without
// resetting it first (fast iteration). `pnpm test:integration` remains the full, reset-first gate.
// Usage: tsx scripts/run-integration-files.ts src/test/some.integration.test.ts [...]
import { spawnSync } from "node:child_process";

import { phase27TestEnvironment } from "../src/test/test-environment";

const files = process.argv.slice(2);
const environment: NodeJS.ProcessEnv = { ...phase27TestEnvironment() };
delete environment.DATABASE_URL;
const result = spawnSync(
  "corepack",
  ["pnpm", "exec", "vitest", "run", "--config", "vitest.integration.config.ts", ...files],
  { stdio: "inherit", env: environment, shell: process.platform === "win32" },
);
process.exit(result.status ?? 1);
