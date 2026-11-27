import "server-only";

import { randomUUID } from "node:crypto";

import Decimal from "decimal.js";
import type { AccountingMappingKey, Prisma } from "@/generated/prisma/client";
import {
  PARTY_VOUCHER_KIND_LABELS,
  PartyVoucherDomainError,
  partyVoucherEffect,
  reversePartyVoucherEffect,
  type PartyVoucherAccount,
  type PartyVoucherEffect,
  type PartyVoucherKind,
  type PartyVoucherSide,
} from "@/modules/accounting/domain/party-vouchers";
import { effectiveSupplierPaymentWhere } from "@/server/accounting/payment-effectiveness";
import {
  AccountingPostingError,
  postDirectAccountJournal,
} from "@/server/accounting/transactional-accounting-posting";
import { recordAuditEvent } from "@/server/audit/audit-event";
import { prisma } from "@/server/db/prisma";

type Tx = Prisma.TransactionClient;

export class PartyVoucherError extends Error {}

export type SavePartyVoucherInput = {
  kind: PartyVoucherKind;
  voucherDate: Date;
  customerId?: string | undefined;
  supplierId?: string | undefined;
  side?: PartyVoucherSide | undefined;
  amount: string;
  manualReceiptNumber?: string | undefined;
  remarks?: string | undefined;
};

const MAPPING: Record<PartyVoucherAccount, AccountingMappingKey> = {
  ACCOUNTS_RECEIVABLE: "ACCOUNTS_RECEIVABLE",
  ACCOUNTS_PAYABLE: "ACCOUNTS_PAYABLE",
  OPENING_EQUITY: "OPENING_BALANCE_EQUITY",
};

/**
 * Party vouchers post on save (no draft). The journal, the customer ledger entry and the
 * supplier ledger entry are written in one serializable transaction, so the subledgers and the
 * receivable/payable control accounts can never disagree.
 */
export async function savePartyVoucher(actorUserId: string, input: SavePartyVoucherInput) {
  return serializable(async (tx) => {
    const side = input.kind === "CUSTOMER_PAID_SUPPLIER" ? null : (input.side ?? null);
    let effect: PartyVoucherEffect;
    try {
      effect = partyVoucherEffect({ kind: input.kind, side, amount: input.amount });
    } catch (error) {
      if (error instanceof PartyVoucherDomainError) throw new PartyVoucherError(error.message);
      throw error;
    }
    const needsCustomer = input.kind !== "SUPPLIER_OPENING_BALANCE";
    const needsSupplier = input.kind !== "CUSTOMER_OPENING_BALANCE";
    const [customer, supplier] = await Promise.all([
      needsCustomer && input.customerId
        ? tx.customer.findUnique({ where: { id: input.customerId } })
        : null,
      needsSupplier && input.supplierId
        ? tx.supplier.findUnique({ where: { id: input.supplierId } })
        : null,
    ]);
    if (needsCustomer && !customer) throw new PartyVoucherError("Choose a customer.");
    if (needsSupplier && !supplier) throw new PartyVoucherError("Choose a supplier.");
    if (customer && !customer.active)
      throw new PartyVoucherError(`Customer ${customer.name} is inactive.`);
    if (supplier && !supplier.active)
      throw new PartyVoucherError(`Supplier ${supplier.name} is inactive.`);
    if (input.kind !== "CUSTOMER_PAID_SUPPLIER") {
      const existing = await tx.partyVoucher.findFirst({
        where: {
          kind: input.kind,
          status: "POSTED",
          ...(customer ? { customerId: customer.id } : { supplierId: supplier!.id }),
        },
        select: { number: true },
      });
      if (existing)
        throw new PartyVoucherError(
          `This party already has opening balance ${existing.number}. Reverse it first to enter a different amount.`,
        );
    }
    const manualReceiptNumber = input.manualReceiptNumber?.trim() || null;
    if (manualReceiptNumber) {
      const [payment, voucher] = await Promise.all([
        tx.customerPayment.findFirst({
          where: {
            status: { in: ["DRAFT", "POSTED"] },
            reversalOfId: null,
            reversalPayment: { is: null },
            manualReceiptNumber: { equals: manualReceiptNumber, mode: "insensitive" },
          },
          select: { number: true },
        }),
        tx.partyVoucher.findFirst({
          where: {
            status: "POSTED",
            manualReceiptNumber: { equals: manualReceiptNumber, mode: "insensitive" },
          },
          select: { number: true },
        }),
      ]);
      const used = payment?.number ?? voucher?.number;
      if (used)
        throw new PartyVoucherError(
          `Receipt no. ${manualReceiptNumber} is already used on ${used}.`,
        );
    }
    const remarks = input.remarks?.trim() || null;
    const number = await nextNumber(tx, input.voucherDate);
    // The journal is posted first under a pre-assigned id so the voucher row is written once,
    // complete, and never updated afterwards except by its reversal.
    const id = randomUUID();
    const journalId = await writeEffect(tx, {
      effect,
      sourceType: "PARTY_VOUCHER",
      voucherId: id,
      voucherNumber: number,
      date: input.voucherDate,
      kind: input.kind,
      customerId: customer?.id ?? null,
      supplierId: supplier?.id ?? null,
      description: describe(input.kind, customer?.name, supplier?.name, remarks),
      actorUserId,
    });
    const voucher = await tx.partyVoucher.create({
      data: {
        id,
        number,
        kind: input.kind,
        voucherDate: input.voucherDate,
        customerId: customer?.id ?? null,
        supplierId: supplier?.id ?? null,
        side,
        amount: new Decimal(effect.lines[0]!.debit!).toFixed(6),
        manualReceiptNumber,
        remarks,
        journalId,
        createdByUserId: actorUserId,
      },
    });
    await recordAuditEvent(tx, {
      actorUserId,
      action: "POST",
      entityType: "PARTY_VOUCHER",
      entityId: voucher.id,
      entityReference: voucher.number,
      module: "accounting",
      description: `Posted ${PARTY_VOUCHER_KIND_LABELS[input.kind].toLowerCase()} ${voucher.number}.`,
      afterSnapshot: {
        kind: input.kind,
        side,
        amount: voucher.amount.toString(),
        customer: customer?.code ?? null,
        supplier: supplier?.code ?? null,
        manualReceiptNumber,
      },
      related: { entityType: "JOURNAL", entityId: journalId },
      controlEvent: true,
    });
    return voucher.id;
  });
}

