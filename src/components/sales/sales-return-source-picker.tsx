"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";

import type { SalesReturnReferences } from "@/modules/sales/application/sales-return-contracts";

type ReturnType = "INVOICED_RETURN" | "DISPATCH_REFUSAL";

/**
 * Round-10: choosing what is being returned loads its lines in place. The old "Load source"
 * form reloaded the page (and sent an empty dispatch), and asked staff to type the dispatch id
 * into the web address when an invoice had several dispatches. Now the invoice's dispatches
 * are a dropdown, picked automatically when there is only one.
 */
export function SalesReturnSourcePicker({
  references,
  type,
  source,
  dispatch,
}: {
  references: SalesReturnReferences;
  type: ReturnType;
  source: string;
  dispatch: string;
}) {
  const router = useRouter();
  const [loading, startTransition] = useTransition();
  const invoice = references.invoices.find((candidate) => candidate.id === source);
  const go = (next: { type: ReturnType; source: string; dispatch: string }) => {
    const params = new URLSearchParams({ type: next.type });
    if (next.source) params.set("source", next.source);
    if (next.dispatch) params.set("dispatch", next.dispatch);
    startTransition(() => router.push(`/sales/returns/new?${params}`, { scroll: false }));
  };
  const field =
    "mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-white px-3";
  return (
    <div className="grid gap-3 md:grid-cols-3" aria-busy={loading}>
      <label className="text-sm font-medium">
        What is coming back
        <select
          className={field}
          onChange={(event) =>
            go({ type: event.target.value as ReturnType, source: "", dispatch: "" })
          }
          value={type}
        >
          <option value="INVOICED_RETURN">Return of invoiced goods (customer credit)</option>
          <option value="DISPATCH_REFUSAL">Refused at delivery, before the invoice</option>
        </select>
      </label>
      <label className="text-sm font-medium">
        {type === "INVOICED_RETURN" ? "Invoice" : "Dispatch (gate pass)"}
        <select
          className={field}
          onChange={(event) => {
            const chosen = references.invoices.find((row) => row.id === event.target.value);
            go({
              type,
              source: event.target.value,
              dispatch: chosen?.dispatches.length === 1 ? chosen.dispatches[0]!.id : "",
            });
          }}
          value={source}
        >
          <option value="">Choose…</option>
          {type === "INVOICED_RETURN"
            ? references.invoices.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.number} — {row.customerName}
                </option>
              ))
            : references.dispatches.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.number} — {row.customerName}
                </option>
              ))}
        </select>
      </label>
      {type === "INVOICED_RETURN" && invoice ? (
        <label className="text-sm font-medium">
          Dispatch on this invoice
          <select
            className={field}
            onChange={(event) => go({ type, source, dispatch: event.target.value })}
            value={dispatch}
          >
            {invoice.dispatches.length > 1 ? <option value="">Choose the dispatch…</option> : null}
            {invoice.dispatches.map((row) => (
              <option key={row.id} value={row.id}>
                {row.number}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {loading ? (
        <p className="text-sm text-[var(--muted)] md:col-span-3" role="status">
          Loading the lines…
        </p>
      ) : null}
    </div>
  );
}
