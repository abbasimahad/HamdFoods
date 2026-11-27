import Decimal from "decimal.js";
import { beforeAll, describe, expect, it } from "vitest";

import type { ApplicationPrincipal } from "@/modules/access/domain/principal";
import { postSingleInventory } from "@/modules/inventory/application/posting";
import { inventoryValuation, profitAndLoss } from "@/server/accounting/financial-reporting";
import { reconciliation } from "@/server/accounting/prisma-accounting-repository";
import {
  assignExpenseGroup,
  saveExpenseGroup,
} from "@/server/accounting/prisma-expense-group-repository";
import {
  openPayableDocumentWhere,
  reversePartyVoucher,
  savePartyVoucher,
} from "@/server/accounting/prisma-party-voucher-repository";
import { prisma } from "@/server/db/prisma";
import {
  gatePassVsInvoices,
  parseDispatchNumber,
  receiptsVsVouchers,
} from "@/server/reports/audit-reports";
import { expenseAccounts, salesVsExpense } from "@/server/reports/expense-reports";
import {
  balancesByScope,
  costVsSales,
  generalLedgerRange,
  plAccount,
  productionReport,
} from "@/server/reports/finance-reports";
import { purchaseFacts } from "@/server/reports/purchase-reports";
import {
  addFact,
  emptyTotals,
  invoiceHeaders,
  salesFacts,
  salesReturnLines,
} from "@/server/reports/sales-reports";
import { STOCK_COLUMNS, stockLedger, stocksReport } from "@/server/reports/stock-reports";
import { PrismaPurchasingRepository } from "@/server/purchasing/prisma-purchasing-repository";
import { PrismaSalesRepository } from "@/server/sales/prisma-sales-repository";
import { PrismaCustomerPaymentRepository } from "@/server/sales/prisma-customer-payment-repository";
import { PrismaInventoryRepository } from "@/server/inventory/prisma-inventory-repository";
import { PrismaSalesDispatchRepository } from "@/server/sales/prisma-sales-dispatch-repository";
import {
  invoiceBalanceContext,
  PrismaSalesInvoiceRepository,
} from "@/server/sales/prisma-sales-invoice-repository";
import { PrismaSalesOrderRepository } from "@/server/sales/prisma-sales-order-repository";
import { executePhase27GoldenWorkflow, type Phase27WorkflowState } from "./phase27-golden-workflow";

let state: Phase27WorkflowState;

beforeAll(async () => {
  state = await executePhase27GoldenWorkflow();
});

async function controlDifferences() {
  const rows = await reconciliation();
  const pick = (name: string) => rows.find((row) => row.name === name)!.difference.toFixed(6);
  return { receivable: pick("Accounts Receivable"), payable: pick("Accounts Payable") };
}

async function customerBalance(customerId: string) {
  const sum = await prisma.customerLedgerEntry.aggregate({
    where: { customerId },
    _sum: { signedAmount: true },
  });
  return new Decimal(sum._sum.signedAmount?.toString() ?? "0");
}

async function supplierBalance(supplierId: string) {
  const sum = await prisma.supplierPayableLedgerEntry.aggregate({
    where: { supplierId },
    _sum: { signedAmount: true },
  });
  return new Decimal(sum._sum.signedAmount?.toString() ?? "0");
}

function principal(): ApplicationPrincipal {
  return {
    id: state.actorUserId,
    name: "ASI parity",
    email: "asi@example.com",
    active: true,
    roleCodes: ["SUPER_ADMIN"],
    permissions: ["inventory.manage", "inventory.view"],
  };
}

/** A customer of its own, so opening-balance tests can run again on a database that was not reset. */
async function freshCustomer() {
  const template = await prisma.customer.findUniqueOrThrow({ where: { id: state.customerId } });
  return prisma.customer.create({
    data: {
      code: `ASI-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: "ASI parity customer",
      phone: "0300-0000000",
      address: "Factory, Islamabad",
      areaId: template.areaId,
    },
  });
}

async function freshSupplier() {
  const template = await prisma.supplier.findUniqueOrThrow({ where: { id: state.supplierId } });
  return prisma.supplier.create({
    data: {
      code: `ASI-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: "ASI parity supplier",
      contactPerson: template.contactPerson,
      phone: template.phone,
      address: template.address,
      city: template.city,
    },
  });
}

