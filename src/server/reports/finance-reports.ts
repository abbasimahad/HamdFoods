import "server-only";

import Decimal from "decimal.js";
import type { AccountingAccountType, AccountingMappingKey } from "@/generated/prisma/client";

import { profitAndLoss, salesProfitability } from "@/server/accounting/financial-reporting";
import { prisma } from "@/server/db/prisma";

/**
 * ASI parity (T11): production report, P&L account statement with the ASI percentage lines,
 * receivable / payable balances by party or account type, the general ledger over an account
 * range, and product-wise cost vs sales.
 */

const zero = () => new Decimal(0);
const dec = (value: { toString(): string } | null | undefined) =>
  new Decimal(value?.toString() ?? "0");

// ---------------------------------------------------------------- production report

export async function productionReport(filter: {
  from: Date;
  to: Date;
  categoryId?: string | undefined;
}) {
  const snapshots = await prisma.productionBatchCostSnapshot.findMany({
    where: {
      finalizedAt: { gte: filter.from, lte: filter.to },
      ...(filter.categoryId
        ? { productionBatch: { finishedGood: { categoryId: filter.categoryId } } }
        : {}),
    },
    include: {
      productionBatch: {
        include: {
          recipe: { select: { code: true, name: true } },
          finishedGood: {
            include: {
              category: { select: { name: true } },
              finishedGoodProfile: { include: { netContentUnit: true } },
            },
          },
        },
      },
    },
    orderBy: [{ finalizedAt: "asc" }],
  });
  return snapshots.map((snapshot) => {
    const batch = snapshot.productionBatch;
    const profile = batch.finishedGood.finishedGoodProfile;
    const perPiece = profile
      ? ["G", "ML"].includes(profile.netContentUnit.code.toUpperCase())
        ? dec(profile.netContentQuantity).div(1000)
        : dec(profile.netContentQuantity)
      : zero();
    const pieces = dec(snapshot.actualGoodPieces);
    const weight = pieces.mul(perPiece);
    const material = dec(snapshot.rawMaterialCost).add(dec(snapshot.reprocessSourceCost));
    const packing = dec(snapshot.packagingCost);
    const other = dec(snapshot.additionalCost).sub(dec(snapshot.costCredits));
    const total = dec(snapshot.finishedGoodsCostPool);
    return {
      batchId: batch.id,
      batchNumber: batch.batchNumber,
      date: snapshot.finalizedAt,
      recipe: `${batch.recipe.code} ${batch.recipe.name}`,
      productCode: batch.finishedGood.code,
      productName: batch.finishedGood.name,
      groupName: batch.finishedGood.category.name,
      cartons:
        profile && profile.piecesPerCarton > 0
          ? pieces.div(profile.piecesPerCarton).floor()
          : zero(),
      pieces,
      weight,
      perKg: weight.gt(0) ? material.div(weight) : null,
      material,
      packing,
      other,
      total,
      perPiece: dec(snapshot.costPerPiece),
    };
  });
}

// ---------------------------------------------------------------- P&L account statement

async function mappedAccountId(key: AccountingMappingKey) {
  const mapping = await prisma.accountingAccountMapping.findFirst({
    where: { accountingSettingsId: "default", mappingKey: key },
    select: { accountId: true },
  });
  return mapping?.accountId ?? null;
}

async function accountNet(accountId: string | null, from: Date, to: Date) {
  if (!accountId) return zero();
  const sum = await prisma.accountingJournalLine.aggregate({
    where: { accountId, journal: { status: "POSTED", accountingDate: { gte: from, lte: to } } },
    _sum: { debit: true, credit: true },
  });
  return dec(sum._sum.debit).sub(dec(sum._sum.credit));
}

/**
 * The ASI "P&L Account": gross sales - discounts - scheme - returns = net sales; - COGS = gross
 * profit (% of net sales); - damages, expenses and freight out (each as % of gross profit) =
 * net profit (% of net sales). Built from the posted GL (the same figures as the Profit & Loss
 * statement) with the scheme split out of discounts using the invoice lines.
 */
