-- ASI parity T3: a Freight Out expense account and its mapping, for the sales-invoice freight
-- deduction. Purely additive and safe on an existing chart: the account is created only when
-- neither its id nor its code is taken, and the mapping is seeded only when no FREIGHT_OUT
-- mapping exists and an EXPENSE account with code 6100 is available. Otherwise an administrator
-- picks the account in Accounting -> Settings.
INSERT INTO "accounting_account" ("id", "code", "name", "accountType", "subtype", "isControl", "postingAllowed", "updatedAt")
SELECT 'coa-6100', '6100', 'Freight Out', 'EXPENSE', 'OPERATING', false, true, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "accounting_account" WHERE "id" = 'coa-6100' OR "code" = '6100');

INSERT INTO "accounting_account_mapping" ("id", "mappingKey", "accountId")
SELECT 'map-freight-out', 'FREIGHT_OUT', "id"
FROM "accounting_account"
WHERE "code" = '6100' AND "accountType" = 'EXPENSE' AND "active" = true AND "postingAllowed" = true
ON CONFLICT ("accountingSettingsId", "mappingKey") DO NOTHING;
