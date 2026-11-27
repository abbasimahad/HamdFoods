import "server-only";

import Decimal from "decimal.js";
import { Prisma } from "@/generated/prisma/client";
import { hasReversalConflict } from "@/modules/accounting/domain/reversal-integrity";
import { SALES_ORDER_PAGE_SIZE } from "@/modules/sales/domain/sales-orders";
import { prisma } from "@/server/db/prisma";
import {
  postCustomerPaymentAccounting,
  reverseCustomerPaymentAccounting,
} from "@/server/accounting/transactional-accounting-posting";
import {
  effectiveCustomerPaymentWhere,
  isEffectivePostedPayment,
} from "@/server/accounting/payment-effectiveness";
import { recordAuditEvent } from "@/server/audit/audit-event";
import { customerInvoiceSettlement } from "@/server/sales/customer-invoice-settlement";
import { CustomerPaymentRepositoryError } from "@/modules/sales/application/customer-payment-contracts";
import type {
  CustomerAging,
  CustomerPaymentInput,
  CustomerPaymentPage,
  CustomerPaymentQuery,
  CustomerPaymentRecord,
  CustomerPaymentReferences,
  CustomerPaymentRepository,
  CustomerStatement,
  OpenInvoice,
} from "@/modules/sales/application/customer-payment-contracts";

const postedAllocations = {
  where: { customerPayment: effectiveCustomerPaymentWhere() },
  include: { customerPayment: true },
};
const completedReturns = {
  where: { status: "COMPLETED" as const },
  include: { ledgerEntry: true },
};
const paymentInclude = {
  customer: true,
  createdBy: true,
  postedBy: true,
  cancelledBy: true,
  reversalOf: { select: { number: true } },
  treasuryAccount: { select: { name: true } },
  reversalPayment: { select: { number: true } },
  allocations: {
    include: {
      salesInvoice: {
        include: { paymentAllocations: postedAllocations, salesReturns: completedReturns },
      },
    },
  },
} satisfies Prisma.CustomerPaymentInclude;
type PaymentRow = Prisma.CustomerPaymentGetPayload<{ include: typeof paymentInclude }>;

export class PrismaCustomerPaymentRepository implements CustomerPaymentRepository {
  async getCustomerPaymentReferences(): Promise<CustomerPaymentReferences> {
    const [customers, treasuries] = await Promise.all([
      prisma.customer.findMany({
        where: { active: true },
        select: { id: true, code: true, name: true },
        orderBy: [{ name: "asc" }, { code: "asc" }],
        take: 1000,
      }),
      prisma.treasuryAccount.findMany({
        where: { active: true },
        select: { id: true, code: true, name: true, accountType: true },
        orderBy: { code: "asc" },
      }),
    ]);
    return { customers, treasuries };
  }

  async getOpenInvoices(customerId: string): Promise<readonly OpenInvoice[]> {
    return openInvoices(prisma, customerId);
  }

  async createCustomerPayment(input: CustomerPaymentInput) {
    return serializable((transaction) => savePayment(transaction, input));
  }
  async updateCustomerPayment(input: CustomerPaymentInput & { id: string }) {
    return serializable(async (transaction) => {
      const payment = await transaction.customerPayment.findUnique({
        where: { id: input.id },
        select: { status: true, number: true },
      });
      if (!payment) throw problem("not-found", "Payment no longer exists.");
      if (payment.status !== "DRAFT")
        throw problem("invalid-state", "Only draft payments can be edited.");
      return savePayment(transaction, input);
    });
  }
  async getCustomerPayment(id: string) {
    const payment = await prisma.customerPayment.findUnique({
      where: { id },
      include: paymentInclude,
    });
    return payment ? mapPayment(payment) : null;
  }