describe("ASI parity T1/T6: party vouchers", () => {
  it("customer opening balance posts to the customer ledger and keeps AR reconciled", async () => {
    const customerId = (await freshCustomer()).id;
    const before = await controlDifferences();
    const balanceBefore = await customerBalance(customerId);
    const id = await savePartyVoucher(state.actorUserId, {
      kind: "CUSTOMER_OPENING_BALANCE",
      voucherDate: new Date("2026-10-01T00:00:00.000Z"),
      customerId: customerId,
      side: "DEBIT",
      amount: "56150",
      remarks: "Brought forward from ASI",
    });
    const voucher = await prisma.partyVoucher.findUniqueOrThrow({ where: { id } });
    expect(voucher.number).toMatch(/^PV-2026-\d{6}$/);
    expect(voucher.journalId).not.toBeNull();
    expect((await customerBalance(customerId)).sub(balanceBefore).toFixed(2)).toBe("56150.00");
    const journal = await prisma.accountingJournal.findUniqueOrThrow({
      where: { id: voucher.journalId! },
      include: { lines: true },
    });
    expect(journal.sourceType).toBe("PARTY_VOUCHER");
    expect(journal.lines.find((line) => line.customerId === customerId)?.debit.toString()).toBe(
      "56150",
    );
    expect(await controlDifferences()).toEqual(before);

    await expect(
      savePartyVoucher(state.actorUserId, {
        kind: "CUSTOMER_OPENING_BALANCE",
        voucherDate: new Date("2026-10-01T00:00:00.000Z"),
        customerId: customerId,
        side: "DEBIT",
        amount: "10",
      }),
    ).rejects.toThrow(/already has opening balance/);
  });

  it("a reversed supplier opening balance stops being an open payable document", async () => {
    const supplierId = (await freshSupplier()).id;
    const before = await controlDifferences();
    const id = await savePartyVoucher(state.actorUserId, {
      kind: "SUPPLIER_OPENING_BALANCE",
      voucherDate: new Date("2026-10-01T00:00:00.000Z"),
      supplierId: supplierId,
      side: "CREDIT",
      amount: "124050",
    });
    const openIds = async () =>
      (
        await prisma.supplierPayableLedgerEntry.findMany({
          where: { supplierId: supplierId, ...(await openPayableDocumentWhere()) },
          select: { sourceId: true },
        })
      ).map((row) => row.sourceId);
    expect(await openIds()).toContain(id);
    expect(await controlDifferences()).toEqual(before);

    await reversePartyVoucher(
      id,
      state.actorUserId,
      new Date("2026-10-02T00:00:00.000Z"),
      "Entered against the wrong supplier",
    );
    expect(await openIds()).not.toContain(id);
    const reversed = await prisma.partyVoucher.findUniqueOrThrow({ where: { id } });
    expect(reversed.status).toBe("REVERSED");
    expect(reversed.reversalJournalId).not.toBeNull();
    expect(await controlDifferences()).toEqual(before);
    await expect(
      reversePartyVoucher(id, state.actorUserId, new Date("2026-10-03T00:00:00.000Z"), "again"),
    ).rejects.toThrow(/already been reversed/);
  });

  it("customer paying our supplier reduces both balances in one voucher", async () => {
    const slip = String(800000 + Math.floor(Math.random() * 90000));
    const before = await controlDifferences();
    const customerBefore = await customerBalance(state.customerId);
    const supplierBefore = await supplierBalance(state.supplierId);
    const id = await savePartyVoucher(state.actorUserId, {
      kind: "CUSTOMER_PAID_SUPPLIER",
      voucherDate: new Date("2026-10-05T00:00:00.000Z"),
      customerId: state.customerId,
      supplierId: state.supplierId,
      amount: "1100.50",
      manualReceiptNumber: slip,
      remarks: "Customer payment to supplier",
    });
    expect((await customerBalance(state.customerId)).sub(customerBefore).toFixed(2)).toBe(
      "-1100.50",
    );
    expect((await supplierBalance(state.supplierId)).sub(supplierBefore).toFixed(2)).toBe(
      "-1100.50",
    );
    expect(await controlDifferences()).toEqual(before);
    const voucher = await prisma.partyVoucher.findUniqueOrThrow({ where: { id } });
    expect(voucher.manualReceiptNumber).toBe(slip);
  });

  it("the database refuses to rewrite or delete a posted voucher", async () => {
    const voucher = await prisma.partyVoucher.findFirstOrThrow({
      where: { kind: "CUSTOMER_PAID_SUPPLIER" },
    });
    await expect(
      prisma.partyVoucher.update({ where: { id: voucher.id }, data: { amount: "1" } }),
    ).rejects.toThrow();
    await expect(prisma.partyVoucher.delete({ where: { id: voucher.id } })).rejects.toThrow();
  });
});

