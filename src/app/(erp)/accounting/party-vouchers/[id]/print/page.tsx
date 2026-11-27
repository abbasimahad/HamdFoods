import { notFound } from "next/navigation";

import { PrintCompanyHeader } from "@/components/administration/print-company-header";
import { PrintButton } from "@/components/purchasing/print-button";
import { formatDocumentDate, formatMoney } from "@/components/ui/format-money";
import { PrismaCompanyProfileRepository } from "@/server/administration/prisma-company-profile-repository";
import { getPartyVoucher } from "@/server/accounting/prisma-party-voucher-repository";
import { requirePermission } from "@/server/auth/server-guards";

export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  await requirePermission("accounting.view");
  const [voucher, companyProfile] = await Promise.all([
    getPartyVoucher((await params).id),
    new PrismaCompanyProfileRepository().getCompanyProfile(),
  ]);
  if (!voucher) notFound();
  return (
    <main className="mx-auto max-w-3xl bg-white p-8 text-black print:p-0">
      <div className="mb-4 flex justify-end print:hidden">
        <PrintButton label="Print voucher" />
      </div>
      <PrintCompanyHeader profile={companyProfile} />
      <header className="mb-6 flex justify-between border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold">{voucher.kindLabel}</h1>
          <p className="font-mono">{voucher.number}</p>
          {voucher.status !== "POSTED" ? (
            <p className="mt-1 font-semibold text-red-700">{voucher.status}</p>
          ) : null}
        </div>
        <div className="text-right text-sm">
          <p>Date: {formatDocumentDate(voucher.voucherDate)}</p>
          {voucher.manualReceiptNumber ? <p>Receipt no.: {voucher.manualReceiptNumber}</p> : null}
          <p>Journal: {voucher.journalNumber ?? "—"}</p>
        </div>
      </header>
      <table className="w-full border-collapse text-sm">
        <thead>
          <tr>
            <th className="border border-slate-400 p-2 text-left">Account</th>
            <th className="border border-slate-400 p-2 text-right">Debit</th>
            <th className="border border-slate-400 p-2 text-right">Credit</th>
          </tr>
        </thead>
        <tbody>
          {lines(voucher).map((line) => (
            <tr key={line.account}>
              <td className="border p-2">{line.account}</td>
              <td className="border p-2 text-right">
                {line.debit ? formatMoney(voucher.amount, "") : ""}
              </td>
              <td className="border p-2 text-right">
                {line.debit ? "" : formatMoney(voucher.amount, "")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-4 text-sm">Remarks: {voucher.remarks ?? "—"}</p>
      <section className="mt-16 grid grid-cols-3 gap-8 text-center text-xs">
        {["Prepared by", "Checked by", "Approved by"].map((label) => (
          <div className="border-t border-slate-500 pt-2" key={label}>
            {label}
          </div>
        ))}
      </section>
    </main>
  );
}

function lines(voucher: NonNullable<Awaited<ReturnType<typeof getPartyVoucher>>>) {
  const customer = `${voucher.customerCode} — ${voucher.customerName} (receivable)`;
  const supplier = `${voucher.supplierCode} — ${voucher.supplierName} (payable)`;
  const equity = "Opening balance equity";
  if (voucher.kind === "CUSTOMER_PAID_SUPPLIER")
    return [
      { account: supplier, debit: true },
      { account: customer, debit: false },
    ];
  if (voucher.kind === "CUSTOMER_OPENING_BALANCE")
    return voucher.side === "DEBIT"
      ? [
          { account: customer, debit: true },
          { account: equity, debit: false },
        ]
      : [
          { account: equity, debit: true },
          { account: customer, debit: false },
        ];
  return voucher.side === "CREDIT"
    ? [
        { account: equity, debit: true },
        { account: supplier, debit: false },
      ]
    : [
        { account: supplier, debit: true },
        { account: equity, debit: false },
      ];
}