  async listCustomerPayments(
    query: CustomerPaymentQuery,
  ): Promise<CustomerPaymentPage<Omit<CustomerPaymentRecord, "allocations">>> {
    const where = {
      ...(query.query
        ? {
            OR: [
              { number: { contains: query.query, mode: "insensitive" as const } },
              { customer: { name: { contains: query.query, mode: "insensitive" as const } } },
              { referenceNumber: { contains: query.query, mode: "insensitive" as const } },
              {
                manualReceiptNumber: { contains: query.query, mode: "insensitive" as const },
              },
            ],
          }
        : {}),
      ...(query.customerId ? { customerId: query.customerId } : {}),
      ...(query.method ? { method: query.method } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.dateFrom || query.dateTo
        ? {
            paymentDate: {
              ...(query.dateFrom ? { gte: query.dateFrom } : {}),
              ...(query.dateTo ? { lte: query.dateTo } : {}),
            },
          }
        : {}),
    };
    const [total, rows] = await prisma.$transaction([
      prisma.customerPayment.count({ where }),
      prisma.customerPayment.findMany({
        where,
        include: paymentInclude,
        orderBy: [{ paymentDate: "desc" }, { number: "desc" }],
        skip: (query.page - 1) * SALES_ORDER_PAGE_SIZE,
        take: SALES_ORDER_PAGE_SIZE,
      }),
    ]);
    return {
      records: rows.map(mapPayment),
      total,
      page: query.page,
      pageCount: Math.max(1, Math.ceil(total / SALES_ORDER_PAGE_SIZE)),
    };
  }

  async postCustomerPayment(id: string, actorUserId: string) {
    await serializable(async (transaction) => {
      const payment = await transaction.customerPayment.findUnique({
        where: { id },
        include: { customer: true, allocations: true },
      });
      if (!payment) throw problem("not-found", "Payment no longer exists.");
      if (payment.status !== "DRAFT")
        throw problem("invalid-state", "Only draft payments can be posted.");
      if (!payment.customer.active) throw problem("invalid-reference", "Customer is inactive.");
      await validateAllocations(
        transaction,
        payment.customerId,
        payment.totalAmount,
        payment.allocations,
      );
      await transaction.customerLedgerEntry.create({
        data: {
          customerId: payment.customerId,
          entryType: "CUSTOMER_PAYMENT",
          entryDate: payment.paymentDate,
          signedAmount: new Decimal(payment.totalAmount.toString()).negated().toFixed(),
          customerPaymentId: payment.id,
          referenceType: "CUSTOMER_PAYMENT",
          referenceId: payment.id,
          description: `Customer payment ${payment.number} receivable credit.`,
          createdByUserId: actorUserId,
        },
      });
      await transaction.customerPayment.update({
        where: { id },
        data: { status: "POSTED", postedByUserId: actorUserId, postedAt: new Date() },
      });
      await postCustomerPaymentAccounting(transaction, payment.id, actorUserId);
      await recordAuditEvent(transaction, {
        actorUserId,
        action: "POST",
        entityType: "CUSTOMER_PAYMENT",
        entityId: payment.id,
        entityReference: payment.number,
        module: "sales",
        description: `Posted customer payment ${payment.number}.`,
        metadata: {
          totalAmount: payment.totalAmount.toString(),
          allocatedAmount: sum(
            payment.allocations.map((allocation) => allocation.allocatedAmount),
          ).toFixed(),
        },
        beforeSnapshot: { status: payment.status },
        afterSnapshot: { status: "POSTED" },
        controlEvent: true,
      });
    });
  }

  async cancelCustomerPayment(id: string, reason: string, actorUserId: string) {
    await serializable(async (transaction) => {
      const payment = await transaction.customerPayment.findUnique({
        where: { id },
        select: { status: true, number: true },
      });
      if (!payment) throw problem("not-found", "Payment no longer exists.");
      if (payment.status !== "DRAFT")
        throw problem("invalid-state", "Only draft payments can be cancelled.");
      await transaction.customerPayment.update({
        where: { id },
        data: {
          status: "CANCELLED",
          cancelledByUserId: actorUserId,
          cancelledAt: new Date(),
          cancellationReason: reason,
        },
      });
      await recordAuditEvent(transaction, {
        actorUserId,
        action: "CANCEL",
        entityType: "CUSTOMER_PAYMENT",
        entityId: id,
        entityReference: payment.number,
        module: "sales",
        description: `Cancelled draft customer payment ${payment.number}.`,
        reasonCode: "OTHER",
        reason,
        controlEvent: true,
      });
    });
  }

