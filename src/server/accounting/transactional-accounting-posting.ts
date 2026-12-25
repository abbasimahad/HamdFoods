import "server-only";
import { factoryBusinessDate } from "@/server/shared/factory-local-time";

import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import {
  type AccountingMappingKey,
  type AccountingSourceType,
  type Prisma,
} from "@/generated/prisma/client";
import { recordAuditEvent } from "@/server/audit/audit-event";
import { findOrOpenAccountingPeriod } from "@/server/accounting/accounting-periods";
import { rejectedReturnGrniClearance } from "@/modules/purchasing/domain/grni";

type Client = Prisma.TransactionClient;

export type AccountingLineInput = {
  mapping: AccountingMappingKey;
  /** Posts to this specific account instead of the mapping's account (e.g. a chosen bank). */
  accountId?: string;
  debit?: string;
  credit?: string;
  description?: string;
  customerId?: string;
  supplierId?: string;
  itemId?: string;
  productionBatchId?: string;
  sourceMetadata?: Prisma.InputJsonValue;
};

type AutomaticJournalInput = {
  sourceType: AccountingSourceType;
  sourceId: string;
  sourceNumber?: string | null;
  accountingDate: Date;
  description: string;
  actorUserId: string;
  lines: readonly AccountingLineInput[];
  allowHistoricalBackfill?: boolean;
};

export class AccountingPostingError extends Error {}

export type ManualJournalLineInput = {
  accountId: string;
  debit?: string;
  credit?: string;
  description?: string;
};

export type DirectAccountJournalLineInput = {
  accountId: string;
  debit?: string;
  credit?: string;
  description?: string;
  supplierId?: string;
  customerId?: string;
};

export async function postDirectAccountJournal(
  tx: Client,
  input: {
    sourceType: AccountingSourceType;
    sourceId: string;
    sourceNumber?: string | null;
    accountingDate: Date;
    description: string;
    actorUserId: string;
    lines: readonly DirectAccountJournalLineInput[];
  },
) {
  input = { ...input, accountingDate: factoryBusinessDate(input.accountingDate) };
  const existing = await tx.accountingJournal.findUnique({
    where: { sourceType_sourceId: { sourceType: input.sourceType, sourceId: input.sourceId } },
    select: { id: true },
  });
  if (existing) return existing.id;
  const period = await findOrOpenAccountingPeriod(tx, input.accountingDate, input.actorUserId);
  if (!period)
    throw new AccountingPostingError("No OPEN accounting period contains the journal date.");
  const accountIds = [...new Set(input.lines.map((line) => line.accountId))];
  const accounts = await tx.accountingAccount.findMany({ where: { id: { in: accountIds } } });
  if (accounts.length !== accountIds.length)
    throw new AccountingPostingError("A journal account no longer exists.");
  if (accounts.some((account) => !account.active || !account.postingAllowed))
    throw new AccountingPostingError("A journal account is inactive or does not allow posting.");
  const lines = input.lines.map((line, index) => ({
    ...line,
    position: index + 1,
    debit: amount(line.debit),
    credit: amount(line.credit),
  }));
  validateLines(lines);
  const totalDebit = sum(lines.map((line) => line.debit));
  const totalCredit = sum(lines.map((line) => line.credit));
  const journal = await tx.accountingJournal.create({
    data: {
      journalNumber: await nextJournalNumber(tx, input.accountingDate.getUTCFullYear()),
      accountingDate: input.accountingDate,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceNumber: input.sourceNumber ?? null,
      description: input.description,
      status: "POSTED",
      totalDebit: totalDebit.toFixed(6),
      totalCredit: totalCredit.toFixed(6),
      postedByUserId: input.actorUserId,
      postedAt: new Date(),
      lines: {
        create: lines.map((line) => ({
          position: line.position,
          accountId: line.accountId,
          description: line.description ?? null,
          debit: line.debit.toFixed(6),
          credit: line.credit.toFixed(6),
          supplierId: line.supplierId ?? null,
          customerId: line.customerId ?? null,
        })),
      },
    },
  });
  await recordAuditEvent(tx, {
    actorUserId: input.actorUserId,
    action: "POST",
    entityType: "JOURNAL",
    entityId: journal.id,
    entityReference: journal.journalNumber,
    module: "accounting",
    description: `Posted source-linked journal for ${input.sourceNumber ?? input.sourceType}.`,
    afterSnapshot: {
      accountingDate: input.accountingDate.toISOString().slice(0, 10),
      totalDebit: totalDebit.toFixed(6),
      totalCredit: totalCredit.toFixed(6),
    },
  });
  return journal.id;
}

/**
 * The only journal writer for automatic events. It locks source identity through
 * the database unique constraint, validates every exact decimal line, and leaves
 * an attributable block instead of inventing an accounting result.
 */
export async function postAutomaticJournal(
  tx: Client,
  input: AutomaticJournalInput,
): Promise<{ journalId: string | null; blocked: boolean }> {
  // TZ-1: source timestamps are UTC instants; journals are dated by the factory's local day.
  input = { ...input, accountingDate: factoryBusinessDate(input.accountingDate) };
  const existing = await tx.accountingJournal.findUnique({
    where: { sourceType_sourceId: { sourceType: input.sourceType, sourceId: input.sourceId } },
    select: { id: true },
  });
  if (existing) return { journalId: existing.id, blocked: false };

  const sourceKey = `${input.sourceType}:${input.sourceId}`;
  const [settings, period] = await Promise.all([
    tx.accountingSettings.findUnique({
      where: { id: "default" },
      include: { mappings: { include: { account: true } } },
    }),
    // Historical backfill never opens periods; live postings open their calendar month on
    // first use when no period covers it yet (INST-6).
    input.allowHistoricalBackfill
      ? tx.accountingPeriod.findFirst({
          where: {
            status: "OPEN",
            startDate: { lte: input.accountingDate },
            endDate: { gte: input.accountingDate },
          },
        })
      : findOrOpenAccountingPeriod(tx, input.accountingDate, input.actorUserId),
  ]);
  if (!settings)
    return block(
      tx,
      input,
      sourceKey,
      "MISSING_ACCOUNTING_SETTINGS",
      "Accounting settings are not configured.",
    );
  if (!input.allowHistoricalBackfill && !period)
    return block(
      tx,
      input,
      sourceKey,
      "CLOSED_ACCOUNTING_PERIOD",
      "No OPEN accounting period contains the accounting date.",
    );

  const mappings = new Map(settings.mappings.map((entry) => [entry.mappingKey, entry.account]));
  const overrideIds = input.lines.flatMap((line) => line.accountId ?? []);
  const overrides = new Map(
    (overrideIds.length
      ? await tx.accountingAccount.findMany({ where: { id: { in: overrideIds } } })
      : []
    ).map((account) => [account.id, account]),
  );
  const accountFor = (line: AccountingLineInput) =>
    line.accountId ? overrides.get(line.accountId) : mappings.get(line.mapping);
  const unavailableMapping = input.lines.find((line) => {
    const account = accountFor(line);
    return !account || !account.active || !account.postingAllowed;
  })?.mapping;
  if (unavailableMapping)
    return block(
      tx,
      input,
      sourceKey,
      "MISSING_OR_UNUSABLE_ACCOUNT_MAPPING",
      `Accounting mapping ${unavailableMapping} is missing or unusable.`,
    );
  const lines = input.lines.map((line, index) => {
    const account = accountFor(line)!;
    return {
      ...line,
      accountId: account.id,
      position: index + 1,
      debit: amount(line.debit),
      credit: amount(line.credit),
    };
  });
  validateLines(lines);
  const totalDebit = sum(lines.map((line) => line.debit));
  const totalCredit = sum(lines.map((line) => line.credit));
  const journalNumber = await nextJournalNumber(tx, input.accountingDate.getUTCFullYear());
  const journal = await tx.accountingJournal.create({
    data: {
      journalNumber,
      accountingDate: input.accountingDate,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceNumber: input.sourceNumber ?? null,
      description: input.description,
      status: "POSTED",
      totalDebit: totalDebit.toFixed(6),
      totalCredit: totalCredit.toFixed(6),
      postedByUserId: input.actorUserId,
      postedAt: new Date(),
      lines: {
        create: lines.map((line) => ({
          position: line.position,
          account: { connect: { id: line.accountId } },
          description: line.description ?? null,
          debit: line.debit.toFixed(6),
          credit: line.credit.toFixed(6),
          customerId: line.customerId ?? null,
          supplierId: line.supplierId ?? null,
          itemId: line.itemId ?? null,
          productionBatchId: line.productionBatchId ?? null,
          ...(line.sourceMetadata === undefined ? {} : { sourceMetadata: line.sourceMetadata }),
        })),
      },
    },
  });
  await tx.accountingPostingBlock.updateMany({
    where: { sourceKey, resolvedAt: null },
    data: { resolvedAt: new Date() },
  });
  await recordAuditEvent(tx, {
    actorUserId: input.actorUserId,
    action: "POST",
    entityType: "JOURNAL",
    entityId: journal.id,
    entityReference: journal.journalNumber,
    module: "accounting",
    description: `Posted source-linked journal for ${input.sourceNumber ?? input.sourceType}.`,
    afterSnapshot: {
      accountingDate: input.accountingDate.toISOString().slice(0, 10),
      totalDebit: totalDebit.toFixed(6),
      totalCredit: totalCredit.toFixed(6),
    },
    related: {
      entityType: accountingSourceAuditEntityType(input.sourceType),
      entityId: input.sourceId,
      reference: input.sourceNumber ?? null,
    },
    controlEvent: true,
  });
  return { journalId: journal.id, blocked: false };
}

