import "server-only";

import Decimal from "decimal.js";

import { prisma } from "@/server/db/prisma";

/** Ranges are capped so a typo (1 to 9,999,999) cannot build millions of empty rows. */
export const MAX_AUDIT_RANGE = 2000;

export type ReceiptAuditRow = {
  receiptNumber: number;
  status: "USED" | "MISSING" | "DUPLICATE";
  entries: readonly {
    id: string;
    href: string;
    voucherNumber: string;
    date: Date;
    party: string;
    narration: string;
    amount: string;
    documentStatus: string;
  }[];
};

/**
 * ASI "Receipts vs Vouchers": every slip number in the receipt-book range, the receipt(s) that
 * used it, and the gaps (unused or lost slips) and duplicates. Covers customer receipts and the
 * customer-paid-supplier party vouchers, the two documents that carry a receipt-book number.
 */
export async function receiptsVsVouchers(from: number, to: number) {
  const [start, end] = from <= to ? [from, to] : [to, from];
  if (end - start + 1 > MAX_AUDIT_RANGE)
    return { start, end, rows: [] as ReceiptAuditRow[], tooWide: true, total: "0" };
  const [payments, vouchers] = await Promise.all([
    prisma.customerPayment.findMany({
      where: { manualReceiptNumber: { not: null }, reversalOfId: null },
      include: { customer: true, reversalPayment: true },
    }),
    prisma.partyVoucher.findMany({
      where: { manualReceiptNumber: { not: null } },
      include: { customer: true, supplier: true },
    }),
  ]);
  const byNumber = new Map<number, ReceiptAuditRow["entries"][number][]>();
  const add = (slip: string | null, entry: ReceiptAuditRow["entries"][number]) => {
    const value = slipNumber(slip);
    if (value === null || value < start || value > end) return;
    byNumber.set(value, [...(byNumber.get(value) ?? []), entry]);
  };
  for (const payment of payments)
    add(payment.manualReceiptNumber, {
      id: payment.id,
      href: `/sales/payments/${payment.id}`,
      voucherNumber: payment.number,
      date: payment.paymentDate,
      party: payment.customer.name,
      narration: payment.notes ?? payment.referenceNumber ?? "Customer receipt",
      amount: payment.totalAmount.toString(),
      documentStatus: payment.reversalPayment ? "REVERSED" : payment.status,
    });
  for (const voucher of vouchers)
    add(voucher.manualReceiptNumber, {
      id: voucher.id,
      href: `/accounting/party-vouchers/${voucher.id}`,
      voucherNumber: voucher.number,
      date: voucher.voucherDate,
      party: `${voucher.customer?.name ?? ""} -> ${voucher.supplier?.name ?? ""}`,
      narration: voucher.remarks ?? "Customer paid our supplier",
      amount: voucher.amount.toString(),
      documentStatus: voucher.status,
    });
  const rows: ReceiptAuditRow[] = [];
  let total = new Decimal(0);
  for (let receiptNumber = start; receiptNumber <= end; receiptNumber += 1) {
    const entries = byNumber.get(receiptNumber) ?? [];
    const live = entries.filter((entry) => entry.documentStatus === "POSTED");
    for (const entry of live) total = total.add(entry.amount);
    rows.push({
      receiptNumber,
      status: !entries.length ? "MISSING" : live.length > 1 ? "DUPLICATE" : "USED",
      entries,
    });
  }
  return { start, end, rows, tooWide: false, total: total.toFixed(2) };
}

