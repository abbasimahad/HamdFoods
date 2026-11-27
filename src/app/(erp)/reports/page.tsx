import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import type { PermissionCode } from "@/modules/access/domain/permissions";
import { hasPermission } from "@/modules/access/domain/principal";
import { requirePermission } from "@/server/auth/server-guards";

const groups: readonly {
  title: string;
  permission: PermissionCode;
  links: readonly [string, string][];
}[] = [
  {
    title: "Financial statements",
    permission: "accounting.view",
    links: [
      ["Profit & Loss", "/accounting/reports/profit-loss"],
      ["Balance Sheet", "/accounting/reports/balance-sheet"],
      ["Cash Flow", "/accounting/reports/cash-flow"],
      ["Trial Balance", "/accounting/trial-balance"],
      ["P & L Account (ASI layout with %)", "/reports/pl-account"],
      ["General Ledger (detail, account range)", "/reports/general-ledger"],
      ["Receivables / Payables / account balances", "/reports/balances"],
    ],
  },
  {
    title: "Sales & tax",
    permission: "accounting.view",
    links: [
      ["Sales & Product Profitability", "/accounting/reports/sales-profitability"],
      ["Product-wise Cost vs Sales", "/reports/cost-vs-sales"],
      ["Sales Tax (Output / Input)", "/accounting/reports/sales-tax"],
      ["Receivables Aging", "/accounting/reports/receivables-aging"],
    ],
  },
  {
    title: "Sales reports",
    permission: "sales.view",
    links: [
      ["Customer-wise Sales Invoices", "/reports/sales?view=invoices"],
      ["Sales by Customer", "/reports/sales?view=customers"],
      ["Sales by Product", "/reports/sales?view=products"],
      ["Customer / Invoice wise (with returns)", "/reports/sales?view=customer-invoices"],
      ["Single Product Sale Activity", "/reports/sales?view=activity"],
      ["Sales Returns", "/reports/sales-returns"],
    ],
  },
  {
    title: "Purchase reports",
    permission: "purchasing.view",
    links: [
      ["Purchases: invoice-wise by date", "/reports/purchases?view=invoices"],
      ["Purchases: product-wise (raw / packing)", "/reports/purchases?view=products"],
      ["Purchase detail", "/reports/purchases?view=detail"],
      ["Single product purchases", "/reports/purchases?view=product"],
    ],
  },
  {
    title: "Purchasing & cash",
    permission: "accounting.view",
    links: [
      ["Payables Aging", "/accounting/reports/payables-aging"],
      ["Expense & Treasury Analysis", "/accounting/reports/expenses-treasury"],
      ["Expenses Report (by group, detail, six months)", "/reports/expenses"],
      ["Sales vs Expense Analysis (budget)", "/reports/sales-vs-expense"],
    ],
  },
  {
    title: "Stock",
    permission: "inventory.view",
    links: [
      ["Stocks Report (opening to closing)", "/reports/stocks"],
      ["Single Product Stock Ledger", "/reports/stock-ledger"],
      ["Stock Overview", "/inventory/stock-overview"],
      ["Stock Movements", "/inventory/stock-movements"],
      ["Inventory Valuation", "/inventory/valuation"],
    ],
  },
  {
    title: "Audit (receipt book and gate pass)",
    permission: "accounting.view",
    links: [
      ["Receipts vs Vouchers", "/reports/receipts-vs-vouchers"],
      ["Gate Pass vs Invoices", "/reports/gate-pass-vs-invoices"],
    ],
  },
  {
    title: "Production costing",
    permission: "accounting.view",
    links: [
      ["Inventory Valuation & Reconciliation", "/accounting/reports/inventory-valuation"],
      ["WIP & Production Costing", "/accounting/reports/production-costing"],
      ["Production Report (batch costs)", "/reports/production"],
    ],
  },
];

export default async function Page() {
  const principal = await requirePermission("reports.view");
  const visible = groups.filter((group) => hasPermission(principal, group.permission));
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Reports"
        description="Operational and financial reports, each generated live from posted records."
      />
      {visible.length ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {visible.map((group) => (
            <Card className="p-5" key={group.title}>
              <h2 className="mb-3 font-semibold">{group.title}</h2>
              <ul className="space-y-2 text-sm">
                {group.links.map(([label, href]) => (
                  <li key={href}>
                    <Link className="font-medium text-[var(--accent)]" href={href}>
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      ) : (
        <Card className="p-5 text-sm text-[var(--muted)]">
          Your role has no report areas assigned. Ask an administrator for accounting or inventory
          view access.
        </Card>
      )}
    </ResponsiveContainer>
  );
}
