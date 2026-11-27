import Decimal from "decimal.js";

/**
 * ASI parity (T1/T6). A party voucher is a one-step accounting document that moves a balance
 * onto (or between) customer and supplier subledgers:
 *
 * - CUSTOMER_OPENING_BALANCE: the customer's balance brought over from the old system.
 * - SUPPLIER_OPENING_BALANCE: the supplier's balance brought over from the old system.
 * - CUSTOMER_PAID_SUPPLIER: a customer pays one of our suppliers directly on our behalf
 *   (the ASI "Dr supplier / Cr customer" voucher). It reduces both balances, moves no cash.
 *
 * Opening balances post against the Opening Balance Equity mapping.
 */
export const PARTY_VOUCHER_KINDS = [
  "CUSTOMER_OPENING_BALANCE",
  "SUPPLIER_OPENING_BALANCE",
  "CUSTOMER_PAID_SUPPLIER",
] as const;
export type PartyVoucherKind = (typeof PARTY_VOUCHER_KINDS)[number];
export type PartyVoucherSide = "DEBIT" | "CREDIT";
export type PartyVoucherAccount = "ACCOUNTS_RECEIVABLE" | "ACCOUNTS_PAYABLE" | "OPENING_EQUITY";

export type PartyVoucherJournalLine = {
  account: PartyVoucherAccount;
  debit?: string;
  credit?: string;
  party?: "customer" | "supplier";
};

export type PartyVoucherEffect = {
  lines: readonly PartyVoucherJournalLine[];
  /** Positive = the customer owes us more. Null when the voucher has no customer. */
  customerSignedAmount: string | null;
  /** Positive = we owe the supplier more. Null when the voucher has no supplier. */
  supplierSignedAmount: string | null;
};

export class PartyVoucherDomainError extends Error {}

export const PARTY_VOUCHER_KIND_LABELS: Record<PartyVoucherKind, string> = {
  CUSTOMER_OPENING_BALANCE: "Customer opening balance",
  SUPPLIER_OPENING_BALANCE: "Supplier opening balance",
  CUSTOMER_PAID_SUPPLIER: "Customer paid our supplier",
};

export function parsePartyVoucherAmount(value: string) {
  const text = value.trim().replaceAll(",", "");
  if (!/^\d+(\.\d+)?$/.test(text))
    throw new PartyVoucherDomainError("Amount must be a positive number.");
  const amount = new Decimal(text);
  if (amount.lte(0)) throw new PartyVoucherDomainError("Amount must be greater than zero.");
  if (amount.decimalPlaces() > 2)
    throw new PartyVoucherDomainError("Amount can have at most 2 decimal places.");
  if (amount.gt("999999999999999999"))
    throw new PartyVoucherDomainError("Amount is outside the supported range.");
  return amount;
}

export function partyVoucherEffect(input: {
  kind: PartyVoucherKind;
  side: PartyVoucherSide | null;
  amount: string;
}): PartyVoucherEffect {
  const amount = parsePartyVoucherAmount(input.amount).toFixed(6);
  const negative = new Decimal(amount).negated().toFixed(6);
  if (input.kind === "CUSTOMER_PAID_SUPPLIER") {
    if (input.side) throw new PartyVoucherDomainError("A settlement voucher has no side.");
    return {
      lines: [
        { account: "ACCOUNTS_PAYABLE", debit: amount, party: "supplier" },
        { account: "ACCOUNTS_RECEIVABLE", credit: amount, party: "customer" },
      ],
      customerSignedAmount: negative,
      supplierSignedAmount: negative,
    };
  }
  if (input.side !== "DEBIT" && input.side !== "CREDIT")
    throw new PartyVoucherDomainError("Choose whether the opening balance is a debit or a credit.");
  if (input.kind === "CUSTOMER_OPENING_BALANCE") {
    const debit = input.side === "DEBIT";
    return {
      lines: debit
        ? [
            { account: "ACCOUNTS_RECEIVABLE", debit: amount, party: "customer" },
            { account: "OPENING_EQUITY", credit: amount },
          ]
        : [
            { account: "OPENING_EQUITY", debit: amount },
            { account: "ACCOUNTS_RECEIVABLE", credit: amount, party: "customer" },
          ],
      customerSignedAmount: debit ? amount : negative,
      supplierSignedAmount: null,
    };
  }
  // Supplier: CREDIT means we owe the supplier (the normal payable side).
  const credit = input.side === "CREDIT";
  return {
    lines: credit
      ? [
          { account: "OPENING_EQUITY", debit: amount },
          { account: "ACCOUNTS_PAYABLE", credit: amount, party: "supplier" },
        ]
      : [
          { account: "ACCOUNTS_PAYABLE", debit: amount, party: "supplier" },
          { account: "OPENING_EQUITY", credit: amount },
        ],
    customerSignedAmount: null,
    supplierSignedAmount: credit ? amount : negative,
  };
}

/** The exact mirror of a voucher's effect, used by its reversal. */
export function reversePartyVoucherEffect(effect: PartyVoucherEffect): PartyVoucherEffect {
  const negate = (value: string | null) =>
    value === null ? null : new Decimal(value).negated().toFixed(6);
  return {
    lines: effect.lines.map((line) => ({
      account: line.account,
      ...(line.party ? { party: line.party } : {}),
      ...(line.debit ? { credit: line.debit } : { debit: line.credit! }),
    })),
    customerSignedAmount: negate(effect.customerSignedAmount),
    supplierSignedAmount: negate(effect.supplierSignedAmount),
  };
}
