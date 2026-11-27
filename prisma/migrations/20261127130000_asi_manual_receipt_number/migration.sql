-- ASI parity T4: manual receipt-book number on customer receipts (additive).
-- AlterTable
ALTER TABLE "customer_payment" ADD COLUMN     "manualReceiptNumber" TEXT;

-- CreateIndex
CREATE INDEX "customer_payment_manualReceiptNumber_idx" ON "customer_payment"("manualReceiptNumber");

