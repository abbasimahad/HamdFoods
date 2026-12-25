import { describe, expect, it } from "vitest";

import { parseTable, readAmount, readOpeningStock, readPartyBalances } from "./asi-opening-import";

describe("A.S.I opening import parsing (simplify S15)", () => {
  it("reads CSV with quotes and tab-separated text copied from a spreadsheet", () => {
    expect(parseTable('Code,Name,Balance\r\nC1,"Khan, Traders",1500\n')).toEqual([
      ["Code", "Name", "Balance"],
      ["C1", "Khan, Traders", "1500"],
    ]);
    expect(parseTable("Code\tBalance\nC1\t1,500.50\n\n")).toEqual([
      ["Code", "Balance"],
      ["C1", "1,500.50"],
    ]);
  });

  it("reads amounts with commas, brackets, minus signs and Dr/Cr", () => {
    expect(readAmount("1,234.50")?.amount.toFixed()).toBe("1234.5");
    expect(readAmount("(200)")?.amount.toFixed()).toBe("-200");
    expect(readAmount("-75.25")?.amount.toFixed()).toBe("-75.25");
    expect(readAmount("300 Cr")).toMatchObject({ side: "CREDIT" });
    expect(readAmount("Rs 90 Dr")).toMatchObject({ side: "DEBIT" });
    expect(readAmount("abc")).toBeNull();
  });

  it("turns customer and supplier balances into the right side", () => {
    const customers = readPartyBalances(
      "Code,Balance\nC1,1000\nC2,-250\nC3,0\nC4,400 Cr\n",
      "CUSTOMERS",
    );
    expect(customers.problems).toEqual([]);
    expect(customers.rows.map((row) => [row.code, row.side, row.amount])).toEqual([
      ["C1", "DEBIT", "1000"],
      ["C2", "CREDIT", "250"],
      ["C4", "CREDIT", "400"],
    ]);
    const suppliers = readPartyBalances(
      "Code,Dr/Cr,Amount\nS1,Cr,500\nS2,Dr,20\nS3,,70\n",
      "SUPPLIERS",
    );
    expect(suppliers.rows.map((row) => [row.code, row.side])).toEqual([
      ["S1", "CREDIT"],
      ["S2", "DEBIT"],
      ["S3", "CREDIT"],
    ]);
  });

  it("reports bad rows, duplicates and a missing header", () => {
    expect(readPartyBalances("Name\nX\n", "CUSTOMERS").problems[0]?.line).toBe(1);
    const result = readPartyBalances("Code,Balance\nC1,ten\nC1,5\nC1,6\n,9\n", "CUSTOMERS");
    expect(result.problems.map((problem) => problem.line)).toEqual([2, 4, 5]);
  });

  it("reads opening stock rows", () => {
    const result = readOpeningStock(
      "Item Code,Warehouse,Qty,Unit,Rate\nRM-1,MAIN,25,kg,300\nRM-1,MAIN,1,kg,1\nFG-1,MAIN,0,pcs,10\nFG-2,MAIN,-1,pcs,1\n",
    );
    expect(result.rows).toEqual([
      {
        line: 2,
        itemCode: "RM-1",
        warehouseCode: "MAIN",
        quantity: "25",
        unitCode: "KG",
        unitCost: "300",
      },
    ]);
    expect(result.problems.map((problem) => problem.line)).toEqual([3, 5]);
  });
});
