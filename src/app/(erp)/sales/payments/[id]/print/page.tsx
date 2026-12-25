import { plainWords } from "@/components/ui/plain-words";
import { formatFactoryDate } from "@/components/ui/format-datetime";
import { PrintButton } from "@/components/purchasing/print-button";
import { notFound } from "next/navigation";
import { PrintCompanyHeader } from "@/components/administration/print-company-header";
import { PrismaCompanyProfileRepository } from "@/server/administration/prisma-company-profile-repository";
import { requirePermission } from "@/server/auth/server-guards";
import { PrismaCustomerPaymentRepository } from "@/server/sales/prisma-customer-payment-repository";
import { formatMoney } from "@/components/ui/format-money";
export default async function CustomerPaymentPrintPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requirePermission("sales.view");
  const [payment, companyProfile] = await Promise.all([
    new PrismaCustomerPaymentRepository().getCustomerPayment((await params).id),
    new PrismaCompanyProfileRepository().getCompanyProfile(),
  ]);
  if (!payment) notFound();
  const reversed = Boolean(payment.reversalPaymentNumber);
  return (
    <main className="mx-auto max-w-4xl bg-white p-8 text-black print:p-0">
      <div className="mb-4 flex justify-end print:hidden">
        <PrintButton label="Print receipt" />
      </div>
      <PrintCompanyHeader profile={companyProfile} />
      {reversed && (
        <p className="mb-4 border-2 border-red-700 p-3 text-center text-lg font-bold tracking-wide text-red-700">
          REVERSED — NOT VALID FOR PAYMENT PROOF (see receipt {payment.reversalPaymentNumber})
        </p>
      )}
      <header className="mb-6 flex justify-between border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold">
            {payment.reversalOfNumber ? "Customer Receipt Reversal" : "Customer Receipt"}
          </h1>
          <p>{payment.number}</p>
        </div>
        <div className="text-right">
          <p>{formatFactoryDate(payment.paymentDate)}</p>
          <p>{reversed ? "POSTED (REVERSED)" : payment.status}</p>
        </div>
      </header>
      {payment.reversalOfNumber && (
        <p className="mb-4 text-sm text-[var(--muted)]">
          This is a reversal of receipt {payment.reversalOfNumber}.
        </p>
      )}
      <section className="mb-6 grid grid-cols-2 gap-4 text-sm">
        <div>
          <strong>Customer</strong>
          <p>
            {payment.customerCode} — {payment.customerName}
          </p>
        </div>
        <div>
          <strong>Payment</strong>
          <p>
            {plainWords(payment.method)} ·{" "}
            {payment.reversalOfNumber
              ? `-${formatMoney(payment.totalAmount, "")} (refund / reversal)`
              : formatMoney(payment.totalAmount, "")}
          </p>
          <p>Reference: {payment.referenceNumber ?? "-"}</p>
          {payment.manualReceiptNumber ? (
            <p>Receipt book no.: {payment.manualReceiptNumber}</p>
          ) : null}
        </div>
      </section>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-y">
            <th>Invoice</th>
            <th>Original</th>
            <th>Allocated</th>
            <th>Outstanding</th>
          </tr>
        </thead>
        <tbody>
          {payment.allocations.map((allocation) => (
            <tr className="border-b" key={`${allocation.id}-${allocation.allocatedAmount}`}>
              <td>{allocation.number}</td>
              <td>{formatMoney(allocation.originalAmount, "")}</td>
              <td>{formatMoney(allocation.allocatedAmount, "")}</td>
              <td>{formatMoney(allocation.outstandingAmount, "")}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-5 text-right">
        Allocated {formatMoney(payment.allocatedAmount, "")} · Unallocated credit{" "}
        {formatMoney(payment.unallocatedAmount, "")}
      </p>
      {payment.notes && <p className="mt-6 text-sm">{payment.notes}</p>}
      <p className="mt-8 text-sm">Posted / authorized by: {payment.postedByName ?? "Draft"}</p>
    </main>
  );
}