export async function plAccount(range: { from: Date; to: Date }) {
  const [pnl, freightId, damageId, scheme] = await Promise.all([
    profitAndLoss(range),
    mappedAccountId("FREIGHT_OUT"),
    mappedAccountId("INVENTORY_LOSS_EXPENSE"),
    prisma.salesInvoiceLine.aggregate({
      where: {
        salesInvoice: { status: "POSTED", invoiceDate: { gte: range.from, lte: range.to } },
      },
      _sum: { schemeAmount: true },
    }),
  ]);
  const [freightOut, damages] = await Promise.all([
    accountNet(freightId, range.from, range.to),
    accountNet(damageId, range.from, range.to),
  ]);
  const schemeTotal = dec(scheme._sum.schemeAmount);
  const gross = dec(pnl.salesRevenue);
  const discounts = dec(pnl.salesDiscounts).sub(schemeTotal);
  const netSales = dec(pnl.netSales);
  const grossProfit = dec(pnl.grossProfit);
  const operating = dec(pnl.operatingExpenses);
  const otherIncome = dec(pnl.otherIncome);
  const expenses = operating.sub(freightOut).sub(damages);
  const pct = (value: Decimal, base: Decimal) =>
    base.isZero() ? null : value.div(base).mul(100).toDecimalPlaces(2).toFixed(2);
  return {
    grossSales: gross.toFixed(2),
    discounts: discounts.toFixed(2),
    scheme: schemeTotal.toFixed(2),
    returns: dec(pnl.salesReturns).toFixed(2),
    netSales: netSales.toFixed(2),
    cogs: dec(pnl.cogs).toFixed(2),
    grossProfit: grossProfit.toFixed(2),
    grossProfitPercent: pct(grossProfit, netSales),
    damages: damages.toFixed(2),
    damagesPercent: pct(damages, grossProfit),
    expenses: expenses.toFixed(2),
    freightOut: freightOut.toFixed(2),
    expensesAndFreight: expenses.add(freightOut).toFixed(2),
    expensesPercent: pct(expenses.add(freightOut), grossProfit),
    totalDeductions: operating.toFixed(2),
    totalDeductionsPercent: pct(operating, grossProfit),
    otherIncome: otherIncome.toFixed(2),
    netProfit: dec(pnl.netProfit).toFixed(2),
    netProfitPercent: pct(dec(pnl.netProfit), netSales),
  };
}

// ---------------------------------------------------------------- party / account balances

export type BalanceScope =
  "CUSTOMERS" | "SUPPLIERS" | "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";

/**
 * ASI "Receivables / Payables": every party (or account of one type) with its opening balance
 * before the period, debits and credits in the period, and the closing balance. Customers and
 * suppliers come from their subledgers; account types from the posted GL.
 */
