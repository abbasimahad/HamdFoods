import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  dateParam,
  textParam,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { balancesByScope, type BalanceScope } from "@/server/reports/finance-reports";
import { businessDay } from "@/server/reports/report-dates";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;
const SCOPES: Record<BalanceScope, string> = {
  CUSTOMERS: "Receivables (customers)",
  SUPPLIERS: "Payables (suppliers)",
  ASSET: "Asset accounts",
  LIABILITY: "Liability accounts",
  EQUITY: "Capital / equity accounts",
  REVENUE: "Sales / revenue accounts",
  EXPENSE: "Expense accounts",
};

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, "2000-01-01");
  const to = dateParam(params.to, today);
  const scopeText = textParam(params.scope);
  const scope: BalanceScope = scopeText in SCOPES ? (scopeText as BalanceScope) : "CUSTOMERS";
  const rows = await balancesByScope(scope, { from: businessDay(from), to: businessDay(to) });
  const sum = (pick: (row: (typeof rows)[number]) => Decimal) =>
    rows.reduce((total, row) => total.add(pick(row)), new Decimal(0)).toFixed(2);
  const party = scope === "CUSTOMERS" || scope === "SUPPLIERS";
  const table: ReportRow[] = [
    ...rows.map((row): ReportRow => ({
      cells: {
        code: row.code,
        name: row.name,
        city: row.city,
        opening: row.opening.toFixed(2),
        debit: row.debit.toFixed(2),
        credit: row.credit.toFixed(2),
        balance: row.balance.toFixed(2),
      },
      href:
        scope === "CUSTOMERS"
          ? `/sales/customers/${row.id}/statement`
          : scope === "SUPPLIERS"
            ? `/purchasing/suppliers/${row.id}/statement`
            : `/accounting/general-ledger?accountId=${row.id}&from=${from}&to=${to}`,
    })),
    {
      kind: "total",
      label: "Grand total",
      cells: {
        opening: sum((row) => row.opening),
        debit: sum((row) => row.debit),
        credit: sum((row) => row.credit),
        balance: sum((row) => row.balance),
      },
    },
  ];
  return (
    <ReportPage
      description="Every customer, supplier or account of one type: opening balance before the period, debits and credits in it, and the closing balance. Credit balances are shown in brackets (a customer in advance, or what we owe a supplier)."
      filters={[
        {
          kind: "select",
          name: "scope",
          label: "Account type",
          value: scope,
          options: Object.entries(SCOPES).map(([value, label]) => ({ value, label })),
        },
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
      ]}
      title={`Balances — ${SCOPES[scope]}`}
    >
      <ReportTable
        columns={[
          { key: "code", label: party ? "Code" : "A/C" },
          { key: "name", label: "Particulars" },
          ...(party ? [{ key: "city", label: "City" }] : []),
          { key: "opening", label: "Opening", format: "signed" },
          { key: "debit", label: "Debit", format: "money" },
          { key: "credit", label: "Credit", format: "money" },
          { key: "balance", label: "Balance", format: "signed" },
        ]}
        rows={table}
      />
    </ReportPage>
  );
}
