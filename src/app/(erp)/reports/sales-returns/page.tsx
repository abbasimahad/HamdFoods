import { plainWords } from "@/components/ui/plain-words";
import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  dateParam,
  textParam,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { endOfFactoryLocalDay, todayInFactoryTimeZone } from "@/server/shared/factory-local-time";
import { startOfFactoryLocalDay } from "@/server/reports/report-dates";
import { salesReturnLines } from "@/server/reports/sales-reports";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("sales.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const customerId = textParam(params.customerId) || undefined;
  const [lines, customers] = await Promise.all([
    salesReturnLines({
      from: startOfFactoryLocalDay(from),
      to: endOfFactoryLocalDay(to),
      customerId,
    }),
    prisma.customer.findMany({
      select: { id: true, code: true, name: true },
      orderBy: { name: "asc" },
      take: 3000,
    }),
  ]);
  const rows: ReportRow[] = [];
  let customer = "";
  let subtotal = new Decimal(0);
  let subtotalPieces = new Decimal(0);
  let total = new Decimal(0);
  let totalPieces = new Decimal(0);
  const flush = () => {
    if (customer)
      rows.push({
        kind: "subtotal",
        label: "Sub total",
        cells: { qty: subtotalPieces.toFixed(), amount: subtotal.toFixed(2) },
      });
  };
  for (const line of lines) {
    if (line.customerId !== customer) {
      flush();
      customer = line.customerId;
      subtotal = new Decimal(0);
      subtotalPieces = new Decimal(0);
      rows.push({
        kind: "group",
        label: `${line.customerName}${line.city ? `, ${line.city}` : ""}`,
      });
    }
    subtotal = subtotal.add(line.amount ?? 0);
    subtotalPieces = subtotalPieces.add(line.pieces);
    total = total.add(line.amount ?? 0);
    totalPieces = totalPieces.add(line.pieces);
    rows.push({
      cells: {
        number: line.returnNumber,
        date: line.date,
        product: `${line.itemCode} — ${line.itemName}`,
        pack: line.pack,
        qty: line.pieces.toFixed(),
        reason: plainWords(line.reason).toLowerCase(),
        outcome: plainWords(line.outcome).toLowerCase(),
        type: line.type === "DISPATCH_REFUSAL" ? "Refused at delivery" : "Invoiced return",
        amount: line.amount,
      },
      href: `/sales/returns/${line.returnId}`,
    });
  }
  flush();
  if (lines.length)
    rows.push({
      kind: "total",
      label: "Total",
      cells: { qty: totalPieces.toFixed(), amount: total.toFixed(2) },
    });
  return (
    <ReportPage
      description="Completed sales returns grouped by customer, with the inspection outcome (resale, reprocess, damaged...) of each line. Amounts are the credit given, excluding tax."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
        {
          kind: "select",
          name: "customerId",
          label: "Customer",
          value: customerId ?? "",
          emptyLabel: "All customers",
          options: customers.map((row) => ({ value: row.id, label: `${row.name} (${row.code})` })),
        },
      ]}
      title="Sales Returns"
    >
      <ReportTable
        columns={[
          { key: "number", label: "Return" },
          { key: "date", label: "Date", format: "date" },
          { key: "product", label: "Product" },
          { key: "pack", label: "Pack", format: "qty" },
          { key: "qty", label: "Qty (pcs)", format: "qty" },
          { key: "reason", label: "Reason" },
          { key: "outcome", label: "Inspection" },
          { key: "type", label: "Type" },
          { key: "amount", label: "Amount", format: "money" },
        ]}
        rows={rows}
      />
    </ReportPage>
  );
}
