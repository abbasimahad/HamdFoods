import "server-only";

import Decimal from "decimal.js";

import { prisma } from "@/server/db/prisma";

/**
 * ASI parity (T10): expense reports. An expense is the net debit, in POSTED journals, to an
 * EXPENSE account other than the three that belong to gross profit (cost of goods sold, sales
 * discounts and sales returns) -- the same split the Profit & Loss statement uses, so the
 * grand total here equals P&L operating expenses for the same period.
 */

const GROSS_PROFIT_MAPPINGS = ["COST_OF_GOODS_SOLD", "SALES_DISCOUNTS", "SALES_RETURNS"] as const;

export type ExpenseAccountRow = {
  accountId: string;
  code: string;
  name: string;
  groupId: string | null;
  groupCode: string;
  groupName: string;
  budgetPercent: string | null;
  amount: Decimal;
  months: Map<string, Decimal>;
  lines: {
    date: Date;
    journalNumber: string;
    sourceNumber: string | null;
    description: string;
    amount: Decimal;
  }[];
};

export const UNGROUPED = { id: null, code: "—", name: "Not grouped" } as const;

export async function expenseAccounts(filter: {
  from: Date;
  to: Date;
  accountId?: string | undefined;
  withLines?: boolean;
}) {
  const excluded = await prisma.accountingAccountMapping.findMany({
    where: { accountingSettingsId: "default", mappingKey: { in: [...GROSS_PROFIT_MAPPINGS] } },
    select: { accountId: true },
  });
  const excludedIds = excluded.map((row) => row.accountId);
  const lines = await prisma.accountingJournalLine.findMany({
    where: {
      account: {
        accountType: "EXPENSE",
        id: { notIn: excludedIds, ...(filter.accountId ? { equals: filter.accountId } : {}) },
      },
      journal: { status: "POSTED", accountingDate: { gte: filter.from, lte: filter.to } },
    },
    select: {
      debit: true,
      credit: true,
      description: true,
      account: {
        select: {
          id: true,
          code: true,
          name: true,
          expenseGroup: { select: { id: true, code: true, name: true, budgetPercent: true } },
        },
      },
      journal: {
        select: {
          journalNumber: true,
          accountingDate: true,
          sourceNumber: true,
          description: true,
        },
      },
    },
    orderBy: [{ journal: { accountingDate: "asc" } }, { journal: { journalNumber: "asc" } }],
  });
  const accounts = new Map<string, ExpenseAccountRow>();
  for (const line of lines) {
    const amount = new Decimal(line.debit.toString()).sub(line.credit.toString());
    const group = line.account.expenseGroup;
    const row = accounts.get(line.account.id) ?? {
      accountId: line.account.id,
      code: line.account.code,
      name: line.account.name,
      groupId: group?.id ?? null,
      groupCode: group?.code ?? UNGROUPED.code,
      groupName: group?.name ?? UNGROUPED.name,
      budgetPercent: group?.budgetPercent?.toString() ?? null,
      amount: new Decimal(0),
      months: new Map<string, Decimal>(),
      lines: [],
    };
    row.amount = row.amount.add(amount);
    const month = line.journal.accountingDate.toISOString().slice(0, 7);
    row.months.set(month, (row.months.get(month) ?? new Decimal(0)).add(amount));
    if (filter.withLines)
      row.lines.push({
        date: line.journal.accountingDate,
        journalNumber: line.journal.journalNumber,
        sourceNumber: line.journal.sourceNumber,
        description: line.description ?? line.journal.description,
        amount,
      });
    accounts.set(line.account.id, row);
  }
  return [...accounts.values()].sort(
    (a, b) =>
      Number(a.groupId === null) - Number(b.groupId === null) ||
      a.groupName.localeCompare(b.groupName) ||
      a.code.localeCompare(b.code),
  );
}

/**
 * ASI "Sales vs Expense Analysis": net sales from the posted GL (revenue - discounts - returns,
 * as on the P&L), and per expense group its budget (% of net sales) against actual.
 */
