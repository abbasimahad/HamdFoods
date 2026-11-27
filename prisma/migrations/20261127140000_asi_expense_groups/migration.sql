-- ASI parity T5: expense groups (budget heads) with a budget % of net sales; additive only.
-- AlterTable
ALTER TABLE "accounting_account" ADD COLUMN     "expenseGroupId" TEXT;

-- CreateTable
CREATE TABLE "expense_group" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "budgetPercent" DECIMAL(7,4),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "expense_group_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "expense_group_code_key" ON "expense_group"("code");

-- CreateIndex
CREATE INDEX "expense_group_active_name_idx" ON "expense_group"("active", "name");

-- CreateIndex
CREATE INDEX "accounting_account_expenseGroupId_idx" ON "accounting_account"("expenseGroupId");

-- AddForeignKey
ALTER TABLE "accounting_account" ADD CONSTRAINT "accounting_account_expenseGroupId_fkey" FOREIGN KEY ("expenseGroupId") REFERENCES "expense_group"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


ALTER TABLE "expense_group" ADD CONSTRAINT "expense_group_budget_percent_check" CHECK ("budgetPercent" IS NULL OR ("budgetPercent" >= 0 AND "budgetPercent" <= 100));
