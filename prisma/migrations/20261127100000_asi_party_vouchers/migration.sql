-- ASI parity T1/T6: customer and supplier opening balances, and a customer paying one of our
-- suppliers directly. Additive only: no existing table, column, trigger or posting function changes.
-- CreateEnum
CREATE TYPE "PartyVoucherKind" AS ENUM ('CUSTOMER_OPENING_BALANCE', 'SUPPLIER_OPENING_BALANCE', 'CUSTOMER_PAID_SUPPLIER');

-- CreateEnum
CREATE TYPE "PartyVoucherSide" AS ENUM ('DEBIT', 'CREDIT');

-- CreateEnum
CREATE TYPE "PartyVoucherStatus" AS ENUM ('POSTED', 'REVERSED');

-- AlterEnum
ALTER TYPE "CustomerLedgerEntryType" ADD VALUE 'PAID_TO_SUPPLIER';

-- AlterEnum
ALTER TYPE "AuditEntityType" ADD VALUE 'PARTY_VOUCHER';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "AccountingSourceType" ADD VALUE 'PARTY_VOUCHER';
ALTER TYPE "AccountingSourceType" ADD VALUE 'PARTY_VOUCHER_REVERSAL';

-- AlterEnum
ALTER TYPE "SupplierLedgerEntryType" ADD VALUE 'PAID_BY_CUSTOMER';

-- CreateTable
CREATE TABLE "party_voucher" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "kind" "PartyVoucherKind" NOT NULL,
    "voucherDate" DATE NOT NULL,
    "customerId" TEXT,
    "supplierId" TEXT,
    "side" "PartyVoucherSide",
    "amount" DECIMAL(24,6) NOT NULL,
    "manualReceiptNumber" TEXT,
    "remarks" TEXT,
    "status" "PartyVoucherStatus" NOT NULL DEFAULT 'POSTED',
    "journalId" TEXT,
    "createdByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reversalDate" DATE,
    "reversalReason" TEXT,
    "reversalJournalId" TEXT,
    "reversedByUserId" TEXT,
    "reversedAt" TIMESTAMP(3),

    CONSTRAINT "party_voucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "party_voucher_sequence" (
    "year" INTEGER NOT NULL,
    "nextValue" INTEGER NOT NULL,

    CONSTRAINT "party_voucher_sequence_pkey" PRIMARY KEY ("year")
);

-- CreateIndex
CREATE UNIQUE INDEX "party_voucher_number_key" ON "party_voucher"("number");

-- CreateIndex
CREATE INDEX "party_voucher_kind_voucherDate_idx" ON "party_voucher"("kind", "voucherDate");

-- CreateIndex
CREATE INDEX "party_voucher_customerId_voucherDate_idx" ON "party_voucher"("customerId", "voucherDate");

-- CreateIndex
CREATE INDEX "party_voucher_supplierId_voucherDate_idx" ON "party_voucher"("supplierId", "voucherDate");

-- CreateIndex
CREATE INDEX "party_voucher_manualReceiptNumber_idx" ON "party_voucher"("manualReceiptNumber");

-- AddForeignKey
ALTER TABLE "party_voucher" ADD CONSTRAINT "party_voucher_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "party_voucher" ADD CONSTRAINT "party_voucher_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "party_voucher" ADD CONSTRAINT "party_voucher_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "party_voucher" ADD CONSTRAINT "party_voucher_reversedByUserId_fkey" FOREIGN KEY ("reversedByUserId") REFERENCES "user"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- A party voucher is posted on save. Only the reversal fields may change afterwards, once.
ALTER TABLE "party_voucher" ADD CONSTRAINT "party_voucher_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "party_voucher" ADD CONSTRAINT "party_voucher_party_shape" CHECK (
  ("kind" = 'CUSTOMER_OPENING_BALANCE' AND "customerId" IS NOT NULL AND "supplierId" IS NULL AND "side" IS NOT NULL)
  OR ("kind" = 'SUPPLIER_OPENING_BALANCE' AND "supplierId" IS NOT NULL AND "customerId" IS NULL AND "side" IS NOT NULL)
  OR ("kind" = 'CUSTOMER_PAID_SUPPLIER' AND "customerId" IS NOT NULL AND "supplierId" IS NOT NULL AND "side" IS NULL)
);

CREATE FUNCTION "prevent_party_voucher_mutation"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Party vouchers cannot be deleted; reverse them instead.';
  END IF;
  IF OLD."status" = 'REVERSED'
    OR NEW."number" <> OLD."number"
    OR NEW."kind" <> OLD."kind"
    OR NEW."voucherDate" <> OLD."voucherDate"
    OR NEW."amount" <> OLD."amount"
    OR NEW."customerId" IS DISTINCT FROM OLD."customerId"
    OR NEW."supplierId" IS DISTINCT FROM OLD."supplierId"
    OR NEW."side" IS DISTINCT FROM OLD."side"
    OR NEW."journalId" IS DISTINCT FROM OLD."journalId"
    OR NEW."createdByUserId" <> OLD."createdByUserId" THEN
    RAISE EXCEPTION 'Posted party vouchers are immutable; reverse them instead.';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "party_voucher_immutable"
  BEFORE UPDATE OR DELETE ON "party_voucher"
  FOR EACH ROW EXECUTE FUNCTION "prevent_party_voucher_mutation"();