describe("ASI parity T2: trade scheme on sales lines", () => {
  it("carries the scheme from order to invoice; the discount applies after the scheme", async () => {
    const orders = new PrismaSalesOrderRepository();
    const dispatches = new PrismaSalesDispatchRepository();
    const invoices = new PrismaSalesInvoiceRepository();
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: state.customerId } });
    await prisma.customer.update({
      where: { id: customer.id },
      data: { defaultDiscountPercent: "12" },
    });
    const lot = await prisma.productionLot.findUniqueOrThrow({
      where: { id: state.productionLotId },
    });
    const profile = await prisma.finishedGoodProfile.findUniqueOrThrow({
      where: { itemId: state.finishedItemId },
    });
    // One piece of saleable stock on the existing production lot, so this test does not depend
    // on stock left behind by other suites.
    await postSingleInventory(
      principal(),
      {
        itemId: state.finishedItemId,
        status: "AVAILABLE",
        reason: "ASI T2 scheme regression stock.",
        warehouseId: state.sourceWarehouseId,
        movementType: "ADJUSTMENT_IN",
        cartons: "0",
        loosePieces: "1",
        unitCost: "100",
        lotRef: `prod:${state.productionLotId}`,
      },
      new PrismaInventoryRepository(),
    ).then((result) => expect(result).toMatchObject({ ok: true }));
    const salesOrderId = await orders.createSalesOrder({
      customerId: customer.id,
      areaId: customer.areaId,
      warehouseId: state.sourceWarehouseId,
      orderDate: "2026-10-06",
      actorUserId: state.actorUserId,
      lines: [
        {
          itemId: state.finishedItemId,
          cartons: "0",
          loosePieces: "1",
          cartonRate: "4800",
          discount1Percent: "12",
          discount2Percent: "0",
          taxPercent: "0",
          schemeQty: "12",
          schemeBonus: "1",
          schemePerCarton: "0",
        },
      ],
    });
    const order = await orders.getSalesOrder(salesOrderId);
    const line = order!.lines[0]!;
    const pack = profile.piecesPerCarton;
    // Scheme per carton = 4800 x 1 / 13 = 369.23; pro-rated on one loose piece.
    expect(line.schemePerCarton).toBe("369.23");
    const gross = new Decimal("4800").div(pack);
    const scheme = new Decimal("369.23").div(pack).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    expect(new Decimal(line.schemeAmount).eq(scheme)).toBe(true);
    const discount = gross
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      .sub(scheme)
      .mul("0.12")
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    expect(new Decimal(line.discountAmount).eq(scheme.add(discount))).toBe(true);

    await orders.approveSalesOrder(salesOrderId, state.actorUserId);
    const approved = await orders.getSalesOrder(salesOrderId);
    const dispatchId = await dispatches.createSalesDispatch({
      salesOrderId,
      dispatchDate: "2026-10-06",
      vehicleNumber: "ASI-T2",
      driverName: "ASI T2",
      actorUserId: state.actorUserId,
      lines: [
        {
          salesOrderLineId: approved!.lines[0]!.id,
          cartons: "0",
          loosePieces: "1",
          allocations: [{ productionLotId: lot.id, quantity: "1" }],
        },
      ],
    });
    await dispatches.postSalesDispatch(dispatchId, state.actorUserId);
    const dispatch = await dispatches.getSalesDispatch(dispatchId);
    const invoiceId = await invoices.createSalesInvoice({
      salesOrderId,
      invoiceDate: "2026-10-07",
      actorUserId: state.actorUserId,
      lines: [{ salesDispatchLineId: dispatch!.lines[0]!.id, cartons: "0", loosePieces: "1" }],
    });
    const invoiceLine = await prisma.salesInvoiceLine.findFirstOrThrow({
      where: { salesInvoiceId: invoiceId },
    });
    expect(invoiceLine.schemeQty).toBe(12);
    expect(invoiceLine.schemeBonus).toBe(1);
    expect(invoiceLine.schemePerCarton.toString()).toBe("369.23");
    expect(invoiceLine.schemeAmount.toString()).toBe(line.schemeAmount);
    expect(invoiceLine.netAmount.toString()).toBe(line.netAmount);
  });
});

