"use client";

import { formatFactoryDate } from "@/components/ui/format-datetime";
import Decimal from "decimal.js";
import { startTransition, useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { FormActions } from "@/components/ui/form-actions";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";
import { QuickCreateDialog } from "@/components/quick-create/quick-create-dialog";
import type { QuickCreateReferences } from "@/components/quick-create/quick-create-fields";
import type { QuickCreateOption } from "@/modules/workflow-ux/application/quick-create-contracts";
import type {
  CustomerPaymentRecord,
  CustomerPaymentReferences,
  OpenInvoice,
} from "@/modules/sales/application/customer-payment-contracts";
import { formatMoney } from "@/components/ui/format-money";
type State = { ok: boolean; message: string };
type Action = (state: State, form: FormData) => Promise<State>;
type Allocation = { salesInvoiceId: string; allocatedAmount: string };
export function CustomerPaymentForm({
  action,
  references,
  invoices,
  initial,
  customerId,
  quickCreateReferences,
  cancelHref = "/sales/payments",
}: {
  action: Action;
  references: CustomerPaymentReferences;
  invoices: readonly OpenInvoice[];
  initial?: CustomerPaymentRecord | undefined;
  customerId?: string | undefined;
  quickCreateReferences?: QuickCreateReferences | undefined;
  cancelHref?: string;
}) {
  const router = useRouter();
  const [state, formAction, pending] = useActionState(action, { ok: false, message: "" });
  const [total, setTotal] = useState(initial?.totalAmount ?? "");
  const [method, setMethod] = useState<string>(initial?.method ?? "CASH");
  const [treasuryAccountId, setTreasuryAccountId] = useState(initial?.treasuryAccountId ?? "");
  const treasuries = references.treasuries ?? [];
  const [selectedCustomerId, setSelectedCustomerId] = useState(
    initial?.customerId ?? customerId ?? "",
  );
  const [customerOptions, setCustomerOptions] = useState<QuickCreateOption[]>(() =>
    references.customers.map((customer) => ({
      value: customer.id,
      label: `${customer.code} · ${customer.name}`,
    })),
  );
  const [allocations, setAllocations] = useState<Allocation[]>(
    () =>
      initial?.allocations.map((allocation) => ({
        salesInvoiceId: allocation.id,
        allocatedAmount: allocation.allocatedAmount,
      })) ?? invoices.map((invoice) => ({ salesInvoiceId: invoice.id, allocatedAmount: "0" })),
  );
  const setAllocation = (id: string, value: string) =>
    setAllocations((current) =>
      current.map((allocation) =>
        allocation.salesInvoiceId === id ? { ...allocation, allocatedAmount: value } : allocation,
      ),
    );
  const selected = allocations.filter((allocation) => allocation.allocatedAmount !== "0");
  // Exact decimals (UX-13): binary floats drift ("2534.5899999") and disagree with the server.
  const allocated = selected.reduce(
    (totalAmount, allocation) => totalAmount.add(exactOrZero(allocation.allocatedAmount)),
    new Decimal(0),
  );
  const unallocated = exactOrZero(total).sub(allocated);
  const autoAllocate = () => {
    let remaining = exactOrZero(total);
    setAllocations(
      invoices.map((invoice) => {
        const amount = Decimal.max(0, Decimal.min(remaining, invoice.outstandingAmount));
        remaining = remaining.sub(amount);
        return {
          salesInvoiceId: invoice.id,
          allocatedAmount: amount.isZero() ? "0" : amount.toFixed(),
        };
      }),
    );
  };
  return (
    <form
      className="space-y-4"
      // UX-12: submit without React's automatic form reset, so a refused receipt (for example a
      // duplicate cheque number) keeps the customer, amounts and references the user entered.
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      {initial && <input name="id" type="hidden" value={initial.id} />}
      <input name="customerId" type="hidden" value={selectedCustomerId} />
      <input name="allocationsJson" type="hidden" value={JSON.stringify(selected)} />
      <div className="block text-sm font-medium sm:max-w-xl">
        <div className="flex items-end justify-between gap-2">
          <label htmlFor="customer-payment-customer">Customer</label>
          {!initial && quickCreateReferences ? (
            <QuickCreateDialog
              kind="customer"
              label="Customer"
              onCreated={(option) => {
                setCustomerOptions((current) =>
                  current.some((candidate) => candidate.value === option.value)
                    ? current
                    : [...current, option],
                );
                setSelectedCustomerId(option.value);
              }}
              references={quickCreateReferences}
            />
          ) : null}
        </div>
        <select
          className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-white px-3"
          disabled={Boolean(initial)}
          id="customer-payment-customer"
          onChange={(event) => {
            setSelectedCustomerId(event.target.value);
            if (event.target.value)
              router.push(`/sales/payments/new?customer=${event.target.value}`);
          }}
          value={selectedCustomerId}
        >
          <option value="">Select</option>
          {customerOptions.map((customer) => (
            <option key={customer.value} value={customer.value}>
              {customer.label}
            </option>
          ))}
        </select>
      </div>
      {(initial || invoices.length || !initial) && (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          <label className="text-sm font-medium">
            Payment date
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              defaultValue={
                initial?.paymentDate
                  ? initial.paymentDate.toISOString().slice(0, 10)
                  : todayInFactoryTimeZone()
              }
              name="paymentDate"
              required
              type="date"
            />
          </label>
          <label className="text-sm font-medium">
            Method
            <select
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3"
              name="method"
              onChange={(event) => {
                setMethod(event.target.value);
                setTreasuryAccountId("");
              }}
              value={method}
            >
              {["CASH", "BANK_TRANSFER", "CHEQUE", "CARD", "OTHER"].map((option) => (
                <option key={option}>{option}</option>
              ))}
            </select>
          </label>
          {treasuries.length ? (
            <label className="text-sm font-medium">
              Received into
              <select
                className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3"
                name="treasuryAccountId"
                onChange={(event) => setTreasuryAccountId(event.target.value)}
                value={treasuryAccountId}
              >
                <option value="">Default {method === "CASH" ? "cash" : "bank"} account</option>
                {treasuries
                  .filter((account) =>
                    method === "CASH"
                      ? account.accountType === "CASH" || account.accountType === "PETTY_CASH"
                      : account.accountType === "BANK" || account.accountType === "CLEARING",
                  )
                  .map((account) => (
                    <option key={account.id} value={account.id}>
                      {account.code} — {account.name}
                    </option>
                  ))}
              </select>
            </label>
          ) : null}
          <label className="text-sm font-medium">
            Amount
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              min="0.000001"
              name="totalAmount"
              onChange={(event) => setTotal(event.target.value)}
              required
              step="0.000001"
              type="number"
              value={total}
            />
          </label>
          <label className="text-sm font-medium">
            Reference
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              defaultValue={initial?.referenceNumber ?? ""}
              maxLength={120}
              name="referenceNumber"
            />
          </label>
          <label className="text-sm font-medium">
            Receipt book no.
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              defaultValue={initial?.manualReceiptNumber ?? ""}
              maxLength={40}
              name="manualReceiptNumber"
              placeholder="Slip number"
            />
          </label>
          <label className="text-sm font-medium">
            Bank
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              defaultValue={initial?.bankName ?? ""}
              maxLength={160}
              name="bankName"
            />
          </label>
          <label className="text-sm font-medium">
            Cheque number
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              defaultValue={initial?.chequeNumber ?? ""}
              maxLength={120}
              name="chequeNumber"
            />
          </label>
          <label className="text-sm font-medium">
            Cheque date
            <input
              className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
              defaultValue={initial?.chequeDate?.toISOString().slice(0, 10) ?? ""}
              name="chequeDate"
              type="date"
            />
          </label>
        </div>
      )}
      <label className="block text-sm font-medium">
        Notes
        <textarea
          className="mt-1 block min-h-24 w-full rounded-lg border border-[var(--border)] p-3"
          defaultValue={initial?.notes ?? ""}
          maxLength={1000}
          name="notes"
        />
      </label>
      {initial?.customerId || invoices.length ? (
        <>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h2 className="font-semibold">Invoice allocation</h2>
            <button
              className="min-h-11 rounded-lg border px-3 py-2 text-sm"
              onClick={autoAllocate}
              type="button"
            >
              Auto allocate oldest
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[45rem] text-left text-sm">
              <thead className="bg-[var(--surface)]">
                <tr>
                  <th className="p-3">Invoice</th>
                  <th className="p-3">Due</th>
                  <th className="p-3">Original</th>
                  <th className="p-3">Paid</th>
                  <th className="p-3">Outstanding</th>
                  <th className="p-3">Allocate</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td className="p-3">{invoice.number}</td>
                    <td className="p-3">{formatFactoryDate(invoice.dueDate)}</td>
                    <td className="p-3">{formatMoney(invoice.originalAmount, "")}</td>
                    <td className="p-3">{invoice.alreadyPaid}</td>
                    <td className="p-3">{formatMoney(invoice.outstandingAmount, "")}</td>
                    <td className="p-3">
                      <input
                        aria-label={`Allocate to ${invoice.number}`}
                        className="w-28 rounded border p-2"
                        min="0"
                        step="0.000001"
                        type="number"
                        value={
                          allocations.find((allocation) => allocation.salesInvoiceId === invoice.id)
                            ?.allocatedAmount ?? "0"
                        }
                        onChange={(event) => setAllocation(invoice.id, event.target.value)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className={unallocated.lt(0) ? "text-red-700" : "text-sm"}>
            Payment {formatMoney(exactOrZero(total), "")} · Allocated {formatMoney(allocated, "")} ·
            Unallocated {formatMoney(unallocated, "")}
          </p>
        </>
      ) : (
        <p className="text-sm text-[var(--muted)]">Select a customer to load open invoices.</p>
      )}
      <FormActions
        cancelHref={cancelHref}
        disabled={pending}
        pendingLabel="Saving…"
        submitLabel={initial ? "Save draft" : "Create draft"}
      />
      {state.message && (
        <p aria-live="polite" className="text-sm text-red-700">
          {state.message}
        </p>
      )}
    </form>
  );
}

function exactOrZero(value: string) {
  try {
    return new Decimal(value || "0");
  } catch {
    return new Decimal(0);
  }
}
