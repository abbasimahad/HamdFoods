import Link from "next/link";
import { notFound } from "next/navigation";

import { PartyVoucherReversalForm } from "@/components/accounting/party-voucher-forms";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { formatFactoryDate } from "@/components/ui/format-datetime";
import { formatMoney } from "@/components/ui/format-money";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { hasPermission } from "@/modules/access/domain/principal";
import { getPartyVoucher } from "@/server/accounting/prisma-party-voucher-repository";
import { requirePermission } from "@/server/auth/server-guards";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const principal = await requirePermission("accounting.view");
  const voucher = await getPartyVoucher((await params).id);
  if (!voucher) notFound();
  const rows: [string, string][] = [
    ["Type", voucher.kindLabel],
    ["Date", formatFactoryDate(voucher.voucherDate)],
    ["Amount", formatMoney(voucher.amount)],
    ...(voucher.customerName
      ? [["Customer", `${voucher.customerCode} — ${voucher.customerName}`] as [string, string]]
      : []),
    ...(voucher.supplierName
      ? [["Supplier", `${voucher.supplierCode} — ${voucher.supplierName}`] as [string, string]]
      : []),
    ...(voucher.side
      ? [
          [
            "Side",
            voucher.side === "DEBIT"
              ? "Debit (receivable from the party)"
              : "Credit (payable to the party)",
          ] as [string, string],
        ]
      : []),
    ["Manual receipt no.", voucher.manualReceiptNumber ?? "—"],
    ["Remarks", voucher.remarks ?? "—"],
    ["Journal", voucher.journalNumber ?? "—"],
    ["Entered by", voucher.createdByName],
    ["Status", voucher.status],
  ];
  if (voucher.status === "REVERSED")
    rows.push(
      ["Reversed on", formatFactoryDate(voucher.reversalDate) ?? "—"],
      ["Reversed by", voucher.reversedByName ?? "—"],
      ["Reversal reason", voucher.reversalReason ?? "—"],
      ["Reversal journal", voucher.reversalJournalNumber ?? "—"],
    );
  return (
    <ResponsiveContainer>
      <PageHeader
        title={voucher.number}
        description={`${voucher.kindLabel} — ${voucher.status.toLowerCase()}.`}
        actions={
          <Link
            className="text-sm font-semibold text-[var(--accent)]"
            href={`/accounting/party-vouchers/${voucher.id}/print`}
          >
            Print voucher
          </Link>
        }
      />
      <Card className="mb-5 p-4">
        <dl className="grid gap-2 text-sm sm:grid-cols-[12rem_1fr]">
          {rows.map(([label, value]) => (
            <div className="contents" key={label}>
              <dt className="font-medium text-[var(--muted)]">{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      </Card>
      {voucher.status === "POSTED" && hasPermission(principal, "accounting.manage") ? (
        <Card className="p-4">
          <h2 className="mb-3 font-semibold">Reverse this voucher</h2>
          <PartyVoucherReversalForm id={voucher.id} />
        </Card>
      ) : null}
      <p className="mt-4 text-sm">
        <Link className="text-[var(--accent)]" href="/accounting/party-vouchers">
          Back to party vouchers
        </Link>
      </p>
    </ResponsiveContainer>
  );
}