describe("ASI parity T3: freight deduction and invoice print data", () => {
  it("posts freight to Freight Out and leaves the receivable net of freight", async () => {
    const orders = new PrismaSalesOrderRepository();
    const dispatches = new PrismaSalesDispatchRepository();
    const invoices = new PrismaSalesInvoiceRepository();
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: state.customerId } });
    await postSingleInventory(
      principal(),
      {
        itemId: state.finishedItemId,
        status: "AVAILABLE",
        reason: "ASI T3 freight regression stock.",
        warehouseId: state.sourceWarehouseId,
        movementType: "ADJUSTMENT_IN",
        cartons: "0",
        loosePieces: "1",
        unitCost: "100",
        lotRef: `prod:${state.productionLotId}`,
      },
      new PrismaInventoryRepository(),
    ).then((result) => expect(result).toMatchObject({ ok: true }));
    const salesOrderId = await orders.createSalesOrder({
      customerId: customer.id,
      areaId: customer.areaId,
      warehouseId: state.sourceWarehouseId,
      orderDate: "2026-10-08",
      actorUserId: state.actorUserId,
      lines: [
        {
          itemId: state.finishedItemId,
          cartons: "0",
          loosePieces: "1",
          cartonRate: "2400",
          discount1Percent: "0",
          discount2Percent: "0",
          taxPercent: "0",
        },
      ],
    });
    await orders.approveSalesOrder(salesOrderId, state.actorUserId);
    const approved = await orders.getSalesOrder(salesOrderId);
    const dispatchId = await dispatches.createSalesDispatch({
      salesOrderId,
      dispatchDate: "2026-10-08",
      vehicleNumber: "ASI-T3",
      driverName: "ASI T3",
      transporter: "Daewoo Cargo",
      biltyNumber: "B-7781",
      actorUserId: state.actorUserId,
      lines: [
        {
          salesOrderLineId: approved!.lines[0]!.id,
          cartons: "0",
          loosePieces: "1",
          allocations: [{ productionLotId: state.productionLotId, quantity: "1" }],
        },
      ],
    });
    await dispatches.postSalesDispatch(dispatchId, state.actorUserId);
    const dispatch = await dispatches.getSalesDispatch(dispatchId);
    const net = new Decimal(approved!.lines[0]!.netAmount);
    await expect(
      invoices.createSalesInvoice({
        salesOrderId,
        invoiceDate: "2026-10-09",
        freightAmount: net.add(1).toFixed(2),
        actorUserId: state.actorUserId,
        lines: [{ salesDispatchLineId: dispatch!.lines[0]!.id, cartons: "0", loosePieces: "1" }],
      }),
    ).rejects.toThrow(/Freight cannot be more/);
    const invoiceId = await invoices.createSalesInvoice({
      salesOrderId,
      invoiceDate: "2026-10-09",
      freightAmount: "25.50",
      actorUserId: state.actorUserId,
      lines: [{ salesDispatchLineId: dispatch!.lines[0]!.id, cartons: "0", loosePieces: "1" }],
    });
    const before = await controlDifferences();
    const balanceBefore = await customerBalance(customer.id);
    await invoices.postSalesInvoice(invoiceId, state.actorUserId);
    const invoice = await invoices.getSalesInvoice(invoiceId);
    expect(invoice!.freightAmount).toBe("25.5");
    expect(new Decimal(invoice!.grandTotal).toFixed(2)).toBe(net.sub("25.50").toFixed(2));
    expect(invoice!.biltyNumbers).toEqual(["B-7781"]);
    expect(invoice!.transporters).toEqual(["Daewoo Cargo"]);
    expect(new Decimal(invoice!.totalWeight).gt(0)).toBe(true);
    expect((await customerBalance(customer.id)).sub(balanceBefore).toFixed(2)).toBe(
      net.sub("25.50").toFixed(2),
    );
    const freightAccount = await prisma.accountingAccountMapping.findFirstOrThrow({
      where: { mappingKey: "FREIGHT_OUT" },
    });
    const journal = await prisma.accountingJournal.findFirstOrThrow({
      where: { sourceType: "SALES_INVOICE_REVENUE", sourceId: invoiceId },
      include: { lines: true },
    });
    expect(
      journal.lines.find((line) => line.accountId === freightAccount.accountId)?.debit.toString(),
    ).toBe("25.5");
    expect(await controlDifferences()).toEqual(before);
    const balances = await invoiceBalanceContext(invoiceId);
    expect(new Decimal(balances!.currentBalance).sub(balances!.previousBalance).toFixed(2)).toBe(
      net.sub("25.50").toFixed(2),
    );
  });
});

