"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { PARTY_VOUCHER_KINDS } from "@/modules/accounting/domain/party-vouchers";
import {
  PartyVoucherError,
  reversePartyVoucher,
  savePartyVoucher,
} from "@/server/accounting/prisma-party-voucher-repository";
import { AccountingPostingError } from "@/server/accounting/transactional-accounting-posting";
import { requirePermission } from "@/server/auth/licensed-guards";
import { safeActionErrorMessage } from "@/server/shared/action-error";

export type PartyVoucherActionResult =
  { ok: true; message: string; id?: string } | { ok: false; message: string };

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a valid date.")
  .transform((value) => new Date(`${value}T00:00:00.000Z`));
const optional = (limit: number) =>
  z.preprocess(
    (value) => String(value ?? "").trim() || undefined,
    z.string().max(limit).optional(),
  );

const saveSchema = z.object({
  kind: z.enum(PARTY_VOUCHER_KINDS),
  voucherDate: day,
  customerId: optional(80),
  supplierId: optional(80),
  side: z.preprocess(
    (value) => String(value ?? "").trim() || undefined,
    z.enum(["DEBIT", "CREDIT"]).optional(),
  ),
  amount: z.string().trim().min(1, "Enter an amount.").max(40),
  manualReceiptNumber: optional(40),
  remarks: optional(1000),
});

export async function savePartyVoucherAction(
  _: PartyVoucherActionResult | undefined,
  form: FormData,
): Promise<PartyVoucherActionResult> {
  const actor = await requirePermission("accounting.manage");
  const parsed = saveSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the voucher fields." };
  try {
    const id = await savePartyVoucher(actor.id, parsed.data);
    revalidatePath("/accounting/party-vouchers");
    revalidatePath("/accounting/receivables");
    revalidatePath("/accounting/payables");
    return { ok: true, message: "Voucher posted.", id };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "The voucher could not be posted.",
        PartyVoucherError,
        AccountingPostingError,
      ),
    };
  }
}

const reverseSchema = z.object({
  id: z.string().min(1),
  reversalDate: day,
  reason: z.string().trim().min(3, "Give a reason of at least 3 characters.").max(1000),
});

export async function reversePartyVoucherAction(
  _: PartyVoucherActionResult | undefined,
  form: FormData,
): Promise<PartyVoucherActionResult> {
  const actor = await requirePermission("accounting.manage");
  const parsed = reverseSchema.safeParse(Object.fromEntries(form));
  if (!parsed.success)
    return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the reversal fields." };
  try {
    await reversePartyVoucher(
      parsed.data.id,
      actor.id,
      parsed.data.reversalDate,
      parsed.data.reason,
    );
    revalidatePath("/accounting/party-vouchers");
    revalidatePath(`/accounting/party-vouchers/${parsed.data.id}`);
    return { ok: true, message: "Voucher reversed." };
  } catch (error) {
    return {
      ok: false,
      message: safeActionErrorMessage(
        error,
        "The voucher could not be reversed.",
        PartyVoucherError,
        AccountingPostingError,
      ),
    };
  }
}
