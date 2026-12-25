"use client";

import { useActionState, useEffect, useRef, useState } from "react";

import { ActionFeedback } from "./action-feedback";

type Result = { ok: boolean; message: string };

/**
 * A Cancel / Reverse button that asks for its reason in a pop-up when it is pressed, instead of a
 * small reason box beside it that silently blocks the click while empty. The server's answer is
 * shown in the pop-up; on success it closes and the page refreshes with the new status.
 */
export function ReasonActionButton({
  action,
  hidden,
  label,
  title,
  confirmLabel,
  danger = true,
  className = "",
}: {
  /** Any server action that answers { ok, message }; its previous-state argument is unused. */
  action: (state: never, form: FormData) => Promise<Result>;
  /** Fields sent with the reason, e.g. { id }. */
  hidden: Record<string, string>;
  label: string;
  title?: string;
  confirmLabel?: string;
  danger?: boolean;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [state, formAction, pending] = useActionState(
    action as (state: Result | undefined, form: FormData) => Promise<Result>,
    undefined,
  );
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (state?.ok) dialog.current?.close();
  }, [state]);
  return (
    <>
      <button
        className={
          className ||
          `rounded-lg border px-4 py-2 text-sm font-semibold ${danger ? "border-red-300 text-red-700" : ""}`
        }
        onClick={() => {
          setError("");
          dialog.current?.showModal();
        }}
        type="button"
      >
        {label}
      </button>
      {state?.ok ? <ActionFeedback className="mt-2" message={state.message} ok /> : null}
      <dialog
        aria-label={title ?? label}
        className="w-full max-w-md rounded-xl border border-[var(--border)] p-0 backdrop:bg-black/40"
        ref={dialog}
      >
        <form
          action={formAction}
          className="space-y-3 p-5"
          onSubmit={(event) => {
            if (reason.trim().length < 3) {
              event.preventDefault();
              setError("Write a reason of at least 3 letters.");
            }
          }}
        >
          <h2 className="font-semibold">{title ?? label}</h2>
          {Object.entries(hidden).map(([name, value]) => (
            <input key={name} name={name} type="hidden" value={value} />
          ))}
          <label className="block text-sm font-medium">
            Reason
            <textarea
              autoFocus
              className="mt-1 block min-h-20 w-full rounded-lg border border-[var(--control-border)] px-3 py-2"
              maxLength={1000}
              name="reason"
              onChange={(event) => {
                setReason(event.target.value);
                setError("");
              }}
              value={reason}
            />
          </label>
          {error ? <ActionFeedback message={error} /> : null}
          {state && !state.ok ? <ActionFeedback message={state.message} /> : null}
          <div className="flex justify-end gap-3">
            <button
              className="rounded-lg border px-4 py-2 text-sm"
              onClick={() => dialog.current?.close()}
              type="button"
            >
              Keep it
            </button>
            <button
              className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60"
              disabled={pending}
            >
              {pending ? "Working..." : (confirmLabel ?? label)}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
