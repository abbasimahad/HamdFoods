"use client";

export type SalesOrderActionState = {
  ok: boolean;
  message: string;
  /** Sell now: the document to open to finish a sale that stopped part way. */
  href?: string | null;
};
export type SalesOrderAction = (
  state: SalesOrderActionState,
  formData: FormData,
) => Promise<SalesOrderActionState>;
export const initialSalesOrderActionState: SalesOrderActionState = { ok: false, message: "" };
