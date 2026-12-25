"use client";

import { useActionState } from "react";
import { ActionFeedback } from "@/components/ui/action-feedback";
import { FormActions } from "@/components/ui/form-actions";
import { FieldError, ValidatedForm } from "@/components/ui/validated-form";

import type { SupplierRecord } from "@/modules/purchasing/application/contracts";

import { initialPurchasingActionState, type PurchasingAction } from "./action-state";

export function SupplierForm({
  action,
  initial,
}: {
  action: PurchasingAction;
  initial?: SupplierRecord;
}) {
  const [state, formAction, pending] = useActionState(action, initialPurchasingActionState);
  return (
    <ValidatedForm
      action={formAction}
      className="grid gap-3 md:grid-cols-2 xl:grid-cols-3"
      serverMessage={state.message}
      serverOk={state.ok}
    >
      {initial && <input name="id" type="hidden" value={initial.id} />}
      <Field
        name="code"
        label="Supplier code"
        defaultValue={initial?.code}
        minLength={2}
        required
      />
      <Field
        name="name"
        label="Business name"
        defaultValue={initial?.name}
        minLength={2}
        required
      />
      <Field
        name="contactPerson"
        label="Contact person"
        defaultValue={initial?.contactPerson}
        minLength={2}
        required
      />
      <Field name="phone" label="Phone" defaultValue={initial?.phone} minLength={5} required />
      <Field
        name="secondaryPhone"
        label="Secondary phone"
        defaultValue={initial?.secondaryPhone ?? ""}
      />
      <Field name="email" label="Email" type="email" defaultValue={initial?.email ?? ""} />
      <Field name="city" label="City" defaultValue={initial?.city} minLength={2} required />
      <Field
        name="taxRegistrationNo"
        label="Tax / registration no."
        defaultValue={initial?.taxRegistrationNo ?? ""}
      />
      <Field
        name="paymentTermsDays"
        label="Payment terms (days)"
        type="number"
        defaultValue={initial?.paymentTermsDays?.toString() ?? ""}
      />
      <label className="flex items-start gap-2 text-sm font-medium md:col-span-2 xl:col-span-3">
        <input
          className="mt-1"
          defaultChecked={initial?.acceptOnReceipt ?? false}
          name="acceptOnReceipt"
          type="checkbox"
        />
        <span>
          Accept on receipt (trusted supplier)
          <span className="block font-normal text-[var(--muted)]">
            Goods from this supplier are accepted in full when the receipt is posted, with no
            separate quality check. Leave off for suppliers whose goods must be checked.
          </span>
        </span>
      </label>
      <label className="text-sm font-medium md:col-span-2 xl:col-span-3">
        Address
        <textarea
          className="mt-1 min-h-20 w-full rounded-lg border border-[var(--border)] px-3 py-2"
          defaultValue={initial?.address}
          minLength={5}
          name="address"
          required
        />
        <FieldError name="address" />
      </label>
      <label className="text-sm font-medium md:col-span-2 xl:col-span-3">
        Notes
        <textarea
          className="mt-1 min-h-20 w-full rounded-lg border border-[var(--border)] px-3 py-2"
          defaultValue={initial?.notes ?? ""}
          name="notes"
        />
      </label>
      <FormActions
        className="md:col-span-2 xl:col-span-3"
        disabled={pending}
        onCancel={(event) => event.currentTarget.form?.reset()}
        pendingLabel="Saving…"
        submitLabel={initial ? "Save supplier" : "Create supplier"}
      />
      <ActionFeedback
        className="md:col-span-2 xl:col-span-3"
        message={state.message}
        ok={state.ok}
      />
    </ValidatedForm>
  );
}

function Field({
  name,
  label,
  defaultValue,
  type = "text",
  required = false,
  minLength,
}: {
  name: string;
  label: string;
  defaultValue?: string | undefined;
  type?: string;
  required?: boolean;
  minLength?: number;
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <input
        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
        defaultValue={defaultValue}
        name={name}
        required={required}
        type={type}
        min={type === "number" ? 0 : undefined}
        minLength={minLength}
      />
      <FieldError name={name} />
    </label>
  );
}
