"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  ExpenseGroupError,
  assignExpenseGroup,
  saveExpenseGroup,
  setExpenseGroupActive,
} from "@/server/accounting/prisma-expense-group-repository";
import { requirePermission } from "@/server/auth/licensed-guards";
import { safeActionErrorMessage } from "@/server/shared/action-error";

export type ExpenseGroupActionResult = { ok: boolean; message: string };

const PATH = "/accounting/expense-groups";

export async function saveExpenseGroupAction(
  _: ExpenseGroupActionResult | undefined,
  form: FormData,
): Promise<ExpenseGroupActionResult> {
  const actor = await requirePermission("accounting.manage");
  const parsed = z
    .object({
      id: z.preprocess((value) => String(value ?? "").trim() || undefined, z.string().optional()),
      code: z.string().max(30),
      name: z.string().max(160),
      budgetPercent: z.string().max(20).optional(),
    })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { ok: false, message: "Check the expense group fields." };
  try {
    await saveExpenseGroup(actor.id, parsed.data);
    revalidatePath(PATH);
    return { ok: true, message: "Expense group saved." };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "The expense group could not be saved.",
        ExpenseGroupError,
      ),
    };
  }
}

export async function setExpenseGroupActiveAction(
  _: ExpenseGroupActionResult | undefined,
  form: FormData,
): Promise<ExpenseGroupActionResult> {
  const actor = await requirePermission("accounting.manage");
  const parsed = z
    .object({ id: z.string().min(1), active: z.enum(["true", "false"]) })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  try {
    await setExpenseGroupActive(actor.id, parsed.data.id, parsed.data.active === "true");
    revalidatePath(PATH);
    return { ok: true, message: "Saved." };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "The expense group could not be updated.",
        ExpenseGroupError,
      ),
    };
  }
}

export async function assignExpenseGroupAction(
  _: ExpenseGroupActionResult | undefined,
  form: FormData,
): Promise<ExpenseGroupActionResult> {
  const actor = await requirePermission("accounting.manage");
  const parsed = z
    .object({ accountId: z.string().min(1), expenseGroupId: z.string().optional() })
    .safeParse(Object.fromEntries(form));
  if (!parsed.success) return { ok: false, message: "Invalid request." };
  try {
    await assignExpenseGroup(actor.id, parsed.data.accountId, parsed.data.expenseGroupId || null);
    revalidatePath(PATH);
    return { ok: true, message: "Saved." };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "The account could not be assigned.",
        ExpenseGroupError,
      ),
    };
  }
}
