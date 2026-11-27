import Decimal from "decimal.js";

import type { ItemType } from "@/generated/prisma/client";
import { hasPermission } from "@/modules/access/domain/principal";
import { getCurrentPrincipal } from "@/server/auth/server-guards";
import { prisma } from "@/server/db/prisma";
import { displayUnit } from "@/server/reports/stock-reports";

const TYPES: Record<string, ItemType> = {
  "raw-materials": "RAW_MATERIAL",
  "packaging-materials": "PACKAGING_MATERIAL",
  "finished-goods": "FINISHED_GOOD",
};

/**
 * ASI parity (T12): the product list as a CSV file that opens in Excel (the ASI "XLS" button).
 * Includes the master fields, sales defaults and the owned stock on hand.
 */
export async function GET(request: Request) {
  const principal = await getCurrentPrincipal();
  if (!principal) return new Response("Sign in first.", { status: 401 });
  if (!hasPermission(principal, "inventory.view"))
    return new Response("You do not have access to inventory.", { status: 403 });
  const kind = new URL(request.url).searchParams.get("type") ?? "finished-goods";
  const itemType = TYPES[kind];
  if (!itemType) return new Response("Unknown product type.", { status: 400 });
  const items = await prisma.item.findMany({
    where: { itemType },
    include: {
      category: true,
      stockUnit: true,
      finishedGoodProfile: { include: { netContentUnit: true } },
      inventoryValuationBalance: true,
    },
    orderBy: { code: "asc" },
  });
  const header = [
    "Code",
    "Name",
    "Group",
    "Unit",
    "Pieces per carton",
    "Content per piece",
    "Sale rate per carton",
    "Scheme (X+Y)",
    "MRP",
    "Sales tax %",
    "Stock on hand",
    "Stock value",
    "Active",
  ];
  const rows = items.map((item) => {
    const unit = displayUnit(item.stockUnit.code, item.stockUnit.symbol);
    const profile = item.finishedGoodProfile;
    const balance = item.inventoryValuationBalance;
    return [
      item.code,
      item.name,
      `${item.category.code} ${item.category.name}`,
      unit.label,
      profile?.piecesPerCarton ?? "",
      profile
        ? `${new Decimal(profile.netContentQuantity.toString()).toFixed()} ${profile.netContentUnit.symbol}`
        : "",
      profile?.saleRatePerCarton
        ? new Decimal(profile.saleRatePerCarton.toString()).toFixed(2)
        : "",
      profile?.schemeQty && profile.schemeBonus
        ? `${profile.schemeQty}+${profile.schemeBonus}`
        : "",
      profile?.mrp ? new Decimal(profile.mrp.toString()).toFixed(2) : "",
      profile?.salesTaxPercent ? new Decimal(profile.salesTaxPercent.toString()).toFixed() : "",
      balance ? new Decimal(balance.ownedQuantity.toString()).div(unit.factor).toFixed() : "0",
      balance ? new Decimal(balance.inventoryValue.toString()).toFixed(2) : "0.00",
      item.active ? "Yes" : "No",
    ];
  });
  // A BOM makes Excel read the file as UTF-8 (product names may contain non-ASCII text).
  const csv = `${String.fromCharCode(0xfeff)}${[header, ...rows].map((row) => row.map(cell).join(",")).join("\r\n")}\r\n`;
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${kind}-${new Date().toISOString().slice(0, 10)}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}

/** CSV-escapes a value and neutralises spreadsheet formulas (a cell starting with = + - @). */
function cell(value: string | number) {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
