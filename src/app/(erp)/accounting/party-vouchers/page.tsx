import Link from "next/link";

import { PartyVoucherForm } from "@/components/accounting/party-voucher-forms";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { formatFactoryDate } from "@/components/ui/format-datetime";
import { formatMoney } from "@/components/ui/format-money";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { hasPermission } from "@/modules/access/domain/principal";
import {
  PARTY_VOUCHER_KIND_LABELS,
  PARTY_VOUCHER_KINDS,
  type PartyVoucherKind,
} from "@/modules/accounting/domain/party-vouchers";
import {
  listPartyVouchers,
  partyVoucherFormOptions,
} from "@/server/accounting/prisma-party-voucher-repository";
import { requirePermission } from "@/server/auth/server-guards";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; q?: string }>;
}) {
  const principal = await requirePermission("accounting.view");
  const params = await searchParams;
  const kind = PARTY_VOUCHER_KINDS.includes(params.kind as PartyVoucherKind)
    ? (params.kind as PartyVoucherKind)
    : undefined;
  const canManage = hasPermission(principal, "accounting.manage");
  const [rows, options] = await Promise.all([
    listPartyVouchers({ kind, query: params.q }),
    canManage ? partyVoucherFormOptions() : Promise.resolve(null),
  ]);
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Party Vouchers"
        description="Customer and supplier opening balances, and customers paying our suppliers directly. Each voucher posts immediately and is corrected only by reversal."
      />
      {options ? (
        <Card className="mb-5 p-4">
          <h2 className="mb-3 font-semibold">New voucher</h2>
          <PartyVoucherForm
            customers={options.customers}
            initialKind={kind}
            suppliers={options.suppliers}
          />
        </Card>
      ) : null}
      <Card className="mb-4 p-4">
        <form className="grid gap-3 sm:grid-cols-3" method="get">
          <label className="text-sm font-medium">
            Type
            <select
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-white px-3"
              defaultValue={kind ?? ""}
              name="kind"
            >
              <option value="">All types</option>
              {PARTY_VOUCHER_KINDS.map((value) => (
                <option key={value} value={value}>
                  {PARTY_VOUCHER_KIND_LABELS[value]}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm font-medium">
            Search
            <input
              className="mt-1 min-h-11 w-full rounded-lg border border-[var(--control-border)] bg-white px-3"
              defaultValue={params.q ?? ""}
              name="q"
              placeholder="Number, party, receipt no., remarks"
            />
          </label>
          <div className="flex items-end">
            <button className="min-h-11 rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-white">
              Apply filters
            </button>
          </div>
        </form>
      </Card>
      <Card className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr>
              {[
                "Voucher",
                "Date",
                "Type",
                "Customer",
                "Supplier",
                "Side",
                "Amount",
                "Receipt no.",
                "Status",
              ].map((heading) => (
                <th className="p-3 text-left" key={heading}>
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.length ? (
              rows.map((row) => (
                <tr key={row.id}>
                  <td className="p-3">
                    <Link
                      className="font-medium text-[var(--accent)]"
                      href={`/accounting/party-vouchers/${row.id}`}
                    >
                      {row.number}
                    </Link>
                  </td>
                  <td className="p-3">{formatFactoryDate(row.voucherDate)}</td>
                  <td className="p-3">{row.kindLabel}</td>
                  <td className="p-3">{row.customerName ?? "—"}</td>
                  <td className="p-3">{row.supplierName ?? "—"}</td>
                  <td className="p-3">{row.side ? row.side.toLowerCase() : "—"}</td>
                  <td className="p-3 text-right">{formatMoney(row.amount, "")}</td>
                  <td className="p-3">{row.manualReceiptNumber ?? "—"}</td>
                  <td className="p-3">{row.status}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td className="p-3 text-[var(--muted)]" colSpan={9}>
                  No party vouchers match these filters.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>
    </ResponsiveContainer>
  );
}