describe("ASI parity T4: receipt-book numbers", () => {
  it("refuses a slip twice and reports used, missing and posted slips", async () => {
    const payments = new PrismaCustomerPaymentRepository();
    const slip = 900000 + Math.floor(Math.random() * 90000);
    const first = await payments.createCustomerPayment({
      customerId: state.customerId,
      paymentDate: "2026-10-10",
      method: "CASH",
      totalAmount: "125",
      manualReceiptNumber: String(slip),
      notes: "c/r by salesman",
      allocations: [],
      actorUserId: state.actorUserId,
    });
    await payments.postCustomerPayment(first, state.actorUserId);
    await expect(
      payments.createCustomerPayment({
        customerId: state.customerId,
        paymentDate: "2026-10-10",
        method: "CASH",
        totalAmount: "10",
        manualReceiptNumber: String(slip),
        allocations: [],
        actorUserId: state.actorUserId,
      }),
    ).rejects.toThrow(/already used/);
    const report = await receiptsVsVouchers(slip - 1, slip + 1);
    expect(report.rows.map((row) => row.status)).toEqual(["MISSING", "USED", "MISSING"]);
    expect(report.rows[1]!.entries[0]!.amount).toBe("125");
    expect(report.total).toBe("125.00");
  });

  it("lists dispatches as gate passes with their invoices", async () => {
    const dispatch = await prisma.salesDispatch.findFirstOrThrow({
      where: { id: state.dispatchId },
    });
    const parsed = parseDispatchNumber(dispatch.number)!;
    const report = await gatePassVsInvoices(parsed.year, parsed.sequence, parsed.sequence);
    expect(report.rows[0]!.status).toBe("INVOICED");
    expect(report.rows[0]!.invoices.map((invoice) => invoice.id)).toContain(state.invoiceId);
  });
});

describe("ASI parity T5: expense groups", () => {
  it("creates budget heads, refuses duplicates and groups only expense accounts", async () => {
    const code = `T5-${Math.random().toString(36).slice(2, 7)}`.toUpperCase();
    const id = await saveExpenseGroup(state.actorUserId, {
      code,
      name: `Admin expense ${code}`,
      budgetPercent: "3",
    });
    await expect(
      saveExpenseGroup(state.actorUserId, { code, name: "Another", budgetPercent: "1" }),
    ).rejects.toThrow(/already used/);
    await expect(
      saveExpenseGroup(state.actorUserId, {
        code: `${code}X`,
        name: "Too much",
        budgetPercent: "101",
      }),
    ).rejects.toThrow(/0 to 100/);
    const expense = await prisma.accountingAccount.findFirstOrThrow({
      where: { accountType: "EXPENSE", active: true },
    });
    await assignExpenseGroup(state.actorUserId, expense.id, id);
    expect(
      (await prisma.accountingAccount.findUniqueOrThrow({ where: { id: expense.id } }))
        .expenseGroupId,
    ).toBe(id);
    const asset = await prisma.accountingAccount.findFirstOrThrow({
      where: { accountType: "ASSET" },
    });
    await expect(assignExpenseGroup(state.actorUserId, asset.id, id)).rejects.toThrow(
      /Only expense accounts/,
    );
    await assignExpenseGroup(state.actorUserId, expense.id, null);
  });
});

