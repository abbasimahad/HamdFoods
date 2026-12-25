import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { ApplicationPrincipal } from "@/modules/access/domain/principal";
import { billGoodsReceipt } from "@/modules/purchasing/application/bill-goods-receipt";
import { sellNow } from "@/modules/sales/application/sell-now";
import { runOpeningImport } from "@/server/administration/asi-opening-import";
import { todayList } from "@/server/dashboard/dashboard-queries";
import { prisma } from "@/server/db/prisma";
import { PrismaGoodsReceiptRepository } from "@/server/purchasing/prisma-goods-receipt-repository";
import { defaultExpiryDate } from "@/modules/production/domain/output-calculations";
import { PrismaProductionBatchRepository } from "@/server/production/prisma-production-batch-repository";
import { runBatchAsPerRecipe } from "@/server/production/run-batch-as-per-recipe";
import { PrismaPurchaseInvoiceRepository } from "@/server/purchasing/prisma-purchase-invoice-repository";
import { PrismaPurchasingRepository } from "@/server/purchasing/prisma-purchasing-repository";
import { PrismaCustomerPaymentRepository } from "@/server/sales/prisma-customer-payment-repository";
import { PrismaSalesDispatchRepository } from "@/server/sales/prisma-sales-dispatch-repository";
import { PrismaSalesInvoiceRepository } from "@/server/sales/prisma-sales-invoice-repository";
import { PrismaSalesOrderRepository } from "@/server/sales/prisma-sales-order-repository";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";
import { executePhase27GoldenWorkflow, type Phase27WorkflowState } from "./phase27-golden-workflow";

let state: Phase27WorkflowState;

beforeAll(async () => {
  state = await executePhase27GoldenWorkflow();
});

describe("simplify: optional QC for trusted suppliers (S9)", () => {
  it("accepts a trusted supplier's receipt in full on posting; others stay on quality hold", async () => {
    const purchasing = new PrismaPurchasingRepository();
    const receiving = new PrismaGoodsReceiptRepository();
    const grams = await prisma.unit.findUniqueOrThrow({ where: { code: "G" } });
    const receive = async (reference: string) => {
      const orderId = await purchasing.createPurchaseOrder({
        supplierId: state.supplierId,
        orderDate: "2026-11-02",
        expectedDeliveryDate: "2026-11-03",
        supplierReference: reference,
        notes: "Simplify S9.",
        actorUserId: state.actorUserId,
        lines: [
          {
            itemId: state.rawItemId,
            quantity: "500",
            unitId: grams.id,
            unitRate: "2",
            discountPercent: "0",
            taxPercent: "0",
          },
        ],
      });
      await purchasing.approvePurchaseOrder(orderId, state.actorUserId);
      const orderLine = (await purchasing.getPurchaseOrder(orderId))!.lines[0]!;
      const receiptId = await receiving.createGoodsReceipt({
        purchaseOrderId: orderId,
        receiptDate: "2026-11-03T10:00",
        warehouseId: state.sourceWarehouseId,
        supplierDeliveryNumber: reference,
        actorUserId: state.actorUserId,
        lines: [
          {
            purchaseOrderLineId: orderLine.id,
            quantity: "500",
            unitId: grams.id,
            supplierLotNumber: `${reference}-LOT`,
            manufacturingDate: "2026-10-25",
            expiryDate: "2027-10-25",
          },
        ],
      });
      await receiving.postGoodsReceipt(receiptId, state.actorUserId);
      return receiptId;
    };
    try {
      const untrusted = await receive(`S9-HOLD-${Date.now()}`);
      expect(await receiving.acceptInFullIfTrusted(untrusted, state.actorUserId)).toBe(false);
      expect(
        (await prisma.goodsReceipt.findUniqueOrThrow({ where: { id: untrusted } })).status,
      ).toBe("POSTED");
      await prisma.supplier.update({
        where: { id: state.supplierId },
        data: { acceptOnReceipt: true },
      });
      const trusted = await receive(`S9-TRUST-${Date.now()}`);
      expect(await receiving.acceptInFullIfTrusted(trusted, state.actorUserId)).toBe(true);
      const receipt = await prisma.goodsReceipt.findUniqueOrThrow({
        where: { id: trusted },
        include: { lines: { include: { qcDecision: true } } },
      });
      expect(receipt.status).toBe("QC_COMPLETED");
      expect(receipt.lines[0]!.qcDecision!.acceptedQuantity.toString()).toBe("500");
      // A second call does nothing: QC happens once.
      expect(await receiving.acceptInFullIfTrusted(trusted, state.actorUserId)).toBe(false);
    } finally {
      await prisma.supplier.update({
        where: { id: state.supplierId },
        data: { acceptOnReceipt: false },
      });
    }
  });
});