export async function balancesByScope(scope: BalanceScope, range: { from: Date; to: Date }) {
  if (scope === "CUSTOMERS" || scope === "SUPPLIERS") {
    const customers = scope === "CUSTOMERS";
    const [parties, before, during] = await Promise.all([
      customers
        ? prisma.customer.findMany({ select: { id: true, code: true, name: true, city: true } })
        : prisma.supplier.findMany({ select: { id: true, code: true, name: true, city: true } }),
      customers
        ? prisma.customerLedgerEntry.groupBy({
            by: ["customerId"],
            where: { entryDate: { lt: range.from } },
            _sum: { signedAmount: true },
          })
        : prisma.supplierPayableLedgerEntry.groupBy({
            by: ["supplierId"],
            where: { entryDate: { lt: range.from } },
            _sum: { signedAmount: true },
          }),
      customers
        ? prisma.customerLedgerEntry.findMany({
            where: { entryDate: { gte: range.from, lte: range.to } },
            select: { customerId: true, signedAmount: true },
          })
        : prisma.supplierPayableLedgerEntry.findMany({
            where: { entryDate: { gte: range.from, lte: range.to } },
            select: { supplierId: true, signedAmount: true },
          }),
    ]);
    const opening = new Map<string, Decimal>(
      before.map((row) => [
        "customerId" in row ? row.customerId : row.supplierId,
        dec(row._sum.signedAmount),
      ]),
    );
    const debit = new Map<string, Decimal>();
    const credit = new Map<string, Decimal>();
    for (const row of during) {
      const id = "customerId" in row ? row.customerId : row.supplierId;
      // Customers: + is a debit (they owe more). Suppliers: + is a credit (we owe more).
      const amount = dec(row.signedAmount);
      const isDebit = customers ? amount.gt(0) : amount.lt(0);
      const target = isDebit ? debit : credit;
      target.set(id, (target.get(id) ?? zero()).add(amount.abs()));
    }
    const rows = parties
      .map((party) => {
        const open = opening.get(party.id) ?? zero();
        const dr = debit.get(party.id) ?? zero();
        const cr = credit.get(party.id) ?? zero();
        // Shown in debit-positive form (credit balances negative, printed in brackets).
        const openingDr = customers ? open : open.negated();
        return {
          id: party.id,
          code: party.code,
          name: party.name,
          city: party.city ?? "",
          opening: openingDr,
          debit: dr,
          credit: cr,
          balance: openingDr.add(dr).sub(cr),
        };
      })
      .filter((row) => !(row.opening.isZero() && row.debit.isZero() && row.credit.isZero()))
      .sort((a, b) => a.code.localeCompare(b.code));
    return rows;
  }
  const accountType = scope as AccountingAccountType;
  const [accounts, before, during] = await Promise.all([
    prisma.accountingAccount.findMany({
      where: { accountType },
      select: { id: true, code: true, name: true },
    }),
    prisma.accountingJournalLine.groupBy({
      by: ["accountId"],
      where: {
        account: { accountType },
        journal: { status: "POSTED", accountingDate: { lt: range.from } },
      },
      _sum: { debit: true, credit: true },
    }),
    prisma.accountingJournalLine.groupBy({
      by: ["accountId"],
      where: {
        account: { accountType },
        journal: { status: "POSTED", accountingDate: { gte: range.from, lte: range.to } },
      },
      _sum: { debit: true, credit: true },
    }),
  ]);
  return accounts
    .map((account) => {
      const open = before.find((row) => row.accountId === account.id)?._sum;
      const now = during.find((row) => row.accountId === account.id)?._sum;
      const opening = dec(open?.debit).sub(dec(open?.credit));
      const debit = dec(now?.debit);
      const credit = dec(now?.credit);
      return {
        id: account.id,
        code: account.code,
        name: account.name,
        city: "",
        opening,
        debit,
        credit,
        balance: opening.add(debit).sub(credit),
      };
    })
    .filter((row) => !(row.opening.isZero() && row.debit.isZero() && row.credit.isZero()))
    .sort((a, b) => a.code.localeCompare(b.code));
}

// ---------------------------------------------------------------- general ledger (range)

const SOURCE_LABELS: Partial<Record<string, string>> = {
  SALES_INVOICE_REVENUE: "Sales invoice",
  SALES_INVOICE_COGS: "Cost of sale",
  CUSTOMER_PAYMENT: "Receipt",
  CUSTOMER_PAYMENT_REVERSAL: "Receipt reversal",
  SALES_RETURN_RECEIPT: "Sales return (stock)",
  SALES_RETURN_CREDIT: "Sales return",
  SUPPLIER_PAYMENT: "Payment",
  EXPENSE_VOUCHER: "Expense",
  EXPENSE_REVERSAL: "Expense reversal",
  TREASURY_TRANSFER: "Transfer",
  MANUAL_JOURNAL: "Journal",
  MANUAL_REVERSAL: "Journal reversal",
  GOODS_RECEIPT: "Purchase (GRN)",
  GOODS_RECEIPT_ACCEPTANCE: "Purchase accepted",
  PURCHASE_RETURN: "Purchase return",
  PURCHASE_INVOICE_VARIANCE: "Purchase invoice",
  PARTY_VOUCHER: "Party voucher",
  PARTY_VOUCHER_REVERSAL: "Party voucher reversal",
  PRODUCTION_OUTPUT: "Production",
  PRODUCTION_CONSUMPTION: "Batch consumption",
  PACKAGING_CONSUMPTION: "Packing consumption",
};

