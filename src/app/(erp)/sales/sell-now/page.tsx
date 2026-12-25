import { PageHeader } from "@/components/layout/page-header";
import { SalesOrderForm } from "@/components/sales/sales-order-form";
import { SellNowPaymentFields } from "@/components/sales/sell-now-payment-fields";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { hasPermission } from "@/modules/access/domain/principal";
import { SELL_NOW_PERMISSIONS } from "@/modules/sales/application/sell-now";
import { requirePermission } from "@/server/auth/server-guards";
import { PrismaCustomerPaymentRepository } from "@/server/sales/prisma-customer-payment-repository";
import { PrismaSalesOrderRepository } from "@/server/sales/prisma-sales-order-repository";
import { sellNowAction } from "./actions";

export default async function SellNowPage() {
  const principal = await requirePermission("sales.manage");
  const allowed = SELL_NOW_PERMISSIONS.every((permission) => hasPermission(principal, permission));
  const canReceive = hasPermission(principal, "customer_payments.manage");
  const [references, paymentReferences] = await Promise.all([
    new PrismaSalesOrderRepository().getSalesOrderReferences(),
    canReceive ? new PrismaCustomerPaymentRepository().getCustomerPaymentReferences() : null,
  ]);
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Sell Now"
        description="Counter and walk-in sales on one screen: the order, gate pass, invoice and money received are all made and posted together, then the invoice prints."
      />
      <Card className="p-5">
        {allowed ? (
          <SalesOrderForm
            action={sellNowAction}
            extra={
              <SellNowPaymentFields
                canReceive={canReceive}
                treasuries={paymentReferences?.treasuries ?? []}
              />
            }
            pendingLabel="Selling..."
            references={references}
            submitLabel="Sell and print invoice"
          />
        ) : (
          <p className="text-sm">
            Sell now makes, approves and posts the order, gate pass and invoice in one go, so it
            needs sales, approval and invoice-posting rights. Ask an administrator, or use Sales
            Orders, Dispatches and Invoices one by one.
          </p>
        )}
      </Card>
    </ResponsiveContainer>
  );
}
