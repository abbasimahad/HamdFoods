"use client";

import { useRouter } from "next/navigation";
import { startTransition, useActionState, useEffect, useState } from "react";

import {
  reversePartyVoucherAction,
  savePartyVoucherAction,
} from "@/app/(erp)/accounting/party-vouchers/actions";
import { ActionFeedback } from "@/components/ui/action-feedback";
import { FormActions } from "@/components/ui/form-actions";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  PARTY_VOUCHER_KIND_LABELS,
  PARTY_VOUCHER_KINDS,
  type PartyVoucherKind,
} from "@/modules/accounting/domain/party-vouchers";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

type Party = { id: string; code: string; name: string; city: string | null };

const field = "mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-white px-3";

const KIND_HELP: Record<PartyVoucherKind, string> = {
  CUSTOMER_OPENING_BALANCE:
    "The customer's balance brought over from the old software. Debit = the customer owes us; credit = the customer has paid in advance.",
  SUPPLIER_OPENING_BALANCE:
    "The supplier's balance brought over from the old software. Credit = we owe the supplier; debit = we paid the supplier in advance.",
  CUSTOMER_PAID_SUPPLIER:
    "A customer paid one of our suppliers directly for us. It reduces what the customer owes us and what we owe the supplier. No cash moves through our books.",
};

export function PartyVoucherForm({
  customers,
  suppliers,
  initialKind,
}: {
  customers: readonly Party[];
  suppliers: readonly Party[];
  initialKind?: PartyVoucherKind | undefined;
}) {
  const router = useRouter();
  const [state, action] = useActionState(savePartyVoucherAction, undefined);
  const [kind, setKind] = useState<PartyVoucherKind>(initialKind ?? "CUSTOMER_PAID_SUPPLIER");
  const [customerId, setCustomerId] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [formKey, setFormKey] = useState(0);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok) {
      setCustomerId("");
      setSupplierId("");
      setFormKey((value) => value + 1);
    }
  }
  useEffect(() => {
    if (state?.ok) router.refresh();
  }, [state, router]);
  const options = (rows: readonly Party[]) =>
    rows.map((row) => ({
      value: row.id,
      label: `${row.code} — ${row.name}${row.city ? `, ${row.city}` : ""}`,
      keywords: `${row.code} ${row.name} ${row.city ?? ""}`,
    }));
  const needsCustomer = kind !== "SUPPLIER_OPENING_BALANCE";
  const needsSupplier = kind !== "CUSTOMER_OPENING_BALANCE";
  return (
    <form
      className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"
      key={formKey}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <label className="text-sm font-medium">
        Voucher type
        <select
          className={field}
          name="kind"
          onChange={(event) => setKind(event.target.value as PartyVoucherKind)}
          value={kind}
        >
          {PARTY_VOUCHER_KINDS.map((value) => (
            <option key={value} value={value}>
              {PARTY_VOUCHER_KIND_LABELS[value]}
            </option>
          ))}
        </select>
      </label>
      <label className="text-sm font-medium">
        Date
        <input
          className={field}
          defaultValue={todayInFactoryTimeZone()}
          name="voucherDate"
          required
          type="date"
        />
      </label>
      <label className="text-sm font-medium">
        Amount (Rs)
        <input className={field} inputMode="decimal" name="amount" placeholder="0.00" required />
      </label>
      <p className="text-sm text-[var(--muted)] md:col-span-2 xl:col-span-3">{KIND_HELP[kind]}</p>
      {needsCustomer ? (
        <SearchableSelect
          label={kind === "CUSTOMER_PAID_SUPPLIER" ? "Customer who paid" : "Customer"}
          name="customerId"
          onValueChange={setCustomerId}
          options={options(customers)}
          value={customerId}
        />
      ) : null}
      {needsSupplier ? (
        <SearchableSelect
          label={kind === "CUSTOMER_PAID_SUPPLIER" ? "Supplier who was paid" : "Supplier"}
          name="supplierId"
          onValueChange={setSupplierId}
          options={options(suppliers)}
          value={supplierId}
        />
      ) : null}
      {kind !== "CUSTOMER_PAID_SUPPLIER" ? (
        <label className="text-sm font-medium">
          Balance side
          <select
            className={field}
            defaultValue={kind === "CUSTOMER_OPENING_BALANCE" ? "DEBIT" : "CREDIT"}
            name="side"
          >
            {kind === "CUSTOMER_OPENING_BALANCE" ? (
              <>
                <option value="DEBIT">Debit: customer owes us</option>
                <option value="CREDIT">Credit: customer paid in advance</option>
              </>
            ) : (
              <>
                <option value="CREDIT">Credit: we owe the supplier</option>
                <option value="DEBIT">Debit: we paid the supplier in advance</option>
              </>
            )}
          </select>
        </label>
      ) : (
        <label className="text-sm font-medium">
          Manual receipt no. (receipt book)
          <input className={field} maxLength={40} name="manualReceiptNumber" />
        </label>
      )}
      <label className="text-sm font-medium md:col-span-2 xl:col-span-3">
        Remarks
        <input
          className={field}
          maxLength={1000}
          name="remarks"
          placeholder={
            kind === "CUSTOMER_PAID_SUPPLIER" ? "e.g. Bilal Trader payment to Shahbaz Pet" : ""
          }
        />
      </label>
      <div className="md:col-span-2 xl:col-span-3">
        <FormActions pendingLabel="Posting..." submitLabel="Post voucher" />
        <ActionFeedback className="mt-3" message={state?.message} ok={state?.ok ?? false} />
      </div>
    </form>
  );
}

export function PartyVoucherReversalForm({ id }: { id: string }) {
  const router = useRouter();
  const [state, action] = useActionState(reversePartyVoucherAction, undefined);
  useEffect(() => {
    if (state?.ok) router.refresh();
  }, [state, router]);
  return (
    <form
      className="grid gap-3 md:grid-cols-3"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <input name="id" type="hidden" value={id} />
      <label className="text-sm font-medium">
        Reversal date
        <input
          className={field}
          defaultValue={todayInFactoryTimeZone()}
          name="reversalDate"
          required
          type="date"
        />
      </label>
      <label className="text-sm font-medium md:col-span-2">
        Reason
        <input className={field} maxLength={1000} name="reason" required />
      </label>
      <div className="md:col-span-3">
        <FormActions pendingLabel="Reversing..." submitLabel="Reverse voucher" />
        <ActionFeedback className="mt-3" message={state?.message} ok={state?.ok ?? false} />
      </div>
    </form>
  );
}
