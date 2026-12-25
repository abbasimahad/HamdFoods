import "server-only";

import Decimal from "decimal.js";
import type { InventoryValuationEntryType, ItemType } from "@/generated/prisma/client";

import { prisma } from "@/server/db/prisma";

/**
 * ASI parity (T7): the period Stocks Report and the Single Product Stock Ledger.
 *
 * Both are built on FINAL inventory valuation entries, the one record per owned-stock change
 * that carries the business-dated effective instant, the exact quantity and the exact value.
 * Status moves (reservations, dispatch in transit, quality hold) do not change owned stock and
 * are not listed, so closing quantity and closing value always agree with Inventory Valuation
 * and with the inventory GL accounts.
 */

export const STOCK_COLUMNS = [
  "purchases",
  "purchaseReturns",
  "produced",
  "consumed",
  "sales",
  "salesReturns",
  "writeOffs",
  "adjustments",
] as const;
export type StockColumn = (typeof STOCK_COLUMNS)[number];

export const STOCK_COLUMN_LABELS: Record<StockColumn, string> = {
  purchases: "Purchases",
  purchaseReturns: "Purchase returns",
  produced: "Produced",
  consumed: "Consumed",
  sales: "Sales",
  salesReturns: "Sales returns",
  writeOffs: "Damage / write-off",
  adjustments: "Adjustments",
};

const COLUMN_OF: Record<InventoryValuationEntryType, StockColumn> = {
  PURCHASE_RECEIPT: "purchases",
  SUPPLIER_REPLACEMENT: "purchases",
  LANDED_COST: "purchases",
  PURCHASE_RETURN: "purchaseReturns",
  PRODUCTION_OUTPUT: "produced",
  REPROCESS_OUTPUT: "produced",
  PRODUCTION_CONSUMPTION: "consumed",
  PACKAGING_CONSUMPTION: "consumed",
  REPROCESS_CONSUMPTION: "consumed",
  SALES_OUT: "sales",
  SALES_RETURN: "salesReturns",
  INVENTORY_WRITE_OFF: "writeOffs",
  INVENTORY_WRITE_OFF_REVERSAL: "writeOffs",
  OPENING_BALANCE: "adjustments",
  ADJUSTMENT_IN: "adjustments",
  ADJUSTMENT_OUT: "adjustments",
  VALUATION_INITIALIZATION: "adjustments",
  COST_ADJUSTMENT: "adjustments",
};

export const ENTRY_TYPE_LABELS: Record<InventoryValuationEntryType, string> = {
  OPENING_BALANCE: "Opening stock",
  ADJUSTMENT_IN: "Adjustment in",
  ADJUSTMENT_OUT: "Adjustment out",
  PURCHASE_RECEIPT: "Purchase (GRN)",
  SUPPLIER_REPLACEMENT: "Supplier replacement",
  PURCHASE_RETURN: "Purchase return",
  LANDED_COST: "Landed cost",
  PRODUCTION_CONSUMPTION: "Batch consumption",
  PACKAGING_CONSUMPTION: "Packing consumption",
  PRODUCTION_OUTPUT: "Production",
  SALES_OUT: "Sale",
  SALES_RETURN: "Sales return",
  VALUATION_INITIALIZATION: "Valuation start",
  COST_ADJUSTMENT: "Cost adjustment",
  REPROCESS_OUTPUT: "Reprocess output",
  REPROCESS_CONSUMPTION: "Reprocess consumption",
  INVENTORY_WRITE_OFF: "Write-off",
  INVENTORY_WRITE_OFF_REVERSAL: "Write-off reversal",
};

