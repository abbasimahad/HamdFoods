import { formatFactoryDate } from "@/components/ui/format-datetime";
import { AutoPrint } from "@/components/ui/auto-print";
import { PrintButton } from "@/components/purchasing/print-button";
import Decimal from "decimal.js";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintCompanyHeader } from "@/components/administration/print-company-header";
import { formatDocumentDate, formatMoney, formatQuantity } from "@/components/ui/format-money";
import { describeLineScheme } from "@/modules/sales/domain/sales-orders";
import { PrismaCompanyProfileRepository } from "@/server/administration/prisma-company-profile-repository";
import { requirePermission } from "@/server/auth/server-guards";
import {
  invoiceBalanceContext,
  PrismaSalesInvoiceRepository,
} from "@/server/sales/prisma-sales-invoice-repository";

type Layout = "invoice" | "named" | "tax";
const LAYOUTS: readonly [Layout, string][] = [
  ["invoice", "Invoice"],
  ["named", "Invoice with names"],
  ["tax", "Sales tax invoice"],
];

/**
 * ASI parity (T3): the three print layouts of the original software -- the normal invoice
 * (carton/piece grid with scheme, total weight, bilty/transporter, previous and current
 * balance), the same invoice with the preparer/approver names, and the sales tax invoice.
 */
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ layout?: string; auto?: string }>;
}) {
  await requirePermission("sales.view");
  const id = (await params).id;
  const [x, companyProfile, balances, query] = await Promise.all([
    new PrismaSalesInvoiceRepository().getSalesInvoice(id),
    new PrismaCompanyProfileRepository().getCompanyProfile(),
    invoiceBalanceContext(id),
    searchParams,
  ]);
  if (!x) notFound();
  const layout: Layout =
    query.layout === "tax" || query.layout === "named" ? query.layout : "invoice";
  return (
    <main className="mx-auto max-w-5xl bg-white p-8 text-black print:p-0">
      <AutoPrint enabled={query.auto === "1" && x.status === "POSTED"} />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <nav className="flex gap-3 text-sm">
          {LAYOUTS.map(([value, label]) => (
            <Link
              className={value === layout ? "font-bold underline" : "text-[var(--accent)]"}
              href={`/sales/invoices/${x.id}/print${value === "invoice" ? "" : `?layout=${value}`}`}
              key={value}
            >
              {label}
            </Link>
          ))}
        </nav>
        <PrintButton label="Print" />
      </div>
      <PrintCompanyHeader profile={companyProfile} />
      {layout === "tax" ? (
        <TaxInvoice companyProfile={companyProfile} x={x} />
      ) : (
        <NormalInvoice balances={balances} named={layout === "named"} x={x} />
      )}
    </main>
  );
}

type Invoice = NonNullable<Awaited<ReturnType<PrismaSalesInvoiceRepository["getSalesInvoice"]>>>;
type Profile = Awaited<ReturnType<PrismaCompanyProfileRepository["getCompanyProfile"]>>;