export async function postValuationAccounting(
  tx: Client,
  valuationEntryId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const entry = await tx.inventoryValuationEntry.findUnique({
    where: { id: valuationEntryId },
    include: { item: true },
  });
  if (!entry || entry.state !== "FINAL" || !entry.valueDelta) return;
  const value = new Decimal(entry.valueDelta.toString());
  if (value.isZero()) return;
  const inventory = inventoryMapping(entry.item.itemType);
  const common = {
    sourceId: entry.id,
    sourceNumber: entry.sourceNumber,
    accountingDate: entry.effectiveAt,
    actorUserId,
    allowHistoricalBackfill,
  };
  if (entry.entryType === "PURCHASE_RECEIPT")
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: "GOODS_RECEIPT",
      description: `Inventory acquisition from ${entry.sourceNumber ?? "goods receipt"}.`,
      lines: [
        { mapping: inventory, debit: value.toFixed(), itemId: entry.itemId },
        { mapping: "GRNI", credit: value.toFixed(), itemId: entry.itemId },
      ],
    });
  if (entry.entryType === "SUPPLIER_REPLACEMENT") {
    // Replacing QC-rejected goods (never payable): the replacement is an ordinary accrual and
    // becomes payable at QC acceptance. Replacing goods already payable: it settles the
    // supplier claim raised by the return.
    const payable = entry.sourceId ? await replacementReceiptIsPayable(tx, entry.sourceId) : false;
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: "GOODS_RECEIPT",
      sourceId: `replacement:${entry.id}`,
      description: `Replacement inventory receipt from ${entry.sourceNumber ?? "goods receipt"}.`,
      lines: [
        { mapping: inventory, debit: value.abs().toFixed(), itemId: entry.itemId },
        {
          mapping: payable ? "GRNI" : "SUPPLIER_CLAIMS",
          credit: value.abs().toFixed(),
          itemId: entry.itemId,
        },
      ],
    });
  }
  if (entry.entryType === "LANDED_COST")
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: "LANDED_COST",
      sourceId: entry.sourceKey,
      description: `Landed cost capitalization: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: [
        { mapping: inventory, debit: value.abs().toFixed(), itemId: entry.itemId },
        { mapping: "LANDED_COST_CLEARING", credit: value.abs().toFixed(), itemId: entry.itemId },
      ],
    });
  if (["VALUATION_INITIALIZATION", "COST_ADJUSTMENT"].includes(entry.entryType)) {
    const increase = value.gt(0);
    return postAutomaticJournal(tx, {
      ...common,
      sourceType:
        entry.entryType === "VALUATION_INITIALIZATION"
          ? "OPENING_INVENTORY"
          : "VALUATION_ADJUSTMENT",
      description: `Inventory valuation adjustment: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: increase
        ? [
            { mapping: inventory, debit: value.toFixed(), itemId: entry.itemId },
            {
              mapping:
                entry.entryType === "VALUATION_INITIALIZATION"
                  ? "OPENING_BALANCE_EQUITY"
                  : "INVENTORY_VARIANCE",
              credit: value.toFixed(),
              itemId: entry.itemId,
            },
          ]
        : [
            {
              mapping:
                entry.entryType === "VALUATION_INITIALIZATION"
                  ? "OPENING_BALANCE_EQUITY"
                  : "INVENTORY_VARIANCE",
              debit: value.abs().toFixed(),
              itemId: entry.itemId,
            },
            { mapping: inventory, credit: value.abs().toFixed(), itemId: entry.itemId },
          ],
    });
  }
  // Manual stock-adjustment entries (opening balance and ad hoc quantity
  // corrections from Inventory > Stock Adjustments) previously had no branch
  // here at all, so they silently posted no journal despite adjusting
  // inventory value -- a real GL-vs-valuation reconciliation gap.
  if (["OPENING_BALANCE", "ADJUSTMENT_IN", "ADJUSTMENT_OUT"].includes(entry.entryType)) {
    const increase = value.gt(0);
    const isOpeningBalance = entry.entryType === "OPENING_BALANCE";
    const contraMapping = isOpeningBalance ? "OPENING_BALANCE_EQUITY" : "INVENTORY_LOSS_EXPENSE";
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: isOpeningBalance ? "OPENING_INVENTORY" : "VALUATION_ADJUSTMENT",
      description: isOpeningBalance
        ? `Opening stock balance: ${entry.sourceNumber ?? entry.sourceKey}.`
        : `Manual stock adjustment: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: increase
        ? [
            { mapping: inventory, debit: value.toFixed(), itemId: entry.itemId },
            { mapping: contraMapping, credit: value.toFixed(), itemId: entry.itemId },
          ]
        : [
            { mapping: contraMapping, debit: value.abs().toFixed(), itemId: entry.itemId },
            { mapping: inventory, credit: value.abs().toFixed(), itemId: entry.itemId },
          ],
    });
  }
  if (["PRODUCTION_CONSUMPTION", "PACKAGING_CONSUMPTION"].includes(entry.entryType)) {
    // A consumption moves value from inventory into WIP (negative valuation delta); a reversal of
    // a consumption (BUG-31) moves the same value back (positive delta).
    const reversal = value.gt(0);
    const batch = entry.productionBatchId ? { productionBatchId: entry.productionBatchId } : {};
    return postAutomaticJournal(tx, {
      ...common,
      sourceType:
        entry.entryType === "PRODUCTION_CONSUMPTION"
          ? "PRODUCTION_CONSUMPTION"
          : "PACKAGING_CONSUMPTION",
      description: `${reversal ? "Production consumption reversal" : "Production consumption"}: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: [
        {
          mapping: "WORK_IN_PROCESS",
          ...(reversal ? { credit: value.abs().toFixed() } : { debit: value.abs().toFixed() }),
          ...batch,
          itemId: entry.itemId,
        },
        {
          mapping: inventory,
          ...(reversal ? { debit: value.abs().toFixed() } : { credit: value.abs().toFixed() }),
          ...batch,
          itemId: entry.itemId,
        },
      ],
    });
  }
  if (entry.entryType === "REPROCESS_CONSUMPTION")
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: "REPROCESS_CONSUMPTION",
      description: `Reprocess source consumption: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: [
        {
          mapping: "WORK_IN_PROCESS",
          debit: value.abs().toFixed(),
          ...(entry.productionBatchId ? { productionBatchId: entry.productionBatchId } : {}),
          itemId: entry.itemId,
        },
        {
          mapping: "FINISHED_GOODS_INVENTORY",
          credit: value.abs().toFixed(),
          ...(entry.productionBatchId ? { productionBatchId: entry.productionBatchId } : {}),
          itemId: entry.itemId,
        },
      ],
    });
  if (entry.entryType === "INVENTORY_WRITE_OFF")
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: "INVENTORY_WRITE_OFF",
      description: `Inventory waste write-off: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: [
        { mapping: "INVENTORY_LOSS_EXPENSE", debit: value.abs().toFixed(), itemId: entry.itemId },
        { mapping: inventory, credit: value.abs().toFixed(), itemId: entry.itemId },
      ],
    });
  if (entry.entryType === "INVENTORY_WRITE_OFF_REVERSAL")
    return postAutomaticJournal(tx, {
      ...common,
      sourceType: "INVENTORY_WRITE_OFF_REVERSAL",
      description: `Inventory write-off reversal: ${entry.sourceNumber ?? entry.sourceKey}.`,
      lines: [
        { mapping: inventory, debit: value.abs().toFixed(), itemId: entry.itemId },
        { mapping: "INVENTORY_LOSS_EXPENSE", credit: value.abs().toFixed(), itemId: entry.itemId },
      ],
    });
}