describe("simplify: Today list on the home screen (S10)", () => {
  it("lists the daily checks the user may see", async () => {
    const all = await todayList({ sales: true, accounting: true, inventory: true });
    const labels = all.map((entry) => entry.label);
    expect(labels).toEqual(
      expect.arrayContaining([
        "Gate passes not invoiced",
        "Cash in hand",
        "Items out of stock",
        "Drafts not posted",
      ]),
    );
    const gatePasses = all.find((entry) => entry.label === "Gate passes not invoiced")!;
    const expected = await prisma.salesDispatch.count({
      where: {
        status: { in: ["POSTED", "DELIVERED"] },
        invoiceLines: { none: { salesInvoice: { status: { not: "CANCELLED" } } } },
      },
    });
    expect(gatePasses.value).toBe(String(expected));
    expect(all.find((entry) => entry.label === "Cash in hand")!.money).toBe(true);
    // Without permissions nothing is computed or shown.
    expect(await todayList({ sales: false, accounting: false, inventory: false })).toEqual([]);
  });
});

describe("simplify: run batch as per recipe in one click (S12)", () => {
  let shelfLife: number | null = null;
  beforeAll(async () => {
    shelfLife = (
      await prisma.finishedGoodProfile.findUniqueOrThrow({
        where: { itemId: state.finishedItemId },
      })
    ).shelfLifeDays;
  });
  afterAll(async () => {
    await prisma.finishedGoodProfile.update({
      where: { itemId: state.finishedItemId },
      data: { shelfLifeDays: shelfLife },
    });
  });

  async function stockUp(reference: string) {
    const purchasing = new PrismaPurchasingRepository();
    const receiving = new PrismaGoodsReceiptRepository();
    const [grams, pieces] = await Promise.all([
      prisma.unit.findUniqueOrThrow({ where: { code: "G" } }),
      prisma.unit.findUniqueOrThrow({ where: { code: "PCS" } }),
    ]);
    const orderId = await purchasing.createPurchaseOrder({
      supplierId: state.supplierId,
      orderDate: "2026-12-20",
      expectedDeliveryDate: "2026-12-21",
      supplierReference: reference,
      notes: "Simplify S12.",
      actorUserId: state.actorUserId,
      lines: [
        { itemId: state.rawItemId, quantity: "1000", unitId: grams.id, unitRate: "2" },
        { itemId: state.packagingItemId, quantity: "2", unitId: pieces.id, unitRate: "5" },
      ].map((line) => ({ ...line, discountPercent: "0", taxPercent: "0" })),
    });
    await purchasing.approvePurchaseOrder(orderId, state.actorUserId);
    const order = (await purchasing.getPurchaseOrder(orderId))!;
    const receiptId = await receiving.createGoodsReceipt({
      purchaseOrderId: orderId,
      receiptDate: "2026-12-21T10:00",
      warehouseId: state.sourceWarehouseId,
      supplierDeliveryNumber: reference,
      actorUserId: state.actorUserId,
      lines: order.lines.map((line) => ({
        purchaseOrderLineId: line.id,
        quantity: line.itemId === state.rawItemId ? "1000" : "2",
        unitId: line.itemId === state.rawItemId ? grams.id : pieces.id,
        supplierLotNumber: `${reference}-${line.itemId === state.rawItemId ? "RAW" : "PACK"}`,
        manufacturingDate: "2026-12-01",
        expiryDate: "2028-12-01",
      })),
    });
    await receiving.postGoodsReceipt(receiptId, state.actorUserId);
    await prisma.supplier.update({
      where: { id: state.supplierId },
      data: { acceptOnReceipt: true },
    });
    try {
      expect(await receiving.acceptInFullIfTrusted(receiptId, state.actorUserId)).toBe(true);
    } finally {
      await prisma.supplier.update({
        where: { id: state.supplierId },
        data: { acceptOnReceipt: false },
      });
    }
  }

  async function draftBatch(quantity: string, loosePieces: string) {
    const grams = await prisma.unit.findUniqueOrThrow({ where: { code: "G" } });
    return new PrismaProductionBatchRepository().createBatch({
      recipeId: state.recipeId,
      plannedBatchQuantity: quantity,
      plannedBatchUnitId: grams.id,
      plannedProductionDate: "2026-12-26",
      targetCompletionDate: "2026-12-27",
      rawMaterialWarehouseId: state.sourceWarehouseId,
      packagingWarehouseId: state.sourceWarehouseId,
      finishedGoodsDestinationWarehouseId: state.sourceWarehouseId,
      plannedCartons: "0",
      plannedLoosePieces: loosePieces,
      notes: "Simplify S12.",
      actorUserId: state.actorUserId,
    });
  }

  it("refuses to start when stock is short, before anything is taken from stock", async () => {
    await prisma.finishedGoodProfile.update({
      where: { itemId: state.finishedItemId },
      data: { shelfLifeDays: 180 },
    });
    const batchId = await draftBatch("999000", "1998");
    await expect(runBatchAsPerRecipe(batchId, state.actorUserId)).rejects.toThrow(
      /Not enough stock/,
    );
    expect(
      await prisma.productionMaterialTransaction.count({ where: { productionBatchId: batchId } }),
    ).toBe(0);
    await new PrismaProductionBatchRepository().cancelBatch(
      batchId,
      state.actorUserId,
      "Simplify S12 shortage test.",
    );
  });

  it("plans, releases, uses stock, records output, completes and costs the batch", async () => {
    await prisma.finishedGoodProfile.update({
      where: { itemId: state.finishedItemId },
      data: { shelfLifeDays: 180 },
    });
    await stockUp(`S12-${Date.now()}`);
    const batchId = await draftBatch("1000", "2");
    const result = await runBatchAsPerRecipe(batchId, state.actorUserId);
    expect(result).toEqual({ completed: true, costed: true, note: null });
    const batch = await prisma.productionBatch.findUniqueOrThrow({
      where: { id: batchId },
      include: { productionLot: true },
    });
    expect(batch.status).toBe("COMPLETED");
    expect(batch.productionLot?.expiryDate?.toISOString().slice(0, 10)).toBe(
      defaultExpiryDate(todayInFactoryTimeZone(), 180),
    );
    // Nothing is left in production custody.
    const custody = await prisma.inventoryMovement.aggregate({
      where: { productionBatchId: batchId, status: "IN_PRODUCTION" },
      _sum: { quantity: true },
    });
    expect(custody._sum.quantity?.toString() ?? "0").toBe("0");
    await expect(runBatchAsPerRecipe(batchId, state.actorUserId)).rejects.toThrow(
      /not started yet/,
    );
  });
});

