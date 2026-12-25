import Decimal from "decimal.js";

/**
 * Simplify S15: read the opening figures exported from the old A.S.I software (saved from
 * Excel as CSV, or copied straight out of a spreadsheet, which gives tab-separated text).
 * Pure parsing and checking only; the server posts the rows through the normal services.
 *
 * Party balances: a code column and a balance column. A positive customer balance is owed to
 * us (debit), a positive supplier balance is owed by us (credit); a minus sign, or a Dr/Cr
 * column, gives the other side. Opening stock: item code, warehouse code, quantity, unit and
 * cost per that unit.
 */

export type OpeningImportKind = "CUSTOMERS" | "SUPPLIERS" | "STOCK";

export type PartyBalanceRow = {
  line: number;
  code: string;
  side: "DEBIT" | "CREDIT";
  amount: string;
};

export type OpeningStockRow = {
  line: number;
  itemCode: string;
  warehouseCode: string;
  quantity: string;
  unitCode: string;
  unitCost: string;
};

export type ImportProblem = { line: number; message: string };

const HEADERS = {
  code: ["code", "party code", "account code", "customer code", "supplier code", "acc code"],
  balance: ["balance", "amount", "closing balance", "opening balance", "closing"],
  side: ["dr/cr", "drcr", "side", "type", "dr cr"],
  item: ["item", "item code", "product code", "code"],
  warehouse: ["warehouse", "warehouse code", "godown", "store"],
  quantity: ["quantity", "qty", "stock", "balance"],
  unit: ["unit", "uom", "unit code"],
  cost: ["unit cost", "cost", "rate", "price"],
} as const;