export async function postSalesInvoiceAccounting(
  tx: Client,
  invoiceId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const invoice = await tx.salesInvoice.findUnique({
    where: { id: invoiceId },
    include: { lines: true },
  });
  if (!invoice || invoice.status !== "POSTED") return;
  await postAutomaticJournal(tx, {
    sourceType: "SALES_INVOICE_REVENUE",
    sourceId: invoice.id,
    sourceNumber: invoice.number,
    accountingDate: invoice.invoiceDate,
    description: `Sales invoice revenue: ${invoice.number}.`,
    actorUserId,
    allowHistoricalBackfill,
    lines: [
      // A free sample (100% discount) has a zero receivable: the journal is then discount
      // against revenue only, because a journal line can never carry a zero amount.
      ...(new Decimal(invoice.grandTotal.toString()).gt(0)
        ? [
            {
              mapping: "ACCOUNTS_RECEIVABLE" as const,
              debit: invoice.grandTotal.toString(),
              customerId: invoice.customerId,
            },
          ]
        : []),
      ...(new Decimal(invoice.discountTotal.toString()).gt(0)
        ? [
            {
              mapping: "SALES_DISCOUNTS" as const,
              debit: invoice.discountTotal.toString(),
              customerId: invoice.customerId,
            },
          ]
        : []),
      // ASI "Less freight": the customer paid the transporter and deducted it from the bill.
      ...(new Decimal(invoice.freightAmount.toString()).gt(0)
        ? [
            {
              mapping: "FREIGHT_OUT" as const,
              debit: invoice.freightAmount.toString(),
              customerId: invoice.customerId,
            },
          ]
        : []),
      {
        mapping: "SALES_REVENUE",
        credit: invoice.subtotal.toString(),
        customerId: invoice.customerId,
      },
      ...(new Decimal(invoice.taxTotal.toString()).gt(0)
        ? [
            {
              mapping: "OUTPUT_TAX" as const,
              credit: invoice.taxTotal.toString(),
              customerId: invoice.customerId,
            },
          ]
        : []),
    ],
  });
  // Grouped by item (not aggregated across the whole invoice) so each line
  // carries an itemId -- the sales-profitability report attributes COGS to
  // items by joining on this field, and an aggregate-only line left every
  // invoice's cost unattributed, always reporting COGS as 0.
  const valuationByItem = await tx.inventoryValuationEntry.groupBy({
    by: ["itemId"],
    where: {
      sourceType: "SALES_INVOICE",
      sourceId: invoice.id,
      entryType: "SALES_OUT",
      state: "FINAL",
    },
    _sum: { valueDelta: true },
  });
  const costByItem = valuationByItem
    .map((row) => ({
      itemId: row.itemId,
      cost: new Decimal(row._sum.valueDelta?.toString() ?? "0").abs(),
    }))
    .filter((row) => row.cost.gt(0));
  if (costByItem.length)
    await postAutomaticJournal(tx, {
      sourceType: "SALES_INVOICE_COGS",
      sourceId: invoice.id,
      sourceNumber: invoice.number,
      accountingDate: invoice.invoiceDate,
      description: `Sales invoice cost of goods sold: ${invoice.number}.`,
      actorUserId,
      allowHistoricalBackfill,
      lines: costByItem.flatMap((row) => [
        {
          mapping: "COST_OF_GOODS_SOLD" as const,
          debit: row.cost.toFixed(),
          customerId: invoice.customerId,
          itemId: row.itemId,
        },
        {
          mapping: "FINISHED_GOODS_INVENTORY" as const,
          credit: row.cost.toFixed(),
          itemId: row.itemId,
        },
      ]),
    });
}

type CustomerPaymentForAccounting = NonNullable<
  Awaited<ReturnType<typeof loadCustomerPaymentForAccounting>>
>;

function loadCustomerPaymentForAccounting(tx: Client, paymentId: string) {
  return tx.customerPayment.findUnique({
    where: { id: paymentId },
    include: { treasuryAccount: true },
  });
}

/** Cash in from the customer: Dr cash/bank, Cr receivable. Its reversal swaps the two sides. */
function customerPaymentLines(
  payment: CustomerPaymentForAccounting,
  direction: "RECEIPT" | "REVERSAL",
): AccountingLineInput[] {
  const cash: AccountingLineInput = {
    mapping: payment.method === "CASH" ? "DEFAULT_CASH" : "DEFAULT_BANK",
    ...(payment.treasuryAccount ? { accountId: payment.treasuryAccount.glAccountId } : {}),
    customerId: payment.customerId,
  };
  const receivable: AccountingLineInput = {
    mapping: "ACCOUNTS_RECEIVABLE",
    customerId: payment.customerId,
  };
  const value = payment.totalAmount.toString();
  return direction === "RECEIPT"
    ? [
        { ...cash, debit: value },
        { ...receivable, credit: value },
      ]
    : [
        { ...receivable, debit: value },
        { ...cash, credit: value },
      ];
}

export async function postCustomerPaymentAccounting(
  tx: Client,
  paymentId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const payment = await loadCustomerPaymentForAccounting(tx, paymentId);
  // BUG-38: a reversal document is also POSTED, but it returns money -- it is never a receipt.
  // Its journal is posted by reverseCustomerPaymentAccounting under CUSTOMER_PAYMENT_REVERSAL.
  if (!payment || payment.status !== "POSTED" || payment.reversalOfId) return;
  return postAutomaticJournal(tx, {
    sourceType: "CUSTOMER_PAYMENT",
    sourceId: payment.id,
    sourceNumber: payment.number,
    accountingDate: payment.paymentDate,
    description: `Customer payment: ${payment.number}.`,
    actorUserId,
    allowHistoricalBackfill,
    lines: customerPaymentLines(payment, "RECEIPT"),
  });
}

export async function reverseCustomerPaymentAccounting(
  tx: Client,
  reversalPaymentId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const payment = await loadCustomerPaymentForAccounting(tx, reversalPaymentId);
  if (!payment || payment.status !== "POSTED" || !payment.reversalOfId) return;
  return postAutomaticJournal(tx, {
    sourceType: "CUSTOMER_PAYMENT_REVERSAL",
    sourceId: payment.id,
    sourceNumber: payment.number,
    accountingDate: payment.paymentDate,
    description: `Customer-payment reversal: ${payment.number}. ${payment.reversalReason ?? ""}`,
    actorUserId,
    allowHistoricalBackfill,
    lines: customerPaymentLines(payment, "REVERSAL"),
  });
}

/**
 * BUG-38 repair: backfills before the fix booked a customer-payment reversal (a bounced cheque)
 * a second time as money received. Journals are immutable, so post one dated-today journal that
 * takes that receipt back out (Dr receivable / Cr cash). Idempotent.
 */
export async function correctDuplicateReversalReceipt(
  tx: Client,
  reversalPaymentId: string,
  actorUserId: string,
) {
  const payment = await loadCustomerPaymentForAccounting(tx, reversalPaymentId);
  if (!payment || payment.status !== "POSTED" || !payment.reversalOfId) return;
  const duplicate = await tx.accountingJournal.findUnique({
    where: { sourceType_sourceId: { sourceType: "CUSTOMER_PAYMENT", sourceId: payment.id } },
    select: { status: true, journalNumber: true },
  });
  if (!duplicate || duplicate.status !== "POSTED") return;
  return postAutomaticJournal(tx, {
    sourceType: "CUSTOMER_PAYMENT_REVERSAL",
    sourceId: `duplicate-correction:${payment.id}`,
    sourceNumber: payment.number,
    accountingDate: new Date(),
    description: `Correct duplicate backfill ${duplicate.journalNumber} that booked reversal ${payment.number} as a receipt (BUG-38).`,
    actorUserId,
    lines: customerPaymentLines(payment, "REVERSAL"),
  });
}

