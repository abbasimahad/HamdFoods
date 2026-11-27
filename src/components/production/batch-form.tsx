"use client";

import { formatMeasure } from "@/components/ui/format-money";

import { useActionState, useState } from "react";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";
import type { ProductionActionState } from "./action-state";
import { suggestWarehouse, WAREHOUSE_PURPOSE } from "./suggest-warehouse";
import type {
  BatchRecipeOption,
  BatchWarehouseOption,
  ProductionBatchRecord,
} from "@/modules/production/application/batch-contracts";
import type { RecipeUnit } from "@/modules/production/application/contracts";
import { suggestedPlannedPieces } from "@/modules/production/domain/batch-calculations";

export function ProductionBatchForm({
  action,
  recipes,
  units,
  warehouses,
  initial,
  template,
}: {
  action: (state: ProductionActionState, data: FormData) => Promise<ProductionActionState>;
  recipes: readonly BatchRecipeOption[];
  units: readonly RecipeUnit[];
  warehouses: readonly BatchWarehouseOption[];
  initial?: ProductionBatchRecord;
  /** ASI "Copy Batch": an earlier batch whose recipe, size, plan and warehouses pre-fill a new one. */
  template?: ProductionBatchRecord | undefined;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false, message: "" });
  const source =
    initial ??
    (template && recipes.some((candidate) => candidate.id === template.recipeId)
      ? template
      : undefined);
  const [recipeId, setRecipeId] = useState(source?.recipeId ?? recipes[0]?.id ?? "");
  const [batchUnitId, setBatchUnitId] = useState(
    source?.plannedBatchUnitId ?? recipes[0]?.standardBatchUnitId ?? "",
  );
  const recipe = recipes.find((candidate) => candidate.id === recipeId);
  const [batchQuantity, setBatchQuantity] = useState(
    source?.plannedBatchEnteredQuantity ?? recipes[0]?.standardBatchQuantity ?? "",
  );
  // BUG-37: planned output follows the recipe's expected pieces, scaled to the batch size, until
  // the user types their own figures (a saved batch keeps its own plan).
  const [plan, setPlan] = useState<{ cartons: string; loosePieces: string } | null>(
    source ? { cartons: source.plannedCartons, loosePieces: source.plannedLoosePieces } : null,
  );
  const shown = plan ?? suggestedOutput(recipe, batchQuantity, batchUnitId, units);
  const compatibleUnits = units.filter(
    (unit) => unit.dimension === (recipe?.standardBatchDimension ?? source?.plannedBatchDimension),
  );
  return (
    <form action={formAction} className="space-y-6">
      {initial && <input name="id" type="hidden" value={initial.id} />}
      <section>
        <h2 className="font-semibold">General</h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Select
            label="Approved recipe"
            name="recipeId"
            value={recipeId}
            onChange={(value) => {
              const next = recipes.find((candidate) => candidate.id === value);
              setRecipeId(value);
              setBatchUnitId(next?.standardBatchUnitId ?? "");
              setBatchQuantity(next?.standardBatchQuantity ?? "");
              setPlan(null);
            }}
            options={recipes.map((option) => ({
              value: option.id,
              label: `${option.finishedGoodCode} - ${option.finishedGoodName} / ${option.code} v${option.version}`,
            }))}
          />
          <Field
            label="Production date"
            name="plannedProductionDate"
            type="date"
            defaultValue={dateOnly(initial?.plannedProductionDate) ?? today()}
            required
          />
          <Field
            label="Target completion"
            name="targetCompletionDate"
            type="date"
            defaultValue={dateOnly(initial?.targetCompletionDate) ?? ""}
          />
          <Select
            label="Raw-material warehouse"
            name="rawMaterialWarehouseId"
            defaultValue={
              source?.rawMaterialWarehouseId ??
              suggestWarehouse(warehouses, "RAW_MATERIAL", WAREHOUSE_PURPOSE.RAW_MATERIAL)
            }
            options={warehouseOptions(warehouses)}
          />
          <Select
            label="Packaging warehouse"
            name="packagingWarehouseId"
            defaultValue={
              source?.packagingWarehouseId ??
              suggestWarehouse(
                warehouses,
                "PACKAGING_MATERIAL",
                WAREHOUSE_PURPOSE.PACKAGING_MATERIAL,
              )
            }
            options={warehouseOptions(warehouses)}
          />
          <Select
            label="Finished-goods destination"
            name="finishedGoodsDestinationWarehouseId"
            defaultValue={
              source?.finishedGoodsDestinationWarehouseId ??
              suggestWarehouse(warehouses, "FINISHED_GOOD", WAREHOUSE_PURPOSE.FINISHED_GOOD)
            }
            options={warehouseOptions(warehouses)}
          />
        </div>
      </section>
      <section>
        <h2 className="font-semibold">Batch size and planned output</h2>
        <div className="mt-3 grid gap-4 md:grid-cols-2 xl:grid-cols-4">
          <Field
            label="Planned batch quantity"
            name="plannedBatchQuantity"
            type="number"
            value={batchQuantity}
            onChange={setBatchQuantity}
            required
          />
          <Select
            label="Batch unit"
            name="plannedBatchUnitId"
            value={batchUnitId}
            onChange={setBatchUnitId}
            options={compatibleUnits.map((unit) => ({
              value: unit.id,
              label: `${unit.code} (${unit.dimension})`,
            }))}
          />
          <Field
            label="Planned cartons"
            name="plannedCartons"
            type="number"
            value={shown.cartons}
            onChange={(cartons) => setPlan({ ...shown, cartons })}
            required
            integer
          />
          <Field
            label="Planned loose pieces"
            name="plannedLoosePieces"
            type="number"
            value={shown.loosePieces}
            onChange={(loosePieces) => setPlan({ ...shown, loosePieces })}
            required
            integer
          />
        </div>
        {recipe && (
          <div className="mt-3 rounded-lg bg-[var(--surface)] p-3 text-sm">
            Standard batch:{" "}
            {formatMeasure(recipe.standardBatchQuantity, recipe.standardBatchUnitSymbol)}; expected
            output:{" "}
            {formatMeasure(
              recipe.expectedOutputQuantity ?? "not specified",
              recipe.expectedOutputUnitSymbol,
            )}
            ; packing profile: {recipe.piecesPerCarton} pieces/carton.
          </div>
        )}
      </section>
      <label className="block text-sm font-medium">
        Notes
        <textarea
          className="mt-1 min-h-24 w-full rounded-lg border px-3 py-2"
          defaultValue={source?.notes ?? ""}
          name="notes"
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button
          className="min-h-11 rounded-lg bg-[var(--accent)] px-5 font-semibold text-white disabled:opacity-60"
          disabled={pending || !recipeId}
        >
          {pending
            ? "Calculating and saving..."
            : initial
              ? "Recalculate and save DRAFT"
              : "Create DRAFT batch"}
        </button>
        {state.message && (
          <p className="text-sm" role="status">
            {state.message}
          </p>
        )}
      </div>
      <p className="text-xs text-[var(--muted)]">
        The server scales the approved recipe, snapshots requirements, and checks current stock.
        Saving does not reserve or move inventory.
      </p>
    </form>
  );
}

