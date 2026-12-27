-- Phases 1 to 3: roles by site, stock balances with a ledger, prices, prescriptions and point of sale.
-- Existing users, sites, products, batches, orders and audit records are carried across.

CREATE TYPE "SiteType" AS ENUM ('WAREHOUSE', 'PHARMACY', 'CLINIC', 'DENTAL', 'LAB');
CREATE TYPE "DosageForm" AS ENUM ('TABLET', 'CAPSULE', 'SYRUP', 'SUSPENSION', 'SOLUTION', 'INJECTION', 'CREAM', 'OINTMENT', 'GEL', 'DROPS', 'INHALER', 'SUPPOSITORY', 'PATCH', 'POWDER', 'DEVICE', 'CONSUMABLE', 'REAGENT', 'OTHER');
CREATE TYPE "SupplyCategory" AS ENUM ('UNCLASSIFIED', 'NOT_A_MEDICINE', 'HOUSEHOLD_REMEDY', 'PHARMACY_MEDICINE', 'PHARMACIST_INITIATED', 'PRESCRIPTION', 'PRESCRIPTION_10', 'SPECIAL_RESTRICTED', 'DANGEROUS_DRUG');
CREATE TYPE "ApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE "StockStatus" AS ENUM ('AVAILABLE', 'QUARANTINED');
CREATE TYPE "MovementType" AS ENUM ('OPENING_BALANCE', 'SUPPLIER_RECEIPT', 'TRANSFER_OUT', 'TRANSFER_IN', 'SALE', 'SALE_REFUND', 'ADJUSTMENT', 'QUARANTINE_OUT', 'QUARANTINE_IN', 'WRITE_OFF', 'DISCREPANCY_FOUND');
CREATE TYPE "RequestKind" AS ENUM ('SUPPLY', 'RETURN');
CREATE TYPE "DiscrepancyOutcome" AS ENUM ('OPEN', 'FOUND_AT_SENDER', 'ARRIVED_LATE', 'LOST', 'DAMAGED');
CREATE TYPE "AdjustmentKind" AS ENUM ('WRITE_OFF', 'CORRECTION', 'RELEASE', 'COUNT', 'OPENING');
CREATE TYPE "TicketKind" AS ENUM ('PRESCRIPTION', 'PHARMACIST_INITIATED');
CREATE TYPE "TicketStatus" AS ENUM ('READY', 'COMPLETED', 'CANCELLED');
CREATE TYPE "PaymentMethod" AS ENUM ('CASH', 'MOBILE_MONEY', 'CARD', 'MEDICAL_AID');