export async function postGoodsReceiptAcceptanceAccounting(
  tx: Client,
  receiptId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const receipt = await tx.goodsReceipt.findUnique({
    where: { id: receiptId },
    include: { lines: { include: { qcDecision: true, purchaseOrderLine: true } } },
  });
  if (!receipt || receipt.status !== "QC_COMPLETED") return;
  if (
    receipt.purpose !== "PURCHASE" &&
    !(
      receipt.purpose === "SUPPLIER_REPLACEMENT" &&
      (await replacementReceiptIsPayable(tx, receipt.id))
    )
  )
    return;
  const valuations = await tx.inventoryValuationEntry.findMany({
    where: {
      sourceType: "GOODS_RECEIPT",
      sourceId: receipt.id,
      entryType: { in: ["PURCHASE_RECEIPT", "SUPPLIER_REPLACEMENT"] },
      state: "FINAL",
    },
    select: { sourceKey: true, valueDelta: true },
  });
  const valuationByReceiptLine = new Map(
    valuations.map((entry) => [entry.sourceKey.replace("GRN-COST:", ""), entry]),
  );
  const acceptedDetails = receipt.lines.map((line) => {
    const acceptedQuantity = new Decimal(line.qcDecision?.acceptedQuantity.toString() ?? "0");
    const valuation = valuationByReceiptLine.get(line.id);
    if (!valuation && acceptedQuantity.gt(0))
      throw new AccountingPostingError(
        `Goods receipt valuation is missing for line ${line.position}.`,
      );
    const ratio = acceptedQuantity.div(line.normalizedQuantity);
    const base = paisa(new Decimal(valuation?.valueDelta?.toString() ?? "0").mul(ratio));
    const purchaseBase = new Decimal(line.purchaseOrderLine.netAmount.toString()).sub(
      line.purchaseOrderLine.taxAmount.toString(),
    );
    const tax = purchaseBase.isZero()
      ? new Decimal(0)
      : paisa(base.mul(line.purchaseOrderLine.taxAmount.toString()).div(purchaseBase));
    return { base, tax };
  });
  const accepted = sum(acceptedDetails.map((line) => line.base));
  const tax = sum(acceptedDetails.map((line) => line.tax));
  if (accepted.lte(0)) return;
  const settings = await tx.accountingSettings.findUnique({ where: { id: "default" } });
  if (!settings || (tax.gt(0) && settings.purchaseTaxTreatment === "NOT_CONFIGURED"))
    return void (await block(
      tx,
      {
        sourceType: "GOODS_RECEIPT_ACCEPTANCE",
        sourceId: receipt.id,
        accountingDate: receipt.receiptDate,
        description: "",
        actorUserId,
        lines: [],
      },
      `GOODS_RECEIPT_ACCEPTANCE:${receipt.id}`,
      "PURCHASE_TAX_NOT_CONFIGURED",
      "Purchase tax treatment must be configured before payable recognition.",
    ));
  if (tax.gt(0) && settings.purchaseTaxTreatment === "CAPITALIZE")
    return void (await block(
      tx,
      {
        sourceType: "GOODS_RECEIPT_ACCEPTANCE",
        sourceId: receipt.id,
        accountingDate: receipt.receiptDate,
        description: "",
        actorUserId,
        lines: [],
      },
      `GOODS_RECEIPT_ACCEPTANCE:${receipt.id}`,
      "PURCHASE_TAX_POLICY_REQUIRES_VALUATION_SUPPORT",
      "Purchase-tax capitalization is blocked because Phase 21 valuation excludes tax from inventory cost.",
    ));
  const payable = accepted.add(tax);
  const result = await postAutomaticJournal(tx, {
    sourceType: "GOODS_RECEIPT_ACCEPTANCE",
    sourceId: receipt.id,
    sourceNumber: receipt.number,
    accountingDate: receipt.qcCompletedAt ?? receipt.receiptDate,
    description: `Supplier payable recognition: ${receipt.number}.`,
    actorUserId,
    allowHistoricalBackfill,
    lines: [
      { mapping: "GRNI", debit: accepted.toFixed(), supplierId: receipt.supplierId },
      ...(settings.purchaseTaxTreatment === "RECOVERABLE" && tax.gt(0)
        ? [{ mapping: "INPUT_TAX" as const, debit: tax.toFixed(), supplierId: receipt.supplierId }]
        : settings.purchaseTaxTreatment === "EXPENSE" && tax.gt(0)
          ? [{ mapping: "PURCHASE_TAX_EXPENSE" as const, debit: tax.toFixed() }]
          : []),
      { mapping: "ACCOUNTS_PAYABLE", credit: payable.toFixed(), supplierId: receipt.supplierId },
    ],
  });
  if (result.journalId)
    await tx.supplierPayableLedgerEntry.upsert({
      where: { sourceKey: `PURCHASE_ACCEPTANCE:${receipt.id}` },
      create: {
        sourceKey: `PURCHASE_ACCEPTANCE:${receipt.id}`,
        supplierId: receipt.supplierId,
        entryType: "PURCHASE_ACCEPTANCE",
        entryDate: receipt.qcCompletedAt ?? receipt.receiptDate,
        signedAmount: payable.toFixed(),
        sourceType: "GOODS_RECEIPT",
        sourceId: receipt.id,
        sourceNumber: receipt.number,
        description: `Supplier payable for ${receipt.number}.`,
        journalId: result.journalId,
      },
      update: {},
    });
}

/**
 * Purchase Invoice true-up: GRN QC already recognized full AP/GRNI/tax
 * (postGoodsReceiptAcceptanceAccounting above). This posts ONLY the delta
 * between the supplier's invoiced price/tax and the GRN-derived basis,
 * frozen per PurchaseInvoiceLineMatch at POST. An exact match creates no
 * journal and no ledger entry. GRNI is never referenced here.
 */
export async function postPurchaseInvoiceVarianceAccounting(
  tx: Client,
  invoiceId: string,
  actorUserId: string,
) {
  const invoice = await tx.purchaseInvoice.findUnique({
    where: { id: invoiceId },
    include: { lines: { include: { matches: true } } },
  });
  if (!invoice) return { journalId: null, blocked: false } as const;
  const priceVariance = sum(
    invoice.lines.flatMap((line) =>
      line.matches.map((match) => new Decimal(match.priceVarianceAmount.toString())),
    ),
  );
  const taxVariance = sum(
    invoice.lines.flatMap((line) =>
      line.matches.map((match) => new Decimal(match.taxVarianceAmount.toString())),
    ),
  );
  if (priceVariance.isZero() && taxVariance.isZero())
    return { journalId: null, blocked: false } as const;

  const common = {
    sourceType: "PURCHASE_INVOICE_VARIANCE" as const,
    sourceId: invoice.id,
    sourceNumber: invoice.number,
    accountingDate: invoice.invoiceDate,
    actorUserId,
  };
  let settings: { purchaseTaxTreatment: string } | null = null;
  if (!taxVariance.isZero()) {
    settings = await tx.accountingSettings.findUnique({ where: { id: "default" } });
    if (!settings || settings.purchaseTaxTreatment === "NOT_CONFIGURED")
      return block(
        tx,
        { ...common, description: "", lines: [] },
        `PURCHASE_INVOICE_VARIANCE:${invoice.id}`,
        "PURCHASE_TAX_NOT_CONFIGURED",
        "Purchase tax treatment must be configured before invoice tax-variance posting.",
      );
    if (settings.purchaseTaxTreatment === "CAPITALIZE")
      return block(
        tx,
        { ...common, description: "", lines: [] },
        `PURCHASE_INVOICE_VARIANCE:${invoice.id}`,
        "PURCHASE_TAX_POLICY_REQUIRES_VALUATION_SUPPORT",
        "Purchase-tax capitalization is blocked because Phase 21 valuation excludes tax from inventory cost.",
      );
  }
  const taxMapping: AccountingMappingKey =
    settings?.purchaseTaxTreatment === "EXPENSE" ? "PURCHASE_TAX_EXPENSE" : "INPUT_TAX";
  const netVariance = priceVariance.add(taxVariance);
  const lines: AccountingLineInput[] = [
    ...(priceVariance.isZero()
      ? []
      : [
          priceVariance.gt(0)
            ? { mapping: "PURCHASE_PRICE_VARIANCE" as const, debit: priceVariance.toFixed() }
            : {
                mapping: "PURCHASE_PRICE_VARIANCE" as const,
                credit: priceVariance.abs().toFixed(),
              },
        ]),
    ...(taxVariance.isZero()
      ? []
      : [
          taxVariance.gt(0)
            ? { mapping: taxMapping, debit: taxVariance.toFixed() }
            : { mapping: taxMapping, credit: taxVariance.abs().toFixed() },
        ]),
    ...(netVariance.isZero()
      ? []
      : [
          netVariance.gt(0)
            ? {
                mapping: "ACCOUNTS_PAYABLE" as const,
                credit: netVariance.toFixed(),
                supplierId: invoice.supplierId,
              }
            : {
                mapping: "ACCOUNTS_PAYABLE" as const,
                debit: netVariance.abs().toFixed(),
                supplierId: invoice.supplierId,
              },
        ]),
  ];
  const result = await postAutomaticJournal(tx, {
    ...common,
    description: `Purchase invoice price/tax true-up: ${invoice.number} (${invoice.supplierInvoiceNumber}).`,
    lines,
  });
  if (result.journalId && !netVariance.isZero())
    await tx.supplierPayableLedgerEntry.upsert({
      where: { sourceKey: `PURCHASE_INVOICE_VARIANCE:${invoice.id}` },
      create: {
        sourceKey: `PURCHASE_INVOICE_VARIANCE:${invoice.id}`,
        supplierId: invoice.supplierId,
        entryType: "PURCHASE_INVOICE_VARIANCE",
        entryDate: invoice.invoiceDate,
        signedAmount: netVariance.toFixed(),
        sourceType: "PURCHASE_INVOICE",
        sourceId: invoice.id,
        sourceNumber: invoice.number,
        description: `Purchase invoice variance true-up for ${invoice.number}.`,
        journalId: result.journalId,
      },
      update: {},
    });
  return result;
}

/**
 * Compensating reversal for a POSTED purchase invoice's variance. Uses the
 * frozen header totals only -- never recalculates from source, and never
 * edits/deletes the original journal or ledger entry. Throws (does not
 * block) on a closed period, matching reverseSupplierPayment().
 */
