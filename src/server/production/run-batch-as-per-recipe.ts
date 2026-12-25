import "server-only";

import Decimal from "decimal.js";

import { CostingRepositoryError } from "@/modules/costing/application/contracts";
import { ProductionBatchRepositoryError } from "@/modules/production/application/batch-contracts";
import {
  type EligibleMaterialLot,
  ProductionMaterialRepositoryError,
} from "@/modules/production/application/material-contracts";
import { ProductionOutputRepositoryError } from "@/modules/production/application/output-contracts";
import { ProductionPackagingRepositoryError } from "@/modules/production/application/packaging-contracts";
import { defaultExpiryDate } from "@/modules/production/domain/output-calculations";
import { PrismaInventoryValuationRepository } from "@/server/costing/prisma-inventory-valuation-repository";
import { prisma } from "@/server/db/prisma";
import { PrismaProductionBatchRepository } from "@/server/production/prisma-production-batch-repository";
import { PrismaProductionMaterialRepository } from "@/server/production/prisma-production-material-repository";
import { PrismaProductionOutputRepository } from "@/server/production/prisma-production-output-repository";
import { PrismaProductionPackagingRepository } from "@/server/production/prisma-production-packaging-repository";
import { todayInFactoryTimeZone } from "@/server/shared/factory-local-time";

export class RunBatchError extends Error {}

export type RunBatchResult = {
  /** The batch reached COMPLETED. */
  completed: boolean;
  /** The batch cost was finalized. */
  costed: boolean;
  /** Why the run stopped early, in plain words (the batch stays where it got to). */
  note: string | null;
};

type Allocation = { lotId: string; quantity: string };

/**
 * Simplify S12: "Run batch as per recipe". For a batch that has not started yet, does every
 * step a small factory would otherwise click through one at a time, using the ordinary
 * production repositories (so every rule, ledger movement and audit event is the same):
 *
 * plan -> release -> issue and use the recipe's raw materials and packaging (oldest stock
 * first) -> record the planned good output -> complete -> finalize cost.
 *
 * Stock and shelf life are checked before anything moves. If completion needs an explanation
 * (a difference against the recipe) or costing cannot finish, the run stops there and the
 * batch is left for the user to finish on the normal screens.
 */
