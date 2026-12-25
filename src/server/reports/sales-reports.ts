import "server-only";

import Decimal from "decimal.js";

import { prisma } from "@/server/db/prisma";
import { startOfFactoryLocalDay } from "@/server/reports/report-dates";
import { endOfFactoryLocalDay, factoryBusinessDate } from "@/server/shared/factory-local-time";

/**
 * ASI parity (T8): sales reports. Every figure comes from POSTED invoice lines and COMPLETED
 * invoiced-return lines, using the amounts stored on them (the same amounts the receivable and
 * the journals use). Values are excluding sales tax unless a column says otherwise; "scheme" is
 * the trade-scheme price-off and "discount" is the customer discount after it.
 */

export type SalesFilter = {
  from: Date;
  to: Date;
  customerId?: string | undefined;
  itemId?: string | undefined;
};

export type SalesLineFact = {
  kind: "SALE" | "RETURN";
  documentId: string;
  documentNumber: string;
  dispatchNumber: string;
  date: Date;
  customerId: string;
  customerCode: string;
  customerName: string;
  city: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  pack: number;
  groupName: string;
  /** Signed: returns are negative. */
  pieces: Decimal;
  cartonRate: string;
  gross: Decimal;
  scheme: Decimal;
  discount: Decimal;
  tax: Decimal;
  net: Decimal;
};

export async function salesFacts(filter: SalesFilter): Promise<SalesLineFact[]> {
  const [invoices, returns] = await Promise.all([
    prisma.salesInvoice.findMany({
      where: {
        status: "POSTED",
        invoiceDate: { gte: filter.from, lte: filter.to },
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
      },
      include: {
        customer: true,
        lines: {
          where: filter.itemId ? { itemId: filter.itemId } : {},
          include: {
            salesDispatch: { select: { number: true } },
            item: { include: { category: true, finishedGoodProfile: true } },
          },
        },
      },
      orderBy: [{ invoiceDate: "asc" }, { number: "asc" }],
    }),
    prisma.salesReturn.findMany({
      where: {
        status: "COMPLETED",
        type: "INVOICED_RETURN",
        // Invoice dates are business days, but a return carries the instant it was completed:
        // the whole factory-local day range is covered, including the last day.
        completedAt: {
          gte: startOfFactoryLocalDay(businessDayText(filter.from)),
          lte: endOfFactoryLocalDay(businessDayText(filter.to)),
        },
        ...(filter.customerId ? { customerId: filter.customerId } : {}),
      },
      include: {
        customer: true,
        salesDispatch: { select: { number: true } },
        lines: {
          where: filter.itemId ? { itemId: filter.itemId } : {},
          include: { item: { include: { category: true, finishedGoodProfile: true } } },
        },
      },
      orderBy: [{ completedAt: "asc" }, { number: "asc" }],
    }),
  ]);
  const facts: SalesLineFact[] = [];
  for (const invoice of invoices)
    for (const line of invoice.lines) {
      const discount = dec(line.discountAmount).sub(dec(line.schemeAmount));
      facts.push({
        kind: "SALE",
        documentId: invoice.id,
        documentNumber: invoice.number,
        dispatchNumber: line.salesDispatch.number,
        date: invoice.invoiceDate,
        customerId: invoice.customerId,
        customerCode: invoice.customer.code,
        customerName: invoice.customer.name,
        city: invoice.customer.city ?? "",
        itemId: line.itemId,
        itemCode: line.item.code,
        itemName: line.item.name,
        pack: line.item.finishedGoodProfile?.piecesPerCarton ?? 1,
        groupName: line.item.category.name,
        pieces: dec(line.totalPieces),
        cartonRate: line.cartonRate.toString(),
        gross: dec(line.grossAmount),
        scheme: dec(line.schemeAmount),
        discount,
        tax: dec(line.taxAmount),
        net: dec(line.netAmount).sub(dec(line.taxAmount)),
      });
    }
  for (const salesReturn of returns)
    for (const line of salesReturn.lines) {
      if (line.netAmount === null) continue;
      const scheme = dec(line.schemeAmount);
      facts.push({
        kind: "RETURN",
        documentId: salesReturn.id,
        documentNumber: salesReturn.number,
        dispatchNumber: salesReturn.salesDispatch.number,
        date: salesReturn.completedAt ?? salesReturn.returnAt,
        customerId: salesReturn.customerId,
        customerCode: salesReturn.customer.code,
        customerName: salesReturn.customer.name,
        city: salesReturn.customer.city ?? "",
        itemId: line.itemId,
        itemCode: line.item.code,
        itemName: line.item.name,
        pack: line.item.finishedGoodProfile?.piecesPerCarton ?? 1,
        groupName: line.item.category.name,
        pieces: dec(line.totalPieces).negated(),
        cartonRate: line.cartonRate?.toString() ?? "0",
        gross: dec(line.grossAmount).negated(),
        scheme: scheme.negated(),
        discount: dec(line.discountAmount).sub(scheme).negated(),
        tax: dec(line.taxAmount).negated(),
        net: dec(line.netAmount).sub(dec(line.taxAmount)).negated(),
      });
    }
  return facts;
}