export async function reversePartyVoucher(
  id: string,
  actorUserId: string,
  reversalDate: Date,
  reason: string,
) {
  return serializable(async (tx) => {
    const voucher = await tx.partyVoucher.findUnique({
      where: { id },
      include: { customer: true, supplier: true },
    });
    if (!voucher) throw new PartyVoucherError("Party voucher not found.");
    if (voucher.status !== "POSTED")
      throw new PartyVoucherError("This party voucher has already been reversed.");
    const reversalReason = reason.trim();
    if (!reversalReason) throw new PartyVoucherError("A reversal reason is required.");
    if (reversalDate < voucher.voucherDate)
      throw new PartyVoucherError("The reversal date cannot be before the voucher date.");
    if (voucher.supplierId) {
      const allocated = await tx.supplierPaymentAllocation.count({
        where: {
          payableLedgerEntry: { sourceType: "PARTY_VOUCHER", sourceId: voucher.id },
          supplierPayment: effectiveSupplierPaymentWhere(),
        },
      });
      if (allocated)
        throw new PartyVoucherError(
          "Supplier payments are allocated against this opening balance. Reverse those payments first.",
        );
    }
    const effect = reversePartyVoucherEffect(
      partyVoucherEffect({
        kind: voucher.kind,
        side: voucher.side,
        amount: new Decimal(voucher.amount.toString()).toFixed(2),
      }),
    );
    const journalId = await writeEffect(tx, {
      effect,
      sourceType: "PARTY_VOUCHER_REVERSAL",
      voucherId: voucher.id,
      voucherNumber: voucher.number,
      date: reversalDate,
      kind: voucher.kind,
      customerId: voucher.customerId,
      supplierId: voucher.supplierId,
      description: `Reversal of ${voucher.number}: ${reversalReason}`,
      actorUserId,
    });
    await tx.partyVoucher.update({
      where: { id: voucher.id },
      data: {
        status: "REVERSED",
        reversalDate,
        reversalReason,
        reversalJournalId: journalId,
        reversedByUserId: actorUserId,
        reversedAt: new Date(),
      },
    });
    await recordAuditEvent(tx, {
      actorUserId,
      action: "REVERSE",
      entityType: "PARTY_VOUCHER",
      entityId: voucher.id,
      entityReference: voucher.number,
      module: "accounting",
      description: `Reversed party voucher ${voucher.number}.`,
      reasonCode: "ACCOUNTING_CORRECTION",
      reason: reversalReason,
      beforeSnapshot: { status: "POSTED" },
      afterSnapshot: { status: "REVERSED" },
      related: { entityType: "JOURNAL", entityId: journalId },
      controlEvent: true,
    });
  });
}