export async function salesVsExpense(filter: { from: Date; to: Date }) {
  const [mappings, groups, accounts, schemeLines] = await Promise.all([
    prisma.accountingAccountMapping.findMany({
      where: {
        accountingSettingsId: "default",
        mappingKey: { in: ["SALES_REVENUE", "SALES_DISCOUNTS", "SALES_RETURNS"] },
      },
    }),
    prisma.expenseGroup.findMany({ where: { active: true }, orderBy: { code: "asc" } }),
    expenseAccounts(filter),
    prisma.salesInvoiceLine.aggregate({
      where: {
        salesInvoice: {
          status: "POSTED",
          invoiceDate: { gte: filter.from, lte: filter.to },
        },
      },
      _sum: { schemeAmount: true },
    }),
  ]);
  const balance = async (key: string) => {
    const accountId = mappings.find((row) => row.mappingKey === key)?.accountId;
    if (!accountId) return new Decimal(0);
    const sum = await prisma.accountingJournalLine.aggregate({
      where: {
        accountId,
        journal: { status: "POSTED", accountingDate: { gte: filter.from, lte: filter.to } },
      },
      _sum: { debit: true, credit: true },
    });
    return new Decimal(sum._sum.debit?.toString() ?? "0").sub(sum._sum.credit?.toString() ?? "0");
  };
  const [revenue, discounts, returns] = await Promise.all([
    balance("SALES_REVENUE").then((value) => value.negated()),
    balance("SALES_DISCOUNTS"),
    balance("SALES_RETURNS"),
  ]);
  const scheme = new Decimal(schemeLines._sum.schemeAmount?.toString() ?? "0");
  const netSales = revenue.sub(discounts).sub(returns);
  const percentOf = (value: Decimal) =>
    netSales.isZero() ? null : value.div(netSales).mul(100).toDecimalPlaces(2);
  const actualByGroup = new Map<string | null, Decimal>();
  for (const account of accounts)
    actualByGroup.set(
      account.groupId,
      (actualByGroup.get(account.groupId) ?? new Decimal(0)).add(account.amount),
    );
  const rows = groups.map((group) => {
    const budgetPercent = new Decimal(group.budgetPercent?.toString() ?? "0");
    const actual = actualByGroup.get(group.id) ?? new Decimal(0);
    const actualPercent = percentOf(actual);
    return {
      groupId: group.id as string | null,
      code: group.code,
      name: group.name,
      budgetPercent: budgetPercent.toFixed(2),
      budgetValue: netSales.mul(budgetPercent).div(100).toDecimalPlaces(2).toFixed(2),
      actual: actual.toFixed(2),
      actualPercent: actualPercent?.toFixed(2) ?? null,
      variancePercent: actualPercent ? actualPercent.sub(budgetPercent).toFixed(2) : null,
    };
  });
  const ungrouped = actualByGroup.get(null);
  if (ungrouped && !ungrouped.isZero())
    rows.push({
      groupId: null,
      code: UNGROUPED.code,
      name: UNGROUPED.name,
      budgetPercent: "0.00",
      budgetValue: "0.00",
      actual: ungrouped.toFixed(2),
      actualPercent: percentOf(ungrouped)?.toFixed(2) ?? null,
      variancePercent: percentOf(ungrouped)?.toFixed(2) ?? null,
    });
  const totalBudgetPercent = rows.reduce(
    (total, row) => total.add(row.budgetPercent),
    new Decimal(0),
  );
  const totalActual = rows.reduce((total, row) => total.add(row.actual), new Decimal(0));
  const totalActualPercent = percentOf(totalActual);
  return {
    grossSales: revenue.toFixed(2),
    scheme: scheme.toFixed(2),
    discounts: discounts.toFixed(2),
    returns: returns.toFixed(2),
    netSales: netSales.toFixed(2),
    rows,
    total: {
      budgetPercent: totalBudgetPercent.toFixed(2),
      budgetValue: netSales.mul(totalBudgetPercent).div(100).toDecimalPlaces(2).toFixed(2),
      actual: totalActual.toFixed(2),
      actualPercent: totalActualPercent?.toFixed(2) ?? null,
      variancePercent: totalActualPercent
        ? totalActualPercent.sub(totalBudgetPercent).toFixed(2)
        : null,
    },
  };
}