/** Movement filters of the ASI single-product ledger. */
export const LEDGER_FILTERS = {
  ALL: null,
  PURCHASES: ["PURCHASE_RECEIPT", "SUPPLIER_REPLACEMENT"],
  SALES: ["SALES_OUT"],
  SALES_RETURNS: ["SALES_RETURN"],
  PURCHASE_RETURNS: ["PURCHASE_RETURN"],
  PRODUCTION: [
    "PRODUCTION_OUTPUT",
    "REPROCESS_OUTPUT",
    "PRODUCTION_CONSUMPTION",
    "PACKAGING_CONSUMPTION",
    "REPROCESS_CONSUMPTION",
  ],
} as const satisfies Record<string, readonly InventoryValuationEntryType[] | null>;
export type LedgerFilter = keyof typeof LEDGER_FILTERS;

/** Statuses that are owned stock but not saleable (ASI "Damage" column). */
const NOT_SALEABLE = ["DAMAGED", "EXPIRED", "SCRAP", "QUARANTINE", "REPROCESS"] as const;

export type StockReportRow = {
  itemId: string;
  code: string;
  name: string;
  unit: string;
  categoryCode: string;
  categoryName: string;
  opening: string;
  columns: Record<StockColumn, string>;
  closing: string;
  closingValue: string;
  openingValue: string;
  columnValues: Record<StockColumn, string>;
  unitCost: string | null;
  notSaleable: string;
  /** Returned pieces inspected as damaged in the period (ASI "Damage" column; already in stock). */
  damagedReturns: string;
};

/**
 * Display quantity. Stock is stored in the canonical unit -- grams for every mass item and
 * millilitres for every volume item, whether its stock unit is KG or G (L or ML) -- so both are
 * shown as kg (ltr). Piece items stay in pieces.
 */
export function displayUnit(code: string, symbol: string) {
  const upper = code.toUpperCase();
  if (upper === "G" || upper === "KG") return { factor: new Decimal(1000), label: "kg" };
  if (upper === "ML" || upper === "L") return { factor: new Decimal(1000), label: "ltr" };
  return { factor: new Decimal(1), label: symbol };
}