export async function listPartyVouchers(filter: {
  kind?: PartyVoucherKind | undefined;
  query?: string | undefined;
}) {
  const query = filter.query?.trim();
  const rows = await prisma.partyVoucher.findMany({
    where: {
      ...(filter.kind ? { kind: filter.kind } : {}),
      ...(query
        ? {
            OR: [
              { number: { contains: query, mode: "insensitive" } },
              { manualReceiptNumber: { contains: query, mode: "insensitive" } },
              { remarks: { contains: query, mode: "insensitive" } },
              { customer: { name: { contains: query, mode: "insensitive" } } },
              { customer: { code: { contains: query, mode: "insensitive" } } },
              { supplier: { name: { contains: query, mode: "insensitive" } } },
              { supplier: { code: { contains: query, mode: "insensitive" } } },
            ],
          }
        : {}),
    },
    include: { customer: true, supplier: true },
    orderBy: [{ voucherDate: "desc" }, { number: "desc" }],
    take: 200,
  });
  return rows.map(serialize);
}

export async function getPartyVoucher(id: string) {
  const row = await prisma.partyVoucher.findUnique({
    where: { id },
    include: { customer: true, supplier: true, createdBy: true, reversedBy: true },
  });
  if (!row) return null;
  const journals = await prisma.accountingJournal.findMany({
    where: { id: { in: [row.journalId, row.reversalJournalId].filter((v): v is string => !!v) } },
    select: { id: true, journalNumber: true },
  });
  return {
    ...serialize(row),
    createdByName: row.createdBy.name,
    reversedByName: row.reversedBy?.name ?? null,
    journalNumber: journals.find((journal) => journal.id === row.journalId)?.journalNumber ?? null,
    reversalJournalNumber:
      journals.find((journal) => journal.id === row.reversalJournalId)?.journalNumber ?? null,
  };
}

export async function partyVoucherFormOptions() {
  const [customers, suppliers] = await Promise.all([
    prisma.customer.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true, city: true },
      orderBy: { name: "asc" },
    }),
    prisma.supplier.findMany({
      where: { active: true },
      select: { id: true, code: true, name: true, city: true },
      orderBy: { name: "asc" },
    }),
  ]);
  return { customers, suppliers };
}

/**
 * Opening-balance payables that were later reversed are not open documents any more. Their
 * ledger rows stay (the subledger is append-only), so every query that lists open payable
 * documents excludes them through this filter.
 */
export async function openPayableDocumentWhere(
  client: Tx | typeof prisma = prisma,
): Promise<Prisma.SupplierPayableLedgerEntryWhereInput> {
  const reversed = await client.partyVoucher.findMany({
    where: { status: "REVERSED", supplierId: { not: null } },
    select: { id: true },
  });
  return {
    signedAmount: { gt: 0 },
    sourceType: { notIn: ["SUPPLIER_PAYMENT_REVERSAL", "PARTY_VOUCHER_REVERSAL"] },
    ...(reversed.length
      ? { NOT: { sourceType: "PARTY_VOUCHER", sourceId: { in: reversed.map((row) => row.id) } } }
      : {}),
  };
}

type PartyVoucherRow = Prisma.PartyVoucherGetPayload<{
  include: { customer: true; supplier: true };
}>;

function serialize(row: PartyVoucherRow) {
  return {
    id: row.id,
    number: row.number,
    kind: row.kind,
    kindLabel: PARTY_VOUCHER_KIND_LABELS[row.kind],
    voucherDate: row.voucherDate,
    customerId: row.customerId,
    customerCode: row.customer?.code ?? null,
    customerName: row.customer?.name ?? null,
    supplierId: row.supplierId,
    supplierCode: row.supplier?.code ?? null,
    supplierName: row.supplier?.name ?? null,
    side: row.side,
    amount: row.amount.toString(),
    manualReceiptNumber: row.manualReceiptNumber,
    remarks: row.remarks,
    status: row.status,
    reversalDate: row.reversalDate,
    reversalReason: row.reversalReason,
    createdAt: row.createdAt,
  };
}

