import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  dateParam,
  textParam,
  type ReportColumn,
  type ReportRow,
} from "@/components/reports/report-kit";
import type { ItemType } from "@/generated/prisma/client";
import { requirePermission } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { STOCK_COLUMN_LABELS, STOCK_COLUMNS, stocksReport } from "@/server/reports/stock-reports";
import { endOfFactoryLocalDay, todayInFactoryTimeZone } from "@/server/shared/factory-local-time";
import { startOfFactoryLocalDay } from "@/server/reports/report-dates";

type Params = Record<string, string | string[] | undefined>;
const TYPES: readonly [ItemType, string][] = [
  ["RAW_MATERIAL", "Raw material"],
  ["PACKAGING_MATERIAL", "Packing material"],
  ["FINISHED_GOOD", "Finished goods"],
];

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("inventory.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const type = TYPES.find(([value]) => value === textParam(params.type))?.[0];
  const categoryId = textParam(params.categoryId) || undefined;
  const valueMode = textParam(params.mode) === "value";
  const [rows, categories] = await Promise.all([
    stocksReport({
      from: startOfFactoryLocalDay(from),
      to: endOfFactoryLocalDay(to),
      itemType: type,
      categoryId,
    }),
    prisma.itemCategory.findMany({
      where: type ? { itemType: type } : {},
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true },
    }),
  ]);
  const columns: ReportColumn[] = [
    { key: "code", label: "Code" },
    { key: "name", label: "Product" },
    ...(valueMode ? [] : [{ key: "unit", label: "Unit" }]),
    { key: "opening", label: "Opening", format: valueMode ? "money" : "qty" },
    ...STOCK_COLUMNS.map((key): ReportColumn => ({
      key,
      label: STOCK_COLUMN_LABELS[key],
      format: valueMode ? "money" : "qty",
    })),
    { key: "closing", label: "Closing", format: valueMode ? "money" : "qty" },
    ...(valueMode
      ? []
      : [
          { key: "damagedReturns", label: "Damaged returns", format: "qty" } as ReportColumn,
          { key: "notSaleable", label: "Not saleable", format: "qty" } as ReportColumn,
          { key: "unitCost", label: "Unit cost", format: "money" } as ReportColumn,
        ]),
    { key: "closingValue", label: "Closing value", format: "money" },
  ];
  const table: ReportRow[] = [];
  let group: string | null = null;
  let subtotal = new Decimal(0);
  let grand = new Decimal(0);
  const groupValues = () =>
    Object.fromEntries(STOCK_COLUMNS.map((key) => [key, new Decimal(0)])) as Record<
      string,
      Decimal
    >;
  let groupColumns = groupValues();
  const grandColumns = groupValues();
  let groupOpening = new Decimal(0);
  let grandOpening = new Decimal(0);
  const closeGroup = () => {
    if (group === null) return;
    table.push({
      kind: "subtotal",
      label: "Sub total",
      cells: {
        closingValue: subtotal.toFixed(2),
        ...(valueMode
          ? {
              opening: groupOpening.toFixed(2),
              closing: subtotal.toFixed(2),
              ...Object.fromEntries(
                STOCK_COLUMNS.map((key) => [key, groupColumns[key]!.toFixed(2)]),
              ),
            }
          : {}),
      },
    });
  };
  for (const row of rows) {
    const key = `${row.categoryCode} ${row.categoryName}`;
    if (key !== group) {
      closeGroup();
      group = key;
      subtotal = new Decimal(0);
      groupColumns = groupValues();
      groupOpening = new Decimal(0);
      table.push({ kind: "group", label: key });
    }
    subtotal = subtotal.add(row.closingValue);
    grand = grand.add(row.closingValue);
    groupOpening = groupOpening.add(row.openingValue);
    grandOpening = grandOpening.add(row.openingValue);
    for (const column of STOCK_COLUMNS) {
      groupColumns[column] = groupColumns[column]!.add(row.columnValues[column]);
      grandColumns[column] = grandColumns[column]!.add(row.columnValues[column]);
    }
    table.push({
      cells: valueMode
        ? {
            code: row.code,
            name: row.name,
            opening: row.openingValue,
            ...row.columnValues,
            closing: row.closingValue,
            closingValue: row.closingValue,
          }
        : {
            code: row.code,
            name: row.name,
            unit: row.unit,
            opening: row.opening,
            ...row.columns,
            closing: row.closing,
            damagedReturns: row.damagedReturns === "0" ? "" : row.damagedReturns,
            notSaleable: row.notSaleable === "0" ? "" : row.notSaleable,
            unitCost: row.unitCost,
            closingValue: row.closingValue,
          },
      href: `/reports/stock-ledger?itemId=${row.itemId}&from=${from}&to=${to}`,
      tone: new Decimal(row.closing).isNegative() ? "warning" : undefined,
    });
  }
  closeGroup();
  if (rows.length)
    table.push({
      kind: "total",
      label: "Total",
      cells: {
        closingValue: grand.toFixed(2),
        ...(valueMode
          ? {
              opening: grandOpening.toFixed(2),
              closing: grand.toFixed(2),
              ...Object.fromEntries(
                STOCK_COLUMNS.map((key) => [key, grandColumns[key]!.toFixed(2)]),
              ),
            }
          : {}),
      },
    });
  return (
    <ReportPage
      description="Opening, purchases, production, consumption, sales, returns, damage and closing stock for the period, grouped by product group. Quantities are in kg, litres or pieces; switch to values to see every column in rupees. Damaged returns are returned pieces inspected as damaged in the period; they are already in sales returns and closing stock, held aside as not saleable. Click a product for its stock ledger."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
        {
          kind: "select",
          name: "type",
          label: "Category",
          value: type ?? "",
          emptyLabel: "All categories",
          options: TYPES.map(([value, label]) => ({ value, label })),
        },
        {
          kind: "select",
          name: "categoryId",
          label: "Product group",
          value: categoryId ?? "",
          emptyLabel: "All groups",
          options: categories.map((row) => ({ value: row.id, label: `${row.code} ${row.name}` })),
        },
        {
          kind: "select",
          name: "mode",
          label: "Show",
          value: valueMode ? "value" : "qty",
          options: [
            { value: "qty", label: "Quantities" },
            { value: "value", label: "Values (Rs)" },
          ],
        },
      ]}
      title="Stocks Report"
    >
      <ReportTable columns={columns} rows={table} />
    </ReportPage>
  );
}