  async reverseCustomerPayment(
    id: string,
    actorUserId: string,
    reversalDate: Date,
    reason: string,
  ) {
    return serializable(async (transaction) => {
      const effectiveReversalDate = validDate(reversalDate, "Reversal date");
      const original = await transaction.customerPayment.findUnique({
        where: { id },
        include: { reversalPayment: true },
      });
      if (!original || original.status !== "POSTED")
        throw problem("invalid-state", "Only posted customer payments can be reversed.");
      if (
        hasReversalConflict({
          reversalOfId: original.reversalOfId,
          hasLinkedReversal: Boolean(original.reversalPayment),
        })
      )
        throw problem("conflict", "This customer payment already has a reversal.");
      const reversalReason = requiredReason(reason, "Reversal reason");
      const reversal = await transaction.customerPayment.create({
        data: {
          number: await nextPaymentNumber(transaction, effectiveReversalDate),
          customerId: original.customerId,
          paymentDate: effectiveReversalDate,
          method: original.method,
          totalAmount: original.totalAmount,
          referenceNumber: original.referenceNumber,
          bankName: original.bankName,
          chequeNumber: original.chequeNumber,
          chequeDate: original.chequeDate,
          treasuryAccountId: original.treasuryAccountId,
          notes: `Reversal of ${original.number}.`,
          status: "POSTED",
          reversalOfId: original.id,
          reversalReason,
          createdByUserId: actorUserId,
          postedByUserId: actorUserId,
          postedAt: new Date(),
        },
      });
      await transaction.customerLedgerEntry.create({
        data: {
          customerId: original.customerId,
          entryType: "ADJUSTMENT",
          entryDate: effectiveReversalDate,
          signedAmount: original.totalAmount,
          customerPaymentId: reversal.id,
          referenceType: "CUSTOMER_PAYMENT_REVERSAL",
          referenceId: reversal.id,
          description: `Reversal of customer payment ${original.number}.`,
          createdByUserId: actorUserId,
        },
      });
      await reverseCustomerPaymentAccounting(transaction, reversal.id, actorUserId);
      await recordAuditEvent(transaction, {
        actorUserId,
        action: "REVERSE",
        entityType: "CUSTOMER_PAYMENT",
        entityId: reversal.id,
        entityReference: reversal.number,
        module: "sales",
        description: `Reversed customer payment ${original.number}.`,
        reasonCode: "ACCOUNTING_CORRECTION",
        reason: reversalReason,
        related: {
          entityType: "CUSTOMER_PAYMENT",
          entityId: original.id,
          reference: original.number,
        },
        controlEvent: true,
      });
      return reversal.id;
    });
  }

  async allocatePostedCustomerCredit(
    id: string,
    allocations: readonly { salesInvoiceId: string; allocatedAmount: string }[],
    actorUserId: string,
  ) {
    await serializable(async (transaction) => {
      const payment = await transaction.customerPayment.findUnique({
        where: { id },
        include: { allocations: true, reversalPayment: true },
      });
      if (!payment) throw problem("not-found", "Payment no longer exists.");
      if (!isEffectivePostedPayment(payment))
        throw problem("invalid-state", "Only effective posted payment credit can be allocated.");
      const existing = sum(payment.allocations.map((allocation) => allocation.allocatedAmount));
      const additions = await preparedAllocations(transaction, payment.customerId, allocations);
      const totalAdditions = sum(additions.map((allocation) => allocation.allocatedAmount));
      if (existing.add(totalAdditions).gt(payment.totalAmount.toString()))
        throw problem(
          "allocation",
          "Allocation exceeds the payment's remaining unallocated credit.",
        );
      await transaction.customerPaymentAllocation.createMany({
        data: additions.map((allocation) => ({
          customerPaymentId: payment.id,
          salesInvoiceId: allocation.salesInvoiceId,
          allocatedAmount: allocation.allocatedAmount,
          createdByUserId: actorUserId,
        })),
      });
      await recordAuditEvent(transaction, {
        actorUserId,
        action: "ALLOCATE",
        entityType: "CUSTOMER_PAYMENT",
        entityId: payment.id,
        entityReference: payment.number,
        module: "sales",
        description: `Allocated posted customer payment ${payment.number}.`,
        metadata: {
          allocationCount: additions.length,
          allocatedAmount: totalAdditions.toFixed(),
          totalAllocatedAfter: existing.add(totalAdditions).toFixed(),
        },
        controlEvent: true,
      });
    });
  }

