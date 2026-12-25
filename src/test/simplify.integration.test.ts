import { beforeAll, describe, expect, it } from "vitest";

import { todayList } from "@/server/dashboard/dashboard-queries";
import { prisma } from "@/server/db/prisma";
import { PrismaGoodsReceiptRepository } from "@/server/purchasing/prisma-goods-receipt-repository";
import { PrismaPurchasingRepository } from "@/server/purchasing/prisma-purchasing-repository";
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
