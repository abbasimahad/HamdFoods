import { ProductionBatchForm } from "@/components/production/batch-form";
import { PageHeader } from "@/components/layout/page-header";
import { Card } from "@/components/ui/card";
import { ResponsiveContainer } from "@/components/ui/responsive-container";
import { requirePermission } from "@/server/auth/server-guards";
import { PrismaProductionBatchRepository } from "@/server/production/prisma-production-batch-repository";
import { saveProductionBatchAction } from "../actions";

export default async function NewProductionBatchPage({
  searchParams,
}: {
  searchParams: Promise<{ copyFrom?: string }>;
}) {
  await requirePermission("production.manage");
  const repository = new PrismaProductionBatchRepository();
  const copyFrom = (await searchParams).copyFrom;
  const [recipes, units, warehouses, template] = await Promise.all([
    repository.listApprovedRecipes(),
    repository.listBatchUnits(),
    repository.listActiveWarehouses(),
    copyFrom ? repository.getBatch(copyFrom) : Promise.resolve(null),
  ]);
  const templateUsable =
    template !== null && recipes.some((recipe) => recipe.id === template.recipeId);
  return (
    <ResponsiveContainer>
      <PageHeader
        title="New Production Batch"
        description="Scale an approved recipe into a planning-only requirement snapshot. No stock is reserved or consumed."
      />
      {template ? (
        <p className="mb-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 text-sm">
          {templateUsable
            ? `Copied from batch ${template.batchNumber}: recipe, batch size, planned output and warehouses are filled in. Check them and the production date before saving.`
            : `Batch ${template.batchNumber} uses a recipe version that is no longer approved, so it cannot be copied. Choose the current recipe below.`}
        </p>
      ) : null}
      <Card className="p-5">
        {recipes.length === 0 || warehouses.length === 0 ? (
          <p className="text-sm text-amber-800">
            An approved recipe and at least one active warehouse are required before a batch can be
            created.
          </p>
        ) : (
          <ProductionBatchForm
            action={saveProductionBatchAction}
            recipes={recipes}
            units={units}
            warehouses={warehouses}
            template={templateUsable ? template : undefined}
          />
        )}
      </Card>
    </ResponsiveContainer>
  );
}