export async function reversePurchaseInvoiceVarianceAccounting(
  tx: Client,
  invoiceId: string,
  actorUserId: string,
  reversalDate: Date,
  reason: string,
) {
  const invoice = await tx.purchaseInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
  const priceVariance = new Decimal(invoice.priceVarianceTotal.toString());
  const taxVariance = new Decimal(invoice.taxVarianceTotal.toString());
  if (priceVariance.isZero() && taxVariance.isZero()) return { journalId: null } as const;
  const netVariance = priceVariance.add(taxVariance);
  const settings = await tx.accountingSettings.findUniqueOrThrow({ where: { id: "default" } });
  const taxMapping: AccountingMappingKey =
    settings.purchaseTaxTreatment === "EXPENSE" ? "PURCHASE_TAX_EXPENSE" : "INPUT_TAX";
  const lines: DirectAccountJournalLineInput[] = [
    ...(priceVariance.isZero()
      ? []
      : [
          priceVariance.gt(0)
            ? {
                accountId: await resolveMappedAccount(tx, "PURCHASE_PRICE_VARIANCE"),
                credit: priceVariance.toFixed(),
              }
            : {
                accountId: await resolveMappedAccount(tx, "PURCHASE_PRICE_VARIANCE"),
                debit: priceVariance.abs().toFixed(),
              },
        ]),
    ...(taxVariance.isZero()
      ? []
      : [
          taxVariance.gt(0)
            ? {
                accountId: await resolveMappedAccount(tx, taxMapping),
                credit: taxVariance.toFixed(),
              }
            : {
                accountId: await resolveMappedAccount(tx, taxMapping),
                debit: taxVariance.abs().toFixed(),
              },
        ]),
    ...(netVariance.isZero()
      ? []
      : [
          netVariance.gt(0)
            ? {
                accountId: await resolveMappedAccount(tx, "ACCOUNTS_PAYABLE"),
                debit: netVariance.toFixed(),
                supplierId: invoice.supplierId,
              }
            : {
                accountId: await resolveMappedAccount(tx, "ACCOUNTS_PAYABLE"),
                credit: netVariance.abs().toFixed(),
                supplierId: invoice.supplierId,
              },
        ]),
  ];
  const journalId = await postDirectAccountJournal(tx, {
    sourceType: "PURCHASE_INVOICE_REVERSAL",
    sourceId: `reversal:${invoice.id}`,
    sourceNumber: invoice.number,
    accountingDate: reversalDate,
    description: `Reversal of purchase invoice variance: ${invoice.number}. ${reason}`,
    actorUserId,
    lines,
  });
  if (!netVariance.isZero())
    await tx.supplierPayableLedgerEntry.create({
      data: {
        sourceKey: `PURCHASE_INVOICE_REVERSAL:${invoice.id}`,
        supplierId: invoice.supplierId,
        entryType: "ADJUSTMENT",
        entryDate: reversalDate,
        signedAmount: netVariance.negated().toFixed(),
        sourceType: "PURCHASE_INVOICE_REVERSAL",
        sourceId: invoice.id,
        sourceNumber: invoice.number,
        description: `Reversal of purchase invoice variance for ${invoice.number}.`,
        journalId,
      },
    });
  return { journalId } as const;
}
async function resolveMappedAccount(tx: Client, mappingKey: AccountingMappingKey) {
  const mapping = await tx.accountingAccountMapping.findUnique({
    where: { accountingSettingsId_mappingKey: { accountingSettingsId: "default", mappingKey } },
    include: { account: true },
  });
  if (!mapping?.account.active || !mapping.account.postingAllowed)
    throw new AccountingPostingError(`Accounting mapping ${mappingKey} is missing or unusable.`);
  return mapping.accountId;
}

export async function postSalesReturnAccounting(
  tx: Client,
  returnId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const salesReturn = await tx.salesReturn.findUnique({
    where: { id: returnId },
    include: { lines: true },
  });
  if (!salesReturn || salesReturn.status !== "COMPLETED" || salesReturn.type !== "INVOICED_RETURN")
    return;
  const net = sum(
    salesReturn.lines.map((line) =>
      new Decimal(line.netAmount?.toString() ?? "0").sub(line.taxAmount?.toString() ?? "0"),
    ),
  );
  const tax = sum(salesReturn.lines.map((line) => new Decimal(line.taxAmount?.toString() ?? "0")));
  const credit = net.add(tax);
  if (credit.gt(0))
    await postAutomaticJournal(tx, {
      sourceType: "SALES_RETURN_CREDIT",
      sourceId: salesReturn.id,
      sourceNumber: salesReturn.number,
      accountingDate: salesReturn.completedAt ?? salesReturn.returnAt,
      description: `Sales return credit: ${salesReturn.number}.`,
      actorUserId,
      allowHistoricalBackfill,
      lines: [
        { mapping: "SALES_RETURNS", debit: net.toFixed(), customerId: salesReturn.customerId },
        ...(tax.gt(0)
          ? [
              {
                mapping: "OUTPUT_TAX" as const,
                debit: tax.toFixed(),
                customerId: salesReturn.customerId,
              },
            ]
          : []),
        {
          mapping: "ACCOUNTS_RECEIVABLE",
          credit: credit.toFixed(),
          customerId: salesReturn.customerId,
        },
      ],
    });
  const valuation = await tx.inventoryValuationEntry.aggregate({
    where: {
      sourceType: "SALES_RETURN",
      sourceId: salesReturn.id,
      entryType: "SALES_RETURN",
      state: "FINAL",
    },
    _sum: { valueDelta: true },
  });
  const cost = new Decimal(valuation._sum.valueDelta?.toString() ?? "0");
  if (cost.gt(0))
    await postAutomaticJournal(tx, {
      sourceType: "SALES_RETURN_RECEIPT",
      sourceId: salesReturn.id,
      sourceNumber: salesReturn.number,
      accountingDate: salesReturn.receivedAt ?? salesReturn.returnAt,
      description: `Sales return inventory restoration: ${salesReturn.number}.`,
      actorUserId,
      allowHistoricalBackfill,
      lines: [
        { mapping: "FINISHED_GOODS_INVENTORY", debit: cost.toFixed() },
        { mapping: "COST_OF_GOODS_SOLD", credit: cost.toFixed() },
      ],
    });
}

const POSTED_PURCHASE_RETURN_STATES = ["POSTED", "AWAITING_REPLACEMENT", "COMPLETED"] as const;

type PurchaseReturnForAccounting = NonNullable<
  Awaited<ReturnType<typeof loadPurchaseReturnForAccounting>>
>;

async function loadPurchaseReturnForAccounting(tx: Client, purchaseReturnId: string) {
  return tx.purchaseReturn.findUnique({
    where: { id: purchaseReturnId },
    include: {
      lines: {
        include: {
          originalGoodsReceiptLine: { include: { purchaseOrderLine: true, qcDecision: true } },
        },
        orderBy: { position: "asc" },
      },
    },
  });
}

/** Receipt value (GRN-COST valuation) of each goods-receipt line the return draws on. */
async function originalReceiptValues(tx: Client, purchaseReturn: PurchaseReturnForAccounting) {
  const entries = await tx.inventoryValuationEntry.findMany({
    where: {
      sourceKey: {
        in: purchaseReturn.lines.map((line) => `GRN-COST:${line.originalGoodsReceiptLineId}`),
      },
      entryType: { in: ["PURCHASE_RECEIPT", "SUPPLIER_REPLACEMENT"] },
      state: "FINAL",
    },
    select: { sourceKey: true, valueDelta: true },
  });
  const values = new Map(
    entries.map((entry) => [
      entry.sourceKey.replace("GRN-COST:", ""),
      new Decimal(entry.valueDelta?.toString() ?? "0").abs(),
    ]),
  );
  return (line: PurchaseReturnForAccounting["lines"][number]) => {
    const value = values.get(line.originalGoodsReceiptLineId);
    if (!value)
      throw new AccountingPostingError(
        `Original goods receipt valuation is missing for purchase-return line ${line.position}.`,
      );
    return value;
  };
}

/**
 * BUG-35: GRNI the return's QC-rejected lines clear -- the rejected stock's share of its receipt
 * value, not its moving-average carrying cost. Earlier posted returns of the same receipt line
 * (and earlier lines of this return) count first, so all returns together clear exactly the
 * rejected share and GRNI reaches 0.00.
 */
async function rejectedReturnGrni(
  tx: Client,
  purchaseReturn: PurchaseReturnForAccounting,
  receiptValue: Awaited<ReturnType<typeof originalReceiptValues>>,
) {
  const rejectedLines = purchaseReturn.lines.filter((line) => line.source === "QC_REJECTED");
  // One strict order (posting time, then number) so no two returns each count the other first.
  const earlierReturns: Prisma.PurchaseReturnWhereInput[] = purchaseReturn.postedAt
    ? [
        { postedAt: { lt: purchaseReturn.postedAt } },
        { postedAt: purchaseReturn.postedAt, number: { lt: purchaseReturn.number } },
      ]
    : [{ number: { lt: purchaseReturn.number } }];
  const returnedWithinThis = new Map<string, Decimal>();
  let clearance = new Decimal(0);
  for (const line of rejectedLines) {
    const earlier = await tx.purchaseReturnLine.aggregate({
      where: {
        originalGoodsReceiptLineId: line.originalGoodsReceiptLineId,
        source: "QC_REJECTED",
        purchaseReturnId: { not: purchaseReturn.id },
        purchaseReturn: {
          status: { in: [...POSTED_PURCHASE_RETURN_STATES] },
          OR: earlierReturns,
        },
      },
      _sum: { normalizedQuantity: true },
    });
    const within = returnedWithinThis.get(line.originalGoodsReceiptLineId) ?? new Decimal(0);
    const returnedBefore = new Decimal(earlier._sum.normalizedQuantity?.toString() ?? "0").add(
      within,
    );
    const receiptLine = line.originalGoodsReceiptLine;
    clearance = clearance.add(
      rejectedReturnGrniClearance(
        {
          value: receiptValue(line),
          receivedQuantity: receiptLine.normalizedQuantity.toString(),
          acceptedQuantity: receiptLine.qcDecision?.acceptedQuantity.toString() ?? "0",
        },
        returnedBefore,
        line.normalizedQuantity.toString(),
      ),
    );
    returnedWithinThis.set(line.originalGoodsReceiptLineId, within.add(line.normalizedQuantity));
  }
  return { rejectedLines, clearance };
}