describe("simplify: Sell now for counter sales (S13)", () => {
  const repositories = () => ({
    orders: new PrismaSalesOrderRepository(),
    dispatches: new PrismaSalesDispatchRepository(),
    invoices: new PrismaSalesInvoiceRepository(),
    payments: new PrismaCustomerPaymentRepository(),
  });
  const principal = async (
    permissions: ApplicationPrincipal["permissions"],
  ): Promise<ApplicationPrincipal> => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: state.actorUserId } });
    return {
      id: user.id,
      name: user.name,
      email: user.email,
      active: true,
      roleCodes: [],
      permissions,
    };
  };
  const sale = (payment: string) => ({
    customerId: state.customerId,
    warehouseId: state.sourceWarehouseId,
    saleDate: todayInFactoryTimeZone(),
    payment,
    method: "CASH",
    linesJson: JSON.stringify([
      {
        itemId: state.finishedItemId,
        cartons: "0",
        loosePieces: "1",
        cartonRate: "2400",
        taxPercent: "0",
      },
    ]),
  });

  it("refuses without the rights to approve and post", async () => {
    const result = await sellNow(await principal(["sales.manage"]), sale("FULL"), repositories());
    expect(result.ok).toBe(false);
  });

  it("makes and posts order, gate pass, invoice and receipt in one go", async () => {
    // The batch run above (S12) put finished stock in the warehouse.
    const actor = await principal([
      "sales.manage",
      "sales.approve",
      "sales_invoices.post",
      "customer_payments.manage",
    ]);
    const result = await sellNow(actor, sale("FULL"), repositories());
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    const invoice = await prisma.salesInvoice.findUniqueOrThrow({
      where: { id: result.invoiceId },
      include: { lines: { include: { salesDispatchLine: { include: { salesDispatch: true } } } } },
    });
    expect(invoice.status).toBe("POSTED");
    expect(invoice.lines[0]!.salesDispatchLine.salesDispatch.status).toBe("POSTED");
    const payment = await prisma.customerPayment.findUniqueOrThrow({
      where: { id: result.paymentId! },
      include: { allocations: true },
    });
    expect(payment.status).toBe("POSTED");
    expect(payment.totalAmount.toString()).toBe(invoice.grandTotal.toString());
    expect(payment.allocations[0]!.allocatedAmount.toString()).toBe(invoice.grandTotal.toString());
  });
});

