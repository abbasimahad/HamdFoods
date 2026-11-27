import Decimal from "decimal.js";
import Link from "next/link";
import type { ReactNode } from "react";

import { PageHeader } from "@/components/layout/page-header";
import { PrintButton } from "@/components/purchasing/print-button";
import { Card } from "@/components/ui/card";
import { formatFactoryDate } from "@/components/ui/format-datetime";
import { ResponsiveContainer } from "@/components/ui/responsive-container";

/**
 * ASI parity reports share one frame: a GET filter form (so every report is a bookmarkable,
 * printable URL), a print button, and a table that understands group headers, subtotals and
 * the ASI convention of showing credit balances in brackets.
 */

export type ReportFilterField =
  | { kind: "date"; name: string; label: string; value: string }
  | { kind: "text" | "number"; name: string; label: string; value: string; placeholder?: string }
  | {
      kind: "select";
      name: string;
      label: string;
      value: string;
      options: readonly { value: string; label: string }[];
      emptyLabel?: string;
    }
  | { kind: "checkbox"; name: string; label: string; checked: boolean };

export function ReportPage({
  title,
  description,
  filters,
  children,
  summary,
}: {
  title: string;
  description: string;
  filters?: readonly ReportFilterField[];
  children: ReactNode;
  summary?: ReactNode;
}) {
  return (
    <ResponsiveContainer>
      <div className="print:hidden">
        <PageHeader
          title={title}
          description={description}
          actions={
            <div className="flex gap-3">
              <Link className="text-sm font-semibold text-[var(--accent)]" href="/reports">
                All reports
              </Link>
              <PrintButton label="Print" />
            </div>
          }
        />
      </div>
      <h1 className="mb-2 hidden text-xl font-bold print:block">{title}</h1>
      {filters?.length ? <ReportFilters fields={filters} /> : null}
      {summary ? <div className="mb-4">{summary}</div> : null}
      {children}
    </ResponsiveContainer>
  );
}

