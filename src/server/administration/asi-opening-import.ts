import "server-only";

import Decimal from "decimal.js";

import { hasPermission, type ApplicationPrincipal } from "@/modules/access/domain/principal";
import {
  readOpeningStock,
  readPartyBalances,
  type ImportProblem,
  type OpeningImportKind,
} from "@/modules/administration/domain/asi-opening-import";
import { postSingleInventory } from "@/modules/inventory/application/posting";
import { factorToCanonical } from "@/modules/quantity/domain/quantity";
import {
  PartyVoucherError,
  savePartyVoucher,
} from "@/server/accounting/prisma-party-voucher-repository";
import { AccountingPostingError } from "@/server/accounting/transactional-accounting-posting";
import { prisma } from "@/server/db/prisma";
import { PrismaInventoryRepository } from "@/server/inventory/prisma-inventory-repository";

export type OpeningImportReport = {
  kind: OpeningImportKind;
  /** Rows that are ready (when checking) or were posted (when importing). */
  ready: number;
  imported: number;
  problems: ImportProblem[];
  committed: boolean;
};

const REMARK = "Opening balance imported from A.S.I.";

/**
 * Simplify S15: check, then import, opening customer/supplier balances or opening stock from
 * an A.S.I export. Nothing is posted while any row has a problem. Each row then posts through
 * the normal party-voucher or opening-stock service, and a row that is already imported is
 * refused by those same duplicate guards, so running the import again never doubles anything.
 */
export async function runOpeningImport(
  actor: ApplicationPrincipal,
  input: { kind: OpeningImportKind; text: string; openingDate: string; commit: boolean },
): Promise<OpeningImportReport> {
  const report: OpeningImportReport = {
    kind: input.kind,
    ready: 0,
    imported: 0,
    problems: [],
    committed: false,
  };
  const needed = input.kind === "STOCK" ? "inventory.manage" : "accounting.manage";
  if (!hasPermission(actor, needed)) {
    report.problems.push({
      line: 0,
      message:
        input.kind === "STOCK"
          ? "Importing opening stock needs inventory management rights."
          : "Importing opening balances needs accounting management rights.",
    });
    return report;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.openingDate)) {
    report.problems.push({ line: 0, message: "Choose the opening date." });
    return report;
  }
  return input.kind === "STOCK"
    ? importStock(actor, input, report)
    : importParties(actor, { ...input, kind: input.kind }, report);
}

async function importParties(
  actor: ApplicationPrincipal,
  input: { kind: "CUSTOMERS" | "SUPPLIERS"; text: string; openingDate: string; commit: boolean },
  report: OpeningImportReport,
) {
  const { rows, problems } = readPartyBalances(input.text, input.kind);
  report.problems.push(...problems);
  const codes = rows.map((row) => row.code);
  const voucherKind =
    input.kind === "CUSTOMERS" ? "CUSTOMER_OPENING_BALANCE" : "SUPPLIER_OPENING_BALANCE";
  const parties =
    input.kind === "CUSTOMERS"
      ? await prisma.customer.findMany({
          where: { code: { in: codes, mode: "insensitive" } },
          select: { id: true, code: true, name: true, active: true },
        })
      : await prisma.supplier.findMany({
          where: { code: { in: codes, mode: "insensitive" } },
          select: { id: true, code: true, name: true, active: true },
        });
  const byCode = new Map(parties.map((party) => [party.code.toUpperCase(), party]));
  const existing = await prisma.partyVoucher.findMany({
    where: {
      kind: voucherKind,
      status: "POSTED",
      ...(input.kind === "CUSTOMERS"
        ? { customerId: { in: parties.map((party) => party.id) } }
        : { supplierId: { in: parties.map((party) => party.id) } }),
    },
    select: { customerId: true, supplierId: true, number: true },
  });
  const already = new Map(
    existing.map((voucher) => [voucher.customerId ?? voucher.supplierId, voucher.number]),
  );
  const ready = rows.flatMap((row) => {
    const party = byCode.get(row.code.toUpperCase());
    const label = input.kind === "CUSTOMERS" ? "customer" : "supplier";
    if (!party) {
      report.problems.push({ line: row.line, message: `No ${label} has code ${row.code}.` });
      return [];
    }
    if (!party.active) {
      report.problems.push({
        line: row.line,
        message: `${party.name} (${party.code}) is inactive.`,
      });
      return [];
    }
    const number = already.get(party.id);
    if (number) {
      report.problems.push({
        line: row.line,
        message: `${party.name} (${party.code}) already has opening balance ${number}.`,
      });
      return [];
    }
    return [{ row, party }];
  });
  report.ready = ready.length;
  if (!input.commit || report.problems.length) return report;
  report.committed = true;
  const voucherDate = new Date(`${input.openingDate}T00:00:00.000Z`);
  for (const { row, party } of ready) {
    try {
      await savePartyVoucher(actor.id, {
        kind: voucherKind,
        voucherDate,
        ...(input.kind === "CUSTOMERS" ? { customerId: party.id } : { supplierId: party.id }),
        side: row.side,
        amount: row.amount,
        remarks: REMARK,
      });
      report.imported += 1;
    } catch (error) {
      report.problems.push({
        line: row.line,
        message: `${party.code}: ${
          error instanceof PartyVoucherError || error instanceof AccountingPostingError
            ? error.message
            : "could not be posted."
        }`,
      });
    }
  }
  return report;
}

