import {
  ReportPage,
  ReportTable,
  SummaryTiles,
  formatCell,
  textParam,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import {
  gatePassVsInvoices,
  MAX_AUDIT_RANGE,
  recentDispatchRange,
} from "@/server/reports/audit-reports";

type Params = Record<string, string | string[] | undefined>;

const STATUS_LABEL = {
  INVOICED: "Invoiced",
  NOT_INVOICED: "Not invoiced yet",
  CANCELLED: "Dispatch cancelled",
  MISSING: "Number not used",
} as const;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("sales.view");
  const params = await searchParams;
  const fallback = (await recentDispatchRange()) ?? {
    year: new Date().getUTCFullYear(),
    from: 1,
    to: 50,
  };
  const year = whole(textParam(params.year)) ?? fallback.year;
  const from = whole(textParam(params.from)) ?? fallback.from;
  const to = whole(textParam(params.to)) ?? fallback.to;
  const report = await gatePassVsInvoices(year, from, to);
  const count = (status: keyof typeof STATUS_LABEL) =>
    String(report.rows.filter((row) => row.status === status).length);
  const rows: ReportRow[] = report.rows.flatMap((row): ReportRow[] => {
    const base = {
      sequence: row.sequence,
      dispatch: row.dispatch?.number,
      date: row.dispatch?.date,
      customer: row.dispatch?.customer,
      gatePass: row.dispatch?.gatePassReference,
    };
    const tone = row.status === "INVOICED" ? undefined : ("warning" as const);
    const href = row.dispatch ? `/sales/dispatches/${row.dispatch.id}` : undefined;
    if (!row.invoices.length)
      return [
        { cells: { ...base, status: STATUS_LABEL[row.status] }, tone, ...(href ? { href } : {}) },
      ];
    return row.invoices.map((invoice) => ({
      cells: {
        ...base,
        invoice: invoice.number,
        amount: invoice.amount,
        status: invoice.status === "POSTED" ? STATUS_LABEL.INVOICED : `Invoice ${invoice.status}`,
      },
      ...(href ? { href } : {}),
    }));
  });
  rows.push({ kind: "total", label: "Total (posted invoices)", cells: { amount: report.total } });
  return (
    <ReportPage
      description="Every dispatch (gate pass) number in the range with the invoice raised against it. Dispatches not yet invoiced, cancelled dispatches and unused numbers are highlighted."
      filters={[
        { kind: "number", name: "year", label: "Year", value: String(year) },
        {
          kind: "number",
          name: "from",
          label: "Starting dispatch no.",
          value: String(report.start),
        },
        { kind: "number", name: "to", label: "Ending dispatch no.", value: String(report.end) },
      ]}
      summary={
        <SummaryTiles
          items={[
            ["Invoiced", count("INVOICED")],
            ["Not invoiced", count("NOT_INVOICED")],
            ["Cancelled / unused", String(Number(count("CANCELLED")) + Number(count("MISSING")))],
            ["Posted invoice value", formatCell(report.total, "money")],
          ]}
        />
      }
      title="Gate Pass vs Invoices"
    >
      {report.tooWide ? (
        <p className="mb-4 text-sm text-red-700">
          Choose a range of at most {MAX_AUDIT_RANGE.toLocaleString()} dispatch numbers.
        </p>
      ) : null}
      <ReportTable
        columns={[
          { key: "dispatch", label: "Dispatch (gate pass)" },
          { key: "date", label: "Date", format: "date" },
          { key: "customer", label: "Customer" },
          { key: "gatePass", label: "Manual gate pass ref." },
          { key: "invoice", label: "Invoice" },
          { key: "amount", label: "Amount", format: "money" },
          { key: "status", label: "Status" },
        ]}
        rows={report.tooWide ? [] : rows}
      />
    </ReportPage>
  );
}

function whole(value: string) {
  return /^\d{1,9}$/.test(value) ? Number(value) : null;
}