describe("ASI parity T7: stock reports", () => {
  it("closing stock and value agree with inventory valuation", async () => {
    const asOf = new Date("2099-12-31T00:00:00.000Z");
    const rows = await stocksReport({ from: new Date("2026-10-01T00:00:00.000Z"), to: asOf });
    const valuation = await inventoryValuation(asOf);
    // Compared per item: another suite seeds a valuation balance directly, without entries.
    for (const itemId of [state.rawItemId, state.packagingItemId, state.finishedItemId]) {
      const item = await prisma.item.findUniqueOrThrow({ where: { id: itemId } });
      const reportRow = rows.find((row) => row.itemId === itemId)!;
      const valuationRow = valuation.rows.find((row) => row.code === item.code)!;
      expect(new Decimal(reportRow.closingValue).toFixed(2)).toBe(
        new Decimal(valuationRow.value).toFixed(2),
      );
    }
    const finished = rows.find((row) => row.itemId === state.finishedItemId)!;
    expect(finished.unit).toBeTruthy();
    const opening = new Decimal(finished.opening);
    const movement = STOCK_COLUMNS.reduce(
      (total, key) => total.add(finished.columns[key]),
      new Decimal(0),
    );
    expect(opening.add(movement).toFixed()).toBe(new Decimal(finished.closing).toFixed());
  });

  it("the single-product ledger ends at the owned quantity and names the parties", async () => {
    const ledger = await stockLedger({
      itemId: state.finishedItemId,
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2099-12-31T00:00:00.000Z"),
      filter: "ALL",
    });
    const balance = await prisma.inventoryValuationBalance.findUniqueOrThrow({
      where: { itemId: state.finishedItemId },
    });
    expect(new Decimal(ledger!.closing).toFixed()).toBe(
      new Decimal(balance.ownedQuantity.toString()).toFixed(),
    );
    const sale = ledger!.rows.find((row) => row.type === "Sale");
    expect(sale?.narration).toMatch(/\S/);
    const sales = await stockLedger({
      itemId: state.finishedItemId,
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2099-12-31T00:00:00.000Z"),
      filter: "SALES",
    });
    expect(sales!.rows.every((row) => row.type === "Sale")).toBe(true);
  });
});

describe("ASI parity T8: sales reports", () => {
  it("sales facts agree with posted invoices and completed returns", async () => {
    const from = new Date("2026-01-01T00:00:00.000Z");
    const to = new Date("2099-12-31T00:00:00.000Z");
    const facts = await salesFacts({ from, to, customerId: state.customerId });
    const invoices = await prisma.salesInvoice.findMany({
      where: { status: "POSTED", customerId: state.customerId },
      include: { lines: true },
    });
    const sales = facts.filter((fact) => fact.kind === "SALE");
    const gross = invoices
      .flatMap((invoice) => invoice.lines)
      .reduce((total, line) => total.add(line.grossAmount.toString()), new Decimal(0));
    expect(sales.reduce((total, fact) => total.add(fact.gross), new Decimal(0)).toFixed(2)).toBe(
      gross.toFixed(2),
    );
    // Net = gross - scheme - discount (excluding tax), line by line.
    for (const fact of sales)
      expect(fact.gross.sub(fact.scheme).sub(fact.discount).toFixed(2)).toBe(fact.net.toFixed(2));
    const returns = facts.filter((fact) => fact.kind === "RETURN");
    expect(returns.length).toBeGreaterThan(0);
    expect(returns.every((fact) => fact.net.isNegative() && fact.pieces.isNegative())).toBe(true);
    const totals = facts.reduce((all, fact) => addFact(all, fact), emptyTotals());
    expect(totals.net.toFixed(2)).toBe(
      totals.gross.sub(totals.scheme).sub(totals.discount).sub(totals.returns).toFixed(2),
    );
    const headers = await invoiceHeaders({ from, to, customerId: state.customerId });
    expect(headers.size).toBe(invoices.length);
    const lines = await salesReturnLines({ from, to, customerId: state.customerId });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines[0]!.outcome).toMatch(/\S/);
  });
});

