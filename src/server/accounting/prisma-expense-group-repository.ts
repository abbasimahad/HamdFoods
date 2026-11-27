import "server-only";

import Decimal from "decimal.js";

import { recordAuditEvent } from "@/server/audit/audit-event";
import { prisma } from "@/server/db/prisma";

export class ExpenseGroupError extends Error {}

export type ExpenseGroupInput = {
  id?: string | undefined;
  code: string;
  name: string;
  budgetPercent?: string | undefined;
};

/** ASI parity (T5): expense heads with a budget % of net sales. */
export async function listExpenseGroups() {
  const groups = await prisma.expenseGroup.findMany({
    include: { _count: { select: { accounts: true } } },
    orderBy: [{ active: "desc" }, { code: "asc" }],
  });
  return groups.map((group) => ({
    id: group.id,
    code: group.code,
    name: group.name,
    budgetPercent: group.budgetPercent?.toString() ?? null,
    active: group.active,
    accountCount: group._count.accounts,
  }));
}

export async function listExpenseAccountsForGrouping() {
  return prisma.accountingAccount.findMany({
    where: { accountType: "EXPENSE" },
    select: {
      id: true,
      code: true,
      name: true,
      active: true,
      expenseGroupId: true,
      expenseGroup: { select: { name: true } },
    },
    orderBy: { code: "asc" },
  });
}

export async function saveExpenseGroup(actorUserId: string, input: ExpenseGroupInput) {
  const code = input.code.trim().toUpperCase();
  const name = input.name.trim();
  if (!code || code.length > 30)
    throw new ExpenseGroupError("Enter a code of up to 30 characters.");
  if (!name || name.length > 160)
    throw new ExpenseGroupError("Enter a name of up to 160 characters.");
  const budget = input.budgetPercent?.trim() ? new Decimal(input.budgetPercent.trim()) : null;
  if (budget && (budget.isNegative() || budget.gt(100) || budget.decimalPlaces() > 4))
    throw new ExpenseGroupError("Budget must be a percentage from 0 to 100 (up to 4 decimals).");
  return prisma.$transaction(async (tx) => {
    const clash = await tx.expenseGroup.findFirst({
      where: {
        OR: [{ code }, { name: { equals: name, mode: "insensitive" } }],
        ...(input.id ? { id: { not: input.id } } : {}),
      },
      select: { code: true, name: true },
    });
    if (clash)
      throw new ExpenseGroupError(
        clash.code === code
          ? `Code ${code} is already used by ${clash.name}.`
          : `An expense group named ${clash.name} already exists.`,
      );
    const data = { code, name, budgetPercent: budget?.toFixed(4) ?? null };
    const before = input.id ? await tx.expenseGroup.findUnique({ where: { id: input.id } }) : null;
    if (input.id && !before) throw new ExpenseGroupError("Expense group not found.");
    const saved = input.id
      ? await tx.expenseGroup.update({ where: { id: input.id }, data })
      : await tx.expenseGroup.create({ data });
    await recordAuditEvent(tx, {
      actorUserId,
      action: input.id ? "UPDATE" : "CREATE",
      entityType: "MASTER_DATA",
      entityId: saved.id,
      entityReference: saved.code,
      module: "accounting",
      description: `${input.id ? "Updated" : "Created"} expense group ${saved.code} ${saved.name}.`,
      beforeSnapshot: before
        ? {
            code: before.code,
            name: before.name,
            budgetPercent: before.budgetPercent?.toString() ?? null,
          }
        : null,
      afterSnapshot: { code: saved.code, name: saved.name, budgetPercent: data.budgetPercent },
    });
    return saved.id;
  });
}

export async function setExpenseGroupActive(actorUserId: string, id: string, active: boolean) {
  await prisma.$transaction(async (tx) => {
    const group = await tx.expenseGroup.update({ where: { id }, data: { active } });
    await recordAuditEvent(tx, {
      actorUserId,
      action: active ? "ACTIVATE" : "DEACTIVATE",
      entityType: "MASTER_DATA",
      entityId: group.id,
      entityReference: group.code,
      module: "accounting",
      description: `${active ? "Activated" : "Deactivated"} expense group ${group.code}.`,
    });
  });
}

export async function assignExpenseGroup(
  actorUserId: string,
  accountId: string,
  expenseGroupId: string | null,
) {
  await prisma.$transaction(async (tx) => {
    const account = await tx.accountingAccount.findUnique({ where: { id: accountId } });
    if (!account) throw new ExpenseGroupError("Account not found.");
    if (account.accountType !== "EXPENSE")
      throw new ExpenseGroupError("Only expense accounts belong to an expense group.");
    if (expenseGroupId) {
      const group = await tx.expenseGroup.findUnique({ where: { id: expenseGroupId } });
      if (!group?.active) throw new ExpenseGroupError("Choose an active expense group.");
    }
    await tx.accountingAccount.update({ where: { id: accountId }, data: { expenseGroupId } });
    await recordAuditEvent(tx, {
      actorUserId,
      action: "UPDATE",
      entityType: "MASTER_DATA",
      entityId: account.id,
      entityReference: account.code,
      module: "accounting",
      description: `Assigned expense account ${account.code} to ${expenseGroupId ? "an expense group" : "no expense group"}.`,
      beforeSnapshot: { expenseGroupId: account.expenseGroupId },
      afterSnapshot: { expenseGroupId },
    });
  });
}
