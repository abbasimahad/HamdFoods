import type { PermissionCode } from "@/modules/access/domain/permissions";
import { hasPermission, type ApplicationPrincipal } from "@/modules/access/domain/principal";

export const routes = {
  home: "/",
  dashboard: "/dashboard",
  inventory: "/inventory",
  purchasing: "/purchasing",
  production: "/production",
  sales: "/sales",
  accounting: "/accounting",
  reports: "/reports",
  administration: "/administration",
  login: "/login",
  accessDenied: "/access-denied",
  systemHealth: "/system-health",
  future: {
    inventory: {
      units: "/inventory/units",
      categories: "/inventory/categories",
      stockOverview: "/inventory/stock-overview",
      rawMaterials: "/inventory/raw-materials",
      packagingMaterials: "/inventory/packaging-materials",
      finishedGoods: "/inventory/finished-goods",
      quantityCalculator: "/inventory/quantity-calculator",
      stockMovements: "/inventory/stock-movements",
      stockAdjustments: "/inventory/stock-adjustments",
      valuation: "/inventory/valuation",
      warehouses: "/inventory/warehouses",
    },
    purchasing: {
      purchaseOrders: "/purchasing/purchase-orders",
      goodsReceiving: "/purchasing/goods-receiving",
      purchaseInvoices: "/purchasing/purchase-invoices",
      purchaseReturns: "/purchasing/purchase-returns",
      suppliers: "/purchasing/suppliers",
      supplierPayments: "/purchasing/supplier-payments",
    },
    production: {
      recipes: "/production/recipes",
      batches: "/production/batches",
      materialIssues: "/production/material-issues",
      packagingConsumption: "/production/packaging-consumption",
      reprocess: "/production/reprocess",
      wasteDamage: "/production/waste-damage",
    },
    sales: {
      sellNow: "/sales/sell-now",
      orders: "/sales/orders",
      dispatches: "/sales/dispatches",
      invoices: "/sales/invoices",
      payments: "/sales/payments",
      returns: "/sales/returns",
      customers: "/sales/customers",
      customerGroups: "/sales/customer-groups",
      areas: "/sales/areas",
      routes: "/sales/routes",
      salespersons: "/sales/salespersons",
    },
    accounting: {
      chartOfAccounts: "/accounting/chart-of-accounts",
      journals: "/accounting/journals",
      manualJournals: "/accounting/manual-journals",
      settings: "/accounting/settings",
      cashBankAccounts: "/accounting/cash-bank-accounts",
      transfers: "/accounting/transfers",
      partyVouchers: "/accounting/party-vouchers",
      expenseGroups: "/accounting/expense-groups",
      monthClose: "/accounting/month-close",
      openingImport: "/accounting/opening-import",
      receivables: "/accounting/receivables",
      payables: "/accounting/payables",
      expenses: "/accounting/expenses",
      generalLedger: "/accounting/general-ledger",
      trialBalance: "/accounting/trial-balance",
      reconciliation: "/accounting/reconciliation",
      financialReports: "/accounting/reports",
      profitLoss: "/accounting/reports/profit-loss",
      balanceSheet: "/accounting/reports/balance-sheet",
      cashFlow: "/accounting/reports/cash-flow",
    },
    administration: {
      users: "/administration/users",
      rolesPermissions: "/administration/roles-permissions",
      settings: "/administration/settings",
      auditLog: "/administration/audit-log",
      license: "/administration/license",
      updates: "/administration/updates",
    },
  },
} as const;

export type NavigationIcon =
  | "dashboard"
  | "inventory"
  | "purchasing"
  | "production"
  | "sales"
  | "accounting"
  | "reports"
  | "administration";

export type NavigationChild = {
  label: string;
  href: string;
  status: "planned" | "active";
  permission?: PermissionCode;
  anyPermissions?: readonly PermissionCode[];
};