function suggestedOutput(
  recipe: BatchRecipeOption | undefined,
  batchQuantity: string,
  batchUnitId: string,
  units: readonly RecipeUnit[],
) {
  const pieces = recipe
    ? suggestedPlannedPieces(
        recipe.expectedPiecesPerStandardBatch,
        recipe.standardBatchNormalizedQuantity,
        { quantity: batchQuantity, unitId: batchUnitId },
        units,
      )
    : null;
  const perCarton = recipe?.piecesPerCarton ?? 0;
  if (!pieces) return { cartons: "0", loosePieces: "" };
  if (perCarton <= 0) return { cartons: "0", loosePieces: String(pieces) };
  return {
    cartons: String(Math.floor(pieces / perCarton)),
    loosePieces: String(pieces % perCarton),
  };
}

function Field({
  label,
  name,
  type,
  defaultValue,
  value,
  onChange,
  required = false,
  integer = false,
}: {
  label: string;
  name: string;
  type: string;
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  required?: boolean;
  integer?: boolean;
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <input
        className="mt-1 min-h-11 w-full rounded-lg border px-3"
        {...(onChange
          ? { value, onChange: (event) => onChange(event.target.value) }
          : { defaultValue })}
        min={type === "number" ? "0" : undefined}
        name={name}
        required={required}
        step={type === "number" ? (integer ? "1" : "any") : undefined}
        type={type}
      />
    </label>
  );
}

function Select({
  label,
  name,
  options,
  defaultValue,
  value,
  onChange,
}: {
  label: string;
  name: string;
  options: readonly { value: string; label: string }[];
  defaultValue?: string;
  value?: string;
  onChange?(value: string): void;
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <select
        className="mt-1 min-h-11 w-full rounded-lg border bg-white px-3"
        defaultValue={value === undefined ? defaultValue : undefined}
        name={name}
        onChange={onChange ? (event) => onChange(event.target.value) : undefined}
        required
        value={value}
      >
        <option value="">Select</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function warehouseOptions(warehouses: readonly BatchWarehouseOption[]) {
  return warehouses.map((warehouse) => ({
    value: warehouse.id,
    label: `${warehouse.code} - ${warehouse.name}`,
  }));
}

function dateOnly(value?: Date | null) {
  return value ? value.toISOString().slice(0, 10) : undefined;
}

function today() {
  return todayInFactoryTimeZone();
}