export async function runBatchAsPerRecipe(
  batchId: string,
  actorUserId: string,
): Promise<RunBatchResult> {
  const batches = new PrismaProductionBatchRepository();
  const materials = new PrismaProductionMaterialRepository();
  const packaging = new PrismaProductionPackagingRepository();
  const outputs = new PrismaProductionOutputRepository();
  const today = todayInFactoryTimeZone();

  const batch = await prisma.productionBatch.findUnique({
    where: { id: batchId },
    include: {
      finishedGood: { include: { finishedGoodProfile: true } },
      // Packaging transactions are material transactions too (materialType PACKAGING).
      _count: { select: { materialTransactions: true, outputTransactions: true } },
    },
  });
  if (!batch) throw new RunBatchError("Production batch not found.");
  if (batch.batchType !== "NORMAL")
    throw new RunBatchError("Only a normal batch can be run in one click.");
  if (!["DRAFT", "PLANNED", "RELEASED"].includes(batch.status))
    throw new RunBatchError("Only a batch that has not started yet can be run in one click.");
  const started = batch._count.materialTransactions + batch._count.outputTransactions;
  if (started > 0)
    throw new RunBatchError(
      "This batch already has stock entries. Finish it on the materials, packaging and output screens.",
    );
  const expiryDate = defaultExpiryDate(
    today,
    batch.finishedGood.finishedGoodProfile?.shelfLifeDays ?? null,
  );
  if (!expiryDate)
    throw new RunBatchError(
      `Set the shelf life (days) of ${batch.finishedGood.name} first, so the expiry date can be filled in.`,
    );

  if (batch.status === "DRAFT") await batches.planBatch(batchId, actorUserId);
  if (batch.status === "DRAFT" || batch.status === "PLANNED") {
    // Release never overrides a shortage here: the one-click run needs the full recipe in stock.
    if ((await batches.getBatch(batchId))?.hasShortage)
      throw new RunBatchError(
        "Not enough stock to run this batch as per the recipe. The batch is planned and nothing was taken from stock; see the shortages in the requirements above.",
      );
    await batches.releaseBatch(batchId, actorUserId, false);
  }

  // Allocate every requirement from the oldest stock before posting anything.
  const materialView = await materials.getBatchMaterialView(batchId);
  const packagingView = await packaging.getBatchPackagingView(batchId);
  if (!materialView || !packagingView) throw new RunBatchError("Production batch not found.");
  if (!materialView.requirements.length)
    throw new RunBatchError("The recipe has no raw materials; record this batch step by step.");
  const shortages: string[] = [];
  const materialPlan = materialView.requirements.map((line) => {
    const { allocations, short } = allocate(
      materialView.availableLots,
      line.itemId,
      line.plannedQuantity,
      today,
    );
    if (short.gt(0))
      shortages.push(`${line.itemName}: ${short.toFixed()} ${line.canonicalUnitSymbol} short`);
    return { line, allocations };
  });
  const packagingPlan = packagingView.requirements.map((line) => {
    const { allocations, short } = allocate(
      packagingView.availableLots,
      line.itemId,
      line.standardRequiredQuantity,
      today,
    );
    if (short.gt(0))
      shortages.push(`${line.itemName}: ${short.toFixed()} ${line.canonicalUnitSymbol} short`);
    return { line, allocations };
  });
  if (shortages.length)
    throw new RunBatchError(
      `Not enough stock to run this batch: ${shortages.join("; ")}. The batch is released and nothing was taken from stock.`,
    );

  for (const { line, allocations } of materialPlan)
    for (const allocation of allocations)
      for (const transactionType of ["ISSUE", "CONSUMPTION"] as const) {
        const id = await materials.createTransaction({
          productionBatchId: batchId,
          transactionType,
          transactionDate: today,
          batchRequirementId: line.requirementId,
          inventoryLotId: allocation.lotId,
          quantity: allocation.quantity,
          unitId: line.canonicalUnitId,
          ...(transactionType === "ISSUE"
            ? { destinationWarehouseId: materialView.rawMaterialWarehouseId }
            : {}),
          notes: "Run as per recipe.",
          actorUserId,
        });
        await materials.postTransaction(id, actorUserId);
      }
  for (const { line, allocations } of packagingPlan)
    for (const allocation of allocations)
      for (const transactionType of ["ISSUE", "CONSUMPTION"] as const) {
        const id = await packaging.createTransaction({
          productionBatchId: batchId,
          transactionType,
          transactionDate: today,
          packagingRequirementId: line.requirementId,
          inventoryLotId: allocation.lotId,
          quantity: allocation.quantity,
          unitId: line.canonicalUnitId,
          ...(transactionType === "ISSUE"
            ? { destinationWarehouseId: packagingView.packagingWarehouseId }
            : {}),
          notes: "Run as per recipe.",
          actorUserId,
        });
        await packaging.postTransaction(id, actorUserId);
      }

  const outputId = await outputs.createTransaction({
    productionBatchId: batchId,
    outputType: "GOOD",
    transactionDate: today,
    cartons: String(batch.plannedCartons),
    loosePieces: String(batch.plannedLoosePieces),
    productionDate: today,
    expiryDate,
    destinationWarehouseId: batch.finishedGoodsDestinationWarehouseId,
    notes: "Run as per recipe.",
    actorUserId,
  });
  await outputs.postTransaction(outputId, actorUserId);

  try {
    await outputs.completeBatch(batchId, actorUserId);
  } catch (error) {
    return {
      completed: false,
      costed: false,
      note: `Stock and output are recorded, but the batch could not be completed: ${message(error)}`,
    };
  }
  try {
    await new PrismaInventoryValuationRepository().finalizeBatchCost(batchId, actorUserId);
  } catch (error) {
    return {
      completed: true,
      costed: false,
      note: `The batch is completed, but its cost could not be finalized yet: ${message(error)}`,
    };
  }
  return { completed: true, costed: true, note: null };
}

/** Oldest stock first: earliest expiry, then earliest receipt. Expired lots are skipped. */
function allocate(
  lots: readonly EligibleMaterialLot[],
  itemId: string,
  required: string,
  today: string,
) {
  const todayDate = new Date(`${today}T00:00:00.000Z`);
  const candidates = lots
    .filter((lot) => lot.itemId === itemId && (!lot.expiryDate || lot.expiryDate >= todayDate))
    .sort(
      (a, b) =>
        (a.expiryDate?.getTime() ?? Number.MAX_SAFE_INTEGER) -
          (b.expiryDate?.getTime() ?? Number.MAX_SAFE_INTEGER) ||
        a.receivedAt.getTime() - b.receivedAt.getTime(),
    );
  let remaining = new Decimal(required);
  const allocations: Allocation[] = [];
  for (const lot of candidates) {
    if (remaining.lte(0)) break;
    const take = Decimal.min(remaining, lot.availableQuantity);
    if (take.lte(0)) continue;
    allocations.push({ lotId: lot.id, quantity: take.toFixed() });
    remaining = remaining.sub(take);
  }
  return { allocations, short: Decimal.max(remaining, 0) };
}

/** Business-rule messages are shown as they are; anything unexpected stays generic. */
export function runBatchErrorMessage(error: unknown) {
  return error instanceof RunBatchError ||
    error instanceof ProductionBatchRepositoryError ||
    error instanceof ProductionMaterialRepositoryError ||
    error instanceof ProductionPackagingRepositoryError ||
    error instanceof ProductionOutputRepositoryError ||
    error instanceof CostingRepositoryError
    ? error.message
    : "an unexpected error stopped the run.";
}

const message = runBatchErrorMessage;
