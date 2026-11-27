-- ASI parity T2: trade scheme X+Y on sales lines, customer default discount, finished-good sales
-- defaults. Additive columns with safe defaults; existing rows keep their exact amounts.
-- AlterTable
ALTER TABLE "finished_good_profile" ADD COLUMN     "mrp" DECIMAL(24,6),
ADD COLUMN     "saleRatePerCarton" DECIMAL(24,6),
ADD COLUMN     "salesTaxPercent" DECIMAL(7,4),
ADD COLUMN     "schemeBonus" INTEGER,
ADD COLUMN     "schemeQty" INTEGER;

-- AlterTable
ALTER TABLE "customer" ADD COLUMN     "defaultDiscountPercent" DECIMAL(7,4);

-- AlterTable
ALTER TABLE "sales_order_line" ADD COLUMN     "schemeAmount" DECIMAL(24,6) NOT NULL DEFAULT 0,
ADD COLUMN     "schemeBonus" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "schemePerCarton" DECIMAL(24,6) NOT NULL DEFAULT 0,
ADD COLUMN     "schemeQty" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales_invoice_line" ADD COLUMN     "schemeAmount" DECIMAL(24,6) NOT NULL DEFAULT 0,
ADD COLUMN     "schemeBonus" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "schemePerCarton" DECIMAL(24,6) NOT NULL DEFAULT 0,
ADD COLUMN     "schemeQty" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "sales_return_line" ADD COLUMN     "schemeAmount" DECIMAL(24,6),
ADD COLUMN     "schemeBonus" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "schemePerCarton" DECIMAL(24,6) NOT NULL DEFAULT 0,
ADD COLUMN     "schemeQty" INTEGER NOT NULL DEFAULT 0;


ALTER TABLE "sales_order_line" ADD CONSTRAINT "sales_order_line_scheme_check"
  CHECK ("schemeQty" >= 0 AND "schemeBonus" >= 0 AND "schemePerCarton" >= 0 AND "schemeAmount" >= 0);
ALTER TABLE "sales_invoice_line" ADD CONSTRAINT "sales_invoice_line_scheme_check"
  CHECK ("schemeQty" >= 0 AND "schemeBonus" >= 0 AND "schemePerCarton" >= 0 AND "schemeAmount" >= 0);
ALTER TABLE "customer" ADD CONSTRAINT "customer_default_discount_check"
  CHECK ("defaultDiscountPercent" IS NULL OR ("defaultDiscountPercent" >= 0 AND "defaultDiscountPercent" <= 100));
ALTER TABLE "finished_good_profile" ADD CONSTRAINT "finished_good_profile_sales_defaults_check"
  CHECK (("saleRatePerCarton" IS NULL OR "saleRatePerCarton" >= 0)
    AND ("schemeQty" IS NULL OR "schemeQty" >= 0)
    AND ("schemeBonus" IS NULL OR "schemeBonus" >= 0)
    AND ("mrp" IS NULL OR "mrp" >= 0)
    AND ("salesTaxPercent" IS NULL OR ("salesTaxPercent" >= 0 AND "salesTaxPercent" <= 100)));
