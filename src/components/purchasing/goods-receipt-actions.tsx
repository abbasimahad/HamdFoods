"use client";
import { useActionState, useState } from "react";
import { initialPurchasingActionState, type PurchasingAction } from "./action-state";
export function PostGoodsReceiptForm({
  action,
  id,
  billDate,
}: {
  action: PurchasingAction;
  id: string;
  /** Simplify S14: set when the user may book the supplier bill with the goods. */
  billDate?: string | undefined;
}) {
  const [state, formAction, pending] = useActionState(action, initialPurchasingActionState);
  const [withBill, setWithBill] = useState(false);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <input name="id" type="hidden" value={id} />
      {billDate ? (
        <div className="w-full space-y-2">
          <label className="flex items-center gap-2 text-sm font-medium">
            <input
              checked={withBill}
              name="withBill"
              onChange={(event) => setWithBill(event.target.checked)}
              type="checkbox"
            />
            The supplier&apos;s bill came with the goods
          </label>
          {withBill ? <BillFields billDate={billDate} /> : null}
        </div>
      ) : null}
      <button
        className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Posting..." : "Post to quality hold"}
      </button>
      {state.message && <span className="text-sm">{state.message}</span>}
    </form>
  );
}
export function CancelGoodsReceiptForm({ action, id }: { action: PurchasingAction; id: string }) {
  const [state, formAction, pending] = useActionState(action, initialPurchasingActionState);
  return (
    <form action={formAction} className="flex flex-wrap items-end gap-2">
      <input name="id" type="hidden" value={id} />
      <label className="text-sm font-medium">
        Cancellation reason
        <input
          className="mt-1 min-h-10 rounded-lg border px-3"
          minLength={3}
          name="reason"
          required
        />
      </label>
      <button
        className="min-h-10 rounded-lg border border-red-300 px-4 text-sm font-semibold text-red-700"
        disabled={pending}
        type="submit"
      >
        Cancel draft
      </button>
      {state.message && <span className="text-sm">{state.message}</span>}
    </form>
  );
}

function BillFields({ billDate }: { billDate: string }) {
  return (
    <div className="grid gap-3 sm:grid-cols-3">
      <label className="text-sm font-medium">
        Supplier bill number
        <input
          className="mt-1 block min-h-10 w-full rounded-lg border px-3"
          maxLength={120}
          name="supplierInvoiceNumber"
          required
        />
      </label>
      <label className="text-sm font-medium">
        Bill date
        <input
          className="mt-1 block min-h-10 w-full rounded-lg border px-3"
          defaultValue={billDate}
          name="invoiceDate"
          required
          type="date"
        />
      </label>
      <label className="text-sm font-medium">
        Due date (optional)
        <input
          className="mt-1 block min-h-10 w-full rounded-lg border px-3"
          name="dueDate"
          type="date"
        />
      </label>
    </div>
  );
}

/** Simplify S14: book the supplier bill straight from a checked receipt. */
export function BillGoodsReceiptForm({
  action,
  id,
  billDate,
}: {
  action: PurchasingAction;
  id: string;
  billDate: string;
}) {
  const [state, formAction, pending] = useActionState(action, initialPurchasingActionState);
  return (
    <form action={formAction} className="space-y-3">
      <input name="goodsReceiptId" type="hidden" value={id} />
      <h2 className="font-semibold">Enter the supplier bill</h2>
      <p className="text-xs text-[var(--muted)]">
        Bills everything accepted on this receipt at the purchase order rate and tax, and posts it.
        Use Purchase Invoices instead if the bill has different rates.
      </p>
      <BillFields billDate={billDate} />
      <button
        className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
        disabled={pending}
        type="submit"
      >
        {pending ? "Billing..." : "Save and post bill"}
      </button>
      {state.message && (
        <p className="text-sm" role="status">
          {state.message}
        </p>
      )}
    </form>
  );
}