  async getCustomerStatement(
    customerId: string,
    dateFrom?: Date,
    dateTo?: Date,
  ): Promise<CustomerStatement | null> {
    const customer = await prisma.customer.findUnique({
      where: { id: customerId },
      select: { code: true, name: true },
    });
    if (!customer) return null;
    const [opening, entries] = await Promise.all([
      prisma.customerLedgerEntry.aggregate({
        where: { customerId, ...(dateFrom ? { entryDate: { lt: dateFrom } } : {}) },
        _sum: { signedAmount: true },
      }),
      prisma.customerLedgerEntry.findMany({
        where: {
          customerId,
          ...(dateFrom || dateTo
            ? {
                entryDate: {
                  ...(dateFrom ? { gte: dateFrom } : {}),
                  ...(dateTo ? { lte: dateTo } : {}),
                },
              }
            : {}),
        },
        include: { salesInvoice: true, customerPayment: true, salesReturn: true },
        orderBy: [{ entryDate: "asc" }, { createdAt: "asc" }],
      }),
    ]);
    let running = new Decimal(opening._sum.signedAmount?.toString() ?? "0");
    const rows = entries.map((entry) => {
      const amount = new Decimal(entry.signedAmount.toString());
      running = running.add(amount);
      return {
        date: entry.entryDate,
        reference:
          entry.salesInvoice?.number ??
          entry.customerPayment?.number ??
          entry.salesReturn?.number ??
          entry.referenceId,
        type: entry.entryType,
        debit: amount.gt(0) ? amount.toFixed() : "0",
        credit: amount.lt(0) ? amount.negated().toFixed() : "0",
        runningBalance: running.toFixed(),
      };
    });
    return {
      customerName: customer.name,
      customerCode: customer.code,
      openingBalance: new Decimal(opening._sum.signedAmount?.toString() ?? "0").toFixed(),
      closingBalance: running.toFixed(),
      rows,
    };
  }

  async getCustomerAging(customerId: string): Promise<CustomerAging> {
    const invoices = await openInvoices(prisma, customerId);
    const today = new Date();
    const buckets = {
      current: new Decimal(0),
      days1To30: new Decimal(0),
      days31To60: new Decimal(0),
      days61To90: new Decimal(0),
      days90Plus: new Decimal(0),
    };
    for (const invoice of invoices) {
      const amount = new Decimal(invoice.outstandingAmount);
      const days = Math.floor((today.valueOf() - invoice.dueDate.valueOf()) / 86_400_000);
      if (days <= 0) buckets.current = buckets.current.add(amount);
      else if (days <= 30) buckets.days1To30 = buckets.days1To30.add(amount);
      else if (days <= 60) buckets.days31To60 = buckets.days31To60.add(amount);
      else if (days <= 90) buckets.days61To90 = buckets.days61To90.add(amount);
      else buckets.days90Plus = buckets.days90Plus.add(amount);
    }
    return {
      current: buckets.current.toFixed(),
      days1To30: buckets.days1To30.toFixed(),
      days31To60: buckets.days31To60.toFixed(),
      days61To90: buckets.days61To90.toFixed(),
      days90Plus: buckets.days90Plus.toFixed(),
      overdue: buckets.days1To30
        .add(buckets.days31To60)
        .add(buckets.days61To90)
        .add(buckets.days90Plus)
        .toFixed(),
    };
  }
}