export async function stocksReport(input: {
  from: Date;
  to: Date;
  itemType?: ItemType | undefined;
  categoryId?: string | undefined;
}) {
  const itemWhere = {
    ...(input.itemType ? { itemType: input.itemType } : {}),
    ...(input.categoryId ? { categoryId: input.categoryId } : {}),
  };
  const [items, before, during, statusRows, damagedRows] = await Promise.all([
    prisma.item.findMany({
      where: itemWhere,
      include: { category: true, stockUnit: true },
      orderBy: [{ category: { code: "asc" } }, { code: "asc" }],
    }),
    prisma.inventoryValuationEntry.groupBy({
      by: ["itemId"],
      where: { state: "FINAL", effectiveAt: { lt: input.from }, item: itemWhere },
      _sum: { quantityEffect: true, valueDelta: true },
    }),
    prisma.inventoryValuationEntry.groupBy({
      by: ["itemId", "entryType"],
      where: {
        state: "FINAL",
        effectiveAt: { gte: input.from, lte: input.to },
        item: itemWhere,
      },
      _sum: { quantityEffect: true, valueDelta: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ["itemId"],
      where: {
        status: { in: [...NOT_SALEABLE] },
        postedAt: { lte: input.to },
        item: itemWhere,
      },
      _sum: { quantity: true },
    }),
    prisma.inventoryMovement.groupBy({
      by: ["itemId"],
      where: {
        movementType: "RETURN_TO_DAMAGED",
        status: "DAMAGED",
        postedAt: { gte: input.from, lte: input.to },
        item: itemWhere,
      },
      _sum: { quantity: true },
    }),
  ]);
  const damaged = new Map(damagedRows.map((row) => [row.itemId, row._sum.quantity]));
  const opening = new Map(before.map((row) => [row.itemId, row._sum]));
  const notSaleable = new Map(statusRows.map((row) => [row.itemId, row._sum.quantity]));
  const rows: StockReportRow[] = [];
  for (const item of items) {
    const unit = displayUnit(item.stockUnit.code, item.stockUnit.symbol);
    const columnQty = Object.fromEntries(
      STOCK_COLUMNS.map((key) => [key, new Decimal(0)]),
    ) as Record<StockColumn, Decimal>;
    const columnValue = Object.fromEntries(
      STOCK_COLUMNS.map((key) => [key, new Decimal(0)]),
    ) as Record<StockColumn, Decimal>;
    let touched = false;
    for (const row of during) {
      if (row.itemId !== item.id) continue;
      touched = true;
      const column = COLUMN_OF[row.entryType];
      columnQty[column] = columnQty[column].add(row._sum.quantityEffect?.toString() ?? "0");
      columnValue[column] = columnValue[column].add(row._sum.valueDelta?.toString() ?? "0");
    }
    const openQty = new Decimal(opening.get(item.id)?.quantityEffect?.toString() ?? "0");
    const openValue = new Decimal(opening.get(item.id)?.valueDelta?.toString() ?? "0");
    if (!touched && openQty.isZero() && openValue.isZero() && !damaged.has(item.id)) continue;
    const closingQty = STOCK_COLUMNS.reduce((total, key) => total.add(columnQty[key]), openQty);
    const closingValue = STOCK_COLUMNS.reduce(
      (total, key) => total.add(columnValue[key]),
      openValue,
    );
    const shown = (value: Decimal) => value.div(unit.factor).toFixed();
    rows.push({
      itemId: item.id,
      code: item.code,
      name: item.name,
      unit: unit.label,
      categoryCode: item.category.code,
      categoryName: item.category.name,
      opening: shown(openQty),
      openingValue: openValue.toFixed(2),
      columns: Object.fromEntries(
        STOCK_COLUMNS.map((key) => [key, shown(columnQty[key])]),
      ) as Record<StockColumn, string>,
      columnValues: Object.fromEntries(
        STOCK_COLUMNS.map((key) => [key, columnValue[key].toFixed(2)]),
      ) as Record<StockColumn, string>,
      closing: shown(closingQty),
      closingValue: closingValue.toFixed(2),
      unitCost: closingQty.gt(0)
        ? closingValue.div(closingQty.div(unit.factor)).toDecimalPlaces(4).toFixed()
        : null,
      notSaleable: shown(new Decimal(notSaleable.get(item.id)?.toString() ?? "0")),
      damagedReturns: shown(new Decimal(damaged.get(item.id)?.toString() ?? "0")),
    });
  }
  return rows;
}

export async function stockLedger(input: {
  itemId: string;
  from: Date;
  to: Date;
  filter: LedgerFilter;
}) {
  const item = await prisma.item.findUnique({
    where: { id: input.itemId },
    include: { stockUnit: true, finishedGoodProfile: true },
  });
  if (!item) return null;
  const types = LEDGER_FILTERS[input.filter];
  const [opening, entries] = await Promise.all([
    prisma.inventoryValuationEntry.aggregate({
      where: { itemId: item.id, state: "FINAL", effectiveAt: { lt: input.from } },
      _sum: { quantityEffect: true, valueDelta: true },
    }),
    prisma.inventoryValuationEntry.findMany({
      where: {
        itemId: item.id,
        state: "FINAL",
        effectiveAt: { gte: input.from, lte: input.to },
      },
      orderBy: [{ effectiveAt: "asc" }, { createdAt: "asc" }, { id: "asc" }],
    }),
  ]);
  const parties = await sourceParties(entries);
  const unit = displayUnit(item.stockUnit.code, item.stockUnit.symbol);
  let balance = new Decimal(opening._sum.quantityEffect?.toString() ?? "0");
  const rows = entries.flatMap((entry) => {
    const quantity = new Decimal(entry.quantityEffect.toString());
    balance = balance.add(quantity);
    if (types && !(types as readonly string[]).includes(entry.entryType)) return [];
    if (quantity.isZero() && !entry.valueDelta) return [];
    return [
      {
        id: entry.id,
        date: entry.effectiveAt,
        type: ENTRY_TYPE_LABELS[entry.entryType],
        number: entry.sourceNumber ?? "",
        narration: parties.get(`${entry.sourceType}:${entry.sourceId}`) ?? entry.notes ?? "",
        in: quantity.gt(0) ? quantity.div(unit.factor).toFixed() : "",
        out: quantity.lt(0) ? quantity.negated().div(unit.factor).toFixed() : "",
        balance: balance.div(unit.factor).toFixed(),
        value: entry.valueDelta?.toString() ?? "",
        damaged: false,
      },
    ];
  });
  return {
    item: {
      id: item.id,
      code: item.code,
      name: item.name,
      unit: unit.label,
      piecesPerCarton: item.finishedGoodProfile?.piecesPerCarton ?? null,
    },
    opening: new Decimal(opening._sum.quantityEffect?.toString() ?? "0").div(unit.factor).toFixed(),
    openingValue: new Decimal(opening._sum.valueDelta?.toString() ?? "0").toFixed(2),
    closing: balance.div(unit.factor).toFixed(),
    rows,
  };
}

/** Customer / supplier / batch names for ledger narration, resolved in a few batched queries. */
async function sourceParties(
  entries: readonly { sourceType: string; sourceId: string | null }[],
): Promise<Map<string, string>> {
  const ids = (type: string) => [
    ...new Set(
      entries
        .filter((entry) => entry.sourceType === type && entry.sourceId)
        .map((e) => e.sourceId!),
    ),
  ];
  const [invoices, receipts, returns, purchaseReturns, outputs, materials, wastes] =
    await Promise.all([
      prisma.salesInvoice.findMany({
        where: { id: { in: ids("SALES_INVOICE") } },
        select: { id: true, customer: { select: { name: true, city: true } } },
      }),
      prisma.goodsReceipt.findMany({
        where: { id: { in: ids("GOODS_RECEIPT") } },
        select: { id: true, supplier: { select: { name: true } } },
      }),
      prisma.salesReturn.findMany({
        where: { id: { in: ids("SALES_RETURN") } },
        select: { id: true, customer: { select: { name: true } } },
      }),
      prisma.purchaseReturn.findMany({
        where: { id: { in: ids("PURCHASE_RETURN") } },
        select: { id: true, supplier: { select: { name: true } } },
      }),
      prisma.productionOutputTransaction.findMany({
        where: { id: { in: ids("PRODUCTION_OUTPUT") } },
        select: { id: true, productionBatch: { select: { batchNumber: true } } },
      }),
      prisma.productionMaterialTransaction.findMany({
        where: { id: { in: ids("PRODUCTION_MATERIAL_TRANSACTION") } },
        select: { id: true, productionBatch: { select: { batchNumber: true } } },
      }),
      prisma.wasteDisposition.findMany({
        where: { id: { in: [...ids("WASTE_DISPOSITION"), ...ids("WASTE_DISPOSITION_REVERSAL")] } },
        select: { id: true, documentNumber: true },
      }),
    ]);
  const result = new Map<string, string>();
  for (const row of invoices)
    result.set(
      `SALES_INVOICE:${row.id}`,
      [row.customer.name, row.customer.city].filter(Boolean).join(", "),
    );
  for (const row of receipts) result.set(`GOODS_RECEIPT:${row.id}`, row.supplier.name);
  for (const row of returns) result.set(`SALES_RETURN:${row.id}`, row.customer.name);
  for (const row of purchaseReturns) result.set(`PURCHASE_RETURN:${row.id}`, row.supplier.name);
  for (const row of outputs)
    result.set(`PRODUCTION_OUTPUT:${row.id}`, `Batch ${row.productionBatch.batchNumber}`);
  for (const row of materials)
    result.set(
      `PRODUCTION_MATERIAL_TRANSACTION:${row.id}`,
      `Batch ${row.productionBatch.batchNumber}`,
    );
  for (const row of wastes) {
    result.set(`WASTE_DISPOSITION:${row.id}`, `Disposition ${row.documentNumber}`);
    result.set(`WASTE_DISPOSITION_REVERSAL:${row.id}`, `Disposition ${row.documentNumber}`);
  }
  return result;
}