export function ReportFilters({ fields }: { fields: readonly ReportFilterField[] }) {
  const control =
    "mt-1 min-h-10 w-full rounded-lg border border-[var(--control-border)] bg-white px-3 text-sm";
  return (
    <Card className="mb-4 p-4 print:hidden">
      <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6" method="get">
        {fields.map((field) =>
          field.kind === "checkbox" ? (
            <label className="flex items-end gap-2 pb-2 text-sm font-medium" key={field.name}>
              <input defaultChecked={field.checked} name={field.name} type="checkbox" value="1" />
              {field.label}
            </label>
          ) : field.kind === "select" ? (
            <label className="text-sm font-medium" key={field.name}>
              {field.label}
              <select className={control} defaultValue={field.value} name={field.name}>
                {field.emptyLabel !== undefined ? (
                  <option value="">{field.emptyLabel}</option>
                ) : null}
                {field.options.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="text-sm font-medium" key={field.name}>
              {field.label}
              <input
                className={control}
                defaultValue={field.value}
                name={field.name}
                placeholder={"placeholder" in field ? field.placeholder : undefined}
                type={field.kind === "date" ? "date" : field.kind === "number" ? "number" : "text"}
              />
            </label>
          ),
        )}
        <div className="flex items-end">
          <button className="min-h-10 w-full rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-white">
            Show report
          </button>
        </div>
      </form>
    </Card>
  );
}

export type ReportColumn = {
  key: string;
  label: string;
  /** money: 2 dp grouped; signed: money with credits (negatives) in brackets; qty: up to 3 dp. */
  format?: "text" | "money" | "signed" | "qty" | "date" | "percent";
  align?: "left" | "right";
};
export type ReportCell = string | number | Date | null | undefined;
export type ReportRow =
  | {
      kind?: "row" | undefined;
      cells: Record<string, ReportCell>;
      href?: string | undefined;
      tone?: "warning" | "muted" | undefined;
    }
  | { kind: "group"; label: string }
  | { kind: "subtotal" | "total"; label: string; cells: Record<string, ReportCell> };

export function ReportTable({
  columns,
  rows,
  empty = "No records for these filters.",
}: {
  columns: readonly ReportColumn[];
  rows: readonly ReportRow[];
  empty?: string;
}) {
  return (
    <Card className="overflow-x-auto print:overflow-visible print:border-0">
      <table className="w-full text-sm print:text-[11px]">
        <thead className="bg-[var(--surface)]">
          <tr>
            {columns.map((column) => (
              <th
                className={`whitespace-nowrap p-2 ${alignment(column) === "right" ? "text-right" : "text-left"}`}
                key={column.key}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-[var(--border)]">
          {rows.length === 0 ? (
            <tr>
              <td className="p-3 text-[var(--muted)]" colSpan={columns.length}>
                {empty}
              </td>
            </tr>
          ) : (
            rows.map((row, index) => {
              if (row.kind === "group")
                return (
                  <tr className="bg-[var(--surface)]" key={index}>
                    <td className="p-2 font-semibold" colSpan={columns.length}>
                      {row.label}
                    </td>
                  </tr>
                );
              const strong = row.kind === "subtotal" || row.kind === "total";
              const tone =
                row.kind === undefined || row.kind === "row"
                  ? row.tone === "warning"
                    ? "bg-amber-50 text-amber-900"
                    : row.tone === "muted"
                      ? "text-[var(--muted)]"
                      : ""
                  : "";
              return (
                <tr
                  className={`${strong ? "font-semibold" : ""} ${row.kind === "total" ? "border-t-2 border-[var(--ink)]" : ""} ${tone}`}
                  key={index}
                >
                  {columns.map((column, position) => {
                    const value =
                      strong && position === 0 && !(column.key in row.cells)
                        ? row.label
                        : formatCell(row.cells[column.key], column.format);
                    const href =
                      (row.kind === undefined || row.kind === "row") && position === 0
                        ? row.href
                        : undefined;
                    return (
                      <td
                        className={`whitespace-nowrap p-2 ${alignment(column) === "right" ? "text-right tabular-nums" : ""}`}
                        key={column.key}
                      >
                        {href ? (
                          <Link className="text-[var(--accent)]" href={href}>
                            {value}
                          </Link>
                        ) : (
                          value
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </Card>
  );
}

export function SummaryTiles({ items }: { items: readonly [string, string][] }) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      {items.map(([label, value]) => (
        <Card className="p-3" key={label}>
          <p className="text-xs uppercase text-[var(--muted)]">{label}</p>
          <p className="text-lg font-semibold tabular-nums">{value}</p>
        </Card>
      ))}
    </div>
  );
}

function alignment(column: ReportColumn) {
  return (
    column.align ??
    (column.format && ["money", "signed", "qty", "percent"].includes(column.format)
      ? "right"
      : "left")
  );
}

const money = new Intl.NumberFormat("en-PK", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const qty = new Intl.NumberFormat("en-PK", { maximumFractionDigits: 3 });

export function formatCell(value: ReportCell, format: ReportColumn["format"] = "text"): string {
  if (value === null || value === undefined || value === "") return "";
  if (value instanceof Date) return formatFactoryDate(value);
  if (format === "date") return formatFactoryDate(String(value)) ?? String(value);
  if (format === "text") return String(value);
  let amount: Decimal;
  try {
    amount = new Decimal(String(value));
  } catch {
    return String(value);
  }
  if (format === "qty") return qty.format(Number(amount.toDecimalPlaces(3).toFixed(3)));
  if (format === "percent") return `${amount.toDecimalPlaces(2).toFixed(2)}%`;
  const text = money.format(Number(amount.abs().toDecimalPlaces(2).toFixed(2)));
  if (format === "signed") return amount.isNegative() ? `(${text})` : text;
  return amount.isNegative() ? `-${text}` : text;
}

/** Reads a YYYY-MM-DD query value, or returns the fallback. */
export function dateParam(value: string | string[] | undefined, fallback: string) {
  const text = Array.isArray(value) ? value[0] : value;
  return text && /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : fallback;
}
export function textParam(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
}
