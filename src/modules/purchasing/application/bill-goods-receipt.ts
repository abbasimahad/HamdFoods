import Decimal from "decimal.js";
import { z } from "zod";

import type { ApplicationPrincipal } from "@/modules/access/domain/principal";
import { describeValidationIssue } from "@/server/shared/validation-message";
import { postPurchaseInvoice, savePurchaseInvoice } from "./manage-purchase-invoices";
import type { PurchaseInvoiceRepository } from "./purchase-invoice-contracts";

/**
 * Simplify S14: "Receive and bill together". When the supplier's bill comes with the goods,
 * book it straight from the goods receipt: every accepted quantity not yet billed, at the
 * purchase order's rate and tax, matched to this receipt, saved and posted through the normal
 * purchase-invoice service (so price/tax variance, payables and audit work as usual).
 */
export type BillGoodsReceiptResult =
  { ok: true; id: string } | { ok: false; message: string; id?: string };

const schema = z.object({
  goodsReceiptId: z.string().uuid(),
  supplierInvoiceNumber: z.string().trim().min(1, "Enter the supplier's bill number.").max(120),
  invoiceDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the bill date."),
  dueDate: z.preprocess(
    (value) => String(value ?? "").trim() || undefined,
    z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
  ),
});

export async function billGoodsReceipt(
  actor: ApplicationPrincipal,
  form: Record<string, unknown>,
  repository: PurchaseInvoiceRepository,
): Promise<BillGoodsReceiptResult> {
  const parsed = schema.safeParse(form);
  if (!parsed.success)
    return {
      ok: false,
      message: describeValidationIssue(parsed.error.issues[0]) ?? "Check the bill details.",
    };
  const input = parsed.data;
  const [receiptLines, orderLines] = await Promise.all([
    repository.listEligibleGoodsReceiptLines(),
    repository.listEligiblePurchaseOrderLines(),
  ]);
  const toBill = receiptLines.filter((line) => line.goodsReceiptId === input.goodsReceiptId);
  if (!toBill.length)
    return {
      ok: false,
      message:
        "Nothing on this receipt is ready to bill: it must pass quality check first, or it is already billed.",
    };
  const byOrderLine = new Map<string, typeof toBill>();
  for (const line of toBill)
    byOrderLine.set(line.purchaseOrderLineId, [
      ...(byOrderLine.get(line.purchaseOrderLineId) ?? []),
      line,
    ]);
  const lines = [];
  let supplierId: string | null = null;
  for (const [purchaseOrderLineId, matches] of byOrderLine) {
    const orderLine = orderLines.find((line) => line.purchaseOrderLineId === purchaseOrderLineId);
    if (!orderLine)
      return { ok: false, message: "The purchase order behind this receipt can not be billed." };
    supplierId = orderLine.supplierId;
    const quantity = matches.reduce(
      (total, match) => total.add(match.remainingToInvoice),
      new Decimal(0),
    );
    lines.push({
      purchaseOrderLineId,
      invoicedQuantity: quantity.toFixed(),
      invoicedUnitRate: orderLine.poUnitRate,
      taxPercent: orderLine.poTaxPercent,
      matches: matches.map((match) => ({
        goodsReceiptLineId: match.goodsReceiptLineId,
        matchedQuantity: match.remainingToInvoice,
      })),
    });
  }
  const saved = await savePurchaseInvoice(
    actor,
    {
      supplierId,
      supplierInvoiceNumber: input.supplierInvoiceNumber,
      invoiceDate: input.invoiceDate,
      dueDate: input.dueDate,
      notes: `Billed with goods receipt ${toBill[0]!.goodsReceiptNumber}.`,
      linesJson: JSON.stringify(lines),
    },
    repository,
  );
  if (!saved.ok || !saved.id)
    return { ok: false, message: saved.ok ? "The bill was not saved." : saved.message };
  const posted = await postPurchaseInvoice(actor, saved.id, repository);
  if (!posted.ok)
    return {
      ok: false,
      id: saved.id,
      message: `The bill is saved as a draft but not posted: ${posted.message}`,
    };
  return { ok: true, id: saved.id };
}
