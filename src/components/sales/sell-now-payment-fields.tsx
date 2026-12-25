"use client";

import { useState } from "react";

import { plainWords } from "@/components/ui/plain-words";

type Treasury = { id: string; code: string; name: string; accountType: string };

/** Simplify S13: the "money received" part of the Sell now screen. */
export function SellNowPaymentFields({
  treasuries,
  canReceive,
}: {
  treasuries: readonly Treasury[];
  canReceive: boolean;
}) {
  const [payment, setPayment] = useState(canReceive ? "FULL" : "NONE");
  const [method, setMethod] = useState("CASH");
  const accounts = treasuries.filter((account) =>
    method === "CASH"
      ? account.accountType === "CASH" || account.accountType === "PETTY_CASH"
      : account.accountType === "BANK" || account.accountType === "CLEARING",
  );
  return (
    <fieldset className="space-y-3 rounded-lg border border-[var(--border)] p-4">
      <legend className="px-1 text-sm font-semibold">Money received now</legend>
      <div className="flex flex-wrap gap-4 text-sm">
        {(
          [
            ["FULL", "Paid in full"],
            ["PART", "Part paid"],
            ["NONE", "On credit (nothing now)"],
          ] as const
        ).map(([value, label]) => (
          <label className="flex items-center gap-2" key={value}>
            <input
              checked={payment === value}
              disabled={!canReceive && value !== "NONE"}
              name="payment"
              onChange={() => setPayment(value)}
              type="radio"
              value={value}
            />
            {label}
          </label>
        ))}
      </div>
      {payment !== "NONE" ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {payment === "PART" ? (
            <label className="text-sm font-medium">
              Amount received
              <input
                className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
                inputMode="decimal"
                min="0.01"
                name="amountReceived"
                required
                step="0.01"
                type="number"
              />
            </label>
          ) : null}
          <label className="text-sm font-medium">
            How paid
            <select
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3"
              name="method"
              onChange={(event) => setMethod(event.target.value)}
              value={method}
            >
              {["CASH", "BANK_TRANSFER", "CHEQUE", "CARD", "OTHER"].map((option) => (
                <option key={option} value={option}>
                  {plainWords(option)}
                </option>
              ))}
            </select>
          </label>
          {accounts.length ? (
            <label className="text-sm font-medium">
              Received into
              <select
                className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3"
                key={method}
                name="treasuryAccountId"
              >
                <option value="">Default {method === "CASH" ? "cash" : "bank"} account</option>
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.code} — {account.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="text-sm font-medium">
            Receipt book number
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              maxLength={40}
              name="manualReceiptNumber"
            />
          </label>
        </div>
      ) : null}
      {!canReceive ? (
        <p className="text-xs text-[var(--muted)]">
          You can not record money received; the sale is saved on credit.
        </p>
      ) : null}
    </fieldset>
  );
}
