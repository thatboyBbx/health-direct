-- Till orders, customer records, shop accounts and medical aid split.
CREATE TYPE "AccountEntryType" AS ENUM ('SALE', 'PAYMENT', 'REFUND');
CREATE TYPE "OrderStatus" AS ENUM ('SAVED', 'QUEUED', 'AWAITING_PHARMACIST', 'APPROVED', 'DENIED', 'OUT_FOR_DELIVERY', 'COMPLETED', 'CANCELLED');
CREATE TYPE "AmountType" AS ENUM ('PERCENT', 'AMOUNT');

CREATE TABLE "CustomerMedicine" (
  "id" TEXT NOT NULL,
  "patientId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "directions" TEXT NOT NULL DEFAULT '',
  "prescriberName" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "addedById" TEXT NOT NULL,
  "confirmedById" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "CustomerMedicine_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "CustomerAccount" (
  "id" TEXT NOT NULL,
  "number" SERIAL NOT NULL,
  "patientId" TEXT NOT NULL,
  "creditLimit" DECIMAL(12,2) NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "openedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CustomerAccount_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "AccountEntry" (
  "id" TEXT NOT NULL,
  "accountId" TEXT NOT NULL,
  "type" "AccountEntryType" NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "saleId" TEXT,
  "refundId" TEXT,
  "shiftId" TEXT,
  "method" "PaymentMethod",
  "currency" CHAR(3),
  "tendered" DECIMAL(14,2),
  "reference" TEXT,
  "actorId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AccountEntry_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Setting" (
  "key" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  CONSTRAINT "Setting_pkey" PRIMARY KEY ("key")
);
CREATE TABLE "SaleOrder" (
  "id" TEXT NOT NULL,
  "number" SERIAL NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  "siteId" TEXT NOT NULL,
  "status" "OrderStatus" NOT NULL,
  "customerId" TEXT,
  "createdById" TEXT NOT NULL,
  "note" TEXT,
  "total" DECIMAL(12,2) NOT NULL,
  "discountType" "AmountType",
  "discountValue" DECIMAL(12,2),
  "discountReason" TEXT,
  "aidRequested" BOOLEAN NOT NULL DEFAULT false,
  "aidName" TEXT,
  "aidMemberNo" TEXT,
  "aidAuthNo" TEXT,
  "aidType" "AmountType",
  "aidValue" DECIMAL(12,2),
  "aidUsd" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "reviewedById" TEXT,
  "reviewedAt" TIMESTAMP(3),
  "reviewNote" TEXT,
  "prescriptionId" TEXT,
  "queueNo" INTEGER,
  "queuedAt" TIMESTAMP(3),
  "deliveryAddress" TEXT,
  "deliveryPhone" TEXT,
  "driver" TEXT,
  "sentAt" TIMESTAMP(3),
  "saleId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "SaleOrder_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "SaleOrderLine" (
  "orderId" TEXT NOT NULL,
  "packId" TEXT NOT NULL,
  "packs" INTEGER NOT NULL,
  "directions" TEXT NOT NULL DEFAULT '',
  "aidCovered" BOOLEAN NOT NULL DEFAULT false,
  CONSTRAINT "SaleOrderLine_pkey" PRIMARY KEY ("orderId", "packId")
);
CREATE TABLE "OrderReservation" (
  "orderId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "OrderReservation_pkey" PRIMARY KEY ("orderId", "batchId")
);

ALTER TABLE "Product" ADD COLUMN "description" TEXT NOT NULL DEFAULT '', ADD COLUMN "isCommon" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "onDutySiteId" TEXT;
ALTER TABLE "Patient" ADD COLUMN "firstName" TEXT NOT NULL DEFAULT '', ADD COLUMN "surname" TEXT NOT NULL DEFAULT '', ADD COLUMN "address" TEXT, ADD COLUMN "medicalAidName" TEXT, ADD COLUMN "memberNo" TEXT, ADD COLUMN "allergies" TEXT;
-- The last word of an existing name becomes the surname.
UPDATE "Patient" SET "surname" = regexp_replace(btrim("name"), '^.*\s', ''), "firstName" = CASE WHEN btrim("name") ~ '\s' THEN regexp_replace(btrim("name"), '\s+\S+$', '') ELSE '' END;
ALTER TABLE "Sale" ADD COLUMN "customerId" TEXT, ADD COLUMN "subtotal" DECIMAL(12,2) NOT NULL DEFAULT 0, ADD COLUMN "discount" DECIMAL(12,2) NOT NULL DEFAULT 0, ADD COLUMN "discountReason" TEXT;
UPDATE "Sale" s SET "subtotal" = s."total", "customerId" = (SELECT p."patientId" FROM "Prescription" p WHERE p."id" = s."prescriptionId");
ALTER TABLE "SaleLine" ADD COLUMN "discount" DECIMAL(12,2) NOT NULL DEFAULT 0, ADD COLUMN "aidUsd" DECIMAL(12,2) NOT NULL DEFAULT 0;
UPDATE "SaleLine" l SET "aidUsd" = ROUND(l."lineTotal" * a.paid / s."total", 2) FROM "Sale" s JOIN (SELECT "saleId", SUM("amountUsd") AS paid FROM "Payment" WHERE "method" = 'MEDICAL_AID' GROUP BY 1) a ON a."saleId" = s."id" WHERE l."saleId" = s."id" AND s."total" > 0;
ALTER TABLE "Refund" ADD COLUMN "aidUsd" DECIMAL(12,2) NOT NULL DEFAULT 0, ADD COLUMN "accountUsd" DECIMAL(12,2) NOT NULL DEFAULT 0;
-- Medicines already released go onto each customer's record.
INSERT INTO "CustomerMedicine" ("id","patientId","productId","quantity","directions","prescriberName","addedById","confirmedById","updatedAt")
  SELECT DISTINCT ON (p."patientId", i."productId") 'cm-' || i."id", p."patientId", i."productId", i."quantity", i."directions", p."prescriberName", p."releasedById", p."releasedById", CURRENT_TIMESTAMP
  FROM "PrescriptionItem" i JOIN "Prescription" p ON p."id" = i."prescriptionId" WHERE p."status" <> 'CANCELLED' ORDER BY p."patientId", i."productId", p."createdAt" DESC;
-- Releases now travel with a till order, so unused ones from the earlier version are closed and sent again.
UPDATE "Prescription" SET "status" = 'CANCELLED', "notes" = concat_ws(' ', "notes", '(Closed when till orders were introduced)') WHERE "status" = 'READY';
INSERT INTO "RolePermission" ("roleId","permission") SELECT "id", 'account.manage' FROM "Role" WHERE "key" = 'ACCOUNTS';
INSERT INTO "Setting" ("key","value") VALUES ('till_discount_percent','5');
-- Everyday items start as "common", so the till has a sensible first page before any sales.
UPDATE "Product" SET "isCommon" = true WHERE "supplyCategory" IN ('HOUSEHOLD_REMEDY','PHARMACY_MEDICINE');

ALTER TABLE "CustomerMedicine" ADD CONSTRAINT "CustomerMedicine_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_limit_check" CHECK ("creditLimit" >= 0);
ALTER TABLE "AccountEntry" ADD CONSTRAINT "AccountEntry_amount_check" CHECK ("amount" <> 0);
ALTER TABLE "SaleOrderLine" ADD CONSTRAINT "SaleOrderLine_packs_check" CHECK ("packs" > 0);
CREATE FUNCTION prevent_account_entry_change() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Account entries cannot be modified or deleted'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER account_entry_append_only BEFORE UPDATE OR DELETE ON "AccountEntry" FOR EACH ROW EXECUTE FUNCTION prevent_account_entry_change();

CREATE UNIQUE INDEX "CustomerMedicine_patientId_productId_key" ON "CustomerMedicine"("patientId", "productId");
CREATE UNIQUE INDEX "CustomerAccount_number_key" ON "CustomerAccount"("number");
CREATE UNIQUE INDEX "CustomerAccount_patientId_key" ON "CustomerAccount"("patientId");
CREATE UNIQUE INDEX "SaleOrder_number_key" ON "SaleOrder"("number");
CREATE UNIQUE INDEX "SaleOrder_prescriptionId_key" ON "SaleOrder"("prescriptionId");
CREATE UNIQUE INDEX "SaleOrder_saleId_key" ON "SaleOrder"("saleId");
CREATE INDEX "Sale_customerId_soldAt_idx" ON "Sale"("customerId", "soldAt");
CREATE INDEX "AccountEntry_accountId_createdAt_idx" ON "AccountEntry"("accountId", "createdAt");
CREATE INDEX "AccountEntry_shiftId_idx" ON "AccountEntry"("shiftId");
CREATE INDEX "SaleOrder_siteId_status_updatedAt_idx" ON "SaleOrder"("siteId", "status", "updatedAt");

ALTER TABLE "User" ADD CONSTRAINT "User_onDutySiteId_fkey" FOREIGN KEY ("onDutySiteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerMedicine" ADD CONSTRAINT "CustomerMedicine_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "CustomerMedicine" ADD CONSTRAINT "CustomerMedicine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerMedicine" ADD CONSTRAINT "CustomerMedicine_addedById_fkey" FOREIGN KEY ("addedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerMedicine" ADD CONSTRAINT "CustomerMedicine_confirmedById_fkey" FOREIGN KEY ("confirmedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CustomerAccount" ADD CONSTRAINT "CustomerAccount_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountEntry" ADD CONSTRAINT "AccountEntry_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CustomerAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountEntry" ADD CONSTRAINT "AccountEntry_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountEntry" ADD CONSTRAINT "AccountEntry_refundId_fkey" FOREIGN KEY ("refundId") REFERENCES "Refund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountEntry" ADD CONSTRAINT "AccountEntry_shiftId_fkey" FOREIGN KEY ("shiftId") REFERENCES "TillShift"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AccountEntry" ADD CONSTRAINT "AccountEntry_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_prescriptionId_fkey" FOREIGN KEY ("prescriptionId") REFERENCES "Prescription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrder" ADD CONSTRAINT "SaleOrder_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "Sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SaleOrderLine" ADD CONSTRAINT "SaleOrderLine_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SaleOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SaleOrderLine" ADD CONSTRAINT "SaleOrderLine_packId_fkey" FOREIGN KEY ("packId") REFERENCES "ProductPack"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OrderReservation" ADD CONSTRAINT "OrderReservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SaleOrder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OrderReservation" ADD CONSTRAINT "OrderReservation_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
