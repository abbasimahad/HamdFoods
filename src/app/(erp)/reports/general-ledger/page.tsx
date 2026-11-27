import {
  ReportPage,
  ReportTable,
  dateParam,
  textParam,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { generalLedgerRange } from "@/server/reports/finance-reports";
import { businessDay } from "@/server/reports/report-dates";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const accounts = await prisma.accountingAccount.findMany({
    select: { code: true, name: true },
    orderBy: { code: "asc" },
  });
  const fromCode = textParam(params.fromCode) || accounts[0]?.code || "";
  const toCode = textParam(params.toCode) || fromCode;
  const ledgers = fromCode
    ? await generalLedgerRange({ fromCode, toCode, from: businessDay(from), to: businessDay(to) })
    : [];
  const rows: ReportRow[] = ledgers.flatMap((account): ReportRow[] => [
    { kind: "group", label: `A/C ${account.code} — ${account.name}` },
    {
      cells: { date: "", narration: "Opening balance", balance: account.opening.toFixed(2) },
      tone: "muted",
    },
    ...account.entries.map((entry): ReportRow => ({
      cells: {
        date: entry.date,
        voucher: entry.sourceNumber ?? entry.journalNumber,
        journal: entry.journalNumber,
        type: entry.type,
        narration: entry.narration,
        debit: entry.debit.isZero() ? "" : entry.debit.toFixed(2),
        credit: entry.credit.isZero() ? "" : entry.credit.toFixed(2),
        balance: entry.balance.toFixed(2),
      },
      href: `/accounting/journals/${entry.journalId}`,
    })),
    {
      kind: "subtotal",
      label: "Total",
      cells: {
        debit: account.debit.toFixed(2),
        credit: account.credit.toFixed(2),
        balance: account.closing.toFixed(2),
      },
    },
  ]);
  const options = accounts.map((row) => ({ value: row.code, label: `${row.code} — ${row.name}` }));
  return (
    <ReportPage
      description="Detail ledger for one account or a range of account codes: opening balance, then every posted line with its voucher, type and narration, a running balance (credit balances in brackets) and totals."
      filters={[
        { kind: "select", name: "fromCode", label: "Starting account", value: fromCode, options },
        { kind: "select", name: "toCode", label: "Ending account", value: toCode, options },
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
      ]}
      title="General Ledger (detail)"
    >
      <ReportTable
        columns={[
          { key: "date", label: "Date", format: "date" },
          { key: "voucher", label: "V.No" },
          { key: "journal", label: "Journal" },
          { key: "type", label: "Type" },
          { key: "narration", label: "Narration" },
          { key: "debit", label: "Debit", format: "money" },
          { key: "credit", label: "Credit", format: "money" },
          { key: "balance", label: "Balance", format: "signed" },
        ]}
        empty="No posted lines for these accounts and dates."
        rows={rows}
      />
    </ReportPage>
  );
}