describe("simplify: receive and bill together (S14)", () => {
  it("bills the accepted goods of a receipt at the order rate and posts the bill", async () => {
    const purchasing = new PrismaPurchasingRepository();
    const receiving = new PrismaGoodsReceiptRepository();
    const invoices = new PrismaPurchaseInvoiceRepository();
    const grams = await prisma.unit.findUniqueOrThrow({ where: { code: "G" } });
    const reference = `S14-${Date.now()}`;
    const orderId = await purchasing.createPurchaseOrder({
      supplierId: state.supplierId,
      orderDate: "2026-12-20",
      expectedDeliveryDate: "2026-12-21",
      supplierReference: reference,
      notes: "Simplify S14.",
      actorUserId: state.actorUserId,
      lines: [
        {
          itemId: state.rawItemId,
          quantity: "400",
          unitId: grams.id,
          unitRate: "3",
          discountPercent: "0",
          taxPercent: "0",
        },
      ],
    });
    await purchasing.approvePurchaseOrder(orderId, state.actorUserId);
    const orderLine = (await purchasing.getPurchaseOrder(orderId))!.lines[0]!;
    const receiptId = await receiving.createGoodsReceipt({
      purchaseOrderId: orderId,
      receiptDate: "2026-12-21T10:00",
      warehouseId: state.sourceWarehouseId,
      supplierDeliveryNumber: reference,
      actorUserId: state.actorUserId,
      lines: [
        {
          purchaseOrderLineId: orderLine.id,
          quantity: "400",
          unitId: grams.id,
          supplierLotNumber: `${reference}-LOT`,
          manufacturingDate: "2026-12-01",
          expiryDate: "2028-12-01",
        },
      ],
    });
    await receiving.postGoodsReceipt(receiptId, state.actorUserId);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: state.actorUserId } });
    const actor: ApplicationPrincipal = {
      id: user.id,
      name: user.name,
      email: user.email,
      active: true,
      roleCodes: [],
      permissions: ["purchasing.manage"],
    };
    const bill = {
      goodsReceiptId: receiptId,
      supplierInvoiceNumber: reference,
      invoiceDate: "2026-12-21",
    };
    // Still on quality hold: nothing to bill yet.
    expect((await billGoodsReceipt(actor, bill, invoices)).ok).toBe(false);
    await prisma.supplier.update({
      where: { id: state.supplierId },
      data: { acceptOnReceipt: true },
    });
    try {
      await receiving.acceptInFullIfTrusted(receiptId, state.actorUserId);
    } finally {
      await prisma.supplier.update({
        where: { id: state.supplierId },
        data: { acceptOnReceipt: false },
      });
    }
    const result = await billGoodsReceipt(actor, bill, invoices);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const invoice = await prisma.purchaseInvoice.findUniqueOrThrow({
      where: { id: result.id },
      include: { lines: { include: { matches: true } } },
    });
    expect(invoice.status).toBe("POSTED");
    expect(invoice.grandTotal.toFixed(2)).toBe("1200.00");
    expect(invoice.lines[0]!.matches[0]!.matchedQuantity.toString()).toBe("400");
    // Billed once only.
    expect(
      (
        await billGoodsReceipt(
          actor,
          { ...bill, supplierInvoiceNumber: `${reference}-2` },
          invoices,
        )
      ).ok,
    ).toBe(false);
  });
});

