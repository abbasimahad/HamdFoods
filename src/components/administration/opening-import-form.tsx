"use client";

import { useActionState, useState } from "react";

import type { OpeningImportReport } from "@/server/administration/asi-opening-import";

type Action = (
  state: OpeningImportReport | null,
  form: FormData,
) => Promise<OpeningImportReport | null>;

const SAMPLES = {
  CUSTOMERS: "Code,Balance\nC-001,15000\nC-002,-2500",
  SUPPLIERS: "Code,Balance\nS-001,42000\nS-002,-1000",
  STOCK:
    "Item Code,Warehouse,Quantity,Unit,Unit Cost\nRM-001,MAIN,250,KG,310\nFG-001,MAIN,480,PCS,55",
} as const;

const HELP = {
  CUSTOMERS:
    "Code and Balance columns. A positive balance is owed to you; a minus sign (or Cr) is an advance the customer paid.",
  SUPPLIERS:
    "Code and Balance columns. A positive balance is owed to the supplier; a minus sign (or Dr) is an advance you paid.",
  STOCK:
    "Item Code, Warehouse, Quantity, Unit (KG, G, L, ML or PCS) and Unit Cost (per that unit).",
} as const;

/** Simplify S15: upload or paste the A.S.I export, check it, then import it. */
export function OpeningImportForm({
  action,
  kinds,
  today,
}: {
  action: Action;
  kinds: readonly (keyof typeof SAMPLES)[];
  today: string;
}) {
  const [report, formAction, pending] = useActionState(action, null);
  const [kind, setKind] = useState<keyof typeof SAMPLES>(kinds[0] ?? "CUSTOMERS");
  return (
    <form action={formAction} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <label className="text-sm font-medium">
          What to import
          <select
            className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3"
            name="kind"
            onChange={(event) => setKind(event.target.value as keyof typeof SAMPLES)}
            value={kind}
          >
            {kinds.map((value) => (
              <option key={value} value={value}>
                {value === "CUSTOMERS"
                  ? "Customer balances"
                  : value === "SUPPLIERS"
                    ? "Supplier balances"
                    : "Opening stock"}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm font-medium">
          Opening date
          <input
            className="mt-1 block min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
            defaultValue={today}
            name="openingDate"
            required
            type="date"
          />
        </label>
        <label className="text-sm font-medium">
          Exported file (CSV)
          <input
            accept=".csv,.txt,text/csv,text/plain"
            className="mt-1 block min-h-11 w-full text-sm"
            name="file"
            type="file"
          />
        </label>
      </div>
      <p className="text-xs text-[var(--muted)]">
        {HELP[kind]} Save the A.S.I report from Excel as CSV, or copy the rows (with the heading
        row) and paste them below.
      </p>
      <label className="block text-sm font-medium">
        Or paste the rows
        <textarea
          className="mt-1 block min-h-40 w-full rounded-lg border border-[var(--border)] p-3 font-mono text-xs"
          name="text"
          placeholder={SAMPLES[kind]}
        />
      </label>
      <div className="flex flex-wrap gap-3">
        <button
          className="min-h-11 rounded-lg border border-[var(--border)] px-5 font-semibold disabled:opacity-60"
          disabled={pending}
          name="intent"
          type="submit"
          value="check"
        >
          {pending ? "Working..." : "Check"}
        </button>
        <button
          className="min-h-11 rounded-lg bg-[var(--accent)] px-5 font-semibold text-white disabled:opacity-60"
          disabled={pending}
          name="intent"
          type="submit"
          value="import"
        >
          Import
        </button>
      </div>
      {report ? <Report report={report} /> : null}
    </form>
  );
}

function Report({ report }: { report: OpeningImportReport }) {
  const summary = report.committed
    ? `${report.imported} of ${report.ready} row(s) imported.`
    : report.problems.length
      ? `Nothing was imported. Fix the ${report.problems.length} problem(s) below and try again.`
      : `${report.ready} row(s) are ready. Press Import to post them.`;
  return (
    <div className="space-y-2 rounded-lg border border-[var(--border)] p-4" role="status">
      <p className="text-sm font-semibold">{summary}</p>
      {report.problems.length ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-red-700">
          {report.problems.map((problem, index) => (
            <li key={`${problem.line}-${index}`}>
              {problem.line > 0 ? `Row ${problem.line}: ` : ""}
              {problem.message}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