function NormalInvoice({
  x,
  balances,
  named,
}: {
  x: Invoice;
  balances: Awaited<ReturnType<typeof invoiceBalanceContext>>;
  named: boolean;
}) {
  const sum = (pick: (line: Invoice["lines"][number]) => string) =>
    x.lines.reduce((total, line) => total.add(pick(line)), new Decimal(0));
  const schemeTotal = sum((line) => line.schemeAmount);
  const discountOnly = new Decimal(x.discountTotal).sub(schemeTotal);
  const netValue = new Decimal(x.subtotal).sub(x.discountTotal).add(x.taxTotal);
  return (
    <>
      <header className="mb-4 grid grid-cols-[1fr_auto] gap-4 border-b pb-4">
        <div className="rounded border p-3 text-sm">
          <p className="text-xs uppercase text-slate-600">Customer</p>
          <p className="font-semibold">
            {x.customerName} ({x.customerCode})
          </p>
          <p>{x.billingAddress}</p>
          {x.customerPhone ? <p>Phone: {x.customerPhone}</p> : null}
        </div>
        <div className="text-right text-sm">
          <h1 className="text-2xl font-bold">Sales Invoice</h1>
          {x.status !== "POSTED" ? (
            <p className="font-semibold text-red-700">{x.status} — not a final invoice</p>
          ) : null}
          <p>
            Invoice: <span className="font-mono">{x.number}</span>
          </p>
          <p>Gate pass: {[...new Set(x.lines.map((line) => line.dispatchNumber))].join(", ")}</p>
          <p>Date: {formatDocumentDate(x.invoiceDate)}</p>
          <p>Order: {x.salesOrderNumber}</p>
          {x.salespersonName ? <p>Booked by: {x.salespersonName}</p> : null}
        </div>
      </header>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr>
            {[
              "SN",
              "Product",
              "Pack",
              "Scheme",
              "Rate / ctn",
              "Ctn",
              "Pcs",
              "Gross",
              "Scheme amt",
              "Disc %",
              "Discount",
              "Net",
            ].map((heading) => (
              <th className="border border-slate-400 p-1 text-left" key={heading}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {x.lines.map((line, index) => {
            const discount = new Decimal(line.discountAmount).sub(line.schemeAmount);
            const percent = new Decimal(line.discount1Percent).add(line.discount2Percent);
            return (
              <tr key={line.id}>
                <td className="border p-1">{index + 1}</td>
                <td className="border p-1">
                  {line.itemCode} — {line.itemName}
                </td>
                <td className="border p-1 text-right">{line.piecesPerCarton}</td>
                <td className="border p-1">
                  {line.schemeQty + line.schemeBonus > 0
                    ? `${line.schemeQty}+${line.schemeBonus}`
                    : describeLineScheme(line)
                      ? "flat"
                      : ""}
                </td>
                <td className="border p-1 text-right">{formatMoney(line.cartonRate, "")}</td>
                <td className="border p-1 text-right">{formatQuantity(line.cartons)}</td>
                <td className="border p-1 text-right">{formatQuantity(line.loosePieces)}</td>
                <td className="border p-1 text-right">{formatMoney(line.grossAmount, "")}</td>
                <td className="border p-1 text-right">
                  {new Decimal(line.schemeAmount).isZero()
                    ? ""
                    : formatMoney(line.schemeAmount, "")}
                </td>
                <td className="border p-1 text-right">
                  {percent.isZero() ? "" : `${percent.toFixed()}%`}
                </td>
                <td className="border p-1 text-right">
                  {discount.isZero() ? "" : formatMoney(discount, "")}
                </td>
                <td className="border p-1 text-right">
                  {formatMoney(new Decimal(line.netAmount).sub(line.taxAmount), "")}
                </td>
              </tr>
            );
          })}
          <tr className="font-semibold">
            <td className="border p-1" colSpan={5}>
              Total
            </td>
            <td className="border p-1 text-right">{formatQuantity(sum((line) => line.cartons))}</td>
            <td className="border p-1 text-right">
              {formatQuantity(sum((line) => line.loosePieces))}
            </td>
            <td className="border p-1 text-right">{formatMoney(x.subtotal, "")}</td>
            <td className="border p-1 text-right">{formatMoney(schemeTotal, "")}</td>
            <td className="border p-1" />
            <td className="border p-1 text-right">{formatMoney(discountOnly, "")}</td>
            <td className="border p-1 text-right">
              {formatMoney(new Decimal(x.subtotal).sub(x.discountTotal), "")}
            </td>
          </tr>
        </tbody>
      </table>
      <section className="mt-4 grid grid-cols-2 gap-6 text-sm">
        <dl className="grid grid-cols-[9rem_1fr] gap-1">
          <dt>Total weight</dt>
          <dd>{formatQuantity(new Decimal(x.totalWeight).toDecimalPlaces(3))} kg / ltr</dd>
          <dt>Bilty no.</dt>
          <dd>{x.biltyNumbers.join(", ") || "—"}</dd>
          <dt>Transporter</dt>
          <dd>{x.transporters.join(", ") || "—"}</dd>
          {x.notes ? (
            <>
              <dt>Remarks</dt>
              <dd>{x.notes}</dd>
            </>
          ) : null}
        </dl>
        <dl className="ml-auto grid w-full max-w-xs grid-cols-2 gap-1">
          <dt>Total amount</dt>
          <dd className="text-right">{formatMoney(netValue)}</dd>
          {new Decimal(x.taxTotal).gt(0) ? (
            <>
              <dt>Incl. sales tax</dt>
              <dd className="text-right">{formatMoney(x.taxTotal)}</dd>
            </>
          ) : null}
          <dt>Less freight</dt>
          <dd className="text-right">{formatMoney(x.freightAmount)}</dd>
          <dt className="border-t pt-1 font-bold">Net value</dt>
          <dd className="border-t pt-1 text-right font-bold">{formatMoney(x.grandTotal)}</dd>
          {balances ? (
            <>
              <dt className="pt-2">Previous balance</dt>
              <dd className="pt-2 text-right">{formatMoney(balances.previousBalance)}</dd>
              <dt>Current balance</dt>
              <dd className="text-right font-semibold">{formatMoney(balances.currentBalance)}</dd>
            </>
          ) : null}
        </dl>
      </section>
      <section className="mt-16 grid grid-cols-3 gap-8 text-center text-xs">
        {[
          ["Prepared by", named ? x.createdByName : ""],
          ["Checked by", ""],
          ["Approved by", named ? (x.postedByName ?? "") : ""],
        ].map(([label, name]) => (
          <div className="border-t border-slate-500 pt-2" key={label}>
            {label}
            {name ? <span className="block font-semibold">{name}</span> : null}
          </div>
        ))}
      </section>
    </>
  );
}

function TaxInvoice({ x, companyProfile }: { x: Invoice; companyProfile: Profile }) {
  return (
    <>
      <header className="mb-6 flex justify-between border-b pb-4">
        <div>
          <h1 className="text-2xl font-bold">Sales Tax Invoice</h1>
          <p className="font-mono">{x.number}</p>
          {x.status !== "POSTED" ? (
            <p className="mt-1 font-semibold text-red-700">{x.status} — not a valid tax invoice</p>
          ) : null}
        </div>
        <div className="text-right text-sm">
          <p>Invoice date: {formatDocumentDate(x.invoiceDate)}</p>
          <p>Due date: {formatDocumentDate(x.dueDate)}</p>
          <p>Sales order: {x.salesOrderNumber}</p>
        </div>
      </header>
      <section className="mb-6 grid grid-cols-2 gap-4 text-sm">
        <div className="rounded border p-3">
          <strong>Supplier (seller)</strong>
          <p>{companyProfile.legalName}</p>
          <p>NTN / STRN: {companyProfile.taxRegistrationNo || "—"}</p>
        </div>
        <div className="rounded border p-3">
          <strong>Buyer</strong>
          <p>
            {x.customerName} ({x.customerCode})
          </p>
          <p>{x.billingAddress}</p>
          {x.customerPhone ? <p>Phone: {x.customerPhone}</p> : null}
          <p>NTN / STRN: {x.customerTaxRegistrationNo || "Unregistered"}</p>
        </div>
      </section>
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr>
            {[
              "#",
              "Product",
              "Lot / expiry",
              "Qty (pcs)",
              "Rate / carton",
              "Scheme + discount",
              "Value excl. tax",
              "Tax %",
              "Sales tax",
              "Value incl. tax",
            ].map((heading) => (
              <th className="border border-slate-400 p-2 text-left" key={heading}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {x.lines.map((l, index) => {
            const valueExclTax = new Decimal(l.grossAmount).minus(l.discountAmount);
            return (
              <tr key={l.id}>
                <td className="border p-2">{index + 1}</td>
                <td className="border p-2">
                  {l.itemCode} — {l.itemName}
                  <span className="block text-[10px] text-slate-600">
                    {formatQuantity(l.cartons)} ctn + {formatQuantity(l.loosePieces)} pcs
                  </span>
                </td>
                <td className="border p-2">
                  {l.allocations.length
                    ? l.allocations.map((lot) => (
                        <span className="block" key={lot.lotNumber}>
                          {lot.lotNumber}
                          {lot.expiryDate ? ` / exp. ${formatFactoryDate(lot.expiryDate)}` : ""} (
                          {formatQuantity(lot.quantity)})
                        </span>
                      ))
                    : "—"}
                </td>
                <td className="border p-2 text-right">{formatQuantity(l.totalPieces)}</td>
                <td className="border p-2 text-right">{formatMoney(l.cartonRate, "")}</td>
                <td className="border p-2 text-right">{formatMoney(l.discountAmount, "")}</td>
                <td className="border p-2 text-right">{formatMoney(valueExclTax, "")}</td>
                <td className="border p-2 text-right">{formatQuantity(l.taxPercent)}%</td>
                <td className="border p-2 text-right">{formatMoney(l.taxAmount, "")}</td>
                <td className="border p-2 text-right">{formatMoney(l.netAmount, "")}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <dl className="ml-auto mt-5 grid max-w-sm grid-cols-2 gap-1 text-sm">
        <dt>Gross value</dt>
        <dd className="text-right">{formatMoney(x.subtotal)}</dd>
        <dt>Less scheme and discount</dt>
        <dd className="text-right">{formatMoney(x.discountTotal)}</dd>
        <dt>Value excluding tax</dt>
        <dd className="text-right">
          {formatMoney(new Decimal(x.subtotal).minus(x.discountTotal))}
        </dd>
        <dt>Sales tax</dt>
        <dd className="text-right">{formatMoney(x.taxTotal)}</dd>
        {new Decimal(x.freightAmount).gt(0) ? (
          <>
            <dt>Less freight</dt>
            <dd className="text-right">{formatMoney(x.freightAmount)}</dd>
          </>
        ) : null}
        <dt className="border-t pt-1 font-bold">Total payable</dt>
        <dd className="border-t pt-1 text-right font-bold">{formatMoney(x.grandTotal)}</dd>
      </dl>
      {x.notes && <p className="mt-6 text-sm">Notes: {x.notes}</p>}
      <section className="mt-16 grid grid-cols-3 gap-8 text-center text-xs">
        {["Prepared by", "Checked by", "Received by (customer)"].map((label) => (
          <div className="border-t border-slate-500 pt-2" key={label}>
            {label}
          </div>
        ))}
      </section>
    </>
  );
}