export type NavigationItem = {
  id: NavigationIcon;
  label: string;
  href: string;
  icon: NavigationIcon;
  permission?: PermissionCode;
  anyPermissions?: readonly PermissionCode[];
  children?: readonly NavigationChild[];
};

function active(label: string, href: string, permission: PermissionCode): NavigationChild {
  return { label, href, status: "active", permission };
}

function activeAny(
  label: string,
  href: string,
  anyPermissions: readonly PermissionCode[],
): NavigationChild {
  return { label, href, status: "active", anyPermissions };
}

export const appNavigation: readonly NavigationItem[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    href: routes.dashboard,
    icon: "dashboard",
    permission: "dashboard.view",
  },
  {
    id: "inventory",
    label: "Inventory",
    href: routes.inventory,
    icon: "inventory",
    permission: "inventory.view",
    children: [
      active("Units", routes.future.inventory.units, "inventory.view"),
      active("Categories", routes.future.inventory.categories, "inventory.view"),
      active("Raw Materials", routes.future.inventory.rawMaterials, "inventory.view"),
      active("Packaging Materials", routes.future.inventory.packagingMaterials, "inventory.view"),
      active("Finished Goods", routes.future.inventory.finishedGoods, "inventory.view"),
      active("Quantity Calculator", routes.future.inventory.quantityCalculator, "inventory.view"),
      active("Stock Overview", routes.future.inventory.stockOverview, "inventory.view"),
      active("Stock Movements", routes.future.inventory.stockMovements, "inventory.view"),
      active("Stock Adjustments", routes.future.inventory.stockAdjustments, "inventory.view"),
      active("Inventory Valuation", routes.future.inventory.valuation, "inventory.view"),
      active("Warehouses", routes.future.inventory.warehouses, "inventory.view"),
    ],
  },
  {
    id: "purchasing",
    label: "Purchasing",
    href: routes.purchasing,
    icon: "purchasing",
    permission: "purchasing.view",
    children: [
      active("Purchase Orders", routes.future.purchasing.purchaseOrders, "purchasing.view"),
      active("Goods Receiving", routes.future.purchasing.goodsReceiving, "purchasing.view"),
      active("Purchase Invoices", routes.future.purchasing.purchaseInvoices, "purchasing.view"),
      active("Purchase Returns", routes.future.purchasing.purchaseReturns, "purchasing.view"),
      active("Suppliers", routes.future.purchasing.suppliers, "purchasing.view"),
      active("Supplier Payments", routes.future.purchasing.supplierPayments, "accounting.view"),
    ],
  },
  {
    id: "production",
    label: "Production",
    href: routes.production,
    icon: "production",
    anyPermissions: ["production.view", "quality.manage", "waste.manage", "inventory.manage"],
    children: [
      active("Recipes / BOM", routes.future.production.recipes, "production.view"),
      active("Production Batches", routes.future.production.batches, "production.view"),
      active("Material Issues", routes.future.production.materialIssues, "production.view"),
      active(
        "Packaging Consumption",
        routes.future.production.packagingConsumption,
        "production.view",
      ),
      activeAny("Reprocess", routes.future.production.reprocess, [
        "production.view",
        "quality.manage",
      ]),
      activeAny("Waste & Damage", routes.future.production.wasteDamage, [
        "waste.manage",
        "inventory.manage",
        "production.view",
      ]),
    ],
  },
  {
    id: "sales",
    label: "Sales",
    href: routes.sales,
    icon: "sales",
    permission: "sales.view",
    children: [
      active("Sell Now", routes.future.sales.sellNow, "sales.manage"),
      active("Sales Orders", routes.future.sales.orders, "sales.view"),
      active("Dispatches", routes.future.sales.dispatches, "sales.view"),
      active("Sales Invoices", routes.future.sales.invoices, "sales.view"),
      activeAny("Customer Payments", routes.future.sales.payments, [
        "sales.view",
        "customer_payments.manage",
      ]),
      active("Sales Returns", routes.future.sales.returns, "sales.view"),
      active("Customers", routes.future.sales.customers, "sales.view"),
      active("Customer Groups", routes.future.sales.customerGroups, "sales.view"),
      active("Areas", routes.future.sales.areas, "sales.view"),
      active("Routes", routes.future.sales.routes, "sales.view"),
      active("Salespersons", routes.future.sales.salespersons, "sales.view"),
    ],
  },
  {
    id: "accounting",
    label: "Accounting",
    href: routes.accounting,
    icon: "accounting",
    permission: "accounting.view",
    children: [
      active("Chart of Accounts", routes.future.accounting.chartOfAccounts, "accounting.view"),
      active("Journals", routes.future.accounting.journals, "accounting.view"),
      active("General Ledger", routes.future.accounting.generalLedger, "accounting.view"),
      active("Trial Balance", routes.future.accounting.trialBalance, "accounting.view"),
      active("Reconciliation", routes.future.accounting.reconciliation, "accounting.view"),
      active("Financial Reports", routes.future.accounting.financialReports, "accounting.view"),
      active("Manual Journals", routes.future.accounting.manualJournals, "manual_journals.manage"),
      active("Settings & Periods", routes.future.accounting.settings, "accounting.manage"),
      active("Close Month", routes.future.accounting.monthClose, "accounting.manage"),
      activeAny("Import Opening Balances", routes.future.accounting.openingImport, [
        "accounting.manage",
        "inventory.manage",
      ]),
      active("Cash & Bank", routes.future.accounting.cashBankAccounts, "accounting.view"),
      active("Treasury Transfers", routes.future.accounting.transfers, "accounting.view"),
      active("Receivables", routes.future.accounting.receivables, "accounting.view"),
      active("Payables", routes.future.accounting.payables, "accounting.view"),
      active("Expenses", routes.future.accounting.expenses, "accounting.view"),
      active("Party Vouchers", routes.future.accounting.partyVouchers, "accounting.view"),
      active("Expense Groups", routes.future.accounting.expenseGroups, "accounting.view"),
    ],
  },
  {
    id: "reports",
    label: "Reports",
    href: routes.reports,
    icon: "reports",
    permission: "reports.view",
  },
  {
    id: "administration",
    label: "Administration",
    href: routes.administration,
    icon: "administration",
    anyPermissions: [
      "users.view",
      "users.manage",
      "roles.manage",
      "audit.view",
      "settings.manage",
      "license.manage",
      "updates.manage",
    ],
    children: [
      {
        label: "Users",
        href: routes.future.administration.users,
        status: "active",
        permission: "users.view",
      },
      {
        label: "Roles & Permissions",
        href: routes.future.administration.rolesPermissions,
        status: "active",
        permission: "roles.manage",
      },
      active("Settings", routes.future.administration.settings, "settings.manage"),
      active("Audit Log", routes.future.administration.auditLog, "audit.view"),
      active("License", routes.future.administration.license, "license.manage"),
      active("Updates", routes.future.administration.updates, "updates.manage"),
    ],
  },
] as const;

export function getPermittedNavigation(principal: ApplicationPrincipal): readonly NavigationItem[] {
  return appNavigation
    .filter((item) =>
      item.permission
        ? hasPermission(principal, item.permission)
        : (item.anyPermissions?.some((permission) => hasPermission(principal, permission)) ?? true),
    )
    .map((item) =>
      item.children
        ? {
            ...item,
            children: item.children.filter(
              (child) =>
                (!child.permission || hasPermission(principal, child.permission)) &&
                (!child.anyPermissions ||
                  child.anyPermissions.some((permission) => hasPermission(principal, permission))),
            ),
          }
        : item,
    );
}

export function getActiveNavigationItem(pathname: string): NavigationItem | undefined {
  return appNavigation.find(
    (item) => pathname === item.href || pathname.startsWith(`${item.href}/`),
  );
}
