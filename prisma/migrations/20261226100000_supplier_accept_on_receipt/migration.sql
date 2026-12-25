-- Round-10 simplify S9: optional QC for trusted suppliers (additive, defaults off).
-- AlterTable
ALTER TABLE "supplier" ADD COLUMN     "acceptOnReceipt" BOOLEAN NOT NULL DEFAULT false;

