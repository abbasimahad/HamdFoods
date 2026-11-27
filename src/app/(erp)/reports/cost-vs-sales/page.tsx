import Decimal from "decimal.js";

import {
  ReportPage,
  ReportTable,
  dateParam,
  type ReportRow,
} from "@/components/reports/report-kit";
import { reportRange } from "@/server/accounting/financial-reporting";
import { requirePermission } from "@/server/auth/server-guards";
import { costVsSales } from "@/server/reports/finance-reports";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Params = Record<string, string | string[] | undefined>;

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePermission("accounting.view");
  const params = await searchParams;
  const today = todayInFactoryTimeZone();
  const from = dateParam(params.from, `${today.slice(0, 8)}01`);
  const to = dateParam(params.to, today);
  const products = await costVsSales(reportRange(from, to));
  const rows: ReportRow[] = [];
  let group: string | null = null;
  let groupRows: typeof products = [];
  const totals = (list: typeof products) => ({
    revenue: sum(list.map((row) => row.revenue)),
    returns: sum(list.map((row) => row.returns)),
    netValue: sum(list.map((row) => row.netValue)),
    cogs: sum(list.map((row) => row.cogs)),
    grossProfit: sum(list.map((row) => row.grossProfit)),
  });
  const flush = () => {
    if (group !== null)
      rows.push({ kind: "subtotal", label: "Sub total", cells: totals(groupRows) });
  };
  for (const product of products) {
    if (product.groupName !== group) {
      flush();
      group = product.groupName;
      groupRows = [];
      rows.push({ kind: "group", label: `${product.groupCode} ${product.groupName}` });
    }
    groupRows.push(product);
    rows.push({
      cells: {
        code: product.code,
        name: product.name,
        cost: product.costPerPiece?.toFixed(4) ?? "",
        price: product.pricePerPiece?.toFixed(4) ?? "",
        qty: product.quantity.toFixed(),
        revenue: product.revenue.toFixed(2),
        discounts: product.discounts.toFixed(2),
        returns: product.returns.toFixed(2),
        netValue: product.netValue.toFixed(2),
        cogs: product.cogs.toFixed(2),
        grossProfit: product.grossProfit.toFixed(2),
      },
      tone: product.grossProfit.isNegative() ? "warning" : undefined,
    });
  }
  flush();
  if (products.length) rows.push({ kind: "total", label: "Total", cells: totals(products) });
  return (
    <ReportPage
      description="Per product: average cost and selling price per piece, sales, scheme and discount, returns, net sales, cost of goods sold and gross profit, with product-group subtotals."
      filters={[
        { kind: "date", name: "from", label: "Starting date", value: from },
        { kind: "date", name: "to", label: "Ending date", value: to },
      ]}
      title="Product-wise Cost vs Sales"
    >
      <ReportTable
        columns={[
          { key: "code", label: "STC" },
          { key: "name", label: "Product" },
          { key: "cost", label: "Cost / pc", format: "money" },
          { key: "price", label: "Avg price / pc", format: "money" },
          { key: "qty", label: "Net qty", format: "qty" },
          { key: "revenue", label: "Gross sales", format: "money" },
          { key: "discounts", label: "Scheme + discount", format: "money" },
          { key: "returns", label: "Returns", format: "money" },
          { key: "netValue", label: "Net sales", format: "money" },
          { key: "cogs", label: "COGS", format: "money" },
          { key: "grossProfit", label: "Gross profit", format: "signed" },
        ]}
        rows={rows}
      />
    </ReportPage>
  );
}

function sum(values: readonly Decimal[]) {
  return values.reduce((total, value) => total.add(value), new Decimal(0)).toFixed(2);
}
