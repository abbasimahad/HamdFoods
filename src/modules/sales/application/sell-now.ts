import Decimal from "decimal.js";
import { z } from "zod";

import type { ApplicationPrincipal } from "@/modules/access/domain/principal";
import { describeValidationIssue } from "@/server/shared/validation-message";
import type { CustomerPaymentRepository } from "./customer-payment-contracts";
import { postCustomerPayment, saveCustomerPayment } from "./manage-customer-payments";
import { postSalesDispatch, saveSalesDispatch } from "./manage-sales-dispatches";
import { postSalesInvoice, saveSalesInvoice } from "./manage-sales-invoices";
import { approveSalesOrder, saveSalesOrder } from "./manage-sales-orders";
import type { DispatchOrderLine, SalesDispatchRepository } from "./sales-dispatch-contracts";
import type { SalesInvoiceRepository } from "./sales-invoice-contracts";
import type { SalesOrderRepository } from "./sales-order-contracts";

/**
 * Simplify S13: "Sell now" for counter and walk-in sales. One screen runs the normal chain:
 * sales order -> approve -> dispatch (oldest stock first) -> post -> invoice -> post ->
 * customer receipt -> post. Every step goes through the ordinary application service, so the
 * same permissions, credit checks, stock rules, postings and audit apply. If a step fails the
 * documents made so far stay as they are and the message says where to finish.
 */

export const SELL_NOW_PERMISSIONS = [
  "sales.manage",
  "sales.approve",
  "sales_invoices.post",
] as const;

export type SellNowRepositories = {
  orders: SalesOrderRepository;
  dispatches: SalesDispatchRepository;
  invoices: SalesInvoiceRepository;
  payments: CustomerPaymentRepository;
};

export type SellNowResult =
  | { ok: true; invoiceId: string; paymentId: string | null; message: string }
  | { ok: false; message: string; href: string | null };

const optional = (max: number) =>
  z.preprocess((value) => String(value ?? "").trim() || undefined, z.string().max(max).optional());
const schema = z
  .object({
    customerId: z.string().uuid("Choose a customer."),
    warehouseId: z.string().uuid("Choose a warehouse."),
    saleDate: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the sale date."),
    payment: z.enum(["FULL", "PART", "NONE"]),
    amountReceived: optional(30),
    method: z.enum(["CASH", "BANK_TRANSFER", "CHEQUE", "CARD", "OTHER"]).default("CASH"),
    treasuryAccountId: optional(60),
    manualReceiptNumber: optional(40),
    notes: optional(1000),
  })
  .refine(
    (value) =>
      value.payment !== "PART" ||
      (/^\d{1,15}(\.\d{1,2})?$/.test(value.amountReceived ?? "") &&
        new Decimal(value.amountReceived!).gt(0)),
    { message: "Enter the amount received.", path: ["amountReceived"] },
  );