export function sourceLabel(sourceType: string) {
  return SOURCE_LABELS[sourceType] ?? sourceType.replaceAll("_", " ").toLowerCase();
}

export async function generalLedgerRange(filter: {
  fromCode: string;
  toCode: string;
  from: Date;
  to: Date;
}) {
  const [low, high] =
    filter.fromCode <= filter.toCode
      ? [filter.fromCode, filter.toCode]
      : [filter.toCode, filter.fromCode];
  const accounts = await prisma.accountingAccount.findMany({
    where: { code: { gte: low, lte: high } },
    orderBy: { code: "asc" },
    take: 300,
  });
  const ids = accounts.map((account) => account.id);
  const [before, lines] = await Promise.all([
    prisma.accountingJournalLine.groupBy({
      by: ["accountId"],
      where: {
        accountId: { in: ids },
        journal: { status: "POSTED", accountingDate: { lt: filter.from } },
      },
      _sum: { debit: true, credit: true },
    }),
    prisma.accountingJournalLine.findMany({
      where: {
        accountId: { in: ids },
        journal: { status: "POSTED", accountingDate: { gte: filter.from, lte: filter.to } },
      },
      include: { journal: true },
      orderBy: [
        { journal: { accountingDate: "asc" } },
        { journal: { journalNumber: "asc" } },
        { position: "asc" },
      ],
      take: 20000,
    }),
  ]);
  return accounts
    .map((account) => {
      const open = before.find((row) => row.accountId === account.id)?._sum;
      const opening = dec(open?.debit).sub(dec(open?.credit));
      let running = opening;
      const entries = lines
        .filter((line) => line.accountId === account.id)
        .map((line) => {
          running = running.add(dec(line.debit)).sub(dec(line.credit));
          return {
            id: line.id,
            date: line.journal.accountingDate,
            journalId: line.journalId,
            journalNumber: line.journal.journalNumber,
            sourceNumber: line.journal.sourceNumber,
            type: sourceLabel(line.journal.sourceType),
            narration: line.description ?? line.journal.description,
            debit: dec(line.debit),
            credit: dec(line.credit),
            balance: running,
          };
        });
      return {
        id: account.id,
        code: account.code,
        name: account.name,
        accountType: account.accountType,
        opening,
        entries,
        debit: entries.reduce((sum, entry) => sum.add(entry.debit), zero()),
        credit: entries.reduce((sum, entry) => sum.add(entry.credit), zero()),
        closing: running,
      };
    })
    .filter((account) => account.entries.length || !account.opening.isZero());
}

// ---------------------------------------------------------------- product-wise cost vs sales

/**
 * ASI "Product-wise Cost vs Sales": per product its cost per piece, average selling price per
 * piece, sales and return quantity/value, net, and gross profit, with product-group subtotals.
 * Wraps the Sales & Product Profitability calculation (posted invoices, completed returns and
 * item-linked COGS).
 */
export async function costVsSales(range: { from: Date; to: Date }) {
  const rows = await salesProfitability(range);
  const items = await prisma.item.findMany({
    where: { code: { in: rows.map((row) => row.code) } },
    select: { code: true, category: { select: { code: true, name: true } } },
  });
  const category = new Map(items.map((item) => [item.code, item.category]));
  return rows
    .map((row) => {
      const quantity = dec(row.quantity);
      const netValue = dec(row.revenue).sub(row.discounts).sub(row.returns);
      return {
        code: row.code,
        name: row.name,
        groupCode: category.get(row.code)?.code ?? "",
        groupName: category.get(row.code)?.name ?? "",
        quantity,
        revenue: dec(row.revenue),
        discounts: dec(row.discounts),
        returns: dec(row.returns),
        netValue,
        cogs: dec(row.cogs),
        costPerPiece: quantity.gt(0) ? dec(row.cogs).div(quantity) : null,
        pricePerPiece: quantity.gt(0) ? netValue.div(quantity) : null,
        grossProfit: dec(row.grossProfit),
      };
    })
    .sort((a, b) => a.groupCode.localeCompare(b.groupCode) || a.code.localeCompare(b.code));
}
