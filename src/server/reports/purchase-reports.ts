import "server-only";

import Decimal from "decimal.js";
import type { ItemType } from "@/generated/prisma/client";

import { prisma } from "@/server/db/prisma";
import { displayUnit } from "@/server/reports/stock-reports";

/**
 * ASI parity (T9): purchase reports. A purchase is a posted goods receipt (GRN) line valued at
 * its purchase-order price, pro-rated on the quantity actually received (the ASI purchase
 * invoice both received the goods and carried the price). Supplier replacements are excluded:
 * they replace returned goods and are not new purchases.
 */
export type PurchaseFact = {
  receiptId: string;
  receiptNumber: string;
  date: Date;
  supplierId: string;
  supplierName: string;
  supplierDeliveryNumber: string | null;
  orderNumber: string;
  itemId: string;
  itemCode: string;
  itemName: string;
  itemType: ItemType;
  categoryName: string;
  unit: string;
  quantity: Decimal;
  gross: Decimal;
  discount: Decimal;
  tax: Decimal;
  net: Decimal;
};

export async function purchaseFacts(filter: {
  from: Date;
  to: Date;
  supplierId?: string | undefined;
  itemId?: string | undefined;
}): Promise<PurchaseFact[]> {
  const receipts = await prisma.goodsReceipt.findMany({
    where: {
      status: { in: ["POSTED", "QC_COMPLETED"] },
      purpose: "PURCHASE",
      receiptDate: { gte: filter.from, lte: filter.to },
      ...(filter.supplierId ? { supplierId: filter.supplierId } : {}),
    },
    include: {
      supplier: { select: { name: true } },
      purchaseOrder: { select: { number: true } },
      lines: {
        where: filter.itemId ? { itemId: filter.itemId } : {},
        include: {
          purchaseOrderLine: {
            include: {
              item: { include: { category: true, stockUnit: true } },
            },
          },
        },
        orderBy: { position: "asc" },
      },
    },
    orderBy: [{ receiptDate: "asc" }, { number: "asc" }],
  });
  return receipts.flatMap((receipt) =>
    receipt.lines.map((line) => {
      const order = line.purchaseOrderLine;
      const share = new Decimal(order.normalizedQuantity.toString()).isZero()
        ? new Decimal(0)
        : new Decimal(line.normalizedQuantity.toString()).div(order.normalizedQuantity.toString());
      const part = (value: { toString(): string }) =>
        new Decimal(value.toString()).mul(share).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const gross = part(order.grossAmount);
      const discount = part(order.discountAmount);
      const tax = part(order.taxAmount);
      const unit = displayUnit(order.item.stockUnit.code, order.item.stockUnit.symbol);
      return {
        receiptId: receipt.id,
        receiptNumber: receipt.number,
        date: receipt.receiptDate,
        supplierId: receipt.supplierId,
        supplierName: receipt.supplier.name,
        supplierDeliveryNumber: receipt.supplierDeliveryNumber,
        orderNumber: receipt.purchaseOrder.number,
        itemId: order.itemId,
        itemCode: order.item.code,
        itemName: order.item.name,
        itemType: order.item.itemType,
        categoryName: order.item.category.name,
        unit: unit.label,
        quantity: new Decimal(line.normalizedQuantity.toString()).div(unit.factor),
        gross,
        discount,
        tax,
        net: gross.sub(discount),
      };
    }),
  );
}
