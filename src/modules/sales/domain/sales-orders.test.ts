import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";

import { calculateSalesOrderLine, SalesOrderDomainError, schemePerCartonFor } from "./sales-orders";

describe("sales pricing", () => {
  it("applies discounts sequentially with exact decimal arithmetic", () => {
    const line = calculateSalesOrderLine({
      cartons: "1",
      loosePieces: "0",
      piecesPerCarton: 1,
      cartonRate: "19740",
      discount1Percent: "12",
      discount2Percent: "3",
      taxPercent: "0",
    });

    expect(line.grossAmount).toBe("19740");
    expect(line.discountAmount).toBe("2889.94");
    expect(line.netAmount).toBe("16850.06");
    expect(new Decimal(line.netAmount).eq(new Decimal("19740").mul("0.85"))).toBe(false);
  });

  it("normalizes loose pieces before pricing", () => {
    expect(
      calculateSalesOrderLine({
        cartons: "2",
        loosePieces: "30",
        piecesPerCarton: 24,
        cartonRate: "4080",
        discount1Percent: "0",
        discount2Percent: "0",
        taxPercent: "0",
      }),
    ).toMatchObject({
      cartons: "3",
      loosePieces: "6",
      totalPieces: "78",
      pieceRate: "170",
      grossAmount: "13260",
    });
  });
});

describe("ASI trade scheme (X+Y) and discount after scheme", () => {
  const line = (input: {
    cartons: string;
    loosePieces?: string;
    pack: number;
    rate: string;
    x?: number;
    y?: number;
    flat?: string;
    discount?: string;
  }) =>
    calculateSalesOrderLine({
      cartons: input.cartons,
      loosePieces: input.loosePieces ?? "0",
      piecesPerCarton: input.pack,
      cartonRate: input.rate,
      discount1Percent: input.discount ?? "0",
      discount2Percent: "0",
      taxPercent: "0",
      schemePerCarton: schemePerCartonFor({
        cartonRate: input.rate,
        schemeQty: input.x ?? 0,
        schemeBonus: input.y ?? 0,
        flatPerCarton: input.flat,
      }),
    });

  it("derives scheme per carton as rate x Y / (X + Y), rounded to paisa", () => {
    expect(schemePerCartonFor({ cartonRate: "3800", schemeQty: 18, schemeBonus: 1 })).toBe("200");
    expect(schemePerCartonFor({ cartonRate: "1720", schemeQty: 24, schemeBonus: 1 })).toBe("68.8");
    expect(schemePerCartonFor({ cartonRate: "4800", schemeQty: 12, schemeBonus: 1 })).toBe(
      "369.23",
    );
    expect(schemePerCartonFor({ cartonRate: "2880", schemeQty: 18, schemeBonus: 1 })).toBe(
      "151.58",
    );
    expect(
      schemePerCartonFor({
        cartonRate: "1950",
        schemeQty: 0,
        schemeBonus: 0,
        flatPerCarton: "100",
      }),
    ).toBe("100");
    expect(() => schemePerCartonFor({ cartonRate: "100", schemeQty: 12, schemeBonus: 0 })).toThrow(
      SalesOrderDomainError,
    );
  });

  it("reproduces ASI invoice 17108 lines (scheme, then 12% discount)", () => {
    // 191 Ketchup 500gm Pet, 24/ctn, 12+1 @ 4800 x 2 -> scheme 738.46, net 7,798.16
    const ketchup = line({ cartons: "2", pack: 24, rate: "4800", x: 12, y: 1, discount: "12" });
    expect(ketchup.grossAmount).toBe("9600");
    expect(ketchup.schemeAmount).toBe("738.46");
    expect(ketchup.netAmount).toBe("7798.16");
    // 170 Economy Pack 120ml, 72/ctn, 24+1 @ 4560 x 1 -> scheme 182.40, disc 525.31, net 3,852.29
    const economy = line({ cartons: "1", pack: 72, rate: "4560", x: 24, y: 1, discount: "12" });
    expect(economy.schemeAmount).toBe("182.4");
    expect(new Decimal(economy.discountAmount).sub(economy.schemeAmount).toFixed(2)).toBe("525.31");
    expect(economy.netAmount).toBe("3852.29");
    // 107 Ketchup Can 4.5kg, 4/ctn, 18+1 @ 3800 x 1 -> net 3,168
    expect(
      line({ cartons: "1", pack: 4, rate: "3800", x: 18, y: 1, discount: "12" }).netAmount,
    ).toBe("3168");
    // 108 Ketchup Balti 10kg, flat 100/ctn would be typed with 0+0; here none -> 1,716
    expect(line({ cartons: "1", pack: 1, rate: "1950", discount: "12" }).netAmount).toBe("1716");
  });

  it("pro-rates the scheme on loose pieces (ASI counter sale 17106)", () => {
    // Vinegar 4.5ltr Can, 4/ctn @ 1720, 24+1, 1 loose -> gross 430, scheme 17.20, net 412.80
    const vinegar = line({ cartons: "0", loosePieces: "1", pack: 4, rate: "1720", x: 24, y: 1 });
    expect(vinegar.grossAmount).toBe("430");
    expect(vinegar.schemeAmount).toBe("17.2");
    expect(vinegar.netAmount).toBe("412.8");
  });

  it("applies a flat per-carton scheme (ASI SO 1542: 50 ctn x 100)", () => {
    const balti = line({ cartons: "50", pack: 1, rate: "1950", flat: "100", discount: "12" });
    expect(balti.schemeAmount).toBe("5000");
    expect(balti.netAmount).toBe(new Decimal(97500 - 5000).mul("0.88").toFixed());
  });

  it("without a scheme the maths is unchanged", () => {
    const withoutScheme = calculateSalesOrderLine({
      cartons: "1",
      loosePieces: "0",
      piecesPerCarton: 1,
      cartonRate: "19740",
      discount1Percent: "12",
      discount2Percent: "3",
      taxPercent: "0",
    });
    expect(withoutScheme.schemeAmount).toBe("0");
    expect(withoutScheme.discountAmount).toBe("2889.94");
  });

  it("refuses a scheme larger than the carton rate", () => {
    expect(() =>
      calculateSalesOrderLine({
        cartons: "1",
        loosePieces: "0",
        piecesPerCarton: 1,
        cartonRate: "100",
        discount1Percent: "0",
        discount2Percent: "0",
        taxPercent: "0",
        schemePerCarton: "101",
      }),
    ).toThrow(SalesOrderDomainError);
  });
});
