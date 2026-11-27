import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  SummaryTiles,
  dateParam,
  formatCell,
  textParam,
  type ReportColumn,
  type ReportRow,
} from "@/components/reports/report-kit";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { startOfFactoryLocalDay } from "@/server/reports/report-dates";
import { purchaseFacts, type PurchaseFact } from "@/server/reports/purchase-reports";
import { endOfFactoryLocalDay, todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;
const VIEWS = {
  detail: "Purchase detail",
  invoices: "Invoice-wise summary (by date)",
  products: "Product-wise summary (raw / packing)",
  product: "Single product detail",
} as const;
type View = keyof typeof VIEWS;
const MONEY = "money" as const;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("purchasing.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const viewText = textParam(params.view);
  const view: View = viewText in VIEWS ? (viewText as View) : "invoices";
  const supplierId = textParam(params.supplierId) || undefined;
  const itemId = textParam(params.itemId) || undefined;
  const [facts, suppliers, items] = await Promise.all([
    purchaseFacts({
      from: startOfFactoryLocalDay(from),
      to: endOfFactoryLocalDay(to),
      supplierId,
      itemId,
    }),
    prisma.supplier.findMany({
      select: { id: true, code: true, name: true },
      orderBy: { name: "asc" },
      take: 3000,
    }),
    prisma.item.findMany({
      where: { itemType: { in: ["RAW_MATERIAL", "PACKAGING_MATERIAL"] } },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
      take: 3000,
    }),
  ]);
  const total = sum(facts);
  const { columns, rows } = build(view, facts, total);
  return (
    <ReportPage
      description="Purchases from posted goods receipts, valued at the purchase-order price for the quantity received. Quantities in kg, litres or pieces."
      filters={[
        {
          kind: "select",
          name: "view",
          label: "Report",
          value: view,
          options: Object.entries(VIEWS).map(([value, label]) => ({ value, label })),
        },
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
        {
          kind: "select",
          name: "supplierId",
          label: "Supplier",
          value: supplierId ?? "",
          emptyLabel: "All suppliers",
          options: suppliers.map((row) => ({ value: row.id, label: `${row.name} (${row.code})` })),
        },
        {
          kind: "select",
          name: "itemId",
          label: "Product",
          value: itemId ?? "",
          emptyLabel: "All products",
          options: items.map((row) => ({ value: row.id, label: `${row.code} — ${row.name}` })),
        },
      ]}
      summary={
        <SummaryTiles
          items={[
            ["Receipts", String(new Set(facts.map((fact) => fact.receiptId)).size)],
            ["Gross", formatCell(total.gross.toFixed(2), MONEY)],
            ["Discount", formatCell(total.discount.toFixed(2), MONEY)],
            ["Net value", formatCell(total.net.toFixed(2), MONEY)],
          ]}
        />
      }
      title={`Purchase Reports — ${VIEWS[view]}`}
    >
      {view === "product" && !itemId ? (
        <p className="mb-3 text-sm text-[var(--muted)]">Choose a product to see its purchases.</p>
      ) : null}
      <ReportTable columns={columns} rows={rows} />
    </ReportPage>
  );
}

type Totals = { quantity: Decimal; gross: Decimal; discount: Decimal; tax: Decimal; net: Decimal };
function sum(facts: readonly PurchaseFact[]): Totals {
  return facts.reduce(
    (total, fact) => ({
      quantity: total.quantity.add(fact.quantity),
      gross: total.gross.add(fact.gross),
      discount: total.discount.add(fact.discount),
      tax: total.tax.add(fact.tax),
      net: total.net.add(fact.net),
    }),
    {
      quantity: new Decimal(0),
      gross: new Decimal(0),
      discount: new Decimal(0),
      tax: new Decimal(0),
      net: new Decimal(0),
    },
  );
}
function money(totals: Totals) {
  return {
    gross: totals.gross.toFixed(2),
    discount: totals.discount.toFixed(2),
    tax: totals.tax.toFixed(2),
    net: totals.net.toFixed(2),
  };
}
const AMOUNTS: ReportColumn[] = [
  { key: "gross", label: "Gross", format: MONEY },
  { key: "discount", label: "Discount", format: MONEY },
  { key: "tax", label: "Tax", format: MONEY },
  { key: "net", label: "Net value", format: MONEY },
];

function build(
  view: View,
  facts: readonly PurchaseFact[],
  total: Totals,
): { columns: ReportColumn[]; rows: ReportRow[] } {
  if (view === "invoices") {
    const byReceipt = new Map<string, PurchaseFact[]>();
    for (const fact of facts)
      byReceipt.set(fact.receiptId, [...(byReceipt.get(fact.receiptId) ?? []), fact]);
    const rows: ReportRow[] = [];
    let day = "";
    let dayFacts: PurchaseFact[] = [];
    const flush = () => {
      if (day) rows.push({ kind: "subtotal", label: "Sub total", cells: money(sum(dayFacts)) });
    };
    for (const lines of byReceipt.values()) {
      const first = lines[0]!;
      const key = first.date.toISOString().slice(0, 10);
      if (key !== day) {
        flush();
        day = key;
        dayFacts = [];
        rows.push({ kind: "group", label: formatCell(first.date, "date") });
      }
      dayFacts.push(...lines);
      rows.push({
        cells: {
          receipt: first.receiptNumber,
          supplierInvoice: first.supplierDeliveryNumber,
          order: first.orderNumber,
          supplier: first.supplierName,
          ...money(sum(lines)),
        },
        href: `/purchasing/goods-receiving/${first.receiptId}`,
      });
    }
    flush();
    rows.push({ kind: "total", label: "Grand total", cells: money(total) });
    return {
      columns: [
        { key: "receipt", label: "GRN" },
        { key: "supplierInvoice", label: "Supplier delivery no." },
        { key: "order", label: "PO" },
        { key: "supplier", label: "Supplier" },
        ...AMOUNTS,
      ],
      rows,
    };
  }
  if (view === "products") {
    const rows: ReportRow[] = [];
    for (const [type, label] of [
      ["RAW_MATERIAL", "Raw material"],
      ["PACKAGING_MATERIAL", "Packing material"],
      ["FINISHED_GOOD", "Purchased finished goods"],
    ] as const) {
      const ofType = facts.filter((fact) => fact.itemType === type);
      if (!ofType.length) continue;
      rows.push({ kind: "group", label });
      const byItem = new Map<string, PurchaseFact[]>();
      for (const fact of ofType)
        byItem.set(fact.itemId, [...(byItem.get(fact.itemId) ?? []), fact]);
      for (const lines of [...byItem.values()].sort((a, b) =>
        a[0]!.itemName.localeCompare(b[0]!.itemName),
      )) {
        const totals = sum(lines);
        rows.push({
          cells: {
            code: lines[0]!.itemCode,
            product: lines[0]!.itemName,
            unit: lines[0]!.unit,
            rate: totals.quantity.isZero() ? "" : totals.gross.div(totals.quantity).toFixed(4),
            qty: totals.quantity.toFixed(),
            ...money(totals),
          },
        });
      }
      rows.push({ kind: "subtotal", label: "Sub total", cells: money(sum(ofType)) });
    }
    rows.push({ kind: "total", label: "Grand total", cells: money(total) });
    return {
      columns: [
        { key: "code", label: "Code" },
        { key: "product", label: "Particulars" },
        { key: "unit", label: "Unit" },
        { key: "rate", label: "Avg rate", format: MONEY },
        { key: "qty", label: "Qty", format: "qty" },
        ...AMOUNTS,
      ],
      rows,
    };
  }
  // Detail and single-product detail: one row per receipt line.
  return {
    columns: [
      { key: "date", label: "Date", format: "date" },
      { key: "receipt", label: "GRN" },
      { key: "supplier", label: "Supplier" },
      { key: "product", label: "Product" },
      { key: "unit", label: "Unit" },
      { key: "qty", label: "Qty", format: "qty" },
      { key: "rate", label: "Rate", format: MONEY },
      ...AMOUNTS,
    ],
    rows: [
      ...facts.map((fact): ReportRow => ({
        cells: {
          date: fact.date,
          receipt: fact.receiptNumber,
          supplier: fact.supplierName,
          product: `${fact.itemCode} — ${fact.itemName}`,
          unit: fact.unit,
          qty: fact.quantity.toFixed(),
          rate: fact.quantity.isZero() ? "" : fact.gross.div(fact.quantity).toFixed(4),
          ...money(sum([fact])),
        },
        href: `/purchasing/goods-receiving/${fact.receiptId}`,
      })),
      {
        kind: "total",
        label: "Total",
        cells: {
          ...(view === "product" ? { qty: total.quantity.toFixed() } : {}),
          ...money(total),
        },
      },
    ],
  };
}
