import Decimal from "decimal.js";
import { beforeAll, describe, expect, it } from "vitest";

import { reconciliation } from "@/server/accounting/prisma-accounting-repository";
import {
  openPayableDocumentWhere,
  reversePartyVoucher,
  savePartyVoucher,
} from "@/server/accounting/prisma-party-voucher-repository";
import { prisma } from "@/server/db/prisma";
import { executePhase27GoldenWorkflow, type Phase27WorkflowState } from "./phase27-golden-workflow";

let state: Phase27WorkflowState;

beforeAll(async () => {
  state = await executePhase27GoldenWorkflow();
});

async function controlDifferences() {
  const rows = await reconciliation();
  const pick = (name: string) => rows.find((row) => row.name === name)!.difference.toFixed(6);
  return { receivable: pick("Accounts Receivable"), payable: pick("Accounts Payable") };
}

async function customerBalance(customerId: string) {
  const sum = await prisma.customerLedgerEntry.aggregate({
    where: { customerId },
    _sum: { signedAmount: true },
  });
  return new Decimal(sum._sum.signedAmount?.toString() ?? "0");
}

async function supplierBalance(supplierId: string) {
  const sum = await prisma.supplierPayableLedgerEntry.aggregate({
    where: { supplierId },
    _sum: { signedAmount: true },
  });
  return new Decimal(sum._sum.signedAmount?.toString() ?? "0");
}

describe("ASI parity T1/T6: party vouchers", () => {
  it("customer opening balance posts to the customer ledger and keeps AR reconciled", async () => {
    const before = await controlDifferences();
    const balanceBefore = await customerBalance(state.customerId);
    const id = await savePartyVoucher(state.actorUserId, {
      kind: "CUSTOMER_OPENING_BALANCE",
      voucherDate: new Date("2026-10-01T00:00:00.000Z"),
      customerId: state.customerId,
      side: "DEBIT",
      amount: "56150",
      remarks: "Brought forward from ASI",
    });
    const voucher = await prisma.partyVoucher.findUniqueOrThrow({ where: { id } });
    expect(voucher.number).toMatch(/^PV-2026-\d{6}$/);
    expect(voucher.journalId).not.toBeNull();
    expect((await customerBalance(state.customerId)).sub(balanceBefore).toFixed(2)).toBe(
      "56150.00",
    );
    const journal = await prisma.accountingJournal.findUniqueOrThrow({
      where: { id: voucher.journalId! },
      include: { lines: true },
    });
    expect(journal.sourceType).toBe("PARTY_VOUCHER");
    expect(
      journal.lines.find((line) => line.customerId === state.customerId)?.debit.toString(),
    ).toBe("56150");
    expect(await controlDifferences()).toEqual(before);

    await expect(
      savePartyVoucher(state.actorUserId, {
        kind: "CUSTOMER_OPENING_BALANCE",
        voucherDate: new Date("2026-10-01T00:00:00.000Z"),
        customerId: state.customerId,
        side: "DEBIT",
        amount: "10",
      }),
    ).rejects.toThrow(/already has opening balance/);
  });

  it("a reversed supplier opening balance stops being an open payable document", async () => {
    const before = await controlDifferences();
    const id = await savePartyVoucher(state.actorUserId, {
      kind: "SUPPLIER_OPENING_BALANCE",
      voucherDate: new Date("2026-10-01T00:00:00.000Z"),
      supplierId: state.supplierId,
      side: "CREDIT",
      amount: "124050",
    });
    const openIds = async () =>
      (
        await prisma.supplierPayableLedgerEntry.findMany({
          where: { supplierId: state.supplierId, ...(await openPayableDocumentWhere()) },
          select: { sourceId: true },
        })
      ).map((row) => row.sourceId);
    expect(await openIds()).toContain(id);
    expect(await controlDifferences()).toEqual(before);

    await reversePartyVoucher(
      id,
      state.actorUserId,
      new Date("2026-10-02T00:00:00.000Z"),
      "Entered against the wrong supplier",
    );
    expect(await openIds()).not.toContain(id);
    const reversed = await prisma.partyVoucher.findUniqueOrThrow({ where: { id } });
    expect(reversed.status).toBe("REVERSED");
    expect(reversed.reversalJournalId).not.toBeNull();
    expect(await controlDifferences()).toEqual(before);
    await expect(
      reversePartyVoucher(id, state.actorUserId, new Date("2026-10-03T00:00:00.000Z"), "again"),
    ).rejects.toThrow(/already been reversed/);
  });

  it("customer paying our supplier reduces both balances in one voucher", async () => {
    const before = await controlDifferences();
    const customerBefore = await customerBalance(state.customerId);
    const supplierBefore = await supplierBalance(state.supplierId);
    const id = await savePartyVoucher(state.actorUserId, {
      kind: "CUSTOMER_PAID_SUPPLIER",
      voucherDate: new Date("2026-10-05T00:00:00.000Z"),
      customerId: state.customerId,
      supplierId: state.supplierId,
      amount: "1100.50",
      manualReceiptNumber: "22438",
      remarks: "Customer payment to supplier",
    });
    expect((await customerBalance(state.customerId)).sub(customerBefore).toFixed(2)).toBe(
      "-1100.50",
    );
    expect((await supplierBalance(state.supplierId)).sub(supplierBefore).toFixed(2)).toBe(
      "-1100.50",
    );
    expect(await controlDifferences()).toEqual(before);
    const voucher = await prisma.partyVoucher.findUniqueOrThrow({ where: { id } });
    expect(voucher.manualReceiptNumber).toBe("22438");
  });

  it("the database refuses to rewrite or delete a posted voucher", async () => {
    const voucher = await prisma.partyVoucher.findFirstOrThrow({
      where: { kind: "CUSTOMER_PAID_SUPPLIER" },
    });
    await expect(
      prisma.partyVoucher.update({ where: { id: voucher.id }, data: { amount: "1" } }),
    ).rejects.toThrow();
    await expect(prisma.partyVoucher.delete({ where: { id: voucher.id } })).rejects.toThrow();
  });
});