/** The receipt-book numbers in use, for a sensible default range on the report. */
export async function recentReceiptRange() {
  const [payments, vouchers] = await Promise.all([
    prisma.customerPayment.findMany({
      where: { manualReceiptNumber: { not: null } },
      select: { manualReceiptNumber: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
    prisma.partyVoucher.findMany({
      where: { manualReceiptNumber: { not: null } },
      select: { manualReceiptNumber: true },
      orderBy: { createdAt: "desc" },
      take: 200,
    }),
  ]);
  const numbers = [...payments, ...vouchers]
    .map((row) => slipNumber(row.manualReceiptNumber))
    .filter((value): value is number => value !== null);
  if (!numbers.length) return null;
  const max = Math.max(...numbers);
  return { from: Math.max(1, max - 49), to: max };
}

export type GatePassAuditRow = {
  sequence: number;
  status: "INVOICED" | "NOT_INVOICED" | "CANCELLED" | "MISSING";
  dispatch: {
    id: string;
    number: string;
    date: Date;
    customer: string;
    status: string;
    gatePassReference: string | null;
  } | null;
  invoices: readonly { id: string; number: string; date: Date; amount: string; status: string }[];
};

/**
 * ASI "Gate Pass vs Invoices": in this ERP the dispatch note (DN-yyyy-nnnnnn) is the gate pass
 * (goods leaving the
 * factory). Lists every dispatch number in the range with the invoice(s) raised against it, and
 * flags dispatches never invoiced, cancelled, and numbers missing from the sequence.
 */
export async function gatePassVsInvoices(year: number, from: number, to: number) {
  const [start, end] = from <= to ? [from, to] : [to, from];
  if (end - start + 1 > MAX_AUDIT_RANGE)
    return { start, end, rows: [] as GatePassAuditRow[], tooWide: true, total: "0" };
  const numbers = Array.from({ length: end - start + 1 }, (_, index) =>
    dispatchNumber(year, start + index),
  );
  const dispatches = await prisma.salesDispatch.findMany({
    where: { number: { in: numbers } },
    include: {
      customer: true,
      invoiceLines: { include: { salesInvoice: true } },
    },
  });
  const byNumber = new Map(dispatches.map((dispatch) => [dispatch.number, dispatch]));
  let total = new Decimal(0);
  const rows: GatePassAuditRow[] = numbers.map((number, index) => {
    const dispatch = byNumber.get(number);
    if (!dispatch)
      return { sequence: start + index, status: "MISSING", dispatch: null, invoices: [] };
    const invoices = [
      ...new Map(
        dispatch.invoiceLines
          .map((line) => line.salesInvoice)
          .filter((invoice) => invoice.status !== "CANCELLED")
          .map((invoice) => [invoice.id, invoice]),
      ).values(),
    ];
    for (const invoice of invoices)
      if (invoice.status === "POSTED") total = total.add(invoice.grandTotal.toString());
    return {
      sequence: start + index,
      status:
        dispatch.status === "CANCELLED"
          ? "CANCELLED"
          : invoices.length
            ? "INVOICED"
            : "NOT_INVOICED",
      dispatch: {
        id: dispatch.id,
        number: dispatch.number,
        date: dispatch.dispatchAt,
        customer: dispatch.customer.name,
        status: dispatch.status,
        gatePassReference: dispatch.gatePassReference,
      },
      invoices: invoices.map((invoice) => ({
        id: invoice.id,
        number: invoice.number,
        date: invoice.invoiceDate,
        amount: invoice.grandTotal.toString(),
        status: invoice.status,
      })),
    };
  });
  return { start, end, rows, tooWide: false, total: total.toFixed(2) };
}

/** Latest dispatch sequence numbers, for a sensible default range on the report. */
export async function recentDispatchRange() {
  const latest = await prisma.salesDispatch.findFirst({
    orderBy: { createdAt: "desc" },
    select: { number: true },
  });
  const parsed = latest ? parseDispatchNumber(latest.number) : null;
  if (!parsed) return null;
  return { year: parsed.year, from: Math.max(1, parsed.sequence - 49), to: parsed.sequence };
}

function slipNumber(value: string | null) {
  const text = value?.trim() ?? "";
  return /^\d{1,12}$/.test(text) ? Number(text) : null;
}

function dispatchNumber(year: number, sequence: number) {
  return `DN-${year}-${String(sequence).padStart(6, "0")}`;
}

export function parseDispatchNumber(number: string) {
  const match = /^DN-(\d{4})-(\d+)$/.exec(number);
  return match ? { year: Number(match[1]), sequence: Number(match[2]) } : null;
}