/** Splits CSV or tab-separated text into rows of trimmed cells (quotes are honoured). */
export function parseTable(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? "";
  const delimiter = firstLine.includes("\t")
    ? "\t"
    : firstLine.includes(";") && !firstLine.includes(",")
      ? ";"
      : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < clean.length; index += 1) {
    const char = clean[index]!;
    if (quoted) {
      if (char === '"' && clean[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (char === delimiter) {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && clean[index + 1] === "\n") index += 1;
      row.push(cell.trim());
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell.trim());
  rows.push(row);
  return rows.filter((cells) => cells.some((value) => value !== ""));
}

/** "1,234.50", "(1,234.50)", "1234.50 Cr" and "-1234.5" all read as exact decimals. */
export function readAmount(
  value: string,
): { amount: Decimal; side: "DEBIT" | "CREDIT" | null } | null {
  let text = value
    .trim()
    .replace(/^Rs\.?\s*/i, "")
    .replace(/,/g, "");
  let side: "DEBIT" | "CREDIT" | null = null;
  const suffix = /\s*(dr|cr)\.?$/i.exec(text);
  if (suffix) {
    side = suffix[1]!.toLowerCase() === "dr" ? "DEBIT" : "CREDIT";
    text = text.slice(0, suffix.index).trim();
  }
  let negative = false;
  if (/^\(.*\)$/.test(text)) {
    negative = true;
    text = text.slice(1, -1).trim();
  }
  if (text.startsWith("-")) {
    negative = !negative;
    text = text.slice(1).trim();
  }
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const amount = new Decimal(text);
  return { amount: negative ? amount.negated() : amount, side };
}

function columnIndex(header: readonly string[], names: readonly string[]) {
  const normalized = header.map((cell) => cell.trim().toLowerCase().replace(/\s+/g, " "));
  for (const name of names) {
    const index = normalized.indexOf(name);
    if (index >= 0) return index;
  }
  return -1;
}

export function readPartyBalances(
  text: string,
  kind: "CUSTOMERS" | "SUPPLIERS",
): { rows: PartyBalanceRow[]; problems: ImportProblem[] } {
  const table = parseTable(text);
  const problems: ImportProblem[] = [];
  const rows: PartyBalanceRow[] = [];
  const header = table[0] ?? [];
  const code = columnIndex(header, HEADERS.code);
  const balance = columnIndex(header, HEADERS.balance);
  const sideColumn = columnIndex(header, HEADERS.side);
  if (code < 0 || balance < 0)
    return {
      rows,
      problems: [
        {
          line: 1,
          message: "The first row must name the columns: Code and Balance (Dr/Cr optional).",
        },
      ],
    };
  const seen = new Set<string>();
  table.slice(1).forEach((cells, index) => {
    const line = index + 2;
    const partyCode = cells[code]?.trim() ?? "";
    const value = readAmount(cells[balance] ?? "");
    if (!partyCode) return problems.push({ line, message: "Code is empty." });
    if (!value)
      return problems.push({
        line,
        message: `${partyCode}: balance "${cells[balance] ?? ""}" is not a number.`,
      });
    if (seen.has(partyCode.toUpperCase()))
      return problems.push({ line, message: `${partyCode} appears more than once.` });
    seen.add(partyCode.toUpperCase());
    if (value.amount.isZero()) return;
    const written = sideColumn >= 0 ? (cells[sideColumn] ?? "").trim().toLowerCase() : "";
    const explicit = written.startsWith("d")
      ? "DEBIT"
      : written.startsWith("c")
        ? "CREDIT"
        : value.side;
    // Without Dr/Cr: positive means the usual side (customers owe us, we owe suppliers).
    const usual = kind === "CUSTOMERS" ? "DEBIT" : "CREDIT";
    const other = usual === "DEBIT" ? "CREDIT" : "DEBIT";
    const side = explicit
      ? value.amount.isNegative()
        ? explicit === "DEBIT"
          ? "CREDIT"
          : "DEBIT"
        : explicit
      : value.amount.isNegative()
        ? other
        : usual;
    rows.push({ line, code: partyCode, side, amount: value.amount.abs().toFixed() });
  });
  return { rows, problems };
}

export function readOpeningStock(text: string): {
  rows: OpeningStockRow[];
  problems: ImportProblem[];
} {
  const table = parseTable(text);
  const problems: ImportProblem[] = [];
  const rows: OpeningStockRow[] = [];
  const header = table[0] ?? [];
  const item = columnIndex(header, HEADERS.item);
  const warehouse = columnIndex(header, HEADERS.warehouse);
  const quantity = columnIndex(header, HEADERS.quantity);
  const unit = columnIndex(header, HEADERS.unit);
  const cost = columnIndex(header, HEADERS.cost);
  if ([item, warehouse, quantity, unit, cost].some((index) => index < 0))
    return {
      rows,
      problems: [
        {
          line: 1,
          message:
            "The first row must name the columns: Item Code, Warehouse, Quantity, Unit and Unit Cost.",
        },
      ],
    };
  const seen = new Set<string>();
  table.slice(1).forEach((cells, index) => {
    const line = index + 2;
    const itemCode = cells[item]?.trim() ?? "";
    const warehouseCode = cells[warehouse]?.trim() ?? "";
    const amount = readAmount(cells[quantity] ?? "");
    const rate = readAmount(cells[cost] ?? "");
    const unitCode = (cells[unit] ?? "").trim().toUpperCase();
    if (!itemCode || !warehouseCode)
      return problems.push({ line, message: "Item code and warehouse are needed." });
    if (!amount || amount.amount.isNegative())
      return problems.push({ line, message: `${itemCode}: quantity is not a positive number.` });
    if (amount.amount.isZero()) return;
    if (!rate || rate.amount.isNegative())
      return problems.push({ line, message: `${itemCode}: unit cost is not a number.` });
    if (!unitCode) return problems.push({ line, message: `${itemCode}: unit is empty.` });
    const key = `${itemCode.toUpperCase()}@${warehouseCode.toUpperCase()}`;
    if (seen.has(key))
      return problems.push({
        line,
        message: `${itemCode} in ${warehouseCode} appears more than once.`,
      });
    seen.add(key);
    rows.push({
      line,
      itemCode,
      warehouseCode,
      quantity: amount.amount.toFixed(),
      unitCode,
      unitCost: rate.amount.toFixed(),
    });
  });
  return { rows, problems };
}
