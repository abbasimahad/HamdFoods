import {
  ReportPage,
  ReportTable,
  SummaryTiles,
  dateParam,
  formatCell,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { salesVsExpense } from "@/server/reports/expense-reports";
import { businessDay } from "@/server/reports/report-dates";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const report = await salesVsExpense({ from: businessDay(from), to: businessDay(to) });
  const rows: ReportRow[] = [
    ...report.rows.map((row): ReportRow => ({
      cells: {
        name: row.name,
        budgetPercent: row.budgetPercent,
        budgetValue: row.budgetValue,
        actual: row.actual,
        actualPercent: row.actualPercent,
        variance: row.variancePercent,
      },
      tone: row.variancePercent && Number(row.variancePercent) > 0 ? "warning" : undefined,
    })),
    {
      kind: "total",
      label: "Total",
      cells: {
        budgetPercent: report.total.budgetPercent,
        budgetValue: report.total.budgetValue,
        actual: report.total.actual,
        actualPercent: report.total.actualPercent,
        variance: report.total.variancePercent,
      },
    },
  ];
  return (
    <ReportPage
      description="Each expense group's budget (as a % of net sales) against the actual expense for the period. A positive variance (highlighted) means the group spent more than its budget. Budgets are set in Accounting -> Expense Groups."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
      ]}
      summary={
        <SummaryTiles
          items={[
            ["Gross sales", formatCell(report.grossSales, "money")],
            [
              "Discounts (incl. scheme " + formatCell(report.scheme, "money") + ")",
              formatCell(report.discounts, "money"),
            ],
            ["Returns", formatCell(report.returns, "money")],
            ["Net sales", formatCell(report.netSales, "money")],
          ]}
        />
      }
      title="Sales vs Expense Analysis"
    >
      <ReportTable
        columns={[
          { key: "name", label: "Expense group" },
          { key: "budgetPercent", label: "Budget %", format: "percent" },
          { key: "budgetValue", label: "Budget value", format: "money" },
          { key: "actual", label: "Actual", format: "money" },
          { key: "actualPercent", label: "Actual %", format: "percent" },
          { key: "variance", label: "Variance (+/-) %", format: "percent" },
        ]}
        rows={rows}
      />
    </ReportPage>
  );
}
