-- Medical aid policies, and a discount log for the directors. Every discount now needs a pharmacist, so the till limit goes.
CREATE TYPE "AidMethod" AS ENUM ('PERCENT', 'FIXED');
CREATE TYPE "AidCapPeriod" AS ENUM ('SALE', 'MONTH', 'YEAR');
CREATE TYPE "DiscountDecision" AS ENUM ('APPROVED', 'REMOVED', 'DENIED');
DROP TABLE "Setting";

CREATE TABLE "MedicalAidPlan" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "method" "AidMethod" NOT NULL,
  "percent" DECIMAL(5,2),
  "capUsd" DECIMAL(12,2),
  "capPeriod" "AidCapPeriod",
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "MedicalAidPlan_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "MedicalAidPlan_method_check" CHECK (("method" = 'PERCENT') = ("percent" IS NOT NULL) AND ("percent" IS NULL OR ("percent" > 0 AND "percent" <= 100))),
  CONSTRAINT "MedicalAidPlan_cap_check" CHECK (("capUsd" IS NULL) = ("capPeriod" IS NULL) AND ("capUsd" IS NULL OR "capUsd" > 0))
);
CREATE TABLE "MedicalAidPrice" (
  "planId" TEXT NOT NULL,
  "packId" TEXT NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "MedicalAidPrice_pkey" PRIMARY KEY ("planId", "packId"),
  CONSTRAINT "MedicalAidPrice_amount_check" CHECK ("amount" > 0)
);
CREATE TABLE "DiscountLog" (
  "id" TEXT NOT NULL,
  "orderId" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "decision" "DiscountDecision" NOT NULL,
  "type" "AmountType" NOT NULL,
  "value" DECIMAL(12,2) NOT NULL,
  "subtotal" DECIMAL(12,2) NOT NULL,
  "amountUsd" DECIMAL(12,2) NOT NULL,
  "reason" TEXT NOT NULL,
  "note" TEXT,
  "requestedById" TEXT NOT NULL,
  "decidedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DiscountLog_pkey" PRIMARY KEY ("id")
);
ALTER TABLE "SaleOrder" ADD COLUMN "aidPlanId" TEXT, ADD COLUMN "aidMaxUsd" DECIMAL(12,2);
ALTER TABLE "SaleOrderLine" ADD COLUMN "aidFixed" DECIMAL(12,2);

CREATE FUNCTION prevent_discount_log_change() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'The discount log cannot be modified or deleted'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER discount_log_append_only BEFORE UPDATE OR DELETE ON "DiscountLog" FOR EACH ROW EXECUTE FUNCTION prevent_discount_log_change();

INSERT INTO "RolePermission" ("roleId", "permission") SELECT "id", 'aid.manage' FROM "Role" WHERE "key" IN ('ACCOUNTS', 'DIRECTOR');
INSERT INTO "RolePermission" ("roleId", "permission") SELECT "id", 'discount.view' FROM "Role" WHERE "key" = 'DIRECTOR';

CREATE UNIQUE INDEX "MedicalAidPlan_name_key" ON "MedicalAidPlan"("name");
CREATE UNIQUE INDEX "MedicalAidPlan_name_any_case" ON "MedicalAidPlan"(lower("name"));
CREATE INDEX "DiscountLog_createdAt_idx" ON "DiscountLog"("createdAt");
CREATE INDEX "DiscountLog_orderId_createdAt_idx" ON "DiscountLog"("orderId", "createdAt");
CREATE INDEX "SaleOrder_aidPlanId_aidMemberNo_idx" ON "SaleOrder"("aidPlanId", "aidMemberNo");
ALTER TABLE "MedicalAidPrice" ADD CONSTRAINT "MedicalAidPrice_planId_fkey" FOREIGN KEY ("planId") REFERENCES "MedicalAidPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MedicalAidPrice" ADD CONSTRAINT "MedicalAidPrice_packId_fkey" FOREIGN KEY ("packId") REFERENCES "ProductPack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DiscountLog" ADD CONSTRAINT "DiscountLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SaleOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DiscountLog" ADD CONSTRAINT "DiscountLog_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DiscountLog" ADD CONSTRAINT "DiscountLog_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DiscountLog" ADD CONSTRAINT "DiscountLog_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_aidPlanId_fkey" FOREIGN KEY ("aidPlanId") REFERENCES "MedicalAidPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