async function writeEffect(
  tx: Tx,
  input: {
    effect: PartyVoucherEffect;
    sourceType: "PARTY_VOUCHER" | "PARTY_VOUCHER_REVERSAL";
    voucherId: string;
    voucherNumber: string;
    date: Date;
    kind: PartyVoucherKind;
    customerId: string | null;
    supplierId: string | null;
    description: string;
    actorUserId: string;
  },
) {
  const accounts = await mappedAccounts(tx, [
    ...new Set(input.effect.lines.map((line) => line.account)),
  ]);
  const journalId = await postDirectAccountJournal(tx, {
    sourceType: input.sourceType,
    sourceId: input.voucherId,
    sourceNumber: input.voucherNumber,
    accountingDate: input.date,
    description: input.description,
    actorUserId: input.actorUserId,
    lines: input.effect.lines.map((line) => ({
      accountId: accounts.get(line.account)!,
      ...(line.debit ? { debit: line.debit } : { credit: line.credit! }),
      ...(line.party === "customer" && input.customerId ? { customerId: input.customerId } : {}),
      ...(line.party === "supplier" && input.supplierId ? { supplierId: input.supplierId } : {}),
    })),
  });
  const reversal = input.sourceType === "PARTY_VOUCHER_REVERSAL";
  if (input.customerId && input.effect.customerSignedAmount !== null)
    await tx.customerLedgerEntry.create({
      data: {
        customerId: input.customerId,
        entryType: input.kind === "CUSTOMER_PAID_SUPPLIER" ? "PAID_TO_SUPPLIER" : "OPENING_BALANCE",
        entryDate: input.date,
        signedAmount: input.effect.customerSignedAmount,
        referenceType: input.sourceType,
        referenceId: reversal ? `${input.voucherNumber} (reversal)` : input.voucherNumber,
        description: input.description,
        createdByUserId: input.actorUserId,
      },
    });
  if (input.supplierId && input.effect.supplierSignedAmount !== null)
    await tx.supplierPayableLedgerEntry.create({
      data: {
        sourceKey: `${input.sourceType}:${input.voucherId}`,
        supplierId: input.supplierId,
        entryType: input.kind === "CUSTOMER_PAID_SUPPLIER" ? "PAID_BY_CUSTOMER" : "OPENING_BALANCE",
        entryDate: input.date,
        signedAmount: input.effect.supplierSignedAmount,
        sourceType: input.sourceType,
        sourceId: input.voucherId,
        sourceNumber: reversal ? `${input.voucherNumber} (reversal)` : input.voucherNumber,
        description: input.description,
        journalId,
      },
    });
  return journalId;
}

async function mappedAccounts(tx: Tx, keys: readonly PartyVoucherAccount[]) {
  const mappings = await tx.accountingAccountMapping.findMany({
    where: { accountingSettingsId: "default", mappingKey: { in: keys.map((key) => MAPPING[key]) } },
    include: { account: true },
  });
  const result = new Map<PartyVoucherAccount, string>();
  for (const key of keys) {
    const mapping = mappings.find((row) => row.mappingKey === MAPPING[key]);
    if (!mapping?.account.active || !mapping.account.postingAllowed)
      throw new AccountingPostingError(
        `The ${MAPPING[key].replaceAll("_", " ").toLowerCase()} account mapping is missing or inactive. Set it in Accounting -> Settings.`,
      );
    result.set(key, mapping.accountId);
  }
  return result;
}

function describe(
  kind: PartyVoucherKind,
  customerName: string | undefined,
  supplierName: string | undefined,
  remarks: string | null,
) {
  const base =
    kind === "CUSTOMER_PAID_SUPPLIER"
      ? `${customerName} paid ${supplierName} on our behalf`
      : `Opening balance: ${customerName ?? supplierName}`;
  return remarks ? `${base}. ${remarks}` : `${base}.`;
}

async function nextNumber(tx: Tx, date: Date) {
  const year = date.getUTCFullYear();
  const row = await tx.partyVoucherSequence.upsert({
    where: { year },
    create: { year, nextValue: 2 },
    update: { nextValue: { increment: 1 } },
  });
  return `PV-${year}-${String(row.nextValue - 1).padStart(6, "0")}`;
}

async function serializable<T>(operation: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(operation, { isolationLevel: "Serializable" });
}
