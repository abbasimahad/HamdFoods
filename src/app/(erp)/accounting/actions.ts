"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { type AccountingAccountType, type AccountingMappingKey } from "@/generated/prisma/client";
import { requirePermission } from "@/server/auth/licensed-guards";
import { prisma } from "@/server/db/prisma";
import { recordAuditEvent } from "@/server/audit/audit-event";
import { safeActionErrorMessage } from "@/server/shared/action-error";
import {
  closeAccountingPeriod,
  PeriodCloseError,
  decideAccountingPeriodReopen,
  requestAccountingPeriodReopen,
} from "@/server/accounting/period-close";
import {
  AccountingPostingError,
  backfillAccounting,
  createManualJournalDraft,
  postManualJournal,
  reverseManualJournal,
} from "@/server/accounting/transactional-accounting-posting";

type Result = { ok: true; message?: string } | { ok: false; message: string };
// Each mapping key's expected account type, matching the seeded chart of
// accounts. Without this, the mapping editor would let anyone attach, say, a
// bank account to an inventory-clearing key -- nothing else in the posting
// pipeline checks that a mapped account makes sense for what it's used for.
const MAPPING_ACCOUNT_TYPES: Record<AccountingMappingKey, AccountingAccountType> = {
  ACCOUNTS_RECEIVABLE: "ASSET",
  ACCOUNTS_PAYABLE: "LIABILITY",
  RAW_MATERIAL_INVENTORY: "ASSET",
  PACKAGING_INVENTORY: "ASSET",
  FINISHED_GOODS_INVENTORY: "ASSET",
  WORK_IN_PROCESS: "ASSET",
  SALES_REVENUE: "REVENUE",
  SALES_DISCOUNTS: "EXPENSE",
  SALES_RETURNS: "EXPENSE",
  OUTPUT_TAX: "LIABILITY",
  INPUT_TAX: "ASSET",
  COST_OF_GOODS_SOLD: "EXPENSE",
  GRNI: "LIABILITY",
  SUPPLIER_CLAIMS: "ASSET",
  LANDED_COST_CLEARING: "LIABILITY",
  PRODUCTION_COST_CLEARING: "LIABILITY",
  INVENTORY_VARIANCE: "EXPENSE",
  PURCHASE_RETURN_VARIANCE: "EXPENSE",
  PURCHASE_TAX_EXPENSE: "EXPENSE",
  OPENING_BALANCE_EQUITY: "EQUITY",
  DEFAULT_CASH: "ASSET",
  DEFAULT_BANK: "ASSET",
  SALES_RETURN_INVENTORY_CLEARING: "ASSET",
  INVENTORY_LOSS_EXPENSE: "EXPENSE",
  PURCHASE_PRICE_VARIANCE: "EXPENSE",
  FREIGHT_OUT: "EXPENSE",
};
// Account-type alone is too coarse (a Cash account is an ASSET, so it would be accepted as
// Accounts Receivable). When an account carries a subtype, it must be one that fits the key.
// Accounts created without a subtype are still accepted on the account-type check alone.
const MAPPING_ACCOUNT_SUBTYPES: Partial<Record<AccountingMappingKey, readonly string[]>> = {
  ACCOUNTS_RECEIVABLE: ["RECEIVABLE"],
  ACCOUNTS_PAYABLE: ["PAYABLE"],
  RAW_MATERIAL_INVENTORY: ["INVENTORY"],
  PACKAGING_INVENTORY: ["INVENTORY"],
  FINISHED_GOODS_INVENTORY: ["INVENTORY"],
  WORK_IN_PROCESS: ["WIP", "INVENTORY"],
  SALES_REVENUE: ["SALES"],
  SALES_DISCOUNTS: ["CONTRA_REVENUE"],
  SALES_RETURNS: ["CONTRA_REVENUE"],
  OUTPUT_TAX: ["TAX"],
  INPUT_TAX: ["TAX"],
  COST_OF_GOODS_SOLD: ["COGS"],
  GRNI: ["GRNI", "CLEARING"],
  SUPPLIER_CLAIMS: ["CLAIMS", "RECEIVABLE"],
  LANDED_COST_CLEARING: ["CLEARING"],
  PRODUCTION_COST_CLEARING: ["CLEARING"],
  INVENTORY_VARIANCE: ["VARIANCE", "LOSS"],
  PURCHASE_RETURN_VARIANCE: ["VARIANCE", "LOSS"],
  PURCHASE_PRICE_VARIANCE: ["VARIANCE", "LOSS"],
  INVENTORY_LOSS_EXPENSE: ["LOSS", "VARIANCE"],
  PURCHASE_TAX_EXPENSE: ["OPERATING", "TAX", "VARIANCE"],
  OPENING_BALANCE_EQUITY: ["OPENING"],
  DEFAULT_CASH: ["CASH"],
  DEFAULT_BANK: ["BANK", "CASH"],
  SALES_RETURN_INVENTORY_CLEARING: ["CLEARING", "INVENTORY"],
  FREIGHT_OUT: ["OPERATING", "FREIGHT"],
};
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .transform((value) => new Date(`${value}T00:00:00.000Z`));

