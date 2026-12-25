"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { PurchasingActionState } from "@/components/purchasing/action-state";
import {
  cancelGoodsReceipt,
  completeGoodsReceiptQc,
  postGoodsReceipt,
  saveGoodsReceipt,
} from "@/modules/purchasing/application/manage-goods-receipts";
import { requireAnyPermission } from "@/server/auth/licensed-guards";
import { PurchasingRepositoryError } from "@/modules/purchasing/application/contracts";
import { safeActionErrorMessage } from "@/server/shared/action-error";
import { PrismaGoodsReceiptRepository } from "@/server/purchasing/prisma-goods-receipt-repository";
import { PrismaPurchaseInvoiceRepository } from "@/server/purchasing/prisma-purchase-invoice-repository";
import { billGoodsReceipt } from "@/modules/purchasing/application/bill-goods-receipt";
import { hasPermission } from "@/modules/access/domain/principal";
const repository = new PrismaGoodsReceiptRepository();
export async function saveGoodsReceiptAction(
  _state: PurchasingActionState,
  formData: FormData,
): Promise<PurchasingActionState> {
  const actor = await requireAnyPermission(["receiving.manage"]);
  const result = await saveGoodsReceipt(actor, Object.fromEntries(formData), repository);
  if (result.ok && result.id) {
    refresh(result.id);
    redirect(`/purchasing/goods-receiving/${result.id}`);
  }
  return { ok: false, message: result.ok ? "Goods receipt saved." : result.message };
}
export async function postGoodsReceiptAction(
  _state: PurchasingActionState,
  formData: FormData,
): Promise<PurchasingActionState> {
  const actor = await requireAnyPermission(["receiving.manage"]);
  const id = String(formData.get("id") ?? "");
  const result = await postGoodsReceipt(actor, id, repository);
  if (!result.ok) return { ok: false, message: result.message };
  // Round-10: a trusted supplier needs no separate QC step.
  let accepted = false;
  let held = "";
  try {
    accepted = await repository.acceptInFullIfTrusted(id, actor.id);
  } catch (error) {
    held = safeActionErrorMessage(
      error,
      "Automatic acceptance could not run.",
      PurchasingRepositoryError,
    );
  }
  // Simplify S14: the supplier bill came with the goods.
  let billed = "";
  if (formData.get("withBill") === "on") {
    if (!canBill(actor)) billed = " The bill was not entered: purchase invoice rights are needed.";
    else if (!accepted)
      billed = " Enter the supplier bill from this receipt after the quality check.";
    else {
      const bill = await billGoodsReceipt(
        actor,
        { ...Object.fromEntries(formData), goodsReceiptId: id },
        new PrismaPurchaseInvoiceRepository(),
      );
      refreshBills(bill.id);
      billed = bill.ok
        ? " The supplier bill is posted."
        : ` The bill was not entered: ${bill.message}`;
    }
  }
  refresh(id);
  return {
    ok: true,
    message:
      (accepted
        ? "Goods receipt posted and accepted in full (trusted supplier)."
        : held
          ? `Goods receipt posted to quality hold. Automatic acceptance stopped: ${held}`
          : "Goods receipt posted to quality hold.") + billed,
  };
}

/** Simplify S14: book the supplier bill from a checked goods receipt. */
export async function billGoodsReceiptAction(
  _state: PurchasingActionState,
  formData: FormData,
): Promise<PurchasingActionState> {
  const actor = await requireAnyPermission(["purchasing.manage", "purchase_invoices.manage"]);
  const id = String(formData.get("goodsReceiptId") ?? "");
  const result = await billGoodsReceipt(
    actor,
    Object.fromEntries(formData),
    new PrismaPurchaseInvoiceRepository(),
  );
  refresh(id);
  refreshBills(result.id);
  if (result.ok) redirect(`/purchasing/purchase-invoices/${result.id}`);
  return { ok: false, message: result.message };
}

function canBill(actor: Parameters<typeof hasPermission>[0]) {
  return (
    hasPermission(actor, "purchasing.manage") || hasPermission(actor, "purchase_invoices.manage")
  );
}

function refreshBills(id?: string) {
  revalidatePath("/purchasing/purchase-invoices");
  if (id) revalidatePath(`/purchasing/purchase-invoices/${id}`);
  revalidatePath("/accounting/payables");
}
export async function cancelGoodsReceiptAction(
  _state: PurchasingActionState,
  formData: FormData,
): Promise<PurchasingActionState> {
  const actor = await requireAnyPermission(["receiving.manage"]);
  const id = String(formData.get("id") ?? "");
  const result = await cancelGoodsReceipt(
    actor,
    id,
    String(formData.get("reason") ?? ""),
    repository,
  );
  if (result.ok) refresh(id);
  return { ok: result.ok, message: result.ok ? "Draft goods receipt cancelled." : result.message };
}
export async function completeGoodsReceiptQcAction(
  _state: PurchasingActionState,
  formData: FormData,
): Promise<PurchasingActionState> {
  const actor = await requireAnyPermission(["receiving.manage", "quality.manage"]);
  const id = String(formData.get("id") ?? "");
  const result = await completeGoodsReceiptQc(actor, id, Object.fromEntries(formData), repository);
  if (result.ok) {
    refresh(id);
    redirect(`/purchasing/goods-receiving/${id}`);
  }
  return { ok: false, message: result.ok ? "QC completed." : result.message };
}
function refresh(id: string) {
  revalidatePath("/purchasing/goods-receiving");
  revalidatePath(`/purchasing/goods-receiving/${id}`);
  revalidatePath("/purchasing/purchase-orders");
  revalidatePath("/inventory/stock-overview");
  revalidatePath("/inventory/stock-movements");
}