async function importStock(
  actor: ApplicationPrincipal,
  input: { text: string; commit: boolean },
  report: OpeningImportReport,
) {
  const { rows, problems } = readOpeningStock(input.text);
  report.problems.push(...problems);
  const [items, warehouses, units] = await Promise.all([
    prisma.item.findMany({
      where: { code: { in: rows.map((row) => row.itemCode), mode: "insensitive" } },
      select: { id: true, code: true, name: true, active: true, stockUnit: true },
    }),
    prisma.warehouse.findMany({
      where: { code: { in: rows.map((row) => row.warehouseCode), mode: "insensitive" } },
      select: { id: true, code: true, active: true },
    }),
    prisma.unit.findMany({ where: { active: true } }),
  ]);
  const itemByCode = new Map(items.map((item) => [item.code.toUpperCase(), item]));
  const warehouseByCode = new Map(warehouses.map((row) => [row.code.toUpperCase(), row]));
  const unitByCode = new Map(units.map((unit) => [unit.code.toUpperCase(), unit]));
  const sourceKey = (itemId: string, warehouseId: string) => `ASI-OPENING:${itemId}:${warehouseId}`;
  const imported = new Set(
    (
      await prisma.inventoryMovement.findMany({
        where: {
          movementType: "OPENING_BALANCE",
          sourceKey: {
            in: rows.flatMap((row) => {
              const item = itemByCode.get(row.itemCode.toUpperCase());
              const warehouse = warehouseByCode.get(row.warehouseCode.toUpperCase());
              return item && warehouse ? [sourceKey(item.id, warehouse.id)] : [];
            }),
          },
        },
        select: { sourceKey: true },
      })
    ).map((movement) => movement.sourceKey),
  );
  const ready = rows.flatMap((row) => {
    const item = itemByCode.get(row.itemCode.toUpperCase());
    const warehouse = warehouseByCode.get(row.warehouseCode.toUpperCase());
    const unit = unitByCode.get(row.unitCode);
    const factor = factorToCanonical(row.unitCode);
    const fail = (message: string) => {
      report.problems.push({ line: row.line, message });
      return [];
    };
    if (!item || !item.active) return fail(`No active item has code ${row.itemCode}.`);
    if (!warehouse || !warehouse.active)
      return fail(`No active warehouse has code ${row.warehouseCode}.`);
    if (!unit || !factor) return fail(`${row.itemCode}: unit ${row.unitCode} is not known.`);
    if (unit.dimension !== item.stockUnit.dimension)
      return fail(
        `${row.itemCode} is kept in ${item.stockUnit.symbol}; ${row.unitCode} does not fit.`,
      );
    if (imported.has(sourceKey(item.id, warehouse.id)))
      return fail(`${row.itemCode} in ${warehouse.code} is already imported.`);
    return [
      {
        row,
        command: {
          itemId: item.id,
          warehouseId: warehouse.id,
          status: "AVAILABLE",
          movementType: "OPENING_BALANCE",
          quantity: row.quantity,
          unitId: unit.id,
          // The posting service takes the cost per canonical unit (g, ml, pcs).
          unitCost: new Decimal(row.unitCost).div(factor).toFixed(),
          reason: REMARK,
          referenceId: "ASI-OPENING",
          sourceKey: sourceKey(item.id, warehouse.id),
        },
      },
    ];
  });
  report.ready = ready.length;
  if (!input.commit || report.problems.length) return report;
  report.committed = true;
  const repository = new PrismaInventoryRepository();
  for (const { row, command } of ready) {
    const result = await postSingleInventory(actor, command, repository);
    if (result.ok) report.imported += 1;
    else report.problems.push({ line: row.line, message: `${row.itemCode}: ${result.message}` });
  }
  return report;
}