export async function createAccountingPeriodAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  await requirePermission("accounting.manage");
  const parsed = z
    .object({ name: z.string().trim().min(1).max(80), startDate: date, endDate: date })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success || parsed.data.startDate > parsed.data.endDate)
    return { ok: false, message: "Provide a valid non-empty period date range." };
  const overlap = await prisma.accountingPeriod.findFirst({
    where: { startDate: { lte: parsed.data.endDate }, endDate: { gte: parsed.data.startDate } },
  });
  if (overlap) return { ok: false, message: "Accounting periods cannot overlap." };
  await prisma.accountingPeriod.create({
    data: {
      id: crypto.randomUUID(),
      name: parsed.data.name,
      startDate: parsed.data.startDate,
      endDate: parsed.data.endDate,
    },
  });
  revalidatePath("/accounting");
  revalidatePath("/accounting/settings");
  revalidatePath("/accounting/month-close");
  return { ok: true };
}

export async function postManualJournalAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  const actor = await requirePermission("manual_journals.manage");
  const parsed = z
    .object({ date, description: z.string().trim().min(1).max(500), lines: z.string().min(2) })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Manual journal details are invalid." };
  try {
    const lines = z
      .array(
        z.object({
          // Seeded chart-of-accounts rows use stable ids like "coa-1000", not
          // generated UUIDs, so this must accept any non-empty id, not just
          // UUID-shaped ones -- otherwise no seeded account can ever be posted to.
          accountId: z.string().min(1),
          debit: z.string().optional(),
          credit: z.string().optional(),
          description: z.string().optional(),
        }),
      )
      .min(2)
      .parse(JSON.parse(parsed.data.lines))
      .map((line) => ({
        accountId: line.accountId,
        ...(line.debit === undefined ? {} : { debit: line.debit }),
        ...(line.credit === undefined ? {} : { credit: line.credit }),
        ...(line.description === undefined ? {} : { description: line.description }),
      }));
    const journalNumber = await prisma.$transaction(
      async (tx) => {
        const id = await createManualJournalDraft(tx, {
          accountingDate: parsed.data.date,
          description: parsed.data.description,
          actorUserId: actor.id,
          lines,
        });
        await postManualJournal(tx, id, actor.id);
        const posted = await tx.accountingJournal.findUniqueOrThrow({
          where: { id },
          select: { journalNumber: true },
        });
        return posted.journalNumber;
      },
      { isolationLevel: "Serializable" },
    );
    revalidatePath("/accounting");
    revalidatePath("/accounting/journals");
    return { ok: true, message: `Journal ${journalNumber} posted.` };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "Manual journal could not be posted.",
        AccountingPostingError,
      ),
    };
  }
}

export async function reverseManualJournalAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  const actor = await requirePermission("manual_journals.manage");
  const parsed = z
    .object({ journalId: z.string().uuid(), date, reason: z.string().trim().min(1).max(500) })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Reversal details are invalid." };
  try {
    const reversalId = await prisma.$transaction(
      (tx) =>
        reverseManualJournal(
          tx,
          parsed.data.journalId,
          parsed.data.date,
          parsed.data.reason,
          actor.id,
        ),
      { isolationLevel: "Serializable" },
    );
    const reversal = await prisma.accountingJournal.findUnique({
      where: { id: reversalId },
      select: { journalNumber: true },
    });
    revalidatePath("/accounting");
    revalidatePath("/accounting/journals");
    revalidatePath(`/accounting/journals/${parsed.data.journalId}`);
    return { ok: true, message: `Reversed by ${reversal?.journalNumber ?? "a new journal"}.` };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "Journal could not be reversed.",
        AccountingPostingError,
      ),
    };
  }
}