export async function postPurchaseReturnAccounting(
  tx: Client,
  purchaseReturnId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const purchaseReturn = await loadPurchaseReturnForAccounting(tx, purchaseReturnId);
  if (
    !purchaseReturn ||
    !(POSTED_PURCHASE_RETURN_STATES as readonly string[]).includes(purchaseReturn.status)
  )
    return;
  const valuations = await tx.inventoryValuationEntry.findMany({
    where: {
      sourceType: "PURCHASE_RETURN",
      sourceId: purchaseReturn.id,
      entryType: "PURCHASE_RETURN",
      state: "FINAL",
    },
    include: { item: true },
  });
  const carryingByLine = new Map(
    valuations.map((entry) => [
      entry.sourceKey.replace("PURCHASE-RETURN-COST:", ""),
      new Decimal(entry.valueDelta?.toString() ?? "0").abs(),
    ]),
  );
  const carryingValue = sum([...carryingByLine.values()]);
  if (carryingValue.isZero()) return;
  const receiptValue = await originalReceiptValues(tx, purchaseReturn);
  // QC-rejected stock was never payable: its accrual lives in GRNI, not accounts payable, and
  // must clear whether or not a replacement is expected. Stock held after acceptance was
  // payable: it becomes a payable credit, or a supplier claim while a replacement is awaited.
  const { rejectedLines, clearance: grniClearance } = await rejectedReturnGrni(
    tx,
    purchaseReturn,
    receiptValue,
  );
  const heldLines = purchaseReturn.lines.filter((line) => line.source !== "QC_REJECTED");
  const rejectedCarrying = sum(
    rejectedLines.map((line) => carryingByLine.get(line.id) ?? new Decimal(0)),
  );
  const heldCarrying = carryingValue.sub(rejectedCarrying);
  const heldShare = (line: PurchaseReturnForAccounting["lines"][number]) =>
    paisa(
      receiptValue(line)
        .mul(line.normalizedQuantity)
        .div(line.originalGoodsReceiptLine.normalizedQuantity),
    );
  const commercial = sum(heldLines.map(heldShare));
  const tax = sum(
    heldLines.map((line) => {
      const orderLine = line.originalGoodsReceiptLine.purchaseOrderLine;
      const purchaseBase = new Decimal(orderLine.netAmount.toString()).sub(
        orderLine.taxAmount.toString(),
      );
      if (purchaseBase.isZero()) return new Decimal(0);
      return paisa(heldShare(line).mul(orderLine.taxAmount.toString()).div(purchaseBase));
    }),
  );
  const awaitingReplacement = purchaseReturn.replacementExpected;
  const payableReturn = heldLines.length > 0 && !awaitingReplacement;
  const settings = await tx.accountingSettings.findUnique({ where: { id: "default" } });
  if (payableReturn && !settings)
    throw new AccountingPostingError("Accounting settings are not configured.");
  if (payableReturn && tax.gt(0) && settings?.purchaseTaxTreatment === "CAPITALIZE")
    return block(
      tx,
      {
        sourceType: "PURCHASE_RETURN",
        sourceId: purchaseReturn.id,
        accountingDate: purchaseReturn.postedAt ?? purchaseReturn.returnDate,
        description: "",
        actorUserId,
        lines: [],
      },
      `PURCHASE_RETURN:${purchaseReturn.id}`,
      "PURCHASE_TAX_POLICY_REQUIRES_VALUATION_SUPPORT",
      "Purchase-tax capitalization is blocked because Phase 21 valuation excludes tax from inventory cost.",
    );
  const payableCredit = commercial.add(tax);
  // Receipt cost against carrying cost: the rejected stock always, held stock when it is credited
  // to the payable. A claim awaiting replacement is carried at cost and settled by the replacement.
  const variance = grniClearance
    .sub(rejectedCarrying)
    .add(payableReturn ? commercial.sub(heldCarrying) : 0);
  const debitLines: AccountingLineInput[] = [
    ...(rejectedLines.length > 0 && grniClearance.gt(0)
      ? [
          {
            mapping: "GRNI" as const,
            debit: grniClearance.toFixed(),
            supplierId: purchaseReturn.supplierId,
          },
        ]
      : []),
    ...(heldLines.length === 0
      ? []
      : awaitingReplacement
        ? [
            {
              mapping: "SUPPLIER_CLAIMS" as const,
              debit: heldCarrying.toFixed(),
              supplierId: purchaseReturn.supplierId,
            },
          ]
        : [
            {
              mapping: "ACCOUNTS_PAYABLE" as const,
              debit: payableCredit.toFixed(),
              supplierId: purchaseReturn.supplierId,
            },
          ]),
    ...(variance.lt(0)
      ? [{ mapping: "PURCHASE_RETURN_VARIANCE" as const, debit: variance.abs().toFixed() }]
      : []),
  ];
  const creditLines: AccountingLineInput[] = [
    ...valuations.map((entry) => ({
      mapping: inventoryMapping(entry.item.itemType),
      credit: new Decimal(entry.valueDelta?.toString() ?? "0").abs().toFixed(),
      itemId: entry.itemId,
    })),
    ...(payableReturn && tax.gt(0)
      ? [
          settings?.purchaseTaxTreatment === "EXPENSE"
            ? { mapping: "PURCHASE_TAX_EXPENSE" as const, credit: tax.toFixed() }
            : {
                mapping: "INPUT_TAX" as const,
                credit: tax.toFixed(),
                supplierId: purchaseReturn.supplierId,
              },
        ]
      : []),
    ...(variance.gt(0)
      ? [{ mapping: "PURCHASE_RETURN_VARIANCE" as const, credit: variance.toFixed() }]
      : []),
  ];
  const result = await postAutomaticJournal(tx, {
    sourceType: "PURCHASE_RETURN",
    sourceId: purchaseReturn.id,
    sourceNumber: purchaseReturn.number,
    accountingDate: purchaseReturn.postedAt ?? purchaseReturn.returnDate,
    description:
      awaitingReplacement && heldLines.length > 0
        ? `Supplier replacement claim: ${purchaseReturn.number}.`
        : `Purchase return: ${purchaseReturn.number}.`,
    actorUserId,
    allowHistoricalBackfill,
    lines: [...debitLines, ...creditLines],
  });
  if (result.journalId && payableReturn)
    await tx.supplierPayableLedgerEntry.upsert({
      where: { sourceKey: `PURCHASE_RETURN_CREDIT:${purchaseReturn.id}` },
      create: {
        sourceKey: `PURCHASE_RETURN_CREDIT:${purchaseReturn.id}`,
        supplierId: purchaseReturn.supplierId,
        entryType: "PURCHASE_RETURN_CREDIT",
        entryDate: purchaseReturn.postedAt ?? purchaseReturn.returnDate,
        signedAmount: payableCredit.negated().toFixed(),
        sourceType: "PURCHASE_RETURN",
        sourceId: purchaseReturn.id,
        sourceNumber: purchaseReturn.number,
        description: `Supplier payable credit for ${purchaseReturn.number}.`,
        journalId: result.journalId,
      },
      update: {},
    });
}

/**
 * BUG-35 repair for returns posted before the fix: their journal cleared GRNI at the moving-average
 * carrying cost. Posts one dated-today correcting journal that moves the difference between GRNI
 * and the purchase-return variance account, so GRNI matches the receipts again. Idempotent.
 */
export async function correctPurchaseReturnGrniClearance(
  tx: Client,
  purchaseReturnId: string,
  actorUserId: string,
) {
  const purchaseReturn = await loadPurchaseReturnForAccounting(tx, purchaseReturnId);
  if (
    !purchaseReturn ||
    !(POSTED_PURCHASE_RETURN_STATES as readonly string[]).includes(purchaseReturn.status) ||
    purchaseReturn.lines.some((line) => line.source !== "QC_REJECTED")
  )
    return;
  const [journal, settings] = await Promise.all([
    tx.accountingJournal.findUnique({
      where: {
        sourceType_sourceId: { sourceType: "PURCHASE_RETURN", sourceId: purchaseReturn.id },
      },
      include: { lines: true },
    }),
    tx.accountingSettings.findUnique({
      where: { id: "default" },
      include: { mappings: true },
    }),
  ]);
  const grniAccountId = settings?.mappings.find((entry) => entry.mappingKey === "GRNI")?.accountId;
  if (!journal || journal.status !== "POSTED" || !grniAccountId) return;
  const postedClearance = sum(
    journal.lines
      .filter((line) => line.accountId === grniAccountId)
      .map((line) => new Decimal(line.debit.toString()).sub(line.credit.toString())),
  );
  const receiptValue = await originalReceiptValues(tx, purchaseReturn);
  const { clearance } = await rejectedReturnGrni(tx, purchaseReturn, receiptValue);
  const difference = clearance.sub(postedClearance);
  if (difference.isZero()) return;
  await postAutomaticJournal(tx, {
    sourceType: "PURCHASE_RETURN",
    sourceId: `grni-correction:${purchaseReturn.id}`,
    sourceNumber: purchaseReturn.number,
    accountingDate: new Date(),
    description: `GRNI correction to receipt cost: ${purchaseReturn.number}.`,
    actorUserId,
    lines: difference.gt(0)
      ? [
          {
            mapping: "GRNI",
            debit: difference.toFixed(),
            supplierId: purchaseReturn.supplierId,
          },
          { mapping: "PURCHASE_RETURN_VARIANCE", credit: difference.toFixed() },
        ]
      : [
          { mapping: "PURCHASE_RETURN_VARIANCE", debit: difference.abs().toFixed() },
          {
            mapping: "GRNI",
            credit: difference.abs().toFixed(),
            supplierId: purchaseReturn.supplierId,
          },
        ],
  });
}

