type WarehouseLike = { id: string; code: string; name: string };

const PURPOSE = {
  /** Sales are made from finished goods. */
  sales: /finish|\bfg\b/i,
  /** Purchases arrive in the main store. */
  purchase: /\bmain\b|\bstore\b|\braw\b/i,
} as const;

/**
 * Round-10 "default warehouse": a screen starts with its usual warehouse already chosen -- the
 * only one when there is one, otherwise Sales = finished goods (FG) and Purchase = MAIN.
 * Staff change it only when they need a different one.
 */
export function defaultWarehouseId(
  warehouses: readonly WarehouseLike[],
  purpose: keyof typeof PURPOSE,
) {
  if (warehouses.length === 1) return warehouses[0]!.id;
  return (
    warehouses.find((warehouse) => PURPOSE[purpose].test(`${warehouse.code} ${warehouse.name}`))
      ?.id ?? ""
  );
}
