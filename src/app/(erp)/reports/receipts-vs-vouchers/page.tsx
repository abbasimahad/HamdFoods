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
  MAX_AUDIT_RANGE,
  receiptsVsVouchers,
  recentReceiptRange,
} from "@/server/reports/audit-reports";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const fallback = (await recentReceiptRange()) ?? { from: 1, to: 50 };
  const from = whole(textParam(params.from)) ?? fallback.from;
  const to = whole(textParam(params.to)) ?? fallback.to;
  const report = await receiptsVsVouchers(from, to);
  const missing = report.rows.filter((row) => row.status === "MISSING").length;
  const duplicates = report.rows.filter((row) => row.status === "DUPLICATE").length;
  const rows: ReportRow[] = report.rows.flatMap((row): ReportRow[] =>
    row.entries.length
      ? row.entries.map((entry) => ({
          cells: {
            receipt: row.receiptNumber,
            date: entry.date,
            voucher: entry.voucherNumber,
            party: entry.party,
            narration: entry.narration,
            amount: entry.amount,
            status:
              row.status === "DUPLICATE"
                ? `${entry.documentStatus} — DUPLICATE`
                : entry.documentStatus,
          },
          href: entry.href,
          tone:
            row.status === "DUPLICATE" || entry.documentStatus !== "POSTED" ? "warning" : undefined,
        }))
      : [
          {
            cells: { receipt: row.receiptNumber, status: "MISSING — slip not entered" },
            tone: "warning",
          },
        ],
  );
  rows.push({ kind: "total", label: "Total (posted)", cells: { amount: report.total } });
  return (
    <ReportPage
      description="Every receipt-book slip in the range with the receipt voucher that used it. Missing slips (unused, cancelled or lost) and slips used twice are highlighted."
      filters={[
        {
          kind: "number",
          name: "from",
          label: "Starting receipt no.",
          value: String(report.start),
        },
        { kind: "number", name: "to", label: "Ending receipt no.", value: String(report.end) },
      ]}
      summary={
        <SummaryTiles
          items={[
            ["Slips in range", String(report.rows.length)],
            ["Missing slips", String(missing)],
            ["Duplicate slips", String(duplicates)],
            ["Posted amount", formatCell(report.total, "money")],
          ]}
        />
      }
      title="Receipts vs Vouchers"
    >
      {report.tooWide ? (
        <p className="mb-4 text-sm text-red-700">
          Choose a range of at most {MAX_AUDIT_RANGE.toLocaleString()} receipt numbers.
        </p>
      ) : null}
      <ReportTable
        columns={[
          { key: "receipt", label: "Receipt no." },
          { key: "date", label: "Date", format: "date" },
          { key: "voucher", label: "Voucher" },
          { key: "party", label: "Customer" },
          { key: "narration", label: "Narration" },
          { key: "amount", label: "Amount", format: "money" },
          { key: "status", label: "Status" },
        ]}
        rows={report.tooWide ? [] : rows}
      />
    </ReportPage>
  );
}

function whole(value: string) {
  return /^\d{1,12}$/.test(value) ? Number(value) : null;
}