export async function sellNow(
  actor: ApplicationPrincipal,
  form: Record<string, unknown>,
  repositories: SellNowRepositories,
): Promise<SellNowResult> {
  const missing = SELL_NOW_PERMISSIONS.filter(
    (permission) => !actor.permissions.includes(permission),
  );
  if (!actor.active || missing.length)
    return {
      ok: false,
      href: null,
      message:
        "Sell now makes, approves and posts the order, dispatch and invoice, so it needs sales, approval and invoice-posting rights. Use the separate screens instead.",
    };
  const parsed = schema.safeParse(form);
  if (!parsed.success)
    return {
      ok: false,
      href: null,
      message: describeValidationIssue(parsed.error.issues[0]) ?? "Check the sale details.",
    };
  const input = parsed.data;
  if (input.payment !== "NONE" && !actor.permissions.includes("customer_payments.manage"))
    return {
      ok: false,
      href: null,
      message: "Recording the money received needs customer-payment rights.",
    };

  // 1. Sales order (validated by the normal order rules), then approval (credit check, reserve).
  const order = await saveSalesOrder(
    actor,
    {
      customerId: input.customerId,
      warehouseId: input.warehouseId,
      orderDate: input.saleDate,
      deliveryDate: input.saleDate,
      customerReference: "Counter sale",
      notes: input.notes ?? "Sell now (counter sale).",
      linesJson: form.linesJson,
    },
    repositories.orders,
  );
  if (!order.ok || !order.id) return stop(order.ok ? "The order was not saved." : order.message);
  const orderHref = `/sales/orders/${order.id}`;
  const approved = await approveSalesOrder(actor, order.id, repositories.orders);
  if (!approved.ok)
    return stop(`The order is saved but not approved: ${approved.message}`, orderHref);

  // 2. Dispatch everything ordered, oldest stock first, and post it (the gate pass).
  const source = await repositories.dispatches.getDispatchOrder(order.id);
  if (!source) return stop("The approved order could not be loaded for dispatch.", orderHref);
  let shortOfStock = false;
  const dispatchLines = source.lines
    .filter((line) => new Decimal(line.remainingPieces).gt(0))
    .map((line) => {
      const remaining = new Decimal(line.remainingPieces);
      const perCarton = Math.max(line.piecesPerCarton, 1);
      const cartons = remaining.divToInt(perCarton);
      const allocations = oldestStockFirst(line, remaining);
      const allocated = allocations.reduce((sum, row) => sum.add(row.quantity), new Decimal(0));
      if (allocated.lt(remaining)) shortOfStock = true;
      return {
        salesOrderLineId: line.id,
        cartons: cartons.toFixed(),
        loosePieces: remaining.sub(cartons.mul(perCarton)).toFixed(),
        allocations,
      };
    });
  if (!dispatchLines.length || shortOfStock)
    return stop(
      "The order is approved, but there is not enough stock to dispatch all of it. Open the order to dispatch what is there.",
      orderHref,
    );
  const dispatch = await saveSalesDispatch(
    actor,
    {
      salesOrderId: order.id,
      dispatchDate: input.saleDate,
      notes: "Sell now (counter sale).",
      linesJson: JSON.stringify(dispatchLines),
    },
    repositories.dispatches,
  );
  if (!dispatch.ok || !dispatch.id)
    return stop(
      `The order is approved but the dispatch was not saved: ${dispatch.ok ? "unknown error" : dispatch.message}`,
      orderHref,
    );
  const dispatchHref = `/sales/dispatches/${dispatch.id}`;
  const posted = await postSalesDispatch(actor, dispatch.id, repositories.dispatches);
  if (!posted.ok)
    return stop(`The dispatch is saved but not posted: ${posted.message}`, dispatchHref);

  // 3. Invoice exactly what went out, and post it.
  const dispatched = await repositories.dispatches.getSalesDispatch(dispatch.id);
  if (!dispatched) return stop("The posted dispatch could not be loaded.", dispatchHref);
  const invoice = await saveSalesInvoice(
    actor,
    {
      salesOrderId: order.id,
      invoiceDate: input.saleDate,
      notes: "Sell now (counter sale).",
      linesJson: JSON.stringify(
        dispatched.lines.map((line) => ({
          salesDispatchLineId: line.id,
          cartons: line.cartons,
          loosePieces: line.loosePieces,
        })),
      ),
    },
    repositories.invoices,
  );
  if (!invoice.ok || !invoice.id)
    return stop(
      `Goods are dispatched but the invoice was not saved: ${invoice.ok ? "unknown error" : invoice.message}`,
      dispatchHref,
    );
  const invoiceHref = `/sales/invoices/${invoice.id}`;
  const invoicePosted = await postSalesInvoice(actor, invoice.id, repositories.invoices);
  if (!invoicePosted.ok)
    return stop(`The invoice is saved but not posted: ${invoicePosted.message}`, invoiceHref);
  if (input.payment === "NONE")
    return {
      ok: true,
      invoiceId: invoice.id,
      paymentId: null,
      message: "Sale done on credit: order, gate pass and invoice are posted.",
    };

  // 4. The money received at the counter, set against this invoice.
  const record = await repositories.invoices.getSalesInvoice(invoice.id);
  if (!record) return stop("The posted invoice could not be loaded.", invoiceHref);
  const total = new Decimal(record.grandTotal);
  const received = input.payment === "FULL" ? total : new Decimal(input.amountReceived!);
  if (received.lte(0))
    return {
      ok: true,
      invoiceId: invoice.id,
      paymentId: null,
      message: "Sale done. The invoice total is nil, so no money was recorded.",
    };
  const payment = await saveCustomerPayment(
    actor,
    {
      customerId: input.customerId,
      paymentDate: input.saleDate,
      method: input.method,
      totalAmount: received.toFixed(2),
      treasuryAccountId: input.treasuryAccountId,
      manualReceiptNumber: input.manualReceiptNumber,
      notes: "Sell now (counter sale).",
      allocationsJson: JSON.stringify([
        { salesInvoiceId: invoice.id, allocatedAmount: Decimal.min(received, total).toFixed(2) },
      ]),
    },
    repositories.payments,
  );
  if (!payment.ok || !payment.id)
    return stop(
      `The invoice is posted but the money received was not saved: ${payment.ok ? "unknown error" : payment.message}`,
      invoiceHref,
    );
  const paymentPosted = await postCustomerPayment(actor, payment.id, repositories.payments);
  if (!paymentPosted.ok)
    return stop(
      `The invoice is posted; the receipt is saved but not posted: ${paymentPosted.message}`,
      `/sales/payments/${payment.id}`,
    );
  return {
    ok: true,
    invoiceId: invoice.id,
    paymentId: payment.id,
    message: received.gte(total)
      ? "Sale done and paid: order, gate pass, invoice and receipt are posted."
      : `Sale done: ${received.toFixed(2)} received, the rest is on the customer's account.`,
  };
}

/** Earliest expiry first (lots without an expiry last), as the dispatch screen suggests. */
function oldestStockFirst(line: DispatchOrderLine, needed: Decimal) {
  const lots = [...line.lots].sort(
    (a, b) =>
      (a.expiryDate?.getTime() ?? Number.MAX_SAFE_INTEGER) -
      (b.expiryDate?.getTime() ?? Number.MAX_SAFE_INTEGER),
  );
  let remaining = needed;
  const allocations: { productionLotId: string; quantity: string }[] = [];
  for (const lot of lots) {
    if (remaining.lte(0)) break;
    const quantity = Decimal.min(remaining, lot.availablePieces);
    if (quantity.lte(0)) continue;
    allocations.push({ productionLotId: lot.id, quantity: quantity.toFixed() });
    remaining = remaining.sub(quantity);
  }
  return allocations;
}

function stop(message: string, href: string | null = null): SellNowResult {
  return { ok: false, message, href };
}
