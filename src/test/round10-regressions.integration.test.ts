import Decimal from "decimal.js";
import { beforeAll, describe, expect, it } from "vitest";

import type { ApplicationPrincipal } from "@/modules/access/domain/principal";
import { postSingleInventory } from "@/modules/inventory/application/posting";
import { reconciliation } from "@/server/accounting/prisma-accounting-repository";
import {
  cancelExpenseVoucher,
  saveExpenseVoucher,
} from "@/server/accounting/prisma-phase23-repository";
import { periodCloseReadiness } from "@/server/accounting/period-close";
import { prisma } from "@/server/db/prisma";
import { PrismaInventoryRepository } from "@/server/inventory/prisma-inventory-repository";
import { purchaseFacts } from "@/server/reports/purchase-reports";
import { salesFacts } from "@/server/reports/sales-reports";
import { displayUnit, stocksReport } from "@/server/reports/stock-reports";
import { PrismaSalesDispatchRepository } from "@/server/sales/prisma-sales-dispatch-repository";
import { PrismaSalesInvoiceRepository } from "@/server/sales/prisma-sales-invoice-repository";
import { PrismaSalesOrderRepository } from "@/server/sales/prisma-sales-order-repository";
import { executePhase27GoldenWorkflow, type Phase27WorkflowState } from "./phase27-golden-workflow";

let state: Phase27WorkflowState;

beforeAll(async () => {
  state = await executePhase27GoldenWorkflow();
});

function principal(): ApplicationPrincipal {
  return {
    id: state.actorUserId,
    name: "Round 10",
    email: "round10@example.com",
    active: true,
    roleCodes: ["SUPER_ADMIN"],
    permissions: ["inventory.manage", "inventory.view"],
  };
}