export async function backfillAccountingAction(): Promise<Result> {
  const actor = await requirePermission("accounting.manage");
  try {
    await prisma.$transaction((tx) => backfillAccounting(tx, actor.id), {
      isolationLevel: "Serializable",
    });
    revalidatePath("/accounting");
    revalidatePath("/accounting/journals");
    revalidatePath("/accounting/reconciliation");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "Accounting backfill could not run.",
        AccountingPostingError,
      ),
    };
  }
}

export async function updateAccountingSettingsAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  await requirePermission("accounting.manage");
  const parsed = z
    .object({
      purchaseTaxTreatment: z.enum(["RECOVERABLE", "CAPITALIZE", "EXPENSE", "NOT_CONFIGURED"]),
    })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Accounting settings are invalid." };
  await prisma.accountingSettings.update({
    where: { id: "default" },
    data: { purchaseTaxTreatment: parsed.data.purchaseTaxTreatment },
  });
  revalidatePath("/accounting");
  revalidatePath("/accounting/settings");
  revalidatePath("/accounting/month-close");
  return {
    ok: true,
    message: `Purchase tax treatment saved as ${parsed.data.purchaseTaxTreatment.replace("_", " ").toLowerCase()}.`,
  };
}

export async function setAccountingPeriodStatusAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  const actor = await requirePermission("accounting.manage");
  const parsed = z
    .object({
      periodId: z.string().uuid(),
      status: z.enum(["OPEN", "CLOSED"]),
      reason: z.string().trim().max(500).optional(),
    })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Period request is invalid." };
  try {
    if (parsed.data.status === "CLOSED")
      await closeAccountingPeriod(parsed.data.periodId, actor.id);
    // ROLE-3: reopening is a request; another user with reopen approval decides it.
    else
      await requestAccountingPeriodReopen(parsed.data.periodId, actor.id, parsed.data.reason ?? "");
    revalidatePath("/accounting");
    revalidatePath("/accounting/settings");
    revalidatePath("/accounting/month-close");
    revalidatePath("/accounting/reports");
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "Period status could not be changed.",
        PeriodCloseError,
      ),
    };
  }
}

export async function decideAccountingPeriodReopenAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  const actor = await requirePermission("accounting_periods.reopen_approve");
  const parsed = z
    .object({
      periodId: z.string().uuid(),
      decision: z.enum(["APPROVE", "REJECT"]),
      note: z.string().trim().max(500).optional(),
    })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Reopen decision is invalid." };
  try {
    await decideAccountingPeriodReopen(
      parsed.data.periodId,
      actor.id,
      parsed.data.decision,
      parsed.data.note ?? "",
    );
    revalidatePath("/accounting");
    revalidatePath("/accounting/settings");
    revalidatePath("/accounting/month-close");
    revalidatePath("/accounting/reports");
    return {
      ok: true,
      message: parsed.data.decision === "APPROVE" ? "Period reopened." : "Reopen request rejected.",
    };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "The reopen request could not be decided.",
        PeriodCloseError,
      ),
    };
  }
}

