/**
 * Round-10 "plain words": internal codes (DAMAGED_IN_TRANSIT, INVOICED_RETURN, QC_COMPLETED)
 * are shown to staff as everyday words. Codes with a better everyday name are listed here;
 * every other code is turned into a sentence ("PARTIALLY_DISPATCHED" -> "Partially dispatched").
 */
const WORDS: Readonly<Record<string, string>> = {
  INVOICED_RETURN: "Return",
  DISPATCH_REFUSAL: "Refused at delivery",
  DAMAGED_IN_TRANSIT: "Damaged on the way",
  CUSTOMER_REJECTION: "Customer did not want it",
  PRODUCT_DEFECT: "Product fault",
  PACKAGING_DEFECT: "Packing fault",
  SHORT_EXPIRY: "Near expiry",
  GOOD_RESALE: "Good (back to stock)",
  QC_COMPLETED: "Checked",
  QUALITY_HOLD: "Waiting for quality check",
  IN_PRODUCTION: "In production",
  RETURN_INSPECTION: "Waiting for inspection",
  IN_TRANSIT: "On the way",
  PER_PIECE: "Per piece",
  PER_CARTON: "Per carton",
  BANK_TRANSFER: "Bank transfer",
  PETTY_CASH: "Petty cash",
  FINISHED_GOOD: "Finished good",
  RAW_MATERIAL: "Raw material",
  PACKAGING_MATERIAL: "Packing material",
};

export function plainWords(code: string | null | undefined): string {
  if (!code) return "";
  const known = WORDS[code];
  if (known) return known;
  if (!/^[A-Z0-9_]+$/.test(code)) return code;
  const sentence = code.toLowerCase().replaceAll("_", " ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}
