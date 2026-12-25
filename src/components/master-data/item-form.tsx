"use client";

import { plainWords } from "@/components/ui/plain-words";
import { useActionState } from "react";
import Link from "next/link";

import type {
  CategoryRecord,
  ItemRecord,
  UnitRecord,
} from "@/modules/master-data/application/contracts";
import { PACKAGING_KINDS, type ItemType } from "@/modules/master-data/domain/master-data";

import { initialMasterActionState, type MasterAction } from "./action-state";

export function ItemForm({
  action,
  itemType,
  categories,
  units,
  contentUnits,
  initial,
}: {
  action: MasterAction;
  itemType: ItemType;
  categories: readonly CategoryRecord[];
  units: readonly UnitRecord[];
  contentUnits: readonly UnitRecord[];
  initial?: ItemRecord;
}) {
  const [state, formAction, pending] = useActionState(action, initialMasterActionState);
  const missingCategory = categories.length === 0;
  const missingUnit =
    units.length === 0 || (itemType === "FINISHED_GOOD" && contentUnits.length === 0);
  if (missingCategory || missingUnit) {
    return (
      <p
        className="rounded-lg bg-[var(--warning-surface)] p-4 text-sm text-[var(--warning-ink)] md:col-span-2 xl:col-span-4"
        role="alert"
      >
        This item cannot be created yet. Create{" "}
        {missingCategory && (
          <Link className="font-semibold underline underline-offset-4" href="/inventory/categories">
            a category
          </Link>
        )}
        {missingCategory && missingUnit && " and "}
        {missingUnit && (
          <Link className="font-semibold underline underline-offset-4" href="/inventory/units">
            a unit
          </Link>
        )}{" "}
        first, then return here.
      </p>
    );
  }
  return (
    <form action={formAction} className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
      {initial && <input name="id" type="hidden" value={initial.id} />}
      <TextField defaultValue={initial?.code} label="Item code" name="code" />
      <TextField defaultValue={initial?.name} label="Name" name="name" />
      <SelectField
        defaultValue={initial?.categoryId}
        label="Category"
        name="categoryId"
        options={categories.map((category) => ({ value: category.id, label: category.name }))}
      />
      <SelectField
        defaultValue={initial?.stockUnitId}
        label="Stock unit"
        name="stockUnitId"
        options={units.map((unit) => ({ value: unit.id, label: `${unit.name} (${unit.symbol})` }))}
      />
      {itemType === "PACKAGING_MATERIAL" && (
        <SelectField
          defaultValue={initial?.packagingKind ?? undefined}
          label="Packaging kind"
          name="packagingKind"
          options={PACKAGING_KINDS.map((kind) => ({
            value: kind,
            label: plainWords(kind),
          }))}
        />
      )}
      {itemType === "FINISHED_GOOD" && (
        <>
          <TextField
            defaultValue={initial?.finishedGoodProfile?.netContentQuantity}
            inputMode="decimal"
            label="Net content"
            name="netContentQuantity"
          />
          <SelectField
            defaultValue={initial?.finishedGoodProfile?.netContentUnitId}
            label="Content unit"
            name="netContentUnitId"
            options={contentUnits.map((unit) => ({
              value: unit.id,
              label: `${unit.name} (${unit.symbol})`,
            }))}
          />
          <TextField
            defaultValue={
              initial?.finishedGoodProfile?.piecesPerCarton
                ? String(initial.finishedGoodProfile.piecesPerCarton)
                : undefined
            }
            inputMode="numeric"
            label="Pieces per carton"
            name="piecesPerCarton"
          />
          <TextField
            defaultValue={
              initial?.finishedGoodProfile?.shelfLifeDays
                ? String(initial.finishedGoodProfile.shelfLifeDays)
                : undefined
            }
            help="Days from production to expiry. Fills in the expiry date when output is recorded."
            inputMode="numeric"
            label="Shelf life (days)"
            name="shelfLifeDays"
            required={false}
          />
          <TextField
            defaultValue={
              initial?.finishedGoodProfile?.reprocessShelfLifeDays
                ? String(initial.finishedGoodProfile.reprocessShelfLifeDays)
                : undefined
            }
            help="Maximum shelf life allowed for finished goods produced through reprocessing."
            inputMode="numeric"
            label="Reprocess shelf life (days)"
            name="reprocessShelfLifeDays"
            required={false}
          />
          <p className="text-sm font-semibold md:col-span-2 xl:col-span-4">
            Sales defaults (pre-fill sales order lines)
          </p>
          <TextField
            defaultValue={trimmed(initial?.finishedGoodProfile?.saleRatePerCarton)}
            help="Price for one full carton."
            inputMode="decimal"
            label="Sale rate per carton"
            name="saleRatePerCarton"
            required={false}
          />
          <TextField
            defaultValue={
              initial?.finishedGoodProfile?.schemeQty
                ? String(initial.finishedGoodProfile.schemeQty)
                : undefined
            }
            help="Trade scheme X: cartons bought (the 12 in 12+1)."
            inputMode="numeric"
            label="Scheme quantity (X)"
            name="schemeQty"
            required={false}
          />
          <TextField
            defaultValue={
              initial?.finishedGoodProfile?.schemeBonus
                ? String(initial.finishedGoodProfile.schemeBonus)
                : undefined
            }
            help="Trade scheme Y: cartons free (the 1 in 12+1)."
            inputMode="numeric"
            label="Scheme bonus (Y)"
            name="schemeBonus"
            required={false}
          />
          <TextField
            defaultValue={trimmed(initial?.finishedGoodProfile?.mrp)}
            help="Maximum retail price per piece."
            inputMode="decimal"
            label="MRP"
            name="mrp"
            required={false}
          />
          <TextField
            defaultValue={trimmed(initial?.finishedGoodProfile?.salesTaxPercent)}
            inputMode="decimal"
            label="Sales tax / GST %"
            name="salesTaxPercent"
            required={false}
          />
        </>
      )}
      <label className="text-sm font-medium md:col-span-2 xl:col-span-4">
        Description
        <textarea
          className="mt-1 min-h-24 w-full rounded-lg border border-[var(--border)] px-3 py-2"
          defaultValue={initial?.description ?? ""}
          maxLength={2000}
          name="description"
        />
      </label>
      <div className="flex items-center gap-3 md:col-span-2 xl:col-span-4">
        <button
          className="min-h-11 rounded-lg bg-[var(--accent)] px-4 text-sm font-semibold text-white disabled:opacity-60"
          disabled={
            pending ||
            categories.length === 0 ||
            units.length === 0 ||
            (itemType === "FINISHED_GOOD" && contentUnits.length === 0)
          }
          type="submit"
        >
          {pending ? "Saving…" : initial ? "Save item" : "Create item"}
        </button>
        {state.message && (
          <p className="text-sm" role="status">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

function TextField({
  label,
  name,
  defaultValue,
  inputMode,
  help,
  required = true,
}: {
  label: string;
  name: string;
  defaultValue?: string | undefined;
  inputMode?: "decimal" | "numeric" | undefined;
  help?: string | undefined;
  required?: boolean | undefined;
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <input
        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] px-3"
        defaultValue={defaultValue}
        inputMode={inputMode}
        name={name}
        required={required}
      />
      {help && <span className="mt-1 block text-xs text-[var(--muted)]">{help}</span>}
    </label>
  );
}

function SelectField({
  label,
  name,
  defaultValue,
  options,
}: {
  label: string;
  name: string;
  defaultValue?: string | undefined;
  options: readonly { value: string; label: string }[];
}) {
  return (
    <label className="text-sm font-medium">
      {label}
      <select
        className="mt-1 min-h-11 w-full rounded-lg border border-[var(--border)] bg-white px-3"
        // Without an explicit "" the browser pre-selects the first real option (e.g. BOTTLE),
        // so an untouched field silently saved a value the user never chose.
        defaultValue={defaultValue ?? ""}
        name={name}
        required
      >
        <option disabled value="">
          Select…
        </option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function trimmed(value: string | null | undefined) {
  if (!value) return undefined;
  const number = Number(value);
  return Number.isFinite(number) ? String(number) : value;
}