async function savePayment(
  transaction: Prisma.TransactionClient,
  input: CustomerPaymentInput & { id?: string },
) {
  const customer = await transaction.customer.findUnique({
    where: { id: input.customerId },
    select: { active: true },
  });
  if (!customer || !customer.active)
    throw problem("invalid-reference", "Select an active customer.");
  const paymentDate = parseDate(input.paymentDate);
  const chequeDate = input.chequeDate ? parseDate(input.chequeDate) : null;
  const totalAmount = exactPositive(input.totalAmount, "Payment amount");
  if (totalAmount.decimalPlaces() > 2)
    throw problem("invalid-reference", "Payment amount can have at most 2 decimal places.");
  const allocations = await preparedAllocations(transaction, input.customerId, input.allocations);
  const allocatedAmount = sum(allocations.map((allocation) => allocation.allocatedAmount));
  if (allocatedAmount.gt(totalAmount))
    throw problem("allocation", "Allocated amount cannot exceed the payment amount.");
  // A cheque/transfer reference reused for the same customer and method is
  // almost always the same instrument entered twice, not a coincidence --
  // nothing previously stopped that duplicate data entry.
  // Only live receipts count: a reversed (bounced) receipt and its reversal row no longer hold
  // the instrument, so a re-presented cheque can be entered again.
  const liveInstrument = {
    status: { in: ["DRAFT", "POSTED"] as ("DRAFT" | "POSTED")[] },
    reversalOfId: null,
    reversalPayment: { is: null },
    ...(input.id ? { id: { not: input.id } } : {}),
  } satisfies Prisma.CustomerPaymentWhereInput;
  const liveReceipt = {
    customerId: input.customerId,
    ...liveInstrument,
  } satisfies Prisma.CustomerPaymentWhereInput;
  const reference = input.referenceNumber?.trim();
  if (reference && input.method !== "CASH") {
    const duplicate = await transaction.customerPayment.findFirst({
      where: { ...liveReceipt, method: input.method, referenceNumber: reference },
      select: { number: true },
    });
    if (duplicate)
      throw problem(
        "invalid-reference",
        `Reference ${reference} is already used on payment ${duplicate.number} for this customer.`,
      );
  }
  // ASI parity (T4): a receipt-book slip is used once. A cancelled or reversed receipt frees it.
  const slip = input.manualReceiptNumber?.trim();
  if (slip) {
    const [payment, voucher] = await Promise.all([
      transaction.customerPayment.findFirst({
        where: { ...liveInstrument, manualReceiptNumber: { equals: slip, mode: "insensitive" } },
        select: { number: true },
      }),
      transaction.partyVoucher.findFirst({
        where: { status: "POSTED", manualReceiptNumber: { equals: slip, mode: "insensitive" } },
        select: { number: true },
      }),
    ]);
    const used = payment?.number ?? voucher?.number;
    if (used) throw problem("invalid-reference", `Receipt no. ${slip} is already used on ${used}.`);
  }
  // BUG-25: the separate cheque-number field was never checked, so the same cheque could be
  // recorded twice under different references.
  const chequeNumber = input.chequeNumber?.trim();
  if (chequeNumber) {
    const duplicate = await transaction.customerPayment.findFirst({
      where: { ...liveReceipt, chequeNumber: { equals: chequeNumber, mode: "insensitive" } },
      select: { number: true },
    });
    if (duplicate)
      throw problem(
        "invalid-reference",
        `Cheque ${chequeNumber} is already recorded on payment ${duplicate.number} for this customer.`,
      );
    // CTRL-2 (policy confirmed): a cheque is identified by its bank and number, so the same
    // bank + number on another customer's live receipt is the same instrument recorded twice.
    // The same number from a different bank is a different cheque and stays allowed.
    const bank = input.bankName?.trim();
    const otherCustomer = await transaction.customerPayment.findFirst({
      where: {
        ...liveInstrument,
        customerId: { not: input.customerId },
        chequeNumber: { equals: chequeNumber, mode: "insensitive" },
        ...(bank
          ? { bankName: { equals: bank, mode: "insensitive" } }
          : { OR: [{ bankName: null }, { bankName: "" }] }),
      },
      select: { number: true, customer: { select: { name: true } } },
    });
    if (otherCustomer)
      throw problem(
        "invalid-reference",
        `Cheque ${chequeNumber}${bank ? ` from ${bank}` : ""} is already recorded on payment ${otherCustomer.number} for ${otherCustomer.customer.name}.`,
      );
  }
  const header = {
    customerId: input.customerId,
    paymentDate,
    method: input.method,
    totalAmount: totalAmount.toFixed(),
    referenceNumber: input.referenceNumber ?? null,
    manualReceiptNumber: slip || null,
    bankName: input.bankName ?? null,
    chequeNumber: input.chequeNumber?.trim() || null,
    chequeDate,
    notes: input.notes ?? null,
    treasuryAccountId: input.treasuryAccountId ?? null,
  };
  if (input.id) {
    await transaction.customerPaymentAllocation.deleteMany({
      where: { customerPaymentId: input.id },
    });
    await transaction.customerPayment.update({
      where: { id: input.id },
      data: {
        ...header,
        allocations: {
          create: allocations.map((allocation) => ({
            salesInvoiceId: allocation.salesInvoiceId,
            allocatedAmount: allocation.allocatedAmount,
            createdByUserId: input.actorUserId,
          })),
        },
      },
    });
    return input.id;
  }
  const number = await nextPaymentNumber(transaction, paymentDate);
  return (
    await transaction.customerPayment.create({
      data: {
        number,
        ...header,
        createdByUserId: input.actorUserId,
        allocations: {
          create: allocations.map((allocation) => ({
            salesInvoiceId: allocation.salesInvoiceId,
            allocatedAmount: allocation.allocatedAmount,
            createdByUserId: input.actorUserId,
          })),
        },
      },
    })
  ).id;
}

