import Decimal from "decimal.js";

import { normalizeCartonQuantity } from "@/modules/quantity/domain/cartons";
import { decimalToString, parseNonNegativeDecimal } from "@/modules/quantity/domain/quantity";
import { pieceRateFromCartonRate } from "@/modules/quantity/domain/rates";

export const SALES_ORDER_PAGE_SIZE = 20;
export const SALES_ORDER_STATUSES = [
  "DRAFT",
  "APPROVED",
  "PARTIALLY_DISPATCHED",
  "DISPATCHED",
  "CLOSED",
  "CANCELLED",
] as const;
export type SalesOrderStatus = (typeof SALES_ORDER_STATUSES)[number];

export type CalculatedSalesOrderLine = {
  cartons: string;
  loosePieces: string;
  totalPieces: string;
  pieceRate: string;
  grossAmount: string;
  /** Trade-scheme value (ASI "Scheme Amt"); already included in discountAmount. */
  schemeAmount: string;
  discountAmount: string;
  taxAmount: string;
  netAmount: string;
};

/**
 * ASI trade scheme "X+Y": for every X cartons the customer gets Y free, given as a price-off per
 * carton: rate x Y / (X + Y), rounded to paisa (18+1 @ 3800 -> 200.00; 12+1 @ 4800 -> 369.23).
 * With X+Y = 0 the scheme per carton is a flat amount typed in directly.
 */
export function schemePerCartonFor(input: {
  cartonRate: string;
  schemeQty: string | number;
  schemeBonus: string | number;
  flatPerCarton?: string | undefined;
}) {
  const quantity = wholeNumber(input.schemeQty, "Scheme quantity");
  const bonus = wholeNumber(input.schemeBonus, "Scheme bonus");
  const rate = boundedMoney(input.cartonRate || "0", "Carton rate");
  if (quantity + bonus > 0) {
    if (quantity === 0 || bonus === 0)
      throw new SalesOrderDomainError("A scheme needs both X and Y, for example 12+1.");
    return decimalToString(paisa(rate.mul(bonus).div(quantity + bonus)));
  }
  const flat = boundedMoney(input.flatPerCarton?.trim() || "0", "Scheme per carton");
  if (flat.decimalPlaces() > 2)
    throw new SalesOrderDomainError("Scheme per carton can have at most 2 decimal places.");
  return decimalToString(flat);
}

export function calculateSalesOrderLine(input: {
  cartons: string;
  loosePieces: string;
  piecesPerCarton: number;
  cartonRate: string;
  discount1Percent: string;
  discount2Percent: string;
  taxPercent: string;
  /** Scheme price-off per carton (see schemePerCartonFor); pro-rated on loose pieces. */
  schemePerCarton?: string | undefined;
}): CalculatedSalesOrderLine {
  const breakdown = normalizeCartonQuantity(
    input.cartons,
    input.loosePieces,
    input.piecesPerCarton,
  );
  if (breakdown.totalPieces === "0")
    throw new SalesOrderDomainError("Quantity must be greater than zero.");
  const cartonRate = boundedMoney(input.cartonRate, "Carton rate");
  const pieceRate = new Decimal(
    pieceRateFromCartonRate(cartonRate.toFixed(), input.piecesPerCarton),
  );
  // Document amounts are rounded to whole paisa (2 dp) per line so the printed invoice, the
  // receivable and the journal all carry the exact amount a customer can actually pay.
  const gross = paisa(
    new Decimal(breakdown.cartons)
      .mul(cartonRate)
      .add(new Decimal(breakdown.loosePieces).mul(pieceRate)),
  );
  const schemePerCarton = boundedMoney(input.schemePerCarton?.trim() || "0", "Scheme per carton");
  if (schemePerCarton.gt(cartonRate))
    throw new SalesOrderDomainError("Scheme per carton cannot exceed the carton rate.");
  // ASI: the scheme is a pro-rata price-off (given even below X cartons), and the customer
  // discount applies after it: Discount = Disc% x (Gross - Scheme).
  const scheme = paisa(
    schemePerCarton.mul(
      new Decimal(breakdown.cartons).add(
        new Decimal(breakdown.loosePieces).div(input.piecesPerCarton),
      ),
    ),
  );
  const afterScheme = Decimal.max(0, gross.sub(scheme));
  const discount1 = paisa(
    afterScheme.mul(percent(input.discount1Percent, "First discount")).div(100),
  );
  const afterDiscount1 = afterScheme.sub(discount1);
  const discount2 = paisa(
    afterDiscount1.mul(percent(input.discount2Percent, "Second discount")).div(100),
  );
  const netBeforeTax = afterScheme.sub(discount1).sub(discount2);
  const totalDiscount = gross.sub(netBeforeTax);
  const tax = paisa(netBeforeTax.mul(percent(input.taxPercent, "Tax")).div(100));
  return {
    cartons: breakdown.cartons,
    loosePieces: breakdown.loosePieces,
    totalPieces: breakdown.totalPieces,
    pieceRate: decimalToString(pieceRate),
    grossAmount: decimalToString(gross),
    schemeAmount: decimalToString(money(Decimal.min(scheme, gross))),
    discountAmount: decimalToString(money(totalDiscount)),
    taxAmount: decimalToString(tax),
    netAmount: decimalToString(money(netBeforeTax.add(tax))),
  };
}

