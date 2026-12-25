"use server";

import { revalidatePath } from "next/cache";
import type { OpeningImportKind } from "@/modules/administration/domain/asi-opening-import";
import {
  runOpeningImport,
  type OpeningImportReport,
} from "@/server/administration/asi-opening-import";
import { requireAnyPermission } from "@/server/auth/licensed-guards";

const KINDS: readonly OpeningImportKind[] = ["CUSTOMERS", "SUPPLIERS", "STOCK"];
/** A generous cap: an A.S.I export of a few thousand parties is well under this. */
const MAX_BYTES = 2 * 1024 * 1024;

/** Simplify S15: check or import opening figures from an A.S.I export. */
export async function openingImportAction(
  _: OpeningImportReport | null,
  form: FormData,
): Promise<OpeningImportReport | null> {
  const actor = await requireAnyPermission(["accounting.manage", "inventory.manage"]);
  const kind = KINDS.find((candidate) => candidate === form.get("kind")) ?? "CUSTOMERS";
  const file = form.get("file");
  let text = String(form.get("text") ?? "");
  if (file instanceof File && file.size > 0) {
    if (file.size > MAX_BYTES)
      return {
        kind,
        ready: 0,
        imported: 0,
        committed: false,
        problems: [{ line: 0, message: "The file is too large (2 MB at most)." }],
      };
    text = await file.text();
  }
  if (!text.trim())
    return {
      kind,
      ready: 0,
      imported: 0,
      committed: false,
      problems: [{ line: 0, message: "Choose the exported file, or paste its rows." }],
    };
  const report = await runOpeningImport(actor, {
    kind,
    text,
    openingDate: String(form.get("openingDate") ?? ""),
    commit: form.get("intent") === "import",
  });
  if (report.imported) {
    for (const path of [
      "/accounting/party-vouchers",
      "/accounting/receivables",
      "/accounting/payables",
      "/inventory/stock-overview",
      "/dashboard",
    ])
      revalidatePath(path);
  }
  return report;
}
