-- ASI parity T12: area local/upcountry and salesperson address (additive, nullable).
-- CreateEnum
CREATE TYPE "SalesAreaScope" AS ENUM ('LOCAL', 'UPCOUNTRY');

-- AlterTable
ALTER TABLE "sales_area" ADD COLUMN     "scope" "SalesAreaScope";

-- AlterTable
ALTER TABLE "salesperson" ADD COLUMN     "address" TEXT;