/** "Scheme 12+1: Rs 738.46" / "Scheme Rs 100.00/ctn: Rs 5,000.00" / "" when the line has none. */
export function describeLineScheme(line: {
  schemeQty?: string | number | null | undefined;
  schemeBonus?: string | number | null | undefined;
  schemePerCarton?: string | null | undefined;
  schemeAmount?: string | null | undefined;
}) {
  const amount = new Decimal(line.schemeAmount || "0");
  const perCarton = new Decimal(line.schemePerCarton || "0");
  if (amount.isZero() && perCarton.isZero()) return "";
  const x = Number(line.schemeQty ?? 0);
  const y = Number(line.schemeBonus ?? 0);
  const basis = x + y > 0 ? `${x}+${y}` : `${formatSalesMoney(perCarton.toFixed())}/ctn`;
  return `Scheme ${basis}: ${formatSalesMoney(amount.toFixed())}`;
}

export function calculateSalesOrderTotals(
  lines: readonly Pick<
    CalculatedSalesOrderLine,
    "grossAmount" | "discountAmount" | "taxAmount" | "netAmount"
  >[],
) {
  const sum = (field: "grossAmount" | "discountAmount" | "taxAmount" | "netAmount") =>
    money(lines.reduce((total, line) => total.add(line[field]), new Decimal(0)));
  const subtotal = sum("grossAmount");
  const discountTotal = sum("discountAmount");
  const taxTotal = sum("taxAmount");
  return {
    subtotal: decimalToString(subtotal),
    discountTotal: decimalToString(discountTotal),
    taxTotal: decimalToString(taxTotal),
    grandTotal: decimalToString(money(subtotal.sub(discountTotal).add(taxTotal))),
  };
}

/** UX-9: "Rs 16,500.00" -- exact half-up paisa with thousands separators. */
export function formatSalesMoney(value: string) {
  const [whole, fraction] = new Decimal(value).toFixed(2, Decimal.ROUND_HALF_UP).split(".");
  return `Rs ${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

function percent(value: string, label: string) {
  const result = parseNonNegativeDecimal(value || "0", label, 7);
  if (result.gt(100) || result.decimalPlaces() > 4)
    throw new SalesOrderDomainError(`${label} must be between 0 and 100 with up to 4 decimals.`);
  return result;
}
function wholeNumber(value: string | number, label: string) {
  const text = String(value ?? "").trim() || "0";
  if (!/^\d{1,4}$/.test(text))
    throw new SalesOrderDomainError(`${label} must be a whole number from 0 to 9999.`);
  return Number(text);
}
function boundedMoney(value: string, label: string) {
  const result = parseNonNegativeDecimal(value, label, 24);
  if (result.decimalPlaces() > 6 || result.gt("999999999999999999.999999"))
    throw new SalesOrderDomainError(`${label} is outside the supported monetary range.`);
  return result;
}
function paisa(value: Decimal) {
  return money(value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
}
function money(value: Decimal) {
  const result = value.toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  if (result.gt("999999999999999999.999999"))
    throw new SalesOrderDomainError("Sales amount exceeds the supported monetary range.");
  return result;
}
export class SalesOrderDomainError extends Error {}
