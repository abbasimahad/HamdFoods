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
import { businessDay } from "@/server/reports/report-dates";
import {
  addFact,
  emptyTotals,
  groupFacts,
  invoiceHeaders,
  salesFacts,
  type SalesLineFact,
  type SalesTotals,
} from "@/server/reports/sales-reports";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;
const VIEWS = {
  invoices: "Customer-wise sales invoices",
  customers: "By customer (consolidated)",
  products: "By product (consolidated)",
  "customer-invoices": "Customer / invoice wise (with returns)",
  activity: "Single product sale activity",
} as const;
type View = keyof typeof VIEWS;

const MONEY = "money" as const;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("sales.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const viewText = textParam(params.view);
  const view: View = viewText in VIEWS ? (viewText as View) : "invoices";
  const customerId = textParam(params.customerId) || undefined;
  const itemId = textParam(params.itemId) || undefined;
  const filter = { from: businessDay(from), to: businessDay(to), customerId, itemId };
  const [facts, headers, customers, items] = await Promise.all([
    salesFacts(filter),
    view === "invoices" ? invoiceHeaders(filter) : Promise.resolve(null),
    prisma.customer.findMany({
      select: { id: true, code: true, name: true },
      orderBy: { name: "asc" },
      take: 3000,
    }),
    prisma.item.findMany({
      where: { itemType: "FINISHED_GOOD" },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
      take: 3000,
    }),
  ]);
  const grand = facts.reduce((totals, fact) => addFact(totals, fact), emptyTotals());
  const { columns, rows } = build(view, facts, headers, grand);
  return (
    <ReportPage
      description="Sales from posted invoices and completed invoiced returns. Gross is before scheme and discount; net is after scheme, discount and returns, excluding sales tax."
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
          name: "customerId",
          label: "Customer",
          value: customerId ?? "",
          emptyLabel: "All customers",
          options: customers.map((row) => ({ value: row.id, label: `${row.name} (${row.code})` })),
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
            ["Gross sales", formatCell(grand.gross.toFixed(2), "money")],
            ["Scheme + discount", formatCell(grand.scheme.add(grand.discount).toFixed(2), "money")],
            ["Returns", formatCell(grand.returns.toFixed(2), "money")],
            ["Net sales", formatCell(grand.net.toFixed(2), "money")],
          ]}
        />
      }
      title={`Sales Report — ${VIEWS[view]}`}
    >
      <ReportTable columns={columns} rows={rows} />
    </ReportPage>
  );
}

function amounts(totals: SalesTotals) {
  return {
    gross: totals.gross.toFixed(2),
    scheme: totals.scheme.toFixed(2),
    discount: totals.discount.toFixed(2),
    returns: totals.returns.toFixed(2),
    net: totals.net.toFixed(2),
  };
}

const AMOUNT_COLUMNS: ReportColumn[] = [
  { key: "gross", label: "Gross", format: MONEY },
  { key: "discount", label: "Discount", format: MONEY },
  { key: "scheme", label: "Scheme", format: MONEY },
  { key: "returns", label: "Returns", format: MONEY },
  { key: "net", label: "Net sales", format: MONEY },
];