describe("simplify: import opening balances from an A.S.I export (S15)", () => {
  it("checks first, imports once, and never doubles a balance or stock", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: state.actorUserId } });
    const actor: ApplicationPrincipal = {
      id: user.id,
      name: user.name,
      email: user.email,
      active: true,
      roleCodes: [],
      permissions: ["accounting.manage", "inventory.manage"],
    };
    const golden = await prisma.customer.findUniqueOrThrow({ where: { id: state.customerId } });
    const stamp = Date.now();
    const customer = await prisma.customer.create({
      data: {
        code: `S15C${stamp}`,
        name: "S15 Import Customer",
        phone: "0300",
        address: "Here",
        areaId: golden.areaId,
      },
    });
    const supplier = await prisma.supplier.create({
      data: {
        code: `S15S${stamp}`,
        name: "S15 Import Supplier",
        contactPerson: "S15",
        phone: "0300",
        address: "Here",
        city: "Here",
      },
    });
    const openingDate = todayInFactoryTimeZone();
    const customers = `Code,Balance\n${customer.code.toLowerCase()},"1,500.00"\nNOPE-${stamp},10\n`;
    const checked = await runOpeningImport(actor, {
      kind: "CUSTOMERS",
      text: customers,
      openingDate,
      commit: true,
    });
    // One bad row stops the whole import.
    expect(checked.committed).toBe(false);
    expect(checked.problems.map((problem) => problem.line)).toEqual([3]);
    const good = `Code,Balance\n${customer.code},"1,500.00"\n`;
    const imported = await runOpeningImport(actor, {
      kind: "CUSTOMERS",
      text: good,
      openingDate,
      commit: true,
    });
    expect(imported).toMatchObject({ committed: true, imported: 1, problems: [] });
    const voucher = await prisma.partyVoucher.findFirstOrThrow({
      where: { customerId: customer.id, kind: "CUSTOMER_OPENING_BALANCE" },
    });
    expect(voucher.amount.toFixed(2)).toBe("1500.00");
    const again = await runOpeningImport(actor, {
      kind: "CUSTOMERS",
      text: good,
      openingDate,
      commit: true,
    });
    expect(again.imported).toBe(0);
    expect(again.problems[0]?.message).toMatch(/already has opening balance/);

    const suppliers = await runOpeningImport(actor, {
      kind: "SUPPLIERS",
      text: `Code\tBalance\n${supplier.code}\t-250\n`,
      openingDate,
      commit: true,
    });
    expect(suppliers.imported).toBe(1);

    const warehouse = await prisma.warehouse.findUniqueOrThrow({
      where: { id: state.sourceWarehouseId },
    });
    const raw = await prisma.item.findUniqueOrThrow({ where: { id: state.rawItemId } });
    const stock = `Item Code,Warehouse,Qty,Unit,Rate\n${raw.code},${warehouse.code},2,KG,300\n`;
    const before = await prisma.inventoryMovement.count({
      where: { itemId: raw.id, movementType: "OPENING_BALANCE" },
    });
    const stockImport = await runOpeningImport(actor, {
      kind: "STOCK",
      text: stock,
      openingDate,
      commit: true,
    });
    // The golden workflow may already have imported this item and warehouse on a reused DB.
    if (stockImport.imported === 1) {
      const movement = await prisma.inventoryMovement.findFirstOrThrow({
        where: { sourceKey: `ASI-OPENING:${raw.id}:${warehouse.id}` },
      });
      expect(movement.quantity.toString()).toBe("2000");
      expect(
        await prisma.inventoryMovement.count({
          where: { itemId: raw.id, movementType: "OPENING_BALANCE" },
        }),
      ).toBe(before + 1);
    }
    const stockAgain = await runOpeningImport(actor, {
      kind: "STOCK",
      text: stock,
      openingDate,
      commit: true,
    });
    expect(stockAgain.imported).toBe(0);
    expect(stockAgain.problems[0]?.message).toMatch(/already imported/);
  });
});