ALTER TYPE "Role" RENAME TO "Role_old";
CREATE TABLE "Role" (
  "id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "siteType" "SiteType",
  "isSystem" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "RolePermission" (
  "roleId" TEXT NOT NULL,
  "permission" TEXT NOT NULL,
  CONSTRAINT "RolePermission_pkey" PRIMARY KEY ("roleId", "permission")
);
CREATE TABLE "UserAssignment" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "roleId" TEXT NOT NULL,
  "siteId" TEXT,
  CONSTRAINT "UserAssignment_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Ingredient" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  CONSTRAINT "Ingredient_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ProductIngredient" (
  "productId" TEXT NOT NULL,
  "ingredientId" TEXT NOT NULL,
  "strengthValue" DECIMAL(12,4) NOT NULL,
  "strengthUnit" TEXT NOT NULL,
  "perValue" DECIMAL(12,4),
  "perUnit" TEXT,
  CONSTRAINT "ProductIngredient_pkey" PRIMARY KEY ("productId", "ingredientId")
);
CREATE TABLE "ProductAlias" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "alias" TEXT NOT NULL,
  CONSTRAINT "ProductAlias_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ProductPack" (
  "id" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "unitsPerPack" INTEGER NOT NULL,
  "barcode" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "ProductPack_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ProductPrice" (
  "id" TEXT NOT NULL,
  "packId" TEXT NOT NULL,
  "siteId" TEXT,
  "amount" DECIMAL(12,2) NOT NULL,
  "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "effectiveFrom" TIMESTAMP(3),
  "requestedById" TEXT NOT NULL,
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProductPrice_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TaxCategory" (
  "id" TEXT NOT NULL,
  "key" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "ratePercent" DECIMAL(5,2) NOT NULL,
  CONSTRAINT "TaxCategory_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ExchangeRate" (
  "id" TEXT NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "perUsd" DECIMAL(18,6) NOT NULL,
  "setById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ExchangeRate_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StockBalance" (
  "id" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "status" "StockStatus" NOT NULL DEFAULT 'AVAILABLE',
  "onHand" INTEGER NOT NULL DEFAULT 0,
  "reserved" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "StockBalance_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StockMovement" (
  "id" TEXT NOT NULL,
  "type" "MovementType" NOT NULL,
  "siteId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "status" "StockStatus" NOT NULL DEFAULT 'AVAILABLE',
  "quantity" INTEGER NOT NULL,
  "balanceAfter" INTEGER NOT NULL,
  "referenceType" TEXT NOT NULL,
  "referenceId" TEXT NOT NULL,
  "note" TEXT,
  "actorId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockMovement_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StockLevel" (
  "siteId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "reorderPoint" INTEGER NOT NULL,
  CONSTRAINT "StockLevel_pkey" PRIMARY KEY ("siteId", "productId")
);
CREATE TABLE "StockReservation" (
  "itemId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "StockReservation_pkey" PRIMARY KEY ("itemId", "batchId")
);
CREATE TABLE "StockDiscrepancy" (
  "id" TEXT NOT NULL,
  "allocationId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "outcome" "DiscrepancyOutcome" NOT NULL DEFAULT 'OPEN',
  "note" TEXT,
  "resolvedById" TEXT,
  "resolvedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockDiscrepancy_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StockAdjustment" (
  "id" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "kind" "AdjustmentKind" NOT NULL,
  "stockStatus" "StockStatus" NOT NULL DEFAULT 'AVAILABLE',
  "quantity" INTEGER NOT NULL,
  "reason" TEXT NOT NULL,
  "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "raisedById" TEXT NOT NULL,
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockAdjustment_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StockCount" (
  "id" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "countedById" TEXT NOT NULL,
  "isOpening" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "StockCount_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "StockCountLine" (
  "id" TEXT NOT NULL,
  "countId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "expected" INTEGER NOT NULL,
  "counted" INTEGER NOT NULL,
  "adjustmentId" TEXT,
  CONSTRAINT "StockCountLine_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Patient" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "phone" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Patient_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Prescription" (
  "id" TEXT NOT NULL,
  "number" SERIAL NOT NULL,
  "kind" "TicketKind" NOT NULL,
  "status" "TicketStatus" NOT NULL DEFAULT 'READY',
  "siteId" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "prescriberName" TEXT,
  "prescriberRegNo" TEXT,
  "issuedOn" DATE,
  "notes" TEXT,
  "releasedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Prescription_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "PrescriptionItem" (
  "id" TEXT NOT NULL,
  "prescriptionId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "directions" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "dispensed" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "PrescriptionItem_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Till" (
  "id" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "code" TEXT NOT NULL,
  "lastReceiptNo" INTEGER NOT NULL DEFAULT 0,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT "Till_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TillShift" (
  "id" TEXT NOT NULL,
  "tillId" TEXT NOT NULL,
  "cashierId" TEXT NOT NULL,
  "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMP(3),
  "closeNote" TEXT,
  "approvedById" TEXT,
  "approvedAt" TIMESTAMP(3),
  CONSTRAINT "TillShift_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "TillShiftCount" (
  "shiftId" TEXT NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "openingFloat" DECIMAL(14,2) NOT NULL,
  "expected" DECIMAL(14,2),
  "counted" DECIMAL(14,2),
  CONSTRAINT "TillShiftCount_pkey" PRIMARY KEY ("shiftId", "currency")
);
CREATE TABLE "Sale" (
  "id" TEXT NOT NULL,
  "receiptNo" TEXT NOT NULL,
  "idempotencyKey" TEXT NOT NULL,
  "shiftId" TEXT NOT NULL,
  "cashierId" TEXT NOT NULL,
  "prescriptionId" TEXT,
  "total" DECIMAL(12,2) NOT NULL,
  "tax" DECIMAL(12,2) NOT NULL,
  "fiscalStatus" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
  "fiscalData" JSONB,
  "soldAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Sale_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "SaleLine" (
  "id" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "packId" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "packs" INTEGER NOT NULL,
  "quantity" INTEGER NOT NULL,
  "packPrice" DECIMAL(12,2) NOT NULL,
  "taxCategoryId" TEXT,
  "taxPercent" DECIMAL(5,2) NOT NULL,
  "tax" DECIMAL(12,2) NOT NULL,
  "lineTotal" DECIMAL(12,2) NOT NULL,
  CONSTRAINT "SaleLine_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "SaleLineBatch" (
  "saleLineId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unitCost" DECIMAL(12,4),
  CONSTRAINT "SaleLineBatch_pkey" PRIMARY KEY ("saleLineId", "batchId")
);
CREATE TABLE "Payment" (
  "id" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "perUsd" DECIMAL(18,6) NOT NULL DEFAULT 1,
  "amountUsd" DECIMAL(12,2) NOT NULL,
  "reference" TEXT,
  "medicalAidName" TEXT,
  "memberNo" TEXT,
  CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Refund" (
  "id" TEXT NOT NULL,
  "saleId" TEXT NOT NULL,
  "shiftId" TEXT NOT NULL,
  "raisedById" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "method" "PaymentMethod" NOT NULL,
  "currency" CHAR(3) NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "amountUsd" DECIMAL(12,2) NOT NULL,
  "status" "ApprovalStatus" NOT NULL DEFAULT 'PENDING',
  "decidedById" TEXT,
  "decidedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Refund_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "RefundLine" (
  "id" TEXT NOT NULL,
  "refundId" TEXT NOT NULL,
  "saleLineId" TEXT NOT NULL,
  "packs" INTEGER NOT NULL,
  "resellable" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "RefundLine_pkey" PRIMARY KEY ("id")
);

-- ── Sites ──
ALTER TABLE "Branch" ADD COLUMN "code" TEXT, ADD COLUMN "licenceNo" TEXT, ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true, ADD COLUMN "newType" "SiteType";
UPDATE "Branch" SET "newType" = CASE WHEN "type" = 'Clinic' THEN 'CLINIC'::"SiteType" ELSE 'PHARMACY'::"SiteType" END;
-- A combined "Pharmacy & Clinic" becomes two sites, because only the pharmacy holds stock and runs a till.
INSERT INTO "Branch" ("id","name","type","newType","address","phone","hours","mapsUrl","updatedAt")
  SELECT "id" || '-clinic', CASE WHEN "name" LIKE '%Pharmacy & Clinic%' THEN replace("name",'Pharmacy & Clinic','Clinic') ELSE "name" || ' (Clinic)' END, 'Clinic', 'CLINIC', "address", "phone", "hours", "mapsUrl", CURRENT_TIMESTAMP
  FROM "Branch" WHERE "type" = 'Pharmacy & Clinic';
UPDATE "Branch" SET "name" = replace("name",'Pharmacy & Clinic','Pharmacy') WHERE "type" = 'Pharmacy & Clinic';
INSERT INTO "Branch" ("id","code","name","type","newType","address","updatedAt") VALUES
('main-warehouse','WH','Main warehouse','Warehouse','WAREHOUSE','To be confirmed',CURRENT_TIMESTAMP),
('clinic-3','CLN3','Clinic 3 (name to be confirmed)','Clinic','CLINIC','To be confirmed',CURRENT_TIMESTAMP),
('dental','DEN','Dental clinic','Dental','DENTAL','To be confirmed',CURRENT_TIMESTAMP),
('lab','LAB','Laboratory','Lab','LAB','To be confirmed',CURRENT_TIMESTAMP);
UPDATE "Branch" SET "code" = m.code FROM (VALUES ('chinhoyi','CHI'),('gumbe','GUM'),('mashwede','MAS'),('high-glen','HGP'),('high-glen-clinic','HGC'),('chitubu','CHT'),('highfield-clinic','HFC')) AS m(id,code) WHERE "Branch"."id" = m.id;
UPDATE "Branch" b SET "code" = 'S' || n.rn FROM (SELECT "id", row_number() OVER (ORDER BY "createdAt","id") AS rn FROM "Branch" WHERE "code" IS NULL) n WHERE b."id" = n."id";
ALTER TABLE "Branch" DROP COLUMN "type";
ALTER TABLE "Branch" RENAME COLUMN "newType" TO "type";
ALTER TABLE "Branch" ALTER COLUMN "type" SET NOT NULL, ALTER COLUMN "code" SET NOT NULL;

-- ── Roles and people ──
INSERT INTO "Role" ("id","key","name","description","siteType","isSystem") VALUES
('super_user','SUPER_USER','Super User','IT team. Manages accounts, roles, sites and tills. Cannot sell, move stock or change prices.',NULL,true),
('director','DIRECTOR','Director','Sees every site and approves prices and write-offs.',NULL,true),
('pharmacist','PHARMACIST','Pharmacist','Runs a pharmacy: stock, prescriptions, refunds and cash-up approval.','PHARMACY'::"SiteType",true),
('till_operator','TILL_OPERATOR','Till operator','Sells at a till and cashes up.','PHARMACY'::"SiteType",true),
('clinic_staff','CLINIC_STAFF','Clinic staff','Searches products and pharmacy availability.','CLINIC'::"SiteType",true),
('dental_staff','DENTAL_STAFF','Dental staff','Searches products and pharmacy availability.','DENTAL'::"SiteType",true),
('lab_staff','LAB_STAFF','Lab staff','Searches products and pharmacy availability.','LAB'::"SiteType",true),
('warehouse_operator','WAREHOUSE_OPERATOR','Warehouse operator','Receives, confirms and dispatches warehouse stock.','WAREHOUSE'::"SiteType",true),
('accounts','ACCOUNTS','Accounts','Sets prices, exchange rates and tax. Approves write-offs and cash-ups.',NULL,true);
INSERT INTO "RolePermission" ("roleId","permission") VALUES
('super_user','user.manage'), ('super_user','role.manage'), ('super_user','site.manage'), ('super_user','till.manage'), ('super_user','audit.view'), ('super_user','product.view'),
('director','user.view'), ('director','audit.view'), ('director','product.view'), ('director','price.view'), ('director','price.approve'), ('director','cost.view'), ('director','stock.view'), ('director','stock.approve'), ('director','sale.view'), ('director','report.view'),
('pharmacist','audit.view'), ('pharmacist','product.view'), ('pharmacist','product.manage'), ('pharmacist','product.classify'), ('pharmacist','price.view'), ('pharmacist','cost.view'), ('pharmacist','stock.view'), ('pharmacist','stock.request'), ('pharmacist','stock.supply'), ('pharmacist','stock.adjust'), ('pharmacist','sale.create'), ('pharmacist','sale.view'), ('pharmacist','refund.approve'), ('pharmacist','shift.approve'), ('pharmacist','prescription.manage'), ('pharmacist','report.view'),
('till_operator','product.view'), ('till_operator','price.view'), ('till_operator','stock.view'), ('till_operator','sale.create'),
('clinic_staff','product.view'), ('clinic_staff','price.view'),
('dental_staff','product.view'), ('dental_staff','price.view'),
('lab_staff','product.view'), ('lab_staff','price.view'),
('warehouse_operator','audit.view'), ('warehouse_operator','product.view'), ('warehouse_operator','product.manage'), ('warehouse_operator','cost.view'), ('warehouse_operator','stock.view'), ('warehouse_operator','stock.receive'), ('warehouse_operator','stock.supply'), ('warehouse_operator','stock.adjust'), ('warehouse_operator','report.view'),
('accounts','audit.view'), ('accounts','product.view'), ('accounts','price.view'), ('accounts','price.manage'), ('accounts','cost.view'), ('accounts','rate.manage'), ('accounts','stock.view'), ('accounts','stock.approve'), ('accounts','sale.view'), ('accounts','shift.approve'), ('accounts','report.view');

-- Old warehouse accounts did both jobs, so they keep both. Remove one under Users when the jobs are split.
INSERT INTO "UserAssignment" ("id","userId","roleId","siteId") SELECT 'ua-su-' || "id", "id", 'super_user', NULL FROM "User" WHERE "role" = 'WAREHOUSE';
INSERT INTO "UserAssignment" ("id","userId","roleId","siteId") SELECT 'ua-wh-' || "id", "id", 'warehouse_operator', 'main-warehouse' FROM "User" WHERE "role" = 'WAREHOUSE';
INSERT INTO "UserAssignment" ("id","userId","roleId","siteId") SELECT 'ua-br-' || u."id", u."id", CASE WHEN b."type" = 'CLINIC' THEN 'clinic_staff' ELSE 'pharmacist' END, b."id" FROM "User" u JOIN "Branch" b ON b."id" = u."branchId" WHERE u."role" = 'BRANCH';
ALTER TABLE "User" DROP CONSTRAINT "User_role_branch_check", DROP COLUMN "role", DROP COLUMN "branchId", ADD COLUMN "professionalRegNo" TEXT;
DROP TYPE "Role_old";
ALTER TABLE "AuditEvent" ADD COLUMN "siteId" TEXT;

-- ── Products ──
INSERT INTO "TaxCategory" ("id","key","name","ratePercent") VALUES ('standard','STANDARD','Standard VAT',15.5),('exempt','EXEMPT','Exempt',0),('zero','ZERO','Zero-rated',0);
ALTER TABLE "Product" ADD COLUMN "brandName" TEXT, ADD COLUMN "dosageForm" "DosageForm" NOT NULL DEFAULT 'OTHER', ADD COLUMN "supplyCategory" "SupplyCategory" NOT NULL DEFAULT 'UNCLASSIFIED', ADD COLUMN "taxCategoryId" TEXT, ADD COLUMN "registrationNo" TEXT, ADD COLUMN "searchText" TEXT NOT NULL DEFAULT '', ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;
UPDATE "Product" SET "dosageForm" = CASE WHEN "unit" ILIKE 'tablet%' THEN 'TABLET'::"DosageForm" WHEN "unit" ILIKE 'capsule%' THEN 'CAPSULE'::"DosageForm" ELSE 'OTHER'::"DosageForm" END;
-- "500 mg" and "500mg" now share one key. The oldest keeps it; later copies stay separate until someone merges them.
UPDATE "Product" p SET "identityKey" = k.key || CASE WHEN k.rn > 1 THEN '#' || p."id" ELSE '' END FROM (
  SELECT "id", key, row_number() OVER (PARTITION BY key ORDER BY "createdAt","id") AS rn FROM (
    SELECT "id","createdAt", lower(regexp_replace("name" || '||' || "strength" || '|' || "dosageForm"::text || '|' || "unit",'\s','','g')) AS key FROM "Product") x) k WHERE k."id" = p."id";
UPDATE "Product" SET "searchText" = lower(concat_ws(' ',"name","strength",regexp_replace("strength",'\s','','g'),"dosageForm"::text,"unit","category","productType"));
INSERT INTO "ProductPack" ("id","productId","name","unitsPerPack") SELECT 'pk-' || "id", "id", 'Single', 1 FROM "Product";

INSERT INTO "StockLevel" ("siteId","productId","reorderPoint") SELECT 'main-warehouse', "id", "lowStockThreshold" FROM "Product" WHERE "lowStockThreshold" IS NOT NULL;
ALTER TABLE "Product" DROP COLUMN "lowStockThreshold";

-- ── Stock: the single company-wide quantity becomes a warehouse balance with an opening ledger line ──
INSERT INTO "StockBalance" ("id","siteId","batchId","status","onHand")
  SELECT 'sb-' || "id", 'main-warehouse', "id", CASE WHEN "expiryDate" < CURRENT_DATE THEN 'QUARANTINED'::"StockStatus" ELSE 'AVAILABLE'::"StockStatus" END, "quantity" FROM "StockBatch" WHERE "quantity" > 0;
INSERT INTO "StockMovement" ("id","type","siteId","batchId","status","quantity","balanceAfter","referenceType","referenceId","note")
  SELECT 'sm-' || "batchId", 'OPENING_BALANCE', "siteId", "batchId", "status", "onHand", "onHand", 'MIGRATION', '202612270002', 'Carried over from the warehouse balance' FROM "StockBalance";
ALTER TABLE "StockBatch" DROP COLUMN "quantity", ADD COLUMN "unitCost" DECIMAL(12,4);
ALTER TABLE "StockReceipt" ADD COLUMN "siteId" TEXT NOT NULL DEFAULT 'main-warehouse', ADD COLUMN "unitCost" DECIMAL(12,4), ADD COLUMN "supplierName" TEXT, ADD COLUMN "deliveryNoteNo" TEXT;
ALTER TABLE "StockReceipt" ALTER COLUMN "siteId" DROP DEFAULT;

-- ── Orders: transfers move at cost, so there is no price to approve ──
ALTER TABLE "StockRequest" ADD COLUMN "kind" "RequestKind" NOT NULL DEFAULT 'SUPPLY', ADD COLUMN "supplyingSiteId" TEXT NOT NULL DEFAULT 'main-warehouse';
ALTER TABLE "StockRequest" ALTER COLUMN "supplyingSiteId" DROP DEFAULT;
-- Open quotes return to the warehouse once, so that confirming them reserves the stock.
UPDATE "StockRequest" SET "status" = 'REQUESTED' WHERE "status" IN ('QUOTED','APPROVED');
ALTER TABLE "DispatchAllocation" ADD COLUMN "stockStatus" "StockStatus" NOT NULL DEFAULT 'AVAILABLE';
INSERT INTO "StockDiscrepancy" ("id","allocationId","quantity","note") SELECT 'sd-' || a."id", a."id", a."quantity" - a."receivedQuantity", d."receiptNote" FROM "DispatchAllocation" a JOIN "Dispatch" d ON d."id" = a."dispatchId" WHERE a."receivedQuantity" < a."quantity";

-- ── Rules the database enforces itself ──
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_quantities_check" CHECK ("onHand" >= 0 AND "reserved" >= 0 AND "reserved" <= "onHand");
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_quantity_check" CHECK ("quantity" <> 0 AND "balanceAfter" >= 0);
ALTER TABLE "ProductPack" ADD CONSTRAINT "ProductPack_units_check" CHECK ("unitsPerPack" > 0);
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_amount_check" CHECK ("amount" > 0);
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_rate_check" CHECK ("perUsd" > 0);
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_quantity_check" CHECK ("quantity" > 0 AND "dispensed" >= 0 AND "dispensed" <= "quantity");
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_quantity_check" CHECK ("packs" > 0 AND "quantity" > 0);
ALTER TABLE "RefundLine" ADD CONSTRAINT "RefundLine_packs_check" CHECK ("packs" > 0);
CREATE FUNCTION prevent_stock_movement_change() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Stock movements cannot be modified or deleted'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER stock_movement_append_only BEFORE UPDATE OR DELETE ON "StockMovement" FOR EACH ROW EXECUTE FUNCTION prevent_stock_movement_change();

CREATE UNIQUE INDEX "Role_key_key" ON "Role"("key");
CREATE UNIQUE INDEX "UserAssignment_userId_roleId_siteId_key" ON "UserAssignment"("userId", "roleId", "siteId");
CREATE UNIQUE INDEX "Ingredient_name_key" ON "Ingredient"("name");
CREATE UNIQUE INDEX "ProductAlias_productId_alias_key" ON "ProductAlias"("productId", "alias");
CREATE UNIQUE INDEX "ProductPack_barcode_key" ON "ProductPack"("barcode");
CREATE UNIQUE INDEX "ProductPack_productId_name_key" ON "ProductPack"("productId", "name");
CREATE UNIQUE INDEX "TaxCategory_key_key" ON "TaxCategory"("key");
CREATE UNIQUE INDEX "StockBalance_siteId_batchId_status_key" ON "StockBalance"("siteId", "batchId", "status");
CREATE UNIQUE INDEX "StockDiscrepancy_allocationId_key" ON "StockDiscrepancy"("allocationId");
CREATE UNIQUE INDEX "StockCountLine_adjustmentId_key" ON "StockCountLine"("adjustmentId");
CREATE UNIQUE INDEX "StockCountLine_countId_batchId_key" ON "StockCountLine"("countId", "batchId");
CREATE UNIQUE INDEX "Prescription_number_key" ON "Prescription"("number");
CREATE UNIQUE INDEX "PrescriptionItem_prescriptionId_productId_key" ON "PrescriptionItem"("prescriptionId", "productId");
CREATE UNIQUE INDEX "Till_siteId_code_key" ON "Till"("siteId", "code");
CREATE UNIQUE INDEX "Sale_receiptNo_key" ON "Sale"("receiptNo");
CREATE UNIQUE INDEX "Sale_idempotencyKey_key" ON "Sale"("idempotencyKey");
CREATE INDEX "UserAssignment_siteId_idx" ON "UserAssignment"("siteId");
CREATE INDEX "ProductIngredient_ingredientId_strengthValue_strengthUnit_idx" ON "ProductIngredient"("ingredientId", "strengthValue", "strengthUnit");
CREATE INDEX "ProductPrice_packId_siteId_status_effectiveFrom_idx" ON "ProductPrice"("packId", "siteId", "status", "effectiveFrom");
CREATE INDEX "ExchangeRate_currency_createdAt_idx" ON "ExchangeRate"("currency", "createdAt");
CREATE INDEX "StockBalance_batchId_idx" ON "StockBalance"("batchId");
CREATE INDEX "StockMovement_siteId_createdAt_idx" ON "StockMovement"("siteId", "createdAt");
CREATE INDEX "StockMovement_batchId_createdAt_idx" ON "StockMovement"("batchId", "createdAt");
CREATE INDEX "StockMovement_referenceType_referenceId_idx" ON "StockMovement"("referenceType", "referenceId");
CREATE INDEX "StockAdjustment_siteId_status_idx" ON "StockAdjustment"("siteId", "status");
CREATE INDEX "Prescription_siteId_status_createdAt_idx" ON "Prescription"("siteId", "status", "createdAt");
CREATE INDEX "TillShift_tillId_openedAt_idx" ON "TillShift"("tillId", "openedAt");
CREATE INDEX "Sale_shiftId_soldAt_idx" ON "Sale"("shiftId", "soldAt");
CREATE INDEX "Sale_soldAt_idx" ON "Sale"("soldAt");
CREATE INDEX "Payment_saleId_idx" ON "Payment"("saleId");
CREATE INDEX "Refund_saleId_idx" ON "Refund"("saleId");
CREATE UNIQUE INDEX "Branch_code_key" ON "Branch"("code");
CREATE INDEX "AuditEvent_siteId_createdAt_idx" ON "AuditEvent"("siteId", "createdAt");
CREATE INDEX "StockRequest_supplyingSiteId_status_idx" ON "StockRequest"("supplyingSiteId", "status");
CREATE UNIQUE INDEX "UserAssignment_groupwide_key" ON "UserAssignment"("userId","roleId") WHERE "siteId" IS NULL;
CREATE UNIQUE INDEX "TillShift_one_open_per_till" ON "TillShift"("tillId") WHERE "closedAt" IS NULL;
CREATE UNIQUE INDEX "TillShift_one_open_per_cashier" ON "TillShift"("cashierId") WHERE "closedAt" IS NULL;

ALTER TABLE "Session" DROP CONSTRAINT IF EXISTS "Session_userId_fkey";
ALTER TABLE "AuditEvent" DROP CONSTRAINT IF EXISTS "AuditEvent_actorId_fkey";
ALTER TABLE "AuditEvent" DROP CONSTRAINT IF EXISTS "AuditEvent_siteId_fkey";
ALTER TABLE "Product" DROP CONSTRAINT IF EXISTS "Product_taxCategoryId_fkey";
ALTER TABLE "StockBatch" DROP CONSTRAINT IF EXISTS "StockBatch_productId_fkey";
ALTER TABLE "StockReceipt" DROP CONSTRAINT IF EXISTS "StockReceipt_siteId_fkey";
ALTER TABLE "StockReceipt" DROP CONSTRAINT IF EXISTS "StockReceipt_batchId_fkey";
ALTER TABLE "StockReceipt" DROP CONSTRAINT IF EXISTS "StockReceipt_receivedById_fkey";
ALTER TABLE "StockRequest" DROP CONSTRAINT IF EXISTS "StockRequest_branchId_fkey";
ALTER TABLE "StockRequest" DROP CONSTRAINT IF EXISTS "StockRequest_supplyingSiteId_fkey";
ALTER TABLE "StockRequest" DROP CONSTRAINT IF EXISTS "StockRequest_createdById_fkey";
ALTER TABLE "RequestItem" DROP CONSTRAINT IF EXISTS "RequestItem_requestId_fkey";
ALTER TABLE "RequestItem" DROP CONSTRAINT IF EXISTS "RequestItem_productId_fkey";
ALTER TABLE "Dispatch" DROP CONSTRAINT IF EXISTS "Dispatch_requestId_fkey";
ALTER TABLE "Dispatch" DROP CONSTRAINT IF EXISTS "Dispatch_dispatchedById_fkey";
ALTER TABLE "Dispatch" DROP CONSTRAINT IF EXISTS "Dispatch_receivedById_fkey";
ALTER TABLE "DispatchAllocation" DROP CONSTRAINT IF EXISTS "DispatchAllocation_dispatchId_fkey";
ALTER TABLE "DispatchAllocation" DROP CONSTRAINT IF EXISTS "DispatchAllocation_itemId_fkey";
ALTER TABLE "DispatchAllocation" DROP CONSTRAINT IF EXISTS "DispatchAllocation_batchId_fkey";
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AuditEvent" ADD CONSTRAINT "AuditEvent_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Product" ADD CONSTRAINT "Product_taxCategoryId_fkey" FOREIGN KEY ("taxCategoryId") REFERENCES "TaxCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockBatch" ADD CONSTRAINT "StockBatch_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockReceipt" ADD CONSTRAINT "StockReceipt_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockReceipt" ADD CONSTRAINT "StockReceipt_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockReceipt" ADD CONSTRAINT "StockReceipt_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_supplyingSiteId_fkey" FOREIGN KEY ("supplyingSiteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockRequest" ADD CONSTRAINT "StockRequest_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RequestItem" ADD CONSTRAINT "RequestItem_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "StockRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "RequestItem" ADD CONSTRAINT "RequestItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Dispatch" ADD CONSTRAINT "Dispatch_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "StockRequest"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Dispatch" ADD CONSTRAINT "Dispatch_dispatchedById_fkey" FOREIGN KEY ("dispatchedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Dispatch" ADD CONSTRAINT "Dispatch_receivedById_fkey" FOREIGN KEY ("receivedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispatchAllocation" ADD CONSTRAINT "DispatchAllocation_dispatchId_fkey" FOREIGN KEY ("dispatchId") REFERENCES "Dispatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispatchAllocation" ADD CONSTRAINT "DispatchAllocation_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "RequestItem"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispatchAllocation" ADD CONSTRAINT "DispatchAllocation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RolePermission" ADD CONSTRAINT "RolePermission_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserAssignment" ADD CONSTRAINT "UserAssignment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserAssignment" ADD CONSTRAINT "UserAssignment_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "UserAssignment" ADD CONSTRAINT "UserAssignment_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductIngredient" ADD CONSTRAINT "ProductIngredient_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductIngredient" ADD CONSTRAINT "ProductIngredient_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductAlias" ADD CONSTRAINT "ProductAlias_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductPack" ADD CONSTRAINT "ProductPack_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_packId_fkey" FOREIGN KEY ("packId") REFERENCES "ProductPack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ProductPrice" ADD CONSTRAINT "ProductPrice_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ExchangeRate" ADD CONSTRAINT "ExchangeRate_setById_fkey" FOREIGN KEY ("setById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockBalance" ADD CONSTRAINT "StockBalance_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockMovement" ADD CONSTRAINT "StockMovement_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockLevel" ADD CONSTRAINT "StockLevel_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockLevel" ADD CONSTRAINT "StockLevel_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "RequestItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockReservation" ADD CONSTRAINT "StockReservation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockDiscrepancy" ADD CONSTRAINT "StockDiscrepancy_allocationId_fkey" FOREIGN KEY ("allocationId") REFERENCES "DispatchAllocation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockDiscrepancy" ADD CONSTRAINT "StockDiscrepancy_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_raisedById_fkey" FOREIGN KEY ("raisedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockAdjustment" ADD CONSTRAINT "StockAdjustment_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockCount" ADD CONSTRAINT "StockCount_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockCount" ADD CONSTRAINT "StockCount_countedById_fkey" FOREIGN KEY ("countedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockCountLine" ADD CONSTRAINT "StockCountLine_countId_fkey" FOREIGN KEY ("countId") REFERENCES "StockCount"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "StockCountLine" ADD CONSTRAINT "StockCountLine_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "StockCountLine" ADD CONSTRAINT "StockCountLine_adjustmentId_fkey" FOREIGN KEY ("adjustmentId") REFERENCES "StockAdjustment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_releasedById_fkey" FOREIGN KEY ("releasedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "Prescription"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PrescriptionItem" ADD CONSTRAINT "PrescriptionItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Till" ADD CONSTRAINT "Till_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TillShift" ADD CONSTRAINT "TillShift_tillId_fkey" FOREIGN KEY ("tillId") REFERENCES "Till"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TillShift" ADD CONSTRAINT "TillShift_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TillShift" ADD CONSTRAINT "TillShift_approvedById_fkey" FOREIGN KEY ("approvedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "TillShiftCount" ADD CONSTRAINT "TillShiftCount_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "TillShift"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "TillShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_cashierId_fkey" FOREIGN KEY ("cashierId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "Prescription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_packId_fkey" FOREIGN KEY ("packId") REFERENCES "ProductPack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleLine" ADD CONSTRAINT "SaleLine_taxCategoryId_fkey" FOREIGN KEY ("taxCategoryId") REFERENCES "TaxCategory"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleLineBatch" ADD CONSTRAINT "SaleLineBatch_saleLineId_fkey" FOREIGN KEY ("saleLineId") REFERENCES "SaleLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleLineBatch" ADD CONSTRAINT "SaleLineBatch_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "TillShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_raisedById_fkey" FOREIGN KEY ("raisedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Refund" ADD CONSTRAINT "Refund_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundLine" ADD CONSTRAINT "RefundLine_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RefundLine" ADD CONSTRAINT "RefundLine_saleLineId_fkey" FOREIGN KEY ("saleLineId") REFERENCES "SaleLine"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