export async function updateAccountMappingAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  const actor = await requirePermission("accounting.manage");
  const parsed = z
    .object({
      mappingKey: z.enum(
        Object.keys(MAPPING_ACCOUNT_TYPES) as [AccountingMappingKey, ...AccountingMappingKey[]],
      ),
      accountId: z.string().min(1),
    })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Account mapping is invalid." };
  const account = await prisma.accountingAccount.findUnique({
    where: { id: parsed.data.accountId },
  });
  if (!account || !account.active || !account.postingAllowed)
    return { ok: false, message: "Mappings require an active posting account." };
  const expectedType = MAPPING_ACCOUNT_TYPES[parsed.data.mappingKey];
  if (account.accountType !== expectedType)
    return {
      ok: false,
      message: `${parsed.data.mappingKey} requires a${expectedType === "ASSET" || expectedType === "EQUITY" ? "n" : ""} ${expectedType} account.`,
    };
  const allowedSubtypes = MAPPING_ACCOUNT_SUBTYPES[parsed.data.mappingKey];
  if (account.subtype && allowedSubtypes && !allowedSubtypes.includes(account.subtype))
    return {
      ok: false,
      message: `${account.code} ${account.name} is a ${account.subtype} account; ${parsed.data.mappingKey} needs a ${allowedSubtypes.join(" or ")} account.`,
    };
  const previous = await prisma.accountingAccountMapping.findUnique({
    where: {
      accountingSettingsId_mappingKey: {
        accountingSettingsId: "default",
        mappingKey: parsed.data.mappingKey as AccountingMappingKey,
      },
    },
    include: { account: true },
  });
  const updated = await prisma.accountingAccountMapping.upsert({
    where: {
      accountingSettingsId_mappingKey: {
        accountingSettingsId: "default",
        mappingKey: parsed.data.mappingKey as AccountingMappingKey,
      },
    },
    create: {
      accountingSettingsId: "default",
      mappingKey: parsed.data.mappingKey as AccountingMappingKey,
      accountId: account.id,
    },
    update: { accountId: account.id },
  });
  await recordAuditEvent(prisma, {
    actorUserId: actor.id,
    action: "UPDATE",
    entityType: "MASTER_DATA",
    entityId: updated.id,
    entityReference: parsed.data.mappingKey,
    module: "accounting",
    description: `Updated accounting mapping ${parsed.data.mappingKey}.`,
    beforeSnapshot: {
      accountId: previous?.accountId ?? null,
      accountCode: previous?.account.code ?? null,
    },
    afterSnapshot: { accountId: account.id, accountCode: account.code },
    controlEvent: true,
  });
  revalidatePath("/accounting/settings");
  revalidatePath("/accounting/month-close");
  return {
    ok: true,
    message: `Saved: ${parsed.data.mappingKey} → ${account.code} ${account.name}.`,
  };
}

export async function setAccountingAccountActiveAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  await requirePermission("accounting.manage");
  const parsed = z
    .object({ accountId: z.string().min(1), active: z.enum(["true", "false"]) })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Account update is invalid." };
  const active = parsed.data.active === "true";
  const account = await prisma.accountingAccount.findUnique({
    where: { id: parsed.data.accountId },
    include: { mappings: true },
  });
  if (!account) return { ok: false, message: "Account was not found." };
  if (!active && account.mappings.length)
    return { ok: false, message: "Remap this account before deactivating it." };
  await prisma.accountingAccount.update({ where: { id: account.id }, data: { active } });
  revalidatePath("/accounting/chart-of-accounts");
  revalidatePath("/accounting/settings");
  revalidatePath("/accounting/month-close");
  return { ok: true };
}

export async function createAccountingAccountAction(
  _: Result | undefined,
  formData: FormData,
): Promise<Result> {
  await requirePermission("accounting.manage");
  const parsed = z
    .object({
      code: z.string().trim().min(1).max(30),
      name: z.string().trim().min(1).max(160),
      accountType: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]),
      subtype: z.string().trim().max(80).optional(),
      // Seeded chart-of-accounts rows (e.g. "coa-1010") are valid parents but not UUID-shaped.
      parentAccountId: z.preprocess((value) => value || undefined, z.string().min(1).optional()),
      postingAllowed: z.enum(["true", "false"]),
      isControl: z.enum(["true", "false"]),
    })
    .safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { ok: false, message: "Account details are invalid." };
  if (parsed.data.parentAccountId) {
    const parent = await prisma.accountingAccount.findUnique({
      where: { id: parsed.data.parentAccountId },
    });
    if (!parent || parent.accountType !== parsed.data.accountType)
      return { ok: false, message: "The parent account must have the same account type." };
  }
  try {
    await prisma.accountingAccount.create({
      data: {
        code: parsed.data.code,
        name: parsed.data.name,
        accountType: parsed.data.accountType,
        subtype: parsed.data.subtype || null,
        parentAccountId: parsed.data.parentAccountId || null,
        postingAllowed: parsed.data.postingAllowed === "true",
        isControl: parsed.data.isControl === "true",
      },
    });
    revalidatePath("/accounting/chart-of-accounts");
    revalidatePath("/accounting/settings");
    revalidatePath("/accounting/month-close");
    return { ok: true, message: `Account ${parsed.data.code} created.` };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error && error.message.includes("Unique constraint")
          ? "Account code already exists."
          : "Account could not be created.",
    };
  }
}
