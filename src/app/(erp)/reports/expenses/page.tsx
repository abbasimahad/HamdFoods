import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  dateParam,
  textParam,
  type ReportColumn,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { expenseAccounts, type ExpenseAccountRow } from "@/server/reports/expense-reports";
import { businessDay, monthEnd, monthStart } from "@/server/reports/report-dates";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;
const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const sixMonths = textParam(params.sixMonths) === "1";
  const detail = textParam(params.detail) === "1" && !sixMonths;
  const to = dateParam(params.to, today);
  const from = sixMonths ? monthStart(to, 5) : dateParam(params.from, `${today.slice(0, 8)}01`);
  const accountId = textParam(params.accountId) || undefined;
  const [accounts, choices] = await Promise.all([
    expenseAccounts({
      from: businessDay(from),
      to: businessDay(sixMonths ? monthEnd(to) : to),
      accountId,
      withLines: detail,
    }),
    prisma.accountingAccount.findMany({
      where: { accountType: "EXPENSE" },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
  ]);
  const months = sixMonths
    ? Array.from({ length: 6 }, (_, index) => monthStart(to, 5 - index).slice(0, 7))
    : [];
  const columns: ReportColumn[] = sixMonths
    ? [
        { key: "code", label: "A/C" },
        { key: "name", label: "Expense account" },
        ...months.map((month): ReportColumn => ({
          key: month,
          label: `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(2, 4)}`,
          format: "money",
        })),
        { key: "amount", label: "Total", format: "money" },
      ]
    : [
        { key: "code", label: detail ? "Date / A/C" : "A/C" },
        { key: "name", label: detail ? "Journal / account" : "Expense account" },
        ...(detail ? [{ key: "narration", label: "Narration" } as ReportColumn] : []),
        { key: "amount", label: "Amount", format: "money" },
      ];
  const rows: ReportRow[] = [];
  let group: string | null = null;
  let groupRows: ExpenseAccountRow[] = [];
  const cellsFor = (list: readonly ExpenseAccountRow[]) => ({
    amount: total(list.map((row) => row.amount)),
    ...Object.fromEntries(
      months.map((month) => [
        month,
        total(list.map((row) => row.months.get(month) ?? new Decimal(0))),
      ]),
    ),
  });
  const flush = () => {
    if (group !== null) rows.push({ kind: "subtotal", label: "Total", cells: cellsFor(groupRows) });
  };
  for (const account of accounts) {
    const key = `${account.groupCode} ${account.groupName}`;
    if (key !== group) {
      flush();
      group = key;
      groupRows = [];
      rows.push({
        kind: "group",
        label: `${account.groupName}${account.budgetPercent ? ` (budget ${Number(account.budgetPercent)}% of net sales)` : ""}`,
      });
    }
    groupRows.push(account);
    rows.push({
      cells: {
        code: account.code,
        name: account.name,
        amount: account.amount.toFixed(2),
        ...Object.fromEntries(
          months.map((month) => [month, account.months.get(month)?.toFixed(2) ?? ""]),
        ),
      },
      href: `/accounting/general-ledger?accountId=${account.accountId}&from=${from}&to=${to}`,
    });
    if (detail)
      for (const line of account.lines)
        rows.push({
          cells: {
            code: line.date,
            name: `${line.journalNumber}${line.sourceNumber ? ` (${line.sourceNumber})` : ""}`,
            narration: line.description,
            amount: line.amount.toFixed(2),
          },
          tone: "muted",
        });
  }
  flush();
  if (accounts.length)
    rows.push({ kind: "total", label: "Grand total", cells: cellsFor(accounts) });
  return (
    <ReportPage
      description="Expenses by expense group and account from posted journals (every expense account except cost of goods sold, sales discounts and sales returns). The grand total equals operating expenses on the Profit & Loss."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
        {
          kind: "select",
          name: "accountId",
          label: "Expense account",
          value: accountId ?? "",
          emptyLabel: "All expense accounts",
          options: choices.map((row) => ({ value: row.id, label: `${row.code} — ${row.name}` })),
        },
        { kind: "checkbox", name: "detail", label: "Detail transactions", checked: detail },
        { kind: "checkbox", name: "sixMonths", label: "Six months comparison", checked: sixMonths },
      ]}
      title={sixMonths ? "Expenses — Six Months Comparison" : "Expenses Report"}
    >
      <ReportTable columns={columns} rows={rows} />
    </ReportPage>
  );
}

function total(values: readonly Decimal[]) {
  return values.reduce((sum, value) => sum.add(value), new Decimal(0)).toFixed(2);
}
