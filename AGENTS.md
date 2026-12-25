# Factory ERP

Production-oriented food manufacturing ERP. Phases 1-33 plus the Reprocess/Waste & Damage, Purchase Invoices, and Administration Settings closures are complete; all 65 sidebar workflows are `COMPLETE` (see `docs/testing/workflow-inventory.md`). The ASI parity work (features of the client's legacy A.S.I software: trade schemes, invoice freight, party vouchers, receipt-book audit, expense budgets, and the ASI report set under `/reports`) is recorded in `docs/specs/2026-11-27-asi-parity-design.md`; the round-10 "make it simpler" work (Sell Now, one-click batch, receive-and-bill, A.S.I opening import, Today list) in `docs/plans/2026-12-26-simplify.md`. Phase 33 adds offline, signed-license activation and restricted mode (`docs/operations/software-licensing.md`). Phase 34 adds offline, signed software updates and failed-update recovery (`docs/operations/software-updates.md`), verified via a live-Windows update drill and production deployment (see `docs/phases/current.md`). Phase 35 closes a threat-model-driven security hardening pass (Next.js patched, enforced security headers/CSP, a license-restriction consistency fix, generic error responses, and a dependency-audit command) -- see `docs/engineering/security.md` and `docs/specs/phase35-security-hardening-design.md`. It is a TypeScript modular monolith: Next.js presentation, module-owned application/domain code, server infrastructure, Prisma, and PostgreSQL.

Verify with `pnpm verify`; use `pnpm test` for focused tests and `pnpm db:check` for live database connectivity. Local setup is in `README.md`.

Authoritative context starts at `docs/README.md`; the active gate is `docs/phases/current.md`. Read the relevant architecture, product, and engineering docs before changing a domain.

Non-negotiable rules: server-authoritative business decisions; PostgreSQL as source of truth; exact decimal handling for money and precision-sensitive values; ledger-based inventory; reversals instead of deleting posted transactions; immutable auditability; least privilege; no secrets or direct browser-to-database access. Do not build future-phase modules early.

Update documentation whenever an architectural decision or domain contract changes.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
