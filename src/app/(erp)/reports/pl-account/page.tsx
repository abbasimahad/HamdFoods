import { ReportPage, dateParam, formatCell } from "@/components/reports/report-kit";
import { Card } from "@/components/ui/card";
import { requirePermission } from "@/server/auth/server-guards";
import { plAccount } from "@/server/reports/finance-reports";
import { businessDay } from "@/server/reports/report-dates";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const pl = await plAccount({ from: businessDay(from), to: businessDay(to) });
  const money = (value: string) => formatCell(value, "signed");
  const percent = (value: string | null) => (value === null ? "" : `${value} %`);
  const line = (
    label: string,
    value: string,
    options: { strong?: boolean; indent?: boolean; pct?: string | null } = {},
  ) => (
    <tr className={options.strong ? "border-t font-bold" : ""} key={label}>
      <td className={`p-2 ${options.indent ? "pl-8" : ""}`}>{label}</td>
      <td className="p-2 text-right tabular-nums">{money(value)}</td>
      <td className="p-2 text-right tabular-nums text-[var(--muted)]">
        {percent(options.pct ?? null)}
      </td>
    </tr>
  );
  return (
    <ReportPage
      description="Profit and loss account in the ASI layout. Gross profit and net profit are shown as a % of net sales; damages and expenses as a % of gross profit. Figures come from the posted general ledger."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
      ]}
      title="P & L Account"
    >
      <Card className="mx-auto max-w-3xl p-4 print:border-0">
        <p className="mb-3 text-sm text-[var(--muted)]">
          Period {formatCell(from, "date")} to {formatCell(to, "date")}
        </p>
        <table className="w-full text-sm">
          <tbody>
            {line("Gross sales", pl.grossSales, { strong: true })}
            {line("Less: discounts", pl.discounts, { indent: true })}
            {line("Less: scheme", pl.scheme, { indent: true })}
            {line("Less: returns", pl.returns, { indent: true })}
            {line("Net sales", pl.netSales, { strong: true })}
            {line("Cost of goods sold", pl.cogs, { indent: true })}
            {line("Gross profit", pl.grossProfit, { strong: true, pct: pl.grossProfitPercent })}
            {line("Damages / write-offs", pl.damages, { indent: true, pct: pl.damagesPercent })}
            {line("Expenses", pl.expenses, { indent: true })}
            {line("Freight out", pl.freightOut, { indent: true })}
            {line("Expenses incl. freight", pl.expensesAndFreight, { pct: pl.expensesPercent })}
            {line("Damages + expenses", pl.totalDeductions, { pct: pl.totalDeductionsPercent })}
            {pl.otherIncome !== "0.00"
              ? line("Other income", pl.otherIncome, { indent: true })
              : null}
            {line("Net profit", pl.netProfit, { strong: true, pct: pl.netProfitPercent })}
          </tbody>
        </table>
        <p className="mt-3 text-xs text-[var(--muted)]">
          Brackets show a negative amount. Discounts here exclude the trade scheme, which is shown
          on its own line.
        </p>
      </Card>
    </ReportPage>
  );
}
