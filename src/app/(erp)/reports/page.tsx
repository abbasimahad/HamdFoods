import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import type { PermissionCode } from "@/modules/access/domain/permissions";
import { hasPermission } from "@/modules/access/domain/principal";
import { requirePermission } from "@/server/auth/server-guards";

type Group = {
  title: string;
  permission: PermissionCode;
  links: readonly [string, string][];
};

/**
 * Round-10: one report of each kind on the main page (the A.S.I-style one); the other of each
 * pair (P&L vs P&L Account, Sales & Product Profitability vs Cost vs Sales, Stock Overview vs
 * Stocks Report, the second Inventory Valuation) is under "Advanced".
 */
const groups: readonly Group[] = [
  {
    title: "Profit and balances",
    permission: "accounting.view",
    links: [
      ["P & L Account", "/reports/pl-account"],
      ["Balance Sheet", "/accounting/reports/balance-sheet"],
      ["Trial Balance", "/accounting/trial-balance"],
      ["Receivables / Payables / account balances", "/reports/balances"],
      ["General Ledger", "/reports/general-ledger"],
      ["Product-wise Cost vs Sales", "/reports/cost-vs-sales"],
    ],
  },
  {
    title: "Sales",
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
    title: "Purchases",
    permission: "purchasing.view",
    links: [
      ["Purchases: invoice-wise by date", "/reports/purchases?view=invoices"],
      ["Purchases: product-wise (raw / packing)", "/reports/purchases?view=products"],
      ["Purchase detail", "/reports/purchases?view=detail"],
      ["Single product purchases", "/reports/purchases?view=product"],
    ],
  },
  {
    title: "Stock and production",
    permission: "inventory.view",
    links: [
      ["Stocks Report (opening to closing)", "/reports/stocks"],
      ["Single Product Stock Ledger", "/reports/stock-ledger"],
      ["Production Report (batch costs)", "/reports/production"],
      ["Stock Movements", "/inventory/stock-movements"],
    ],
  },
  {
    title: "Expenses",
    permission: "accounting.view",
    links: [
      ["Expenses Report (by group, detail, six months)", "/reports/expenses"],
      ["Sales vs Expense Analysis (budget)", "/reports/sales-vs-expense"],
      ["Payables Aging", "/accounting/reports/payables-aging"],
      ["Receivables Aging", "/accounting/reports/receivables-aging"],
    ],
  },
  {
    title: "Daily checks",
    permission: "accounting.view",
    links: [
      ["Gate Pass vs Invoices", "/reports/gate-pass-vs-invoices"],
      ["Receipts vs Vouchers", "/reports/receipts-vs-vouchers"],
    ],
  },
];

const advanced: readonly Group[] = [
  {
    title: "Accounting statements",
    permission: "accounting.view",
    links: [
      ["Profit & Loss (account detail)", "/accounting/reports/profit-loss"],
      ["Cash Flow", "/accounting/reports/cash-flow"],
      ["Sales & Product Profitability", "/accounting/reports/sales-profitability"],
      ["Sales Tax (Output / Input)", "/accounting/reports/sales-tax"],
      ["Expense & Treasury Analysis", "/accounting/reports/expenses-treasury"],
    ],
  },
  {
    title: "Stock and costing",
    permission: "inventory.view",
    links: [
      ["Stock Overview (by warehouse and status)", "/inventory/stock-overview"],
      ["Inventory Valuation", "/inventory/valuation"],
    ],
  },
  {
    title: "Costing control",
    permission: "accounting.view",
    links: [
      ["Inventory Valuation & GL Reconciliation", "/accounting/reports/inventory-valuation"],
      ["WIP & Production Costing", "/accounting/reports/production-costing"],
    ],
  },
];

export default async function Page() {
  const principal = await requirePermission("reports.view");
  const visible = groups.filter((group) => hasPermission(principal, group.permission));
  const visibleAdvanced = advanced.filter((group) => hasPermission(principal, group.permission));
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Reports"
        description="Pick a report, choose the dates and press Show report, then Print."
      />
      {visible.length ? (
        <>
          <Groups groups={visible} />
          {visibleAdvanced.length ? (
            <details className="mt-6">
              <summary className="cursor-pointer font-semibold">
                Advanced (accountant&apos;s reports)
              </summary>
              <div className="mt-4">
                <Groups groups={visibleAdvanced} />
              </div>
            </details>
          ) : null}
        </>
      ) : (
        <Card className="p-5 text-sm text-[var(--muted)]">
          Your role has no report areas assigned. Ask an administrator for accounting or inventory
          view access.
        </Card>
      )}
    </ResponsiveContainer>
  );
}

function Groups({ groups }: { groups: readonly Group[] }) {
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
      {groups.map((group) => (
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
  );
}