async function nextPaymentNumber(transaction: Prisma.TransactionClient, paymentDate: Date) {
  const sequence = await transaction.customerPaymentSequence.upsert({
    where: { year: paymentDate.getUTCFullYear() },
    create: { year: paymentDate.getUTCFullYear(), nextValue: 2 },
    update: { nextValue: { increment: 1 } },
  });
  return `RCPT-${paymentDate.getUTCFullYear()}-${String(sequence.nextValue - 1).padStart(6, "0")}`;
}

async function preparedAllocations(
  transaction: Prisma.TransactionClient,
  customerId: string,
  allocations: readonly { salesInvoiceId: string; allocatedAmount: string }[],
) {
  const invoiceIds = allocations.map((allocation) => allocation.salesInvoiceId);
  if (new Set(invoiceIds).size !== invoiceIds.length)
    throw problem("allocation", "An invoice can appear only once in an allocation request.");
  const invoices = await transaction.salesInvoice.findMany({
    where: { id: { in: invoiceIds }, customerId, status: "POSTED" },
    include: { paymentAllocations: postedAllocations, salesReturns: completedReturns },
  });
  if (invoices.length !== invoiceIds.length)
    throw problem(
      "invalid-reference",
      "Allocations must reference posted invoices for this customer.",
    );
  return allocations.map((allocation) => {
    const amount = exactPositive(allocation.allocatedAmount, "Allocation amount");
    const invoice = invoices.find((candidate) => candidate.id === allocation.salesInvoiceId)!;
    const outstanding = customerInvoiceSettlement(invoice).presentationOutstanding;
    if (amount.gt(outstanding))
      throw problem(
        "allocation",
        `Allocation exceeds outstanding amount on invoice ${invoice.number}.`,
      );
    return { salesInvoiceId: invoice.id, allocatedAmount: amount.toFixed() };
  });
}