export async function postProductionCostAccounting(
  tx: Client,
  costEntryId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const entry = await tx.productionCostEntry.findUnique({ where: { id: costEntryId } });
  if (!entry) return;
  const credit = entry.category === "COST_CREDIT";
  return postAutomaticJournal(tx, {
    sourceType: "PRODUCTION_COST",
    sourceId: entry.id,
    sourceNumber: entry.reference,
    accountingDate: entry.createdAt,
    description: `Production cost entry: ${entry.description}.`,
    actorUserId,
    allowHistoricalBackfill,
    lines: credit
      ? [
          {
            mapping: "PRODUCTION_COST_CLEARING",
            debit: entry.amount.toString(),
            productionBatchId: entry.productionBatchId,
          },
          {
            mapping: "WORK_IN_PROCESS",
            credit: entry.amount.toString(),
            productionBatchId: entry.productionBatchId,
          },
        ]
      : [
          {
            mapping: "WORK_IN_PROCESS",
            debit: entry.amount.toString(),
            productionBatchId: entry.productionBatchId,
          },
          {
            mapping: "PRODUCTION_COST_CLEARING",
            credit: entry.amount.toString(),
            productionBatchId: entry.productionBatchId,
          },
        ],
  });
}

export async function createManualJournalDraft(
  tx: Client,
  input: {
    accountingDate: Date;
    description: string;
    actorUserId: string;
    lines: readonly ManualJournalLineInput[];
  },
) {
  const prepared = await prepareManualLines(tx, input.lines);
  const totalDebit = sum(prepared.map((line) => line.debit));
  const totalCredit = sum(prepared.map((line) => line.credit));
  const sourceId = randomUUID();
  const journal = await tx.accountingJournal.create({
    data: {
      journalNumber: `DRAFT-${sourceId}`,
      accountingDate: input.accountingDate,
      sourceType: "MANUAL_JOURNAL",
      sourceId,
      description: input.description,
      status: "DRAFT",
      totalDebit: totalDebit.toFixed(6),
      totalCredit: totalCredit.toFixed(6),
      lines: {
        create: prepared.map((line, index) => ({
          position: index + 1,
          account: { connect: { id: line.accountId } },
          description: line.description ?? null,
          debit: line.debit.toFixed(6),
          credit: line.credit.toFixed(6),
        })),
      },
    },
  });
  await recordAuditEvent(tx, {
    actorUserId: input.actorUserId,
    action: "CREATE",
    entityType: "JOURNAL",
    entityId: journal.id,
    entityReference: journal.journalNumber,
    module: "accounting",
    description: "Created a draft manual journal.",
    afterSnapshot: {
      accountingDate: input.accountingDate.toISOString().slice(0, 10),
      totalDebit: totalDebit.toFixed(6),
      totalCredit: totalCredit.toFixed(6),
    },
  });
  return journal.id;
}

export async function postManualJournal(tx: Client, journalId: string, actorUserId: string) {
  const journal = await tx.accountingJournal.findUnique({
    where: { id: journalId },
    include: { lines: { include: { account: true } } },
  });
  if (!journal || journal.sourceType !== "MANUAL_JOURNAL" || journal.status !== "DRAFT")
    throw new AccountingPostingError("Only an existing draft manual journal may be posted.");
  const period = await findOrOpenAccountingPeriod(tx, journal.accountingDate, actorUserId);
  if (!period)
    throw new AccountingPostingError("No OPEN accounting period contains the journal date.");
  const lines = journal.lines.map((line) => ({
    debit: new Decimal(line.debit.toString()),
    credit: new Decimal(line.credit.toString()),
  }));
  validateLines(lines);
  if (
    journal.lines.some(
      (line) => !line.account.active || !line.account.postingAllowed || line.account.isControl,
    )
  )
    throw new AccountingPostingError(
      "Manual journals cannot post to inactive, non-posting, or control accounts.",
    );
  const journalNumber = await nextJournalNumber(tx, journal.accountingDate.getUTCFullYear());
  await tx.accountingJournal.update({
    where: { id: journal.id },
    data: {
      journalNumber,
      // Shown as the journal's source reference; the draft placeholder id means nothing to users.
      sourceNumber: journalNumber,
      status: "POSTED",
      postedByUserId: actorUserId,
      postedAt: new Date(),
    },
  });
  await recordAuditEvent(tx, {
    actorUserId,
    action: "POST",
    entityType: "JOURNAL",
    entityId: journal.id,
    entityReference: journalNumber,
    module: "accounting",
    description: "Posted a manual journal.",
    controlEvent: true,
  });
}

export async function reverseManualJournal(
  tx: Client,
  journalId: string,
  accountingDate: Date,
  reason: string,
  actorUserId: string,
) {
  const original = await tx.accountingJournal.findUnique({
    where: { id: journalId },
    include: { lines: true, reversalJournal: true },
  });
  if (
    !original ||
    original.sourceType !== "MANUAL_JOURNAL" ||
    original.status !== "POSTED" ||
    original.reversalJournal
  )
    throw new AccountingPostingError("Only an unreversed posted manual journal can be reversed.");
  const period = await findOrOpenAccountingPeriod(tx, accountingDate, actorUserId);
  if (!period)
    throw new AccountingPostingError("No OPEN accounting period contains the reversal date.");
  const number = await nextJournalNumber(tx, accountingDate.getUTCFullYear());
  const reversal = await tx.accountingJournal.create({
    data: {
      journalNumber: number,
      accountingDate,
      sourceType: "MANUAL_REVERSAL",
      sourceId: original.id,
      sourceNumber: original.journalNumber,
      description: `Reversal of ${original.journalNumber}: ${reason}`,
      status: "POSTED",
      totalDebit: original.totalCredit,
      totalCredit: original.totalDebit,
      postedByUserId: actorUserId,
      postedAt: new Date(),
      reversalOfId: original.id,
      lines: {
        create: original.lines.map((line) => ({
          position: line.position,
          account: { connect: { id: line.accountId } },
          description: `Reversal: ${line.description ?? ""}`,
          debit: line.credit,
          credit: line.debit,
        })),
      },
    },
  });
  // The original stays POSTED: ledgers and reports sum POSTED journals, so the original and its
  // POSTED reversal net to zero. The link (reversalOfId) is what marks the original as reversed.
  await recordAuditEvent(tx, {
    actorUserId,
    action: "REVERSE",
    entityType: "JOURNAL",
    entityId: reversal.id,
    entityReference: reversal.journalNumber,
    module: "accounting",
    description: `Reversed manual journal ${original.journalNumber}.`,
    reasonCode: "ACCOUNTING_CORRECTION",
    reason,
    related: { entityType: "JOURNAL", entityId: original.id, reference: original.journalNumber },
    controlEvent: true,
  });
  return reversal.id;
}

export async function backfillAccounting(tx: Client, actorUserId: string) {
  const [
    valuations,
    invoices,
    payments,
    productionCosts,
    snapshots,
    receipts,
    salesReturns,
    purchaseReturns,
  ] = await Promise.all([
    tx.inventoryValuationEntry.findMany({ where: { state: "FINAL" }, select: { id: true } }),
    tx.salesInvoice.findMany({ where: { status: "POSTED" }, select: { id: true } }),
    tx.customerPayment.findMany({
      where: { status: "POSTED" },
      select: { id: true, reversalOfId: true },
    }),
    tx.productionCostEntry.findMany({ select: { id: true } }),
    tx.productionBatchCostSnapshot.findMany({
      where: { status: "FINALIZED" },
      select: { id: true },
    }),
    tx.goodsReceipt.findMany({
      where: { status: "QC_COMPLETED", purpose: { in: ["PURCHASE", "SUPPLIER_REPLACEMENT"] } },
      select: { id: true },
    }),
    tx.salesReturn.findMany({
      where: { status: "COMPLETED", type: "INVOICED_RETURN" },
      select: { id: true },
    }),
    tx.purchaseReturn.findMany({
      where: { status: { in: ["POSTED", "AWAITING_REPLACEMENT", "COMPLETED"] } },
      select: { id: true },
    }),
  ]);
  for (const valuation of valuations)
    await postValuationAccounting(tx, valuation.id, actorUserId, true);
  for (const invoice of invoices)
    await postSalesInvoiceAccounting(tx, invoice.id, actorUserId, true);
  // BUG-38: receipts post as receipts and reversals (bounced cheques) as reversals, each under
  // its own idempotent source key; a reversal is never re-posted as money received.
  for (const payment of payments) {
    if (!payment.reversalOfId) {
      await postCustomerPaymentAccounting(tx, payment.id, actorUserId, true);
      continue;
    }
    await reverseCustomerPaymentAccounting(tx, payment.id, actorUserId, true);
    await correctDuplicateReversalReceipt(tx, payment.id, actorUserId);
  }
  for (const cost of productionCosts)
    await postProductionCostAccounting(tx, cost.id, actorUserId, true);
  for (const snapshot of snapshots)
    await postFinalizedProductionAccounting(tx, snapshot.id, actorUserId, true);
  for (const receipt of receipts)
    await postGoodsReceiptAcceptanceAccounting(tx, receipt.id, actorUserId, true);
  for (const salesReturn of salesReturns)
    await postSalesReturnAccounting(tx, salesReturn.id, actorUserId, true);
  for (const purchaseReturn of purchaseReturns) {
    await postPurchaseReturnAccounting(tx, purchaseReturn.id, actorUserId, true);
    await correctPurchaseReturnGrniClearance(tx, purchaseReturn.id, actorUserId);
  }
  const result = {
    processed:
      valuations.length +
      invoices.length +
      payments.length +
      productionCosts.length +
      snapshots.length +
      receipts.length +
      salesReturns.length +
      purchaseReturns.length,
  };
  await recordAuditEvent(tx, {
    actorUserId,
    action: "BACKFILL",
    entityType: "JOURNAL",
    entityId: "automatic-accounting-backfill",
    entityReference: "Automatic accounting backfill",
    module: "accounting",
    description: "Scanned posted source documents for missing automatic journals.",
    metadata: {
      ...result,
      valuationEntries: valuations.length,
      salesInvoices: invoices.length,
      customerPayments: payments.length,
      productionCosts: productionCosts.length,
      costingSnapshots: snapshots.length,
      goodsReceipts: receipts.length,
      salesReturns: salesReturns.length,
      purchaseReturns: purchaseReturns.length,
    },
    controlEvent: true,
  });
  return result;
}