describe("round-10 bug-log regressions", () => {
  it("an expense draft can be cancelled", async () => {
    const [treasury, account] = await Promise.all([
      prisma.treasuryAccount.findFirstOrThrow({ where: { active: true, accountType: "BANK" } }),
      prisma.accountingAccount.findFirstOrThrow({
        where: { accountType: "EXPENSE", active: true, postingAllowed: true, isControl: false },
      }),
    ]);
    const id = await saveExpenseVoucher(state.actorUserId, {
      expenseDate: new Date("2026-10-20T00:00:00.000Z"),
      treasuryAccountId: treasury.id,
      description: "Round-10 cancellable draft",
      lines: [{ expenseAccountId: account.id, description: "Office tea", amount: "250" }],
    });
    await cancelExpenseVoucher(id, state.actorUserId, "Entered by mistake");
    const voucher = await prisma.expenseVoucher.findUniqueOrThrow({ where: { id } });
    expect(voucher.status).toBe("CANCELLED");
  });

  it("a free-sample invoice at 100% discount posts with a zero receivable", async () => {
    const orders = new PrismaSalesOrderRepository();
    const dispatches = new PrismaSalesDispatchRepository();
    const invoices = new PrismaSalesInvoiceRepository();
    const customer = await prisma.customer.findUniqueOrThrow({ where: { id: state.customerId } });
    const stock = await postSingleInventory(
      principal(),
      {
        itemId: state.finishedItemId,
        status: "AVAILABLE",
        reason: "Round-10 free sample stock.",
        warehouseId: state.sourceWarehouseId,
        movementType: "ADJUSTMENT_IN",
        cartons: "0",
        // Enough for this test even when earlier runs left orders reserving stock.
        loosePieces: "5",
        unitCost: "100",
        lotRef: `prod:${state.productionLotId}`,
      },
      new PrismaInventoryRepository(),
    );
    expect(stock).toMatchObject({ ok: true });
    const salesOrderId = await orders.createSalesOrder({
      customerId: customer.id,
      areaId: customer.areaId,
      warehouseId: state.sourceWarehouseId,
      orderDate: "2026-10-21",
      actorUserId: state.actorUserId,
      lines: [
        {
          itemId: state.finishedItemId,
          cartons: "0",
          loosePieces: "1",
          cartonRate: "2400",
          discount1Percent: "100",
          discount2Percent: "0",
          taxPercent: "0",
        },
      ],
    });
    await orders.approveSalesOrder(salesOrderId, state.actorUserId);
    const order = await orders.getSalesOrder(salesOrderId);
    const dispatchId = await dispatches.createSalesDispatch({
      salesOrderId,
      dispatchDate: "2026-10-21",
      vehicleNumber: "R10",
      driverName: "Round 10",
      actorUserId: state.actorUserId,
      lines: [
        {
          salesOrderLineId: order!.lines[0]!.id,
          cartons: "0",
          loosePieces: "1",
          allocations: [{ productionLotId: state.productionLotId, quantity: "1" }],
        },
      ],
    });
    await dispatches.postSalesDispatch(dispatchId, state.actorUserId);
    const dispatch = await dispatches.getSalesDispatch(dispatchId);
    const invoiceId = await invoices.createSalesInvoice({
      salesOrderId,
      invoiceDate: "2026-10-22",
      actorUserId: state.actorUserId,
      lines: [{ salesDispatchLineId: dispatch!.lines[0]!.id, cartons: "0", loosePieces: "1" }],
    });
    const before = (await reconciliation()).find((row) => row.name === "Accounts Receivable")!;
    await invoices.postSalesInvoice(invoiceId, state.actorUserId);
    const invoice = await prisma.salesInvoice.findUniqueOrThrow({ where: { id: invoiceId } });
    expect(invoice.status).toBe("POSTED");
    expect(new Decimal(invoice.grandTotal.toString()).isZero()).toBe(true);
    const journal = await prisma.accountingJournal.findFirstOrThrow({
      where: { sourceType: "SALES_INVOICE_REVENUE", sourceId: invoiceId },
      include: { lines: true },
    });
    const ar = await prisma.accountingAccountMapping.findFirstOrThrow({
      where: { mappingKey: "ACCOUNTS_RECEIVABLE" },
    });
    expect(journal.lines.some((line) => line.accountId === ar.accountId)).toBe(false);
    // Stock left, so its cost reached COGS.
    expect(
      await prisma.accountingJournal.count({
        where: { sourceType: "SALES_INVOICE_COGS", sourceId: invoiceId },
      }),
    ).toBe(1);
    const after = (await reconciliation()).find((row) => row.name === "Accounts Receivable")!;
    expect(after.difference.toFixed(2)).toBe(before.difference.toFixed(2));
  });

  it("sales reports include a return completed on the last day of the range", async () => {
    const salesReturn = await prisma.salesReturn.findUniqueOrThrow({
      where: { id: state.salesReturnId },
    });
    const day = new Date(
      `${new Date(salesReturn.completedAt!.getTime() + 5 * 3600_000).toISOString().slice(0, 10)}T00:00:00.000Z`,
    );
    const facts = await salesFacts({ from: day, to: day });
    expect(facts.some((fact) => fact.kind === "RETURN" && fact.documentId === salesReturn.id)).toBe(
      true,
    );
  });

  it("kg items are shown in kg, never grams", async () => {
    expect(displayUnit("KG", "kg")).toMatchObject({ label: "kg" });
    expect(displayUnit("KG", "kg").factor.toFixed()).toBe("1000");
    const raw = await prisma.item.findUniqueOrThrow({
      where: { id: state.rawItemId },
      include: { stockUnit: true },
    });
    expect(["kg", "ltr", raw.stockUnit.symbol]).toContain(
      displayUnit(raw.stockUnit.code, raw.stockUnit.symbol).label,
    );
    const facts = await purchaseFacts({
      from: new Date("2026-01-01T00:00:00.000Z"),
      to: new Date("2099-12-31T00:00:00.000Z"),
      itemId: state.rawItemId,
    });
    for (const fact of facts) {
      const line = await prisma.goodsReceiptLine.findFirstOrThrow({
        where: { goodsReceiptId: fact.receiptId, itemId: fact.itemId },
      });
      const unit = displayUnit(raw.stockUnit.code, raw.stockUnit.symbol);
      expect(fact.quantity.toFixed()).toBe(
        new Decimal(line.normalizedQuantity.toString()).div(unit.factor).toFixed(),
      );
    }
  });

  it("the stocks report counts damaged returned pieces", async () => {
    const damaged = await prisma.inventoryMovement.aggregate({
      where: { itemId: state.finishedItemId, movementType: "RETURN_TO_DAMAGED", status: "DAMAGED" },
      _sum: { quantity: true },
    });
    const rows = await stocksReport({
      from: new Date("2000-01-01T00:00:00.000Z"),
      to: new Date("2099-12-31T00:00:00.000Z"),
    });
    const row = rows.find((candidate) => candidate.itemId === state.finishedItemId)!;
    expect(row.damagedReturns).toBe(
      new Decimal(damaged._sum.quantity?.toString() ?? "0").toFixed(),
    );
  });

  it("the month-close checklist lists drafts that were never posted", async () => {
    const [treasury, account] = await Promise.all([
      prisma.treasuryAccount.findFirstOrThrow({ where: { active: true, accountType: "BANK" } }),
      prisma.accountingAccount.findFirstOrThrow({
        where: { accountType: "EXPENSE", active: true, postingAllowed: true, isControl: false },
      }),
    ]);
    await saveExpenseVoucher(state.actorUserId, {
      expenseDate: new Date("2026-10-23T00:00:00.000Z"),
      treasuryAccountId: treasury.id,
      description: "Round-10 draft left open",
      lines: [{ expenseAccountId: account.id, description: "Fuel", amount: "100" }],
    });
    const period = await prisma.accountingPeriod.findFirstOrThrow({
      where: {
        startDate: { lte: new Date("2026-10-23T00:00:00.000Z") },
        endDate: { gte: new Date("2026-10-23T00:00:00.000Z") },
      },
    });
    const readiness = await periodCloseReadiness(period.id);
    const drafts = readiness.checks.find((check) => check.label === "Drafts not posted")!;
    expect(drafts.state).toBe("warning");
    expect(drafts.detail).toMatch(/expense/);
  });
});
