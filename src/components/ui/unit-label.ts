type UnitLike = { id: string; code: string; name: string; symbol: string; dimension: string };

/**
 * Round-10: one clear name per unit in every unit list ("kg — Kilogram", "pcs — Piece"),
 * instead of mixing bare codes ("KG") with codes plus a dimension ("G (MASS)").
 */
export function unitLabel(unit: Pick<UnitLike, "code" | "name" | "symbol">) {
  const symbol = unit.symbol?.trim();
  const name = unit.name?.trim();
  if (symbol && name && symbol.toLowerCase() !== name.toLowerCase()) return `${symbol} — ${name}`;
  return symbol || name || unit.code;
}

const PREFERRED: Record<string, readonly string[]> = {
  MASS: ["KG", "G"],
  VOLUME: ["L", "ML"],
  COUNT: ["PCS"],
};

/**
 * The unit a new line starts with: the item's own stock unit when it is in the list, otherwise
 * the everyday unit of its dimension (kg, L, pcs). Staff then only change it when they must.
 */
export function defaultUnitId(
  units: readonly UnitLike[],
  dimension: string | undefined,
  stockUnitId?: string,
) {
  if (stockUnitId && units.some((unit) => unit.id === stockUnitId)) return stockUnitId;
  const candidates = units.filter((unit) => !dimension || unit.dimension === dimension);
  for (const code of PREFERRED[dimension ?? ""] ?? []) {
    const match = candidates.find((unit) => unit.code.toUpperCase() === code);
    if (match) return match.id;
  }
  return candidates.length === 1 ? candidates[0]!.id : "";
}