describe("ASI parity T9: purchase reports", () => {
  it("values received quantities at the purchase-order price", async () => {
    const facts = await purchaseFacts({
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2099-12-31T00:00:00.000Z"),
      supplierId: state.supplierId,
    });
    const golden = facts.filter((fact) => fact.receiptId === state.goodsReceiptId);
    expect(golden.length).toBeGreaterThan(0);
    for (const fact of facts) {
      expect(fact.net.toFixed(2)).toBe(fact.gross.sub(fact.discount).toFixed(2));
      expect(fact.quantity.gt(0)).toBe(true);
      expect(fact.supplierName).toMatch(/\S/);
    }
    // A fully received PO line is valued at exactly its PO gross.
    const receipt = await prisma.goodsReceipt.findUniqueOrThrow({
      where: { id: state.goodsReceiptId },
      include: { lines: { include: { purchaseOrderLine: true } } },
    });
    for (const line of receipt.lines.filter((row) =>
      new Decimal(row.normalizedQuantity.toString()).eq(
        row.purchaseOrderLine.normalizedQuantity.toString(),
      ),
    )) {
      const fact = golden.find((row) => row.itemId === line.itemId)!;
      expect(fact.gross.toFixed(2)).toBe(
        new Decimal(line.purchaseOrderLine.grossAmount.toString()).toFixed(2),
      );
    }
  });
});

describe("ASI parity T10: expense reports", () => {
  it("expenses total equals P&L operating expenses; net sales equals the P&L", async () => {
    const range = {
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2099-12-31T00:00:00.000Z"),
    };
    const [accounts, pnl, analysis] = await Promise.all([
      expenseAccounts({ ...range, withLines: true }),
      profitAndLoss(range),
      salesVsExpense(range),
    ]);
    const total = accounts.reduce((sum, row) => sum.add(row.amount), new Decimal(0));
    expect(total.toFixed(2)).toBe(new Decimal(pnl.operatingExpenses).toFixed(2));
    for (const account of accounts)
      expect(
        account.lines.reduce((sum, line) => sum.add(line.amount), new Decimal(0)).toFixed(2),
      ).toBe(account.amount.toFixed(2));
    expect(analysis.netSales).toBe(new Decimal(pnl.netSales).toFixed(2));
    const grouped = analysis.rows.reduce((sum, row) => sum.add(row.actual), new Decimal(0));
    expect(grouped.toFixed(2)).toBe(total.toFixed(2));
  });
});

describe("ASI parity T11: finance and production reports", () => {
  const range = {
    from: new Date("2000-01-01T00:00:00.000Z"),
    to: new Date("2099-12-31T00:00:00.000Z"),
  };

  it("the production report carries each finalized batch's cost pool", async () => {
    const rows = await productionReport(range);
    const golden = rows.find((row) => row.batchId === state.batchId)!;
    const snapshot = await prisma.productionBatchCostSnapshot.findUniqueOrThrow({
      where: { productionBatchId: state.batchId },
    });
    expect(golden.total.toFixed(2)).toBe(
      new Decimal(snapshot.finishedGoodsCostPool.toString()).toFixed(2),
    );
    expect(golden.material.add(golden.packing).add(golden.other).toFixed(2)).toBe(
      golden.total.toFixed(2),
    );
    expect(golden.weight.gt(0)).toBe(true);
  });

  it("the P&L account agrees with the Profit & Loss statement", async () => {
    const [pl, pnl] = await Promise.all([plAccount(range), profitAndLoss(range)]);
    expect(pl.netProfit).toBe(new Decimal(pnl.netProfit).toFixed(2));
    expect(
      new Decimal(pl.grossSales).sub(pl.discounts).sub(pl.scheme).sub(pl.returns).toFixed(2),
    ).toBe(pl.netSales);
    expect(new Decimal(pl.grossProfit).sub(pl.totalDeductions).add(pl.otherIncome).toFixed(2)).toBe(
      pl.netProfit,
    );
  });

  it("party balances equal the subledgers and the GL ledger closes at the GL balance", async () => {
    const customers = await balancesByScope("CUSTOMERS", range);
    const ledger = await prisma.customerLedgerEntry.aggregate({ _sum: { signedAmount: true } });
    expect(customers.reduce((sum, row) => sum.add(row.balance), new Decimal(0)).toFixed(2)).toBe(
      new Decimal(ledger._sum.signedAmount?.toString() ?? "0").toFixed(2),
    );
    const suppliers = await balancesByScope("SUPPLIERS", range);
    const payable = await prisma.supplierPayableLedgerEntry.aggregate({
      _sum: { signedAmount: true },
    });
    expect(suppliers.reduce((sum, row) => sum.add(row.balance), new Decimal(0)).toFixed(2)).toBe(
      new Decimal(payable._sum.signedAmount?.toString() ?? "0").negated().toFixed(2),
    );
    const assets = await balancesByScope("ASSET", range);
    expect(assets.length).toBeGreaterThan(0);

    const arMapping = await prisma.accountingAccountMapping.findFirstOrThrow({
      where: { mappingKey: "ACCOUNTS_RECEIVABLE" },
      include: { account: true },
    });
    const [ar] = await generalLedgerRange({
      fromCode: arMapping.account.code,
      toCode: arMapping.account.code,
      ...range,
    });
    const gl = await prisma.accountingJournalLine.aggregate({
      where: { accountId: arMapping.accountId, journal: { status: "POSTED" } },
      _sum: { debit: true, credit: true },
    });
    expect(ar!.closing.toFixed(2)).toBe(
      new Decimal(gl._sum.debit?.toString() ?? "0")
        .sub(gl._sum.credit?.toString() ?? "0")
        .toFixed(2),
    );
    expect(ar!.entries.every((entry) => entry.type.length > 0)).toBe(true);
  });

  it("product-wise cost vs sales keeps gross profit = net sales - COGS", async () => {
    const rows = await costVsSales(range);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows)
      expect(row.netValue.sub(row.cogs).toFixed(2)).toBe(row.grossProfit.toFixed(2));
  });
});

