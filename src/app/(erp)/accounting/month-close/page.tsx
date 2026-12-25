import Link from "next/link";

import {
  AccountingPeriodForm,
  AccountingPeriodStatusForm,
} from "@/components/accounting/accounting-management-forms";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { formatFactoryDate } from "@/components/ui/format-datetime";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { hasPermission } from "@/modules/access/domain/principal";
import { pendingReopenRequest, periodCloseReadiness } from "@/server/accounting/period-close";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";

/**
 * Round-10: one place to close the month. It shows each open month's checklist (trial balance,
 * drafts not posted, stock valuation, control accounts) and the Close button, which locks the
 * month so nothing more can be posted into it. Closing used to be reachable only from
 * Accounting -> Settings & Periods.
 */
export default async function Page() {
  const principal = await requirePermission("accounting.manage");
  const canApproveReopen = hasPermission(principal, "accounting_periods.reopen_approve");
  const periods = await prisma.accountingPeriod.findMany({
    include: { events: { include: { actor: true }, orderBy: { createdAt: "desc" } } },
    orderBy: { startDate: "desc" },
    take: 12,
  });
  const readiness = new Map(
    (await Promise.all(periods.map((period) => periodCloseReadiness(period.id)))).map((row) => [
      row.period.id,
      row,
    ]),
  );
  const open = periods.filter((period) => period.status === "OPEN");
  const closed = periods.filter((period) => period.status === "CLOSED");
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Close Month"
        description="Check the month, then close it. A closed month is locked: nothing more can be posted into it until an approved reopen."
        actions={
          <Link className="text-sm font-semibold text-[var(--accent)]" href="/accounting/settings">
            All periods and settings
          </Link>
        }
      />
      {open.length === 0 ? (
        <Card className="mb-5 p-5 text-sm">
          No month is open. A month opens by itself when the first entry is dated in it, or you can
          open one here:
          <div className="mt-3">
            <AccountingPeriodForm />
          </div>
        </Card>
      ) : null}
      {open.map((period) => {
        const check = readiness.get(period.id);
        const request = pendingReopenRequest(period.events);
        return (
          <Card className="mb-5 p-5" key={period.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <h2 className="text-lg font-semibold">
                {period.name}{" "}
                <span className="text-sm font-normal text-[var(--muted)]">
                  {formatFactoryDate(period.startDate)} to {formatFactoryDate(period.endDate)}
                </span>
              </h2>
              <span
                className={`rounded px-2 py-1 text-xs font-semibold ${check?.canClose ? "bg-emerald-50 text-emerald-800" : "bg-red-50 text-red-800"}`}
              >
                {check?.canClose ? "Ready to close" : "Not ready yet"}
              </span>
            </div>
            <ul className="my-4 space-y-2 text-sm">
              {check?.checks.map((item) => (
                <li className="flex gap-3" key={item.label}>
                  <span
                    aria-hidden
                    className={
                      item.state === "pass"
                        ? "text-emerald-700"
                        : item.state === "warning"
                          ? "text-amber-700"
                          : "text-red-700"
                    }
                  >
                    {item.state === "pass" ? "✓" : item.state === "warning" ? "!" : "✗"}
                  </span>
                  <span>
                    <strong>{item.label}:</strong> {item.detail}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mb-3 text-xs text-[var(--muted)]">
              Also count the stock and post any stock adjustment before closing: the Stocks Report
              shows what the books hold.
            </p>
            <AccountingPeriodStatusForm
              canDecide={
                Boolean(request) && canApproveReopen && request?.actorUserId !== principal.id
              }
              pendingRequest={
                request ? { requestedBy: request.actor.name, reason: request.reason ?? "" } : null
              }
              periodId={period.id}
              status={period.status}
            />
          </Card>
        );
      })}
      {closed.length ? (
        <Card className="p-5">
          <h2 className="mb-3 font-semibold">Closed months</h2>
          <ul className="space-y-3 text-sm">
            {closed.map((period) => {
              const request = pendingReopenRequest(period.events);
              return (
                <li className="flex flex-wrap items-center justify-between gap-3" key={period.id}>
                  <span>
                    {period.name} ({formatFactoryDate(period.startDate)} to{" "}
                    {formatFactoryDate(period.endDate)})
                  </span>
                  <AccountingPeriodStatusForm
                    canDecide={
                      Boolean(request) && canApproveReopen && request?.actorUserId !== principal.id
                    }
                    pendingRequest={
                      request
                        ? { requestedBy: request.actor.name, reason: request.reason ?? "" }
                        : null
                    }
                    periodId={period.id}
                    status={period.status}
                  />
                </li>
              );
            })}
          </ul>
        </Card>
      ) : null}
    </ResponsiveContainer>
  );
}