export type SalesTotals = {
  pieces: Decimal;
  gross: Decimal;
  scheme: Decimal;
  discount: Decimal;
  tax: Decimal;
  returnPieces: Decimal;
  returns: Decimal;
  net: Decimal;
};

export function emptyTotals(): SalesTotals {
  return {
    pieces: new Decimal(0),
    gross: new Decimal(0),
    scheme: new Decimal(0),
    discount: new Decimal(0),
    tax: new Decimal(0),
    returnPieces: new Decimal(0),
    returns: new Decimal(0),
    net: new Decimal(0),
  };
}

/** Sales columns hold sales; the returns columns hold returns (as positive amounts). */
export function addFact(totals: SalesTotals, fact: SalesLineFact) {
  if (fact.kind === "SALE") {
    totals.pieces = totals.pieces.add(fact.pieces);
    totals.gross = totals.gross.add(fact.gross);
    totals.scheme = totals.scheme.add(fact.scheme);
    totals.discount = totals.discount.add(fact.discount);
    totals.tax = totals.tax.add(fact.tax);
  } else {
    totals.returnPieces = totals.returnPieces.add(fact.pieces.negated());
    totals.returns = totals.returns.add(fact.net.negated());
  }
  totals.net = totals.net.add(fact.net);
  return totals;
}

export function groupFacts<K extends string>(
  facts: readonly SalesLineFact[],
  key: (fact: SalesLineFact) => K,
) {
  const groups = new Map<K, { first: SalesLineFact; totals: SalesTotals }>();
  for (const fact of facts) {
    const id = key(fact);
    const group = groups.get(id) ?? { first: fact, totals: emptyTotals() };
    addFact(group.totals, fact);
    groups.set(id, group);
  }
  return groups;
}

/** Invoice header figures (freight and receivable) for the customer-wise invoice listing. */
export async function invoiceHeaders(filter: SalesFilter) {
  const invoices = await prisma.salesInvoice.findMany({
    where: {
      status: "POSTED",
      invoiceDate: { gte: filter.from, lte: filter.to },
      ...(filter.customerId ? { customerId: filter.customerId } : {}),
    },
    select: {
      id: true,
      freightAmount: true,
      grandTotal: true,
      salesReturns: {
        where: { status: "COMPLETED", ledgerEntry: { isNot: null } },
        select: { ledgerEntry: { select: { signedAmount: true } } },
      },
    },
  });
  return new Map(
    invoices.map((invoice) => [
      invoice.id,
      {
        freight: dec(invoice.freightAmount),
        receivable: dec(invoice.grandTotal),
      },
    ]),
  );
}

/** ASI "Sales Returns" report: completed returns (all types) line by line, by customer. */
export async function salesReturnLines(filter: SalesFilter) {
  const returns = await prisma.salesReturn.findMany({
    where: {
      status: "COMPLETED",
      completedAt: { gte: filter.from, lte: filter.to },
      ...(filter.customerId ? { customerId: filter.customerId } : {}),
    },
    include: {
      customer: true,
      lines: {
        where: filter.itemId ? { itemId: filter.itemId } : {},
        include: { item: { include: { finishedGoodProfile: true } }, inspections: true },
      },
    },
    orderBy: [{ customer: { name: "asc" } }, { completedAt: "asc" }],
  });
  return returns.flatMap((salesReturn) =>
    salesReturn.lines.map((line) => ({
      returnId: salesReturn.id,
      returnNumber: salesReturn.number,
      type: salesReturn.type,
      date: salesReturn.completedAt ?? salesReturn.returnAt,
      customerId: salesReturn.customerId,
      customerName: salesReturn.customer.name,
      city: salesReturn.customer.city ?? "",
      itemCode: line.item.code,
      itemName: line.item.name,
      pack: line.item.finishedGoodProfile?.piecesPerCarton ?? null,
      pieces: dec(line.totalPieces),
      reason: line.reason,
      outcome: [...new Set(line.inspections.map((inspection) => inspection.classification))].join(
        ", ",
      ),
      amount:
        line.netAmount === null ? null : dec(line.netAmount).sub(dec(line.taxAmount)).toFixed(2),
    })),
  );
}

/** The factory-local YYYY-MM-DD of a filter date (a business-day date or an instant). */
function businessDayText(value: Date) {
  return factoryBusinessDate(value).toISOString().slice(0, 10);
}

function dec(value: { toString(): string } | null | undefined) {
  return new Decimal(value?.toString() ?? "0");
}
