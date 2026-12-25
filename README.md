# Factory ERP

A production-oriented modular-monolith ERP for food manufacturing, with server-authoritative transactions, PostgreSQL-ledger integrity, auditability, backup/recovery controls, and responsive PWA support.

## Current status

All phases through 37 are complete, plus the round-1 to round-10 factory test bug logs, the "make it simpler" improvements (`docs/plans/2026-12-26-simplify.md`) and the ASI parity release (version 0.5.2; see [`docs/specs/2026-11-27-asi-parity-design.md`](docs/specs/2026-11-27-asi-parity-design.md)). See [`docs/phases/current.md`](docs/phases/current.md) for the authoritative gate and [`progress.md`](progress.md) for the latest fixes. Docker is not required. Keep [local development](#local-setup) distinct from [installing on a factory PC](#install-on-a-factory-pc) and the [production deployment runbook](docs/operations/production-deployment.md).

## Install on a factory PC

A factory PC does not need Git, Node, pnpm or this source code -- only the Windows installer committed in [`installer/output`](installer/output) (`HamdFoodsERP-<version>-<commit>-Setup-DEVELOPMENT-UNSIGNED.exe`; use the highest version).

1. Install **PostgreSQL 16** (64-bit, from the [official EDB download](https://www.enterprisedb.com/downloads/postgres-postgresql-downloads)) with its default port 5432, and keep the `postgres` administrator password you set.
2. Copy the Setup `.exe` to a local drive (not a network share or USB stick) and run it as Administrator. Windows SmartScreen may warn because the build is unsigned; choose _More info -> Run anyway_.
3. Enter the PostgreSQL administrator password when asked, then create the first Super Administrator (name, email, password). Setup creates the database, starts the ERP as a Windows scheduled task and takes a first backup.
4. Open **Hamd Foods ERP** from the desktop or Start Menu (`http://127.0.0.1:3100`) and sign in.
5. Before real use: fill in _Administration -> Settings_ (company name, NTN, address), activate the licence in _Administration -> License_ (14-day grace until then), and create users for each role.

**Updating to a newer build:** run the newer Setup over the existing installation **without uninstalling**. It switches to repair mode, backs up the database, applies only new migrations and keeps all data and logins. If you ever uninstall, answer **Yes** to "Keep the ERP database and business data?" unless you really want to delete everything (a final backup is taken first).

Full details: [`docs/operations/windows-installer.md`](docs/operations/windows-installer.md) and [`docs/operations/backup-and-recovery.md`](docs/operations/backup-and-recovery.md).

## Prerequisites

- Node.js 24 LTS
- Corepack and pnpm 11.22.0
- Native PostgreSQL and its client tools on the development or factory-server PC

Enable the repository's pinned package manager if needed:

```powershell
corepack enable
pnpm --version
```

## Local setup

1. Create a local environment file. It is ignored by Git:

   ```powershell
   Copy-Item .env.example .env
   ```

2. Replace `PASSWORD` in `.env` with the password for the dedicated local PostgreSQL role.
3. Install exact locked dependencies:

   ```powershell
   pnpm install --frozen-lockfile
   ```

4. Start the local PostgreSQL Windows service using its normal service-management tools. The application never creates or manipulates PostgreSQL's physical data directory.

5. Apply the migration, seed access policy, bootstrap the first SUPER_ADMIN, and prove connectivity:

   ```powershell
   pnpm db:validate
   pnpm db:generate
   pnpm db:migrate
   pnpm db:seed
   pnpm auth:bootstrap
   pnpm db:check
   ```

6. Start the application and open `http://localhost:3000`:

   ```powershell
   pnpm dev
   ```

For temporary local development without a login screen, set
`AUTH_BYPASS_ENABLED=true` in the ignored `.env.development.local` file. The server then supplies
an in-memory `Development Factory Owner` principal with the centralized `SUPER_ADMIN` permission
set; normal server authorization checks still run, no user is created, and public signup remains
disabled. The application rejects this setting whenever `APP_ENV=production` or
`NODE_ENV=production`. Never enable it in a customer installation. Before commercial or final UAT,
remove the local override (or set it to `false`) and test normal Better Auth login and logout again.

Authentication remains implemented and is only temporarily bypassed in local development.

The database port is published only on the local loopback interface. The browser never receives `DATABASE_URL` or PostgreSQL credentials.

## Database commands

| Command                 | Purpose                                                                                                  |
| ----------------------- | -------------------------------------------------------------------------------------------------------- |
| `pnpm db:validate`      | Validate Prisma configuration and schema.                                                                |
| `pnpm db:generate`      | Generate the ignored Prisma client under `src/generated/`.                                               |
| `pnpm db:migrate`       | Create/apply a development migration after an intentional schema change.                                 |
| `pnpm db:check`         | Execute a real `SELECT 1` through the application's Prisma boundary.                                     |
| `pnpm db:reset`         | **Destructive:** prompts before resetting the development database and losing its data.                  |
| `pnpm auth:seed`        | Idempotently reconcile the permission registry and seven default role mappings.                          |
| `pnpm auth:bootstrap`   | Create/reactivate the environment-configured first SUPER_ADMIN without overwriting an existing password. |
| `pnpm master-data:seed` | Idempotently reconcile standard units and starter item categories.                                       |
| `pnpm db:seed`          | Reconcile both access-control and master-data seeds.                                                     |

Bootstrap credentials are server-only and are loaded only by the explicit bootstrap command. Public signup is disabled.

## Quality commands

```powershell
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm verify
```

`pnpm verify` runs all important non-destructive static, test, Prisma, and production-build checks. It requires a valid `.env`, but it does not require a running database. Run `pnpm db:check` separately for live connectivity.

## Pinned foundation versions

| Technology   | Version                                                       |
| ------------ | ------------------------------------------------------------- |
| Node.js      | 24 LTS (`>=24 <25`)                                           |
| pnpm         | 11.22.0                                                       |
| Next.js      | 16.3.2                                                        |
| React        | 19.2.8                                                        |
| PostgreSQL   | Native PostgreSQL 18 (or compatible supported local instance) |
| Prisma ORM   | 7.9.1                                                         |
| Better Auth  | 1.7.1                                                         |
| decimal.js   | 10.6.0                                                        |
| Tailwind CSS | 4.3.3                                                         |
| Zod          | 4.4.3                                                         |
| Vitest       | 4.1.11                                                        |
| TypeScript   | 6.0.3                                                         |
| ESLint       | 9.39.5                                                        |

TypeScript 6 and ESLint 9 are the newest stable lines compatible with the current Next.js lint dependency graph; the newer stable majors produced peer conflicts and were not retained.

## Repository documentation

Start with [`docs/README.md`](docs/README.md). It maps the architecture, domain vocabulary, engineering conventions, security rules, decisions, and current phase gate.