export async function postFinalizedProductionAccounting(
  tx: Client,
  snapshotId: string,
  actorUserId: string,
  allowHistoricalBackfill = false,
) {
  const snapshot = await tx.productionBatchCostSnapshot.findUnique({
    where: { id: snapshotId },
    include: { productionBatch: true },
  });
  if (!snapshot) return;
  return postAutomaticJournal(tx, {
    sourceType: "PRODUCTION_OUTPUT",
    sourceId: snapshot.id,
    sourceNumber: snapshot.productionBatch.batchNumber,
    accountingDate: snapshot.finalizedAt,
    description: `Finished production cost transfer: ${snapshot.productionBatch.batchNumber}.`,
    actorUserId,
    allowHistoricalBackfill,
    lines: [
      {
        mapping: "FINISHED_GOODS_INVENTORY",
        debit: snapshot.finishedGoodsCostPool.toString(),
        productionBatchId: snapshot.productionBatchId,
      },
      {
        mapping: "WORK_IN_PROCESS",
        credit: snapshot.finishedGoodsCostPool.toString(),
        productionBatchId: snapshot.productionBatchId,
      },
    ],
  });
}

function inventoryMapping(itemType: string): AccountingMappingKey {
  if (itemType === "RAW_MATERIAL") return "RAW_MATERIAL_INVENTORY";
  if (itemType === "PACKAGING_MATERIAL") return "PACKAGING_INVENTORY";
  return "FINISHED_GOODS_INVENTORY";
}
export function accountingSourceAuditEntityType(sourceType: AccountingSourceType) {
  if (sourceType === "REPROCESS_CONSUMPTION") return "REPROCESS_DOCUMENT" as const;
  if (sourceType === "INVENTORY_WRITE_OFF" || sourceType === "INVENTORY_WRITE_OFF_REVERSAL")
    return "WASTE_DISPOSITION" as const;
  if (sourceType === "SALES_INVOICE_REVENUE" || sourceType === "SALES_INVOICE_COGS")
    return "SALES_INVOICE" as const;
  if (sourceType === "CUSTOMER_PAYMENT" || sourceType === "CUSTOMER_PAYMENT_REVERSAL")
    return "CUSTOMER_PAYMENT" as const;
  if (sourceType === "SALES_RETURN_RECEIPT" || sourceType === "SALES_RETURN_CREDIT")
    return "SALES_RETURN" as const;
  if (sourceType === "GOODS_RECEIPT" || sourceType === "GOODS_RECEIPT_ACCEPTANCE")
    return "GRN" as const;
  if (sourceType === "PURCHASE_RETURN") return "PURCHASE_RETURN" as const;
  if (sourceType === "PURCHASE_INVOICE_VARIANCE" || sourceType === "PURCHASE_INVOICE_REVERSAL")
    return "PURCHASE_INVOICE" as const;
  if (sourceType === "VALUATION_ADJUSTMENT") return "VALUATION_ADJUSTMENT" as const;
  if (sourceType === "PARTY_VOUCHER" || sourceType === "PARTY_VOUCHER_REVERSAL")
    return "PARTY_VOUCHER" as const;
  if (
    sourceType === "PRODUCTION_OUTPUT" ||
    sourceType === "PRODUCTION_CONSUMPTION" ||
    sourceType === "PACKAGING_CONSUMPTION" ||
    sourceType === "PRODUCTION_COST"
  )
    return "COSTING_FINALIZATION" as const;
  return "JOURNAL" as const;
}
function amount(value: string | undefined) {
  return new Decimal(value ?? "0");
}
/** BUG-34: a share of a document amount (accepted part, returned part, its tax) is whole paisa. */
function paisa(value: Decimal) {
  return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}
function sum(values: readonly Decimal[]) {
  return values.reduce((total, value) => total.add(value), new Decimal(0));
}
function validateLines(lines: readonly { debit: Decimal; credit: Decimal }[]) {
  if (lines.length < 2) throw new AccountingPostingError("A journal needs at least two lines.");
  for (const line of lines)
    if (
      line.debit.isNegative() ||
      line.credit.isNegative() ||
      line.debit.gt(0) === line.credit.gt(0)
    )
      throw new AccountingPostingError(
        "Each journal line must contain exactly one positive debit or credit.",
      );
  const debit = sum(lines.map((line) => line.debit));
  const credit = sum(lines.map((line) => line.credit));
  if (debit.lte(0) || !debit.eq(credit))
    throw new AccountingPostingError("Journal debits and credits must balance exactly.");
}
async function prepareManualLines(tx: Client, lines: readonly ManualJournalLineInput[]) {
  if (lines.length < 2)
    throw new AccountingPostingError("A manual journal needs at least two lines.");
  const accounts = await tx.accountingAccount.findMany({
    where: { id: { in: lines.map((line) => line.accountId) } },
  });
  if (accounts.length !== new Set(lines.map((line) => line.accountId)).size)
    throw new AccountingPostingError("A selected manual-journal account no longer exists.");
  if (accounts.some((account) => !account.active || !account.postingAllowed || account.isControl))
    throw new AccountingPostingError(
      "Manual journals cannot use inactive, non-posting, or control accounts.",
    );
  const prepared = lines.map((line) => ({
    ...line,
    debit: amount(line.debit),
    credit: amount(line.credit),
  }));
  if (prepared.some((line) => line.debit.decimalPlaces() > 2 || line.credit.decimalPlaces() > 2))
    throw new AccountingPostingError("Journal amounts can have at most 2 decimal places.");
  validateLines(prepared);
  return prepared;
}
async function nextJournalNumber(tx: Client, year: number) {
  const sequence = await tx.accountingJournalSequence.upsert({
    where: { year },
    create: { year, nextValue: 2 },
    update: { nextValue: { increment: 1 } },
  });
  return `JV-${year}-${String(sequence.nextValue - 1).padStart(6, "0")}`;
}
async function block(
  tx: Client,
  input: AutomaticJournalInput,
  sourceKey: string,
  reasonCode: string,
  description: string,
) {
  await tx.accountingPostingBlock.upsert({
    where: { sourceKey },
    create: {
      sourceKey,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      reasonCode,
      description,
      createdByUserId: input.actorUserId,
    },
    update: { reasonCode, description, resolvedAt: null },
  });
  await recordAuditEvent(tx, {
    actorUserId: input.actorUserId,
    action: "CONTROL_BLOCKED",
    entityType: accountingSourceAuditEntityType(input.sourceType),
    entityId: input.sourceId,
    entityReference: input.sourceNumber ?? null,
    module: "accounting",
    description: `Blocked automatic accounting: ${description}`,
    metadata: { reasonCode, sourceType: input.sourceType, sourceKey },
    controlEvent: true,
  });
  return { journalId: null, blocked: true };
}

/**
 * A replacement receipt is paid for like a normal purchase when every line of the return it
 * replaces was rejected at receiving QC, i.e. those goods were never accepted or payable.
 */
export async function replacementReceiptIsPayable(tx: Client, goodsReceiptId: string) {
  const receipt = await tx.goodsReceipt.findUnique({
    where: { id: goodsReceiptId },
    select: {
      purpose: true,
      purchaseReturn: { select: { lines: { select: { source: true } } } },
    },
  });
  const lines = receipt?.purchaseReturn?.lines ?? [];
  return (
    receipt?.purpose === "SUPPLIER_REPLACEMENT" &&
    lines.length > 0 &&
    lines.every((line) => line.source === "QC_REJECTED")
  );
}