describe("ASI parity T12: master-data details", () => {
  it("refuses a second customer or supplier with the same name in the same city", async () => {
    const sales = new PrismaSalesRepository();
    const template = await prisma.customer.findUniqueOrThrow({ where: { id: state.customerId } });
    const name = `Hamd Can's ${Math.random().toString(36).slice(2, 6)}`;
    const base = {
      name,
      contactPerson: null,
      phone: "0300-1111111",
      secondaryPhone: null,
      email: null,
      address: "Main bazaar",
      city: "Islamabad",
      customerGroupId: null,
      areaId: template.areaId,
      routeId: null,
      salespersonId: null,
      taxRegistrationNo: null,
      creditLimit: null,
      paymentTermsDays: null,
      defaultDiscountPercent: "12",
      notes: null,
    };
    await sales.saveCustomer({ ...base, code: `T12A-${name.slice(-4)}` } as never);
    await expect(
      sales.saveCustomer({
        ...base,
        code: `T12B-${name.slice(-4)}`,
        name: name.toUpperCase(),
      } as never),
    ).rejects.toThrow(/already has this name/);
    await sales.saveCustomer({ ...base, code: `T12C-${name.slice(-4)}`, city: "Lahore" } as never);

    const purchasing = new PrismaPurchasingRepository();
    const supplier = {
      name,
      contactPerson: "Owner",
      phone: "0300-2222222",
      secondaryPhone: null,
      email: null,
      address: "Industrial area",
      city: "Rawalpindi",
      taxRegistrationNo: null,
      paymentTermsDays: null,
      notes: null,
    };
    await purchasing.saveSupplier({ ...supplier, code: `T12S-${name.slice(-4)}` } as never);
    await expect(
      purchasing.saveSupplier({ ...supplier, code: `T12T-${name.slice(-4)}` } as never),
    ).rejects.toThrow(/already has this name/);
  });

  it("stores an area's local/upcountry scope and a salesperson's address", async () => {
    const sales = new PrismaSalesRepository();
    const suffix = Math.random().toString(36).slice(2, 7).toUpperCase();
    const areaId = await sales.saveArea({
      code: `UP-${suffix}`,
      name: `Upcountry ${suffix}`,
      description: null,
      scope: "UPCOUNTRY",
    });
    expect((await prisma.salesArea.findUniqueOrThrow({ where: { id: areaId } })).scope).toBe(
      "UPCOUNTRY",
    );
    const salespersonId = await sales.saveSalesperson({
      code: `SM-${suffix}`,
      name: "Field salesman",
      phone: null,
      email: null,
      address: "House 1, Street 2, Rawalpindi",
      linkedUserId: null,
      notes: null,
      areaIds: [],
      routeIds: [],
    });
    expect(
      (await prisma.salesperson.findUniqueOrThrow({ where: { id: salespersonId } })).address,
    ).toBe("House 1, Street 2, Rawalpindi");
  });
});
