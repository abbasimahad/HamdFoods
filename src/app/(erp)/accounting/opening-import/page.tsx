import { PageHeader } from "@/components/layout/page-header";
import { OpeningImportForm } from "@/components/administration/opening-import-form";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { hasPermission } from "@/modules/access/domain/principal";
import { requireAnyPermission } from "@/server/auth/server-guards";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";
import { openingImportAction } from "./actions";

export default async function OpeningImportPage() {
  const principal = await requireAnyPermission(["accounting.manage", "inventory.manage"]);
  const kinds = [
    ...(hasPermission(principal, "accounting.manage") ? (["CUSTOMERS", "SUPPLIERS"] as const) : []),
    ...(hasPermission(principal, "inventory.manage") ? (["STOCK"] as const) : []),
  ];
  return (
    <ResponsiveContainer>
      <PageHeader
        title="Import Opening Balances"
        description="Bring customer and supplier balances and opening stock over from the old A.S.I software. Check first: nothing is posted while any row has a problem, and a row already imported is never posted twice."
      />
      <Card className="p-5">
        <OpeningImportForm
          action={openingImportAction}
          kinds={kinds}
          today={todayInFactoryTimeZone()}
        />
      </Card>
    </ResponsiveContainer>
  );
}
