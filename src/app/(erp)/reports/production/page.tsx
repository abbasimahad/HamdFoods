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
import { productionReport } from "@/server/reports/finance-reports";
import { startOfFactoryLocalDay } from "@/server/reports/report-dates";
import { endOfFactoryLocalDay, todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("production.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const categoryId = textParam(params.categoryId) || undefined;
  const [batches, categories] = await Promise.all([
    productionReport({
      from: startOfFactoryLocalDay(from),
      to: endOfFactoryLocalDay(to),
      categoryId,
    }),
    prisma.itemCategory.findMany({
      where: { itemType: "FINISHED_GOOD" },
      select: { id: true, code: true, name: true },
      orderBy: { code: "asc" },
    }),
  ]);
  const totals = batches.reduce(
    (sum, row) => ({
      weight: sum.weight.add(row.weight),
      pieces: sum.pieces.add(row.pieces),
      material: sum.material.add(row.material),
      packing: sum.packing.add(row.packing),
      other: sum.other.add(row.other),
      total: sum.total.add(row.total),
    }),
    {
      weight: new Decimal(0),
      pieces: new Decimal(0),
      material: new Decimal(0),
      packing: new Decimal(0),
      other: new Decimal(0),
      total: new Decimal(0),
    },
  );
  const rows: ReportRow[] = batches.map((row) => ({
    cells: {
      batch: row.batchNumber,
      date: row.date,
      product: `${row.productCode} — ${row.productName}`,
      group: row.groupName,
      weight: row.weight.toFixed(3),
      pieces: row.pieces.toFixed(),
      cartons: row.cartons.toFixed(),
      perPiece: row.perPiece.toFixed(4),
      perKg: row.perKg?.toFixed(4) ?? "",
      packing: row.packing.toFixed(2),
      material: row.material.toFixed(2),
      other: row.other.toFixed(2),
      total: row.total.toFixed(2),
    },
    href: `/production/batches/${row.batchId}/costing`,
  }));
  if (batches.length)
    rows.push({
      kind: "total",
      label: "Total",
      cells: {
        weight: totals.weight.toFixed(3),
        pieces: totals.pieces.toFixed(),
        packing: totals.packing.toFixed(2),
        material: totals.material.toFixed(2),
        other: totals.other.toFixed(2),
        total: totals.total.toFixed(2),
      },
    });
  return (
    <ReportPage
      description="Finalized production batches: finished weight (kg / litres), pieces, cost per piece and per kg, and the packing, material and other cost that make up each batch's total."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
        {
          kind: "select",
          name: "categoryId",
          label: "Product group",
          value: categoryId ?? "",
          emptyLabel: "All groups",
          options: categories.map((row) => ({ value: row.id, label: `${row.code} ${row.name}` })),
        },
      ]}
      title="Production Report"
    >
      <ReportTable
        columns={[
          { key: "batch", label: "Batch" },
          { key: "date", label: "Date", format: "date" },
          { key: "product", label: "Particulars" },
          { key: "group", label: "Group" },
          { key: "weight", label: "Weight", format: "qty" },
          { key: "pieces", label: "Qty (pcs)", format: "qty" },
          { key: "cartons", label: "Cartons", format: "qty" },
          { key: "perPiece", label: "Per piece", format: "money" },
          { key: "perKg", label: "Material / kg", format: "money" },
          { key: "packing", label: "Packing cost", format: "money" },
          { key: "material", label: "Material cost", format: "money" },
          { key: "other", label: "Other cost", format: "money" },
          { key: "total", label: "Total cost", format: "money" },
        ]}
        rows={rows}
      />
    </ReportPage>
  );
}