function build(
  view: View,
  facts: readonly SalesLineFact[],
  headers: Awaited<ReturnType<typeof invoiceHeaders>> | null,
  grand: SalesTotals,
): { columns: ReportColumn[]; rows: ReportRow[] } {
  if (view === "customers") {
    const groups = [...groupFacts(facts, (fact) => fact.customerId).values()].sort((a, b) =>
      a.first.customerName.localeCompare(b.first.customerName),
    );
    return {
      columns: [
        { key: "code", label: "Code" },
        { key: "customer", label: "Customer" },
        { key: "city", label: "City" },
        ...AMOUNT_COLUMNS,
      ],
      rows: [
        ...groups.map(({ first, totals }): ReportRow => ({
          cells: {
            code: first.customerCode,
            customer: first.customerName,
            city: first.city,
            ...amounts(totals),
          },
          href: `/sales/customers/${first.customerId}`,
        })),
        { kind: "total", label: "Total", cells: amounts(grand) },
      ],
    };
  }
  if (view === "products") {
    const groups = [...groupFacts(facts, (fact) => fact.itemId).values()].sort((a, b) =>
      a.first.itemCode.localeCompare(b.first.itemCode),
    );
    return {
      columns: [
        { key: "code", label: "SKU" },
        { key: "product", label: "Product" },
        { key: "pack", label: "Pack", format: "qty" },
        { key: "group", label: "Group" },
        { key: "qty", label: "Qty (pcs)", format: "qty" },
        ...AMOUNT_COLUMNS,
      ],
      rows: [
        ...groups.map(({ first, totals }): ReportRow => ({
          cells: {
            code: first.itemCode,
            product: first.itemName,
            pack: first.pack,
            group: first.groupName,
            qty: totals.pieces.toFixed(),
            ...amounts(totals),
          },
        })),
        {
          kind: "total",
          label: "Total",
          cells: { qty: grand.pieces.toFixed(), ...amounts(grand) },
        },
      ],
    };
  }
  if (view === "customer-invoices") {
    const documents = [
      ...groupFacts(facts, (fact) => `${fact.kind}:${fact.documentId}`).values(),
    ].sort(
      (a, b) =>
        a.first.customerName.localeCompare(b.first.customerName) ||
        a.first.date.getTime() - b.first.date.getTime() ||
        a.first.documentNumber.localeCompare(b.first.documentNumber),
    );
    const rows: ReportRow[] = [];
    let customer = "";
    let subtotal = emptyTotals();
    const flush = () => {
      if (customer) rows.push({ kind: "subtotal", label: "Sub total", cells: amounts(subtotal) });
    };
    for (const { first, totals } of documents) {
      if (first.customerId !== customer) {
        flush();
        customer = first.customerId;
        subtotal = emptyTotals();
        rows.push({ kind: "group", label: `${first.customerName} (${first.customerCode})` });
      }
      for (const key of Object.keys(subtotal) as (keyof SalesTotals)[])
        subtotal[key] = subtotal[key].add(totals[key]);
      rows.push({
        cells: {
          dispatch: first.dispatchNumber,
          document: first.documentNumber,
          date: first.date,
          ...amounts(totals),
        },
        href:
          first.kind === "SALE"
            ? `/sales/invoices/${first.documentId}`
            : `/sales/returns/${first.documentId}`,
        tone: first.kind === "RETURN" ? "warning" : undefined,
      });
    }
    flush();
    rows.push({ kind: "total", label: "Total", cells: amounts(grand) });
    return {
      columns: [
        { key: "dispatch", label: "Dispatch (gate pass)" },
        { key: "document", label: "Invoice / return" },
        { key: "date", label: "Date", format: "date" },
        ...AMOUNT_COLUMNS,
      ],
      rows,
    };
  }
  if (view === "activity") {
    const sorted = [...facts].sort(
      (a, b) =>
        a.date.getTime() - b.date.getTime() || a.documentNumber.localeCompare(b.documentNumber),
    );
    return {
      columns: [
        { key: "date", label: "Date", format: "date" },
        { key: "dispatch", label: "Gate pass" },
        { key: "document", label: "Document" },
        { key: "customer", label: "Customer" },
        { key: "city", label: "City" },
        { key: "product", label: "Product" },
        { key: "pack", label: "Pack", format: "qty" },
        { key: "qty", label: "Qty (pcs)", format: "qty" },
        { key: "rate", label: "Rate / ctn", format: MONEY },
        { key: "gross", label: "Gross", format: MONEY },
        { key: "discount", label: "Discount", format: MONEY },
        { key: "scheme", label: "Scheme", format: MONEY },
        { key: "returnQty", label: "Return qty", format: "qty" },
        { key: "returns", label: "Return value", format: MONEY },
        { key: "net", label: "Net value", format: MONEY },
      ],
      rows: [
        ...sorted.map((fact): ReportRow => {
          const sale = fact.kind === "SALE";
          return {
            cells: {
              date: fact.date,
              dispatch: fact.dispatchNumber,
              document: fact.documentNumber,
              customer: fact.customerName,
              city: fact.city,
              product: `${fact.itemCode} — ${fact.itemName}`,
              pack: fact.pack,
              qty: sale ? fact.pieces.toFixed() : "",
              rate: fact.cartonRate,
              gross: sale ? fact.gross.toFixed(2) : "",
              discount: sale ? fact.discount.toFixed(2) : "",
              scheme: sale ? fact.scheme.toFixed(2) : "",
              returnQty: sale ? "" : fact.pieces.negated().toFixed(),
              returns: sale ? "" : fact.net.negated().toFixed(2),
              net: fact.net.toFixed(2),
            },
            tone: sale ? undefined : "warning",
          };
        }),
        {
          kind: "total",
          label: "Total",
          cells: {
            qty: grand.pieces.toFixed(),
            returnQty: grand.returnPieces.toFixed(),
            ...amounts(grand),
          },
        },
      ],
    };
  }
  // Customer-wise sales invoices (ASI "Customer Wise Sales Invoices").
  const invoices = [...groupFacts(facts, (fact) => `${fact.kind}:${fact.documentId}`).values()]
    .filter(({ first }) => first.kind === "SALE")
    .sort(
      (a, b) =>
        a.first.customerName.localeCompare(b.first.customerName) ||
        a.first.documentNumber.localeCompare(b.first.documentNumber),
    );
  let freight = new Decimal(0);
  let receivable = new Decimal(0);
  let tax = new Decimal(0);
  const rows: ReportRow[] = invoices.map(({ first, totals }) => {
    const header = headers?.get(first.documentId);
    freight = freight.add(header?.freight ?? 0);
    receivable = receivable.add(header?.receivable ?? 0);
    tax = tax.add(totals.tax);
    return {
      cells: {
        invoice: first.documentNumber,
        dispatch: first.dispatchNumber,
        date: first.date,
        customer: `${first.customerName}${first.city ? `, ${first.city}` : ""}`,
        gross: totals.gross.toFixed(2),
        discount: totals.discount.toFixed(2),
        scheme: totals.scheme.toFixed(2),
        tax: totals.tax.toFixed(2),
        freight: header?.freight.toFixed(2) ?? "0",
        receivable: header?.receivable.toFixed(2) ?? "0",
      },
      href: `/sales/invoices/${first.documentId}`,
    };
  });
  const sales = invoices.reduce((totals, { totals: row }) => {
    totals.gross = totals.gross.add(row.gross);
    totals.discount = totals.discount.add(row.discount);
    totals.scheme = totals.scheme.add(row.scheme);
    return totals;
  }, emptyTotals());
  rows.push({
    kind: "total",
    label: "Total",
    cells: {
      gross: sales.gross.toFixed(2),
      discount: sales.discount.toFixed(2),
      scheme: sales.scheme.toFixed(2),
      tax: tax.toFixed(2),
      freight: freight.toFixed(2),
      receivable: receivable.toFixed(2),
    },
  });
  return {
    columns: [
      { key: "invoice", label: "Invoice" },
      { key: "dispatch", label: "Gate pass" },
      { key: "date", label: "Date", format: "date" },
      { key: "customer", label: "Customer" },
      { key: "gross", label: "Gross", format: MONEY },
      { key: "discount", label: "Discount", format: MONEY },
      { key: "scheme", label: "Scheme", format: MONEY },
      { key: "tax", label: "Sales tax", format: MONEY },
      { key: "freight", label: "Freight", format: MONEY },
      { key: "receivable", label: "Receivable", format: MONEY },
    ],
    rows,
  };
}
