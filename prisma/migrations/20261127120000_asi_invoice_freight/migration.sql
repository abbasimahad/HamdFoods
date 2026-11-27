-- ASI parity T3: sales-invoice freight deduction, dispatch bilty number, FREIGHT_OUT mapping key.
-- Additive only. The mapping row is seeded in the next migration (a new enum value cannot be
-- used in the transaction that adds it).
-- AlterEnum
ALTER TYPE "AccountingMappingKey" ADD VALUE 'FREIGHT_OUT';

-- AlterTable
ALTER TABLE "sales_dispatch" ADD COLUMN     "biltyNumber" TEXT;

-- AlterTable
ALTER TABLE "sales_invoice" ADD COLUMN     "freightAmount" DECIMAL(24,6) NOT NULL DEFAULT 0;


ALTER TABLE "sales_invoice" ADD CONSTRAINT "sales_invoice_freight_nonnegative" CHECK ("freightAmount" >= 0);
