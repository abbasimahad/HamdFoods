"use client";
import { useActionState, useState } from "react";
import Link from "next/link";
import type { SalesMasterRecord } from "@/modules/sales/application/contracts";
import { initialSalesActionState, type SalesAction } from "./action-state";
export function SalesMasterForm({
  action,
  initial,
  areas,
  kind,
}: {
  action: SalesAction;
  initial?:
    (SalesMasterRecord & { areaId?: string; scope?: "LOCAL" | "UPCOUNTRY" | null }) | undefined;
  areas?: readonly SalesMasterRecord[];
  kind: "group" | "area" | "route";
}) {
  const [state, formAction, pending] = useActionState(action, initialSalesActionState);
  const [areaId, setAreaId] = useState(initial?.areaId ?? "");
  const label = kind === "group" ? "Customer group" : kind === "area" ? "Area" : "Route";
  if (kind === "route" && (areas?.length ?? 0) === 0) {
    return (
      <p
        className="rounded-lg bg-[var(--warning-surface)] p-4 text-sm text-[var(--warning-ink)] md:col-span-2"
        role="alert"
      >
        A route must be assigned to a sales area, and no sales area exists yet. Create one on the{" "}
        <Link className="font-semibold underline underline-offset-4" href="/sales/areas">
          Sales Areas
        </Link>{" "}
        page first, then return here to create the route.
      </p>
    );
  }
  return (
    <form action={formAction} className="grid gap-3 md:grid-cols-2">
      {initial && <input name="id" type="hidden" value={initial.id} />}
      <Field name="code" label={`${label} code`} defaultValue={initial?.code} required />
      <Field name="name" label={`${label} name`} defaultValue={initial?.name} required />
      {kind === "area" && (
        <label className="text-sm font-medium">
          Local / upcountry
          <select
            className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
            defaultValue={initial?.scope ?? ""}
            name="scope"
          >
            <option value="">Not set</option>
            <option value="LOCAL">Local</option>
            <option value="UPCOUNTRY">Upcountry</option>
          </select>
        </label>
      )}
      {kind === "route" && (
        <label className="text-sm font-medium">
          Area
          <select
            className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
            name="areaId"
            onChange={(event) => setAreaId(event.target.value)}
            required
            value={areaId}
          >
            <option value="">Select area</option>
            {areas?.map((area) => (
              <option key={area.id} value={area.id}>
                {area.code} — {area.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="text-sm font-medium md:col-span-2">
        Description
        <textarea
          className="mt-1 min-h-20 w-full rounded-lg border border-[var(--border)] px-3 py-2"
          defaultValue={initial?.description ?? ""}
          name="description"
        />
      </label>
      <div className="md:col-span-2">
        <button
          className="min-h-11 rounded-lg bg-[var(--accent)] px-4 font-semibold text-white disabled:opacity-60"
          disabled={pending}
          type="submit"
        >
          {pending
            ? "Saving..."
            : initial
              ? `Save ${label.toLowerCase()}`
              : `Create ${label.toLowerCase()}`}
        </button>
        {state.message && (
          <span className="ml-3 text-sm" role="status">
            {state.message}
          </span>
        )}
      </div>
    </form>
  );
}
function Field({
  name,
  label,
  defaultValue,
  required = false,
}: {
  name: string;
  label: string;
  defaultValue: string | undefined;
  required?: boolean;
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <input
        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
        defaultValue={defaultValue}
        name={name}
        required={required}
      />
    </label>
  );
}
