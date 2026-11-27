"use client";

import { useActionState, useState } from "react";

import {
  assignExpenseGroupAction,
  saveExpenseGroupAction,
  setExpenseGroupActiveAction,
} from "@/app/(erp)/accounting/expense-groups/actions";
import { ActionFeedback } from "@/components/ui/action-feedback";

const field = "mt-1 min-h-10 w-full rounded-lg border border-[var(--control-border)] bg-white px-3";

export type ExpenseGroupRow = {
  id: string;
  code: string;
  name: string;
  budgetPercent: string | null;
  active: boolean;
};

export function ExpenseGroupForm({ initial }: { initial?: ExpenseGroupRow }) {
  const [state, action, pending] = useActionState(saveExpenseGroupAction, undefined);
  const [key, setKey] = useState(0);
  const [seen, setSeen] = useState(state);
  if (state !== seen) {
    setSeen(state);
    if (state?.ok && !initial) setKey((value) => value + 1);
  }
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-4" key={key}>
      {initial ? <input name="id" type="hidden" value={initial.id} /> : null}
      <label className="text-sm font-medium">
        Code
        <input
          className={field}
          defaultValue={initial?.code ?? ""}
          maxLength={30}
          name="code"
          required
        />
      </label>
      <label className="text-sm font-medium sm:col-span-2">
        Name
        <input
          className={field}
          defaultValue={initial?.name ?? ""}
          maxLength={160}
          name="name"
          required
        />
      </label>
      <label className="text-sm font-medium">
        Budget % of net sales
        <input
          className={field}
          defaultValue={initial?.budgetPercent ? String(Number(initial.budgetPercent)) : ""}
          inputMode="decimal"
          name="budgetPercent"
          placeholder="e.g. 3"
        />
      </label>
      <div className="flex items-center gap-3 sm:col-span-4">
        <button
          className="min-h-10 rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-60"
          disabled={pending}
        >
          {initial ? "Save changes" : "Add expense group"}
        </button>
        <ActionFeedback message={state?.message} ok={state?.ok ?? false} />
      </div>
    </form>
  );
}

export function ExpenseGroupStatusForm({ id, active }: { id: string; active: boolean }) {
  const [state, action, pending] = useActionState(setExpenseGroupActiveAction, undefined);
  return (
    <form action={action}>
      <input name="id" type="hidden" value={id} />
      <input name="active" type="hidden" value={String(!active)} />
      <button className="text-sm text-[var(--accent)]" disabled={pending}>
        {active ? "Deactivate" : "Reactivate"}
      </button>
      {state && !state.ok ? (
        <span className="ml-2 text-xs text-red-700">{state.message}</span>
      ) : null}
    </form>
  );
}

export function ExpenseAccountGroupForm({
  accountId,
  expenseGroupId,
  groups,
}: {
  accountId: string;
  expenseGroupId: string | null;
  groups: readonly ExpenseGroupRow[];
}) {
  const [state, action, pending] = useActionState(assignExpenseGroupAction, undefined);
  return (
    <form action={action} className="flex items-center gap-2">
      <input name="accountId" type="hidden" value={accountId} />
      <select
        aria-label="Expense group"
        className="min-h-9 rounded-lg border border-[var(--control-border)] bg-white px-2 text-sm"
        defaultValue={expenseGroupId ?? ""}
        name="expenseGroupId"
      >
        <option value="">No group</option>
        {groups
          .filter((group) => group.active || group.id === expenseGroupId)
          .map((group) => (
            <option key={group.id} value={group.id}>
              {group.code} — {group.name}
            </option>
          ))}
      </select>
      <button className="text-sm text-[var(--accent)]" disabled={pending}>
        Save
      </button>
      {state ? (
        <span className={`text-xs ${state.ok ? "text-green-700" : "text-red-700"}`}>
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
