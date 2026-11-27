import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";

import {
  partyVoucherEffect,
  PartyVoucherDomainError,
  reversePartyVoucherEffect,
  type PartyVoucherEffect,
} from "./party-vouchers";

function balanced(effect: PartyVoucherEffect) {
  const debit = effect.lines.reduce((total, line) => total.add(line.debit ?? 0), new Decimal(0));
  const credit = effect.lines.reduce((total, line) => total.add(line.credit ?? 0), new Decimal(0));
  return debit.eq(credit) && debit.gt(0);
}

describe("party voucher effects", () => {
  it("customer opening debit: Dr receivable / Cr opening equity; customer owes more", () => {
    const effect = partyVoucherEffect({
      kind: "CUSTOMER_OPENING_BALANCE",
      side: "DEBIT",
      amount: "56150",
    });
    expect(effect.lines).toEqual([
      { account: "ACCOUNTS_RECEIVABLE", debit: "56150.000000", party: "customer" },
      { account: "OPENING_EQUITY", credit: "56150.000000" },
    ]);
    expect(effect.customerSignedAmount).toBe("56150.000000");
    expect(effect.supplierSignedAmount).toBeNull();
    expect(balanced(effect)).toBe(true);
  });

  it("customer opening credit (advance) lowers the customer balance", () => {
    const effect = partyVoucherEffect({
      kind: "CUSTOMER_OPENING_BALANCE",
      side: "CREDIT",
      amount: "2213",
    });
    expect(effect.customerSignedAmount).toBe("-2213.000000");
    expect(effect.lines[1]).toEqual({
      account: "ACCOUNTS_RECEIVABLE",
      credit: "2213.000000",
      party: "customer",
    });
    expect(balanced(effect)).toBe(true);
  });

  it("supplier opening credit is what we owe: Cr payable", () => {
    const effect = partyVoucherEffect({
      kind: "SUPPLIER_OPENING_BALANCE",
      side: "CREDIT",
      amount: "124050",
    });
    expect(effect.lines[1]).toEqual({
      account: "ACCOUNTS_PAYABLE",
      credit: "124050.000000",
      party: "supplier",
    });
    expect(effect.supplierSignedAmount).toBe("124050.000000");
    expect(balanced(effect)).toBe(true);
  });

  it("customer paying our supplier reduces both balances and moves no cash", () => {
    const effect = partyVoucherEffect({
      kind: "CUSTOMER_PAID_SUPPLIER",
      side: null,
      amount: "110000",
    });
    expect(effect.lines).toEqual([
      { account: "ACCOUNTS_PAYABLE", debit: "110000.000000", party: "supplier" },
      { account: "ACCOUNTS_RECEIVABLE", credit: "110000.000000", party: "customer" },
    ]);
    expect(effect.customerSignedAmount).toBe("-110000.000000");
    expect(effect.supplierSignedAmount).toBe("-110000.000000");
  });

  it("a reversal mirrors every line and signed amount", () => {
    const effect = partyVoucherEffect({
      kind: "CUSTOMER_PAID_SUPPLIER",
      side: null,
      amount: "100.50",
    });
    const reversal = reversePartyVoucherEffect(effect);
    expect(reversal.lines).toEqual([
      { account: "ACCOUNTS_PAYABLE", credit: "100.500000", party: "supplier" },
      { account: "ACCOUNTS_RECEIVABLE", debit: "100.500000", party: "customer" },
    ]);
    expect(reversal.customerSignedAmount).toBe("100.500000");
    expect(reversal.supplierSignedAmount).toBe("100.500000");
    expect(balanced(reversal)).toBe(true);
  });

  it("rejects missing sides, zero, negative and sub-paisa amounts", () => {
    expect(() =>
      partyVoucherEffect({ kind: "CUSTOMER_OPENING_BALANCE", side: null, amount: "10" }),
    ).toThrow(PartyVoucherDomainError);
    expect(() =>
      partyVoucherEffect({ kind: "CUSTOMER_PAID_SUPPLIER", side: "DEBIT", amount: "10" }),
    ).toThrow(PartyVoucherDomainError);
    for (const amount of ["0", "-5", "1.005", "abc", ""])
      expect(() =>
        partyVoucherEffect({ kind: "CUSTOMER_PAID_SUPPLIER", side: null, amount }),
      ).toThrow(PartyVoucherDomainError);
    expect(
      partyVoucherEffect({ kind: "CUSTOMER_PAID_SUPPLIER", side: null, amount: "1,250.50" })
        .customerSignedAmount,
    ).toBe("-1250.500000");
  });
});
