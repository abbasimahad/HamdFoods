"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { SalesOrderActionState } from "@/components/sales/sales-order-action-state";
import { sellNow } from "@/modules/sales/application/sell-now";
import { requirePermission } from "@/server/auth/licensed-guards";
import { PrismaCustomerPaymentRepository } from "@/server/sales/prisma-customer-payment-repository";
import { PrismaSalesDispatchRepository } from "@/server/sales/prisma-sales-dispatch-repository";
import { PrismaSalesInvoiceRepository } from "@/server/sales/prisma-sales-invoice-repository";
import { PrismaSalesOrderRepository } from "@/server/sales/prisma-sales-order-repository";

/** Simplify S13: one counter sale, start to finish. */
export async function sellNowAction(
  _: SalesOrderActionState,
  formData: FormData,
): Promise<SalesOrderActionState> {
  const actor = await requirePermission("sales.manage");
  const form = Object.fromEntries(formData);
  const result = await sellNow(
    actor,
    { ...form, saleDate: form.orderDate },
    {
      orders: new PrismaSalesOrderRepository(),
      dispatches: new PrismaSalesDispatchRepository(),
      invoices: new PrismaSalesInvoiceRepository(),
      payments: new PrismaCustomerPaymentRepository(),
    },
  );
  for (const path of [
    "/sales",
    "/sales/orders",
    "/sales/dispatches",
    "/sales/invoices",
    "/sales/payments",
    "/dashboard",
  ])
    revalidatePath(path);
  if (result.ok) redirect(`/sales/invoices/${result.invoiceId}/print?auto=1`);
  return { ok: false, message: result.message, href: result.href };
}
