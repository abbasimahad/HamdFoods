import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { SalesReturnForm } from "@/components/sales/sales-return-form";
import { SalesReturnSourcePicker } from "@/components/sales/sales-return-source-picker";
import { requirePermission } from "@/server/auth/server-guards";
import { PrismaSalesReturnRepository } from "@/server/sales/prisma-sales-return-repository";
import { saveSalesReturnAction } from "../actions";
type Params = { type?: "INVOICED_RETURN" | "DISPATCH_REFUSAL"; source?: string; dispatch?: string };
export default async function NewSalesReturnPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  await requirePermission("sales.manage");
  const params = await searchParams;
  const repository = new PrismaSalesReturnRepository();
  const references = await repository.getSalesReturnReferences();
  const type = params.type === "DISPATCH_REFUSAL" ? "DISPATCH_REFUSAL" : "INVOICED_RETURN";
  const [invoiceId, selectedDispatchId] = params.source?.split("|") ?? [];
  const invoiceOrDispatchId = invoiceId ?? "";
  // An empty dispatch choice means "not chosen", never a dispatch id of "".
  const dispatchId = selectedDispatchId || params.dispatch || undefined;
  const source = params.source
    ? type === "INVOICED_RETURN"
      ? await repository.getInvoicedReturnSource(invoiceOrDispatchId, dispatchId)
      : await repository.getDispatchRefusalSource(params.source)
    : null;
  return (
    <ResponsiveContainer>
      <PageHeader
        title="New Sales Return"
        description="Choose an invoiced source for a customer credit, or an uninvoiced dispatch for physical refusal only."
      />
      <Card className="mb-4 p-5">
        <SalesReturnSourcePicker
          dispatch={dispatchId ?? ""}
          references={references}
          source={invoiceOrDispatchId}
          type={type}
        />
        {type === "INVOICED_RETURN" && invoiceOrDispatchId && !source ? (
          <p className="mt-3 text-sm">
            Choose which dispatch on this invoice the goods came back from.
          </p>
        ) : null}
      </Card>
      {source ? (
        <Card className="p-5">
          <SalesReturnForm action={saveSalesReturnAction} references={references} source={source} />
        </Card>
      ) : (
        <Card className="p-5 text-sm text-[var(--muted-foreground)]">
          Select a source to see only its eligible, lot-traceable quantities.
        </Card>
      )}
    </ResponsiveContainer>
  );
}
