"use client";

import {
  createContext,
  startTransition,
  useContext,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";

import { focusNextControl } from "./searchable-select";

type Errors = Readonly<Record<string, string>>;
const FieldErrors = createContext<Errors>({});

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

/**
 * A form that checks its boxes before sending and says what is wrong in red beside each one
 * (round-10). Without it an empty required box either blocked the click with a browser bubble
 * that was easy to miss, or reached the server, where React then cleared the whole form and the
 * error sat out of sight at the bottom. Here:
 *
 * - every required, too-short or badly formatted box gets a message beside it ("Phone is
 *   needed"), the page scrolls to the first one, and a summary lists them all at the top;
 * - the form is submitted without React's automatic reset, so a refusal keeps what was typed;
 * - when the server refuses, its message is scrolled into view.
 *
 * Boxes show their message through <FieldError name="..." />; boxes without one are still
 * listed in the summary.
 */
export function ValidatedForm({
  action,
  children,
  className = "",
  serverMessage,
  serverOk,
}: {
  action: (formData: FormData) => void;
  children: ReactNode;
  className?: string;
  /** The last server answer, so a refusal can be scrolled into view. */
  serverMessage?: string | undefined;
  serverOk?: boolean | undefined;
}) {
  const ref = useRef<HTMLFormElement>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [summary, setSummary] = useState<readonly string[]>([]);
  useEffect(() => {
    if (!serverMessage || serverOk) return;
    ref.current
      ?.querySelector('[role="alert"]')
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [serverMessage, serverOk]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const next: Record<string, string> = {};
    const messages: string[] = [];
    let first: Control | null = null;
    for (const element of Array.from(form.elements)) {
      if (!isControl(element) || element.disabled || element.type === "hidden") continue;
      element.removeAttribute("aria-invalid");
      const message = problem(element);
      if (!message) continue;
      element.setAttribute("aria-invalid", "true");
      const key = element.name || element.dataset.field || element.id;
      if (key && !next[key]) next[key] = message;
      messages.push(message);
      first ??= element;
    }
    setErrors(next);
    setSummary(messages);
    if (first) {
      first.scrollIntoView({ behavior: "smooth", block: "center" });
      first.focus({ preventScroll: true });
      return;
    }
    const data = new FormData(form);
    startTransition(() => action(data));
  }
  function clear(event: FormEvent<HTMLFormElement>) {
    const target = event.target;
    if (!isControl(target) || !target.hasAttribute("aria-invalid")) return;
    if (problem(target)) return;
    target.removeAttribute("aria-invalid");
    const key = target.name || target.dataset.field || target.id;
    setErrors((current) => {
      if (!key || !current[key]) return current;
      const rest = { ...current };
      delete rest[key];
      return rest;
    });
  }
  return (
    <FieldErrors.Provider value={errors}>
      <form
        className={className}
        noValidate
        onInput={clear}
        onKeyDown={(event) => {
          // Round-10: Enter moves to the next box, as in the old software, instead of saving
          // half a form. Save with the button (or Enter on the button itself).
          const target = event.target;
          if (
            event.key === "Enter" &&
            target instanceof HTMLInputElement &&
            target.type !== "submit" &&
            target.getAttribute("role") !== "combobox"
          ) {
            event.preventDefault();
            focusNextControl(target);
          }
        }}
        onSubmit={submit}
        ref={ref}
      >
        {summary.length ? (
          <div
            className="col-span-full rounded-lg border border-[var(--danger-border)] bg-[var(--danger-surface)] px-3 py-2 text-sm text-[var(--danger-ink)]"
            role="alert"
          >
            <p className="font-semibold">Please fix {summary.length === 1 ? "this" : "these"}:</p>
            <ul className="list-disc pl-5">
              {[...new Set(summary)].map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          </div>
        ) : null}
        {children}
      </form>
    </FieldErrors.Provider>
  );
}

/** The red message beside one box, when that box is wrong. */
export function FieldError({ name }: { name: string }) {
  const message = useContext(FieldErrors)[name];
  return message ? (
    <span className="mt-1 block text-sm font-normal text-red-700" role="alert">
      {message}
    </span>
  ) : null;
}

function isControl(element: unknown): element is Control {
  return (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  );
}

/** A plain-words message for what is wrong with a box, or null when it is fine. */
export function problem(element: Control): string | null {
  const label = labelOf(element);
  const value = element.value.trim();
  const required = element.required;
  if (required && !value)
    return element instanceof HTMLSelectElement ? `Choose ${article(label)}` : `${label} is needed`;
  if (!value) return null;
  const min = "minLength" in element && element.minLength > 0 ? element.minLength : 0;
  if (min && value.length < min) return `${label} needs at least ${min} letters`;
  if (element instanceof HTMLInputElement) {
    if (element.type === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))
      return `Enter a valid email for ${label.toLowerCase()}`;
    if (element.type === "number") {
      const number = Number(value);
      if (!Number.isFinite(number)) return `${label} must be a number`;
      if (element.min !== "" && number < Number(element.min))
        return `${label} cannot be below ${element.min}`;
    }
  }
  return null;
}

function labelOf(element: Control) {
  const explicit = element.dataset.label ?? element.getAttribute("aria-label");
  if (explicit) return explicit;
  const label =
    element.closest("label") ??
    (element.id ? document.querySelector(`label[for="${element.id}"]`) : null);
  const text = label
    ? Array.from(label.childNodes).find((node) => node.nodeType === Node.TEXT_NODE)?.textContent
    : null;
  return (text ?? label?.textContent ?? element.name ?? "This box").trim() || "This box";
}

function article(label: string) {
  return /^[aeiou]/i.test(label) ? `an ${label.toLowerCase()}` : `a ${label.toLowerCase()}`;
}
