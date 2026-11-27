import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  SummaryTiles,
  dateParam,
  formatCell,
  textParam,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { startOfFactoryLocalDay } from "@/server/reports/report-dates";
import { LEDGER_FILTERS, stockLedger, type LedgerFilter } from "@/server/reports/stock-reports";
import { endOfFactoryLocalDay, todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;
const FILTER_LABELS: Record<LedgerFilter, string> = {
  ALL: "All movements",
  PURCHASES: "Purchases",
  SALES: "Sales",
  SALES_RETURNS: "Sales returns",
  PURCHASE_RETURNS: "Purchase returns",
  PRODUCTION: "Production and consumption",
};

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("inventory.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const itemId = textParam(params.itemId);
  const filterText = textParam(params.filter) as LedgerFilter;
  const filter: LedgerFilter = filterText in LEDGER_FILTERS ? filterText : "ALL";
  const [items, ledger] = await Promise.all([
    prisma.item.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true },
      orderBy: [{ itemType: "asc" }, { code: "asc" }],
      take: 2000,
    }),
    itemId
      ? stockLedger({
          itemId,
          from: startOfFactoryLocalDay(from),
          to: endOfFactoryLocalDay(to),
          filter,
        })
      : Promise.resolve(null),
  ]);
  const rows: ReportRow[] = ledger
    ? [
        {
          cells: { date: "", type: "Opening balance", balance: ledger.opening },
          tone: "muted",
        },
        ...ledger.rows.map((row): ReportRow => ({
          cells: {
            date: row.date,
            type: row.type,
            number: row.number,
            narration: row.narration,
            in: row.in,
            out: row.out,
            balance: row.balance,
            value: row.value,
          },
          tone: new Decimal(row.balance).isNegative() ? "warning" : undefined,
        })),
        {
          kind: "total",
          label: "Total",
          cells: {
            in: sum(ledger.rows.map((row) => row.in)),
            out: sum(ledger.rows.map((row) => row.out)),
            balance: ledger.closing,
          },
        },
      ]
    : [];
  return (
    <ReportPage
      description="Every owned-stock movement of one product: opening balance, then each purchase, production, consumption, sale and return with the running balance."
      filters={[
        {
          kind: "select",
          name: "itemId",
          label: "Product",
          value: itemId,
          emptyLabel: "Choose a product",
          options: items.map((item) => ({ value: item.id, label: `${item.code} — ${item.name}` })),
        },
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
        {
          kind: "select",
          name: "filter",
          label: "Show",
          value: filter,
          options: Object.entries(FILTER_LABELS).map(([value, label]) => ({ value, label })),
        },
      ]}
      summary={
        ledger ? (
          <SummaryTiles
            items={[
              ["Product", `${ledger.item.code} — ${ledger.item.name}`],
              [
                "Unit",
                ledger.item.unit +
                  (ledger.item.piecesPerCarton
                    ? `, ${ledger.item.piecesPerCarton} per carton`
                    : ""),
              ],
              ["Opening", `${formatCell(ledger.opening, "qty")} ${ledger.item.unit}`],
              ["Closing", `${formatCell(ledger.closing, "qty")} ${ledger.item.unit}`],
            ]}
          />
        ) : null
      }
      title="Single Product Stock Ledger"
    >
      {ledger ? (
        <ReportTable
          columns={[
            { key: "date", label: "Date", format: "date" },
            { key: "type", label: "Type" },
            { key: "number", label: "Document" },
            { key: "narration", label: "Narration" },
            { key: "in", label: "In", format: "qty" },
            { key: "out", label: "Out", format: "qty" },
            { key: "balance", label: "Balance", format: "qty" },
            { key: "value", label: "Value (Rs)", format: "signed" },
          ]}
          rows={rows}
        />
      ) : (
        <p className="text-sm text-[var(--muted)]">Choose a product to see its ledger.</p>
      )}
    </ReportPage>
  );
}

function sum(values: readonly string[]) {
  return values.reduce((total, value) => total.add(value || "0"), new Decimal(0)).toFixed();
}