async function validateAllocations(
  transaction: Prisma.TransactionClient,
  customerId: string,
  totalAmount: Prisma.Decimal,
  allocations: readonly { salesInvoiceId: string; allocatedAmount: Prisma.Decimal }[],
) {
  const prepared = await preparedAllocations(
    transaction,
    customerId,
    allocations.map((allocation) => ({
      salesInvoiceId: allocation.salesInvoiceId,
      allocatedAmount: allocation.allocatedAmount.toString(),
    })),
  );
  if (sum(prepared.map((allocation) => allocation.allocatedAmount)).gt(totalAmount.toString()))
    throw problem("allocation", "Allocated amount cannot exceed the payment amount.");
}
async function openInvoices(
  client: Prisma.TransactionClient | typeof prisma,
  customerId: string,
): Promise<readonly OpenInvoice[]> {
  const invoices = await client.salesInvoice.findMany({
    where: { customerId, status: "POSTED" },
    include: { paymentAllocations: postedAllocations, salesReturns: completedReturns },
    orderBy: [{ dueDate: "asc" }, { invoiceDate: "asc" }, { number: "asc" }],
  });
  return invoices
    .map((invoice) => {
      const settlement = customerInvoiceSettlement(invoice);
      return {
        id: invoice.id,
        number: invoice.number,
        invoiceDate: invoice.invoiceDate,
        dueDate: invoice.dueDate,
        originalAmount: invoice.grandTotal.toString(),
        alreadyPaid: settlement.effectivePayments.toFixed(),
        outstandingAmount: settlement.presentationOutstanding.toFixed(),
      };
    })
    .filter((invoice) => new Decimal(invoice.outstandingAmount).gt(0));
}
function mapPayment(payment: PaymentRow): CustomerPaymentRecord {
  const allocatedAmount = sum(payment.allocations.map((allocation) => allocation.allocatedAmount));
  const isEffective =
    payment.status === "POSTED" && !payment.reversalOf && !payment.reversalPayment;
  return {
    id: payment.id,
    number: payment.number,
    customerId: payment.customerId,
    customerName: payment.customer.name,
    customerCode: payment.customer.code,
    paymentDate: payment.paymentDate,
    method: payment.method,
    totalAmount: payment.totalAmount.toString(),
    treasuryAccountId: payment.treasuryAccountId,
    treasuryAccountName: payment.treasuryAccount?.name ?? null,
    allocatedAmount: allocatedAmount.toFixed(),
    // UX-13: a draft shows the credit it will leave once posted; cancelled and reversed none.
    unallocatedAmount:
      isEffective || payment.status === "DRAFT"
        ? nonNegative(new Decimal(payment.totalAmount.toString()).sub(allocatedAmount)).toFixed()
        : "0",
    referenceNumber: payment.referenceNumber,
    manualReceiptNumber: payment.manualReceiptNumber,
    bankName: payment.bankName,
    chequeNumber: payment.chequeNumber,
    chequeDate: payment.chequeDate,
    notes: payment.notes,
    status: payment.status,
    createdByName: payment.createdBy.name,
    postedByName: payment.postedBy?.name ?? null,
    postedAt: payment.postedAt,
    cancelledByName: payment.cancelledBy?.name ?? null,
    cancelledAt: payment.cancelledAt,
    cancellationReason: payment.cancellationReason,
    reversalOfNumber: payment.reversalOf?.number ?? null,
    reversalPaymentNumber: payment.reversalPayment?.number ?? null,
    reversalReason: payment.reversalReason,
    allocations: payment.allocations.map((allocation) => {
      const settlement = customerInvoiceSettlement(allocation.salesInvoice);
      return {
        id: allocation.salesInvoiceId,
        number: allocation.salesInvoice.number,
        invoiceDate: allocation.salesInvoice.invoiceDate,
        dueDate: allocation.salesInvoice.dueDate,
        originalAmount: allocation.salesInvoice.grandTotal.toString(),
        alreadyPaid: settlement.effectivePayments.toFixed(),
        outstandingAmount: settlement.presentationOutstanding.toFixed(),
        allocatedAmount: allocation.allocatedAmount.toString(),
      };
    }),
  };
}
function exactPositive(value: string, label: string) {
  try {
    const amount = new Decimal(value);
    if (
      !amount.isFinite() ||
      amount.lte(0) ||
      amount.decimalPlaces() > 6 ||
      amount.gt("999999999999999999.999999")
    )
      throw new Error();
    return amount;
  } catch {
    throw problem("invalid-reference", `${label} must be a positive exact amount.`);
  }
}
function parseDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw problem("invalid-reference", "Payment date is invalid.");
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== value)
    throw problem("invalid-reference", "Payment date is invalid.");
  return parsed;
}
function sum(values: readonly { toString(): string }[]) {
  return values.reduce<Decimal>((total, value) => total.add(value.toString()), new Decimal(0));
}
function nonNegative(value: Decimal) {
  return Decimal.max(0, value);
}
function problem(
  reason: ConstructorParameters<typeof CustomerPaymentRepositoryError>[0],
  message: string,
) {
  return new CustomerPaymentRepositoryError(reason, message);
}
function requiredReason(value: string, label: string) {
  const reason = value.trim();
  if (reason.length < 3 || reason.length > 1000)
    throw problem("invalid-reference", `${label} must be between 3 and 1000 characters.`);
  return reason;
}
function validDate(value: Date, label: string) {
  if (!(value instanceof Date) || Number.isNaN(value.valueOf()))
    throw problem("invalid-reference", `${label} is invalid.`);
  return value;
}
async function serializable<T>(operation: (transaction: Prisma.TransactionClient) => Promise<T>) {
  for (let attempt = 1; attempt <= 3; attempt += 1)
    try {
      return await prisma.$transaction(operation, { isolationLevel: "Serializable" });
    } catch (caught) {
      if (
        caught instanceof Prisma.PrismaClientKnownRequestError &&
        caught.code === "P2034" &&
        attempt < 3
      )
        continue;
      if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2002")
        throw problem("conflict", "A receipt number or payment ledger entry already exists.");
      if (caught instanceof Prisma.PrismaClientKnownRequestError && caught.code === "P2025")
        throw problem("not-found", "Payment no longer exists.");
      throw caught;
    }
  throw problem("conflict", "Payment transaction conflict; retry.");
}
