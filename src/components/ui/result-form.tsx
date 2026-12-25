"use client";

import { useActionState, type ReactNode } from "react";

import { ActionFeedback } from "./action-feedback";

type Result = { ok: boolean; message: string };

/**
 * A server-action form that always shows what happened. Pages that post a plain
 * `form action={...}` lose the action's result, so a refusal (a missing reason, a blocked
 * posting) looks like a dead button. This shows the server's message beside the form.
 */
export function ResultForm({
  action,
  children,
  className = "",
}: {
  action: (state: Result, form: FormData) => Promise<Result>;
  children: ReactNode;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false, message: "" });
  return (
    <form action={formAction} className={className} aria-busy={pending}>
      <fieldset className="contents" disabled={pending}>
        {children}
      </fieldset>
      {state.message ? (
        <ActionFeedback className="mt-2 basis-full" message={state.message} ok={state.ok} />
      ) : null}
    </form>
  );
}
