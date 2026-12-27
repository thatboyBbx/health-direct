-- Dispensary: families, doctors, prescriptions with repeats and owings, dangerous drugs checks, and the stock bridge.
CREATE TYPE "ScriptStatus" AS ENUM ('SENT', 'ACTIVE', 'DECLINED', 'CANCELLED', 'FINISHED');
CREATE TYPE "IssueKind" AS ENUM ('SUPPLY', 'OWING', 'WRITTEN_OFF');

CREATE TABLE "Dispensing" (
  "id" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "recordedById" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Dispensing_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "DispensingLine" (
  "dispensingId" TEXT NOT NULL,
  "batchId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "reversed" INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT "DispensingLine_pkey" PRIMARY KEY ("dispensingId", "batchId")
);
CREATE TABLE "DispensingReversal" (
  "id" TEXT NOT NULL,
  "dispensingId" TEXT NOT NULL,
  "branchId" TEXT NOT NULL,
  "reference" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "lines" JSONB NOT NULL,
  "recordedById" TEXT NOT NULL,
  "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "DispensingReversal_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Prescriber" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "regNo" TEXT,
  "practice" TEXT,
  "phone" TEXT,
  "userId" TEXT,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Prescriber_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "Script" (
  "id" TEXT NOT NULL,
  "number" SERIAL NOT NULL,
  "status" "ScriptStatus" NOT NULL,
  "siteId" TEXT NOT NULL,
  "fromSiteId" TEXT,
  "patientId" TEXT NOT NULL,
  "prescriberId" TEXT NOT NULL,
  "issuedOn" DATE NOT NULL,
  "repeats" INTEGER NOT NULL DEFAULT 0,
  "repeatDays" INTEGER,
  "note" TEXT,
  "createdById" TEXT NOT NULL,
  "decidedById" TEXT,
  "decisionNote" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Script_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ScriptItem" (
  "scriptId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "directions" TEXT NOT NULL,
  CONSTRAINT "ScriptItem_pkey" PRIMARY KEY ("scriptId", "productId")
);
CREATE TABLE "ScriptIssue" (
  "id" TEXT NOT NULL,
  "scriptId" TEXT NOT NULL,
  "kind" "IssueKind" NOT NULL,
  "orderId" TEXT,
  "requestKey" TEXT NOT NULL,
  "note" TEXT,
  "issuedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScriptIssue_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "ScriptIssueItem" (
  "issueId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  CONSTRAINT "ScriptIssueItem_pkey" PRIMARY KEY ("issueId", "productId")
);
CREATE TABLE "RegisterCheck" (
  "id" TEXT NOT NULL,
  "siteId" TEXT NOT NULL,
  "productId" TEXT NOT NULL,
  "expected" INTEGER NOT NULL,
  "counted" INTEGER NOT NULL,
  "note" TEXT,
  "witness" TEXT,
  "checkedById" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "RegisterCheck_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "Patient" ADD COLUMN "title" TEXT, ADD COLUMN "dateOfBirth" DATE, ADD COLUMN "street" TEXT, ADD COLUMN "area" TEXT, ADD COLUMN "city" TEXT, ADD COLUMN "suffix" TEXT, ADD COLUMN "notes" TEXT, ADD COLUMN "smsConsent" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "mainMemberId" TEXT;
UPDATE "Patient" SET "street" = "address";
ALTER TABLE "SaleOrder" ADD COLUMN "dispensingRef" TEXT;
ALTER TABLE "Sale" ADD COLUMN "dispensingId" TEXT;

-- Earlier sales get a dispensing record, so that they can still be refunded.
INSERT INTO "Dispensing" ("id", "reference", "branchId", "recordedById", "recordedAt") SELECT 'disp-' || s."id", s."receiptNo", t."siteId", s."cashierId", s."soldAt" FROM "Sale" s JOIN "TillShift" h ON h."id" = s."shiftId" JOIN "Till" t ON t."id" = h."tillId";
INSERT INTO "DispensingLine" ("dispensingId", "batchId", "productId", "quantity", "reversed")
  SELECT 'disp-' || l."saleId", k."batchId", l."productId", SUM(k."quantity")::int, LEAST(SUM(k."quantity"), COALESCE((SELECT SUM(m."quantity") FROM "StockMovement" m JOIN "Refund" r ON r."id" = m."referenceId" WHERE m."type" = 'SALE_REFUND' AND r."saleId" = l."saleId" AND m."batchId" = k."batchId"), 0))::int
  FROM "SaleLineBatch" k JOIN "SaleLine" l ON l."id" = k."saleLineId" GROUP BY l."saleId", k."batchId", l."productId";
UPDATE "Sale" SET "dispensingId" = 'disp-' || "id";
-- Stock now leaves the books when a delivery leaves. Orders already on the road are called back so they can be sent again.
UPDATE "StockBalance" b SET "reserved" = b."reserved" - r.total FROM (SELECT o."siteId", x."batchId", SUM(x."quantity") AS total FROM "OrderReservation" x JOIN "SaleOrder" o ON o."id" = x."orderId" GROUP BY 1, 2) r WHERE b."siteId" = r."siteId" AND b."batchId" = r."batchId" AND b."status" = 'AVAILABLE';
UPDATE "SaleOrder" SET "status" = CASE WHEN "reviewedById" IS NULL THEN 'SAVED' ELSE 'APPROVED' END::"OrderStatus", "version" = "version" + 1, "note" = 'Not delivered: called back when the system was updated' WHERE "status" = 'OUT_FOR_DELIVERY';
DROP TABLE "OrderReservation";

ALTER TABLE "DispensingLine" ADD CONSTRAINT "DispensingLine_quantity_check" CHECK ("quantity" > 0 AND "reversed" >= 0 AND "reversed" <= "quantity");
ALTER TABLE "Script" ADD CONSTRAINT "Script_repeats_check" CHECK ("repeats" >= 0 AND ("repeats" = 0 OR "repeatDays" > 0));
ALTER TABLE "ScriptItem" ADD CONSTRAINT "ScriptItem_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "ScriptIssueItem" ADD CONSTRAINT "ScriptIssueItem_quantity_check" CHECK ("quantity" > 0);
ALTER TABLE "RegisterCheck" ADD CONSTRAINT "RegisterCheck_counted_check" CHECK ("counted" >= 0);
CREATE FUNCTION prevent_register_check_change() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'Register checks cannot be modified or deleted'; END; $$ LANGUAGE plpgsql;
CREATE TRIGGER register_check_append_only BEFORE UPDATE OR DELETE ON "RegisterCheck" FOR EACH ROW EXECUTE FUNCTION prevent_register_check_change();

INSERT INTO "Role" ("id","key","name","description","siteType","isSystem") VALUES
('clinic_prescriber','CLINIC_PRESCRIBER','Clinic doctor or nurse','Writes prescriptions and sends them to one of our pharmacies.','CLINIC'::"SiteType",true),
('dental_prescriber','DENTAL_PRESCRIBER','Dentist','Writes prescriptions and sends them to one of our pharmacies.','DENTAL'::"SiteType",true);
INSERT INTO "RolePermission" ("roleId","permission") SELECT r, p FROM unnest(ARRAY['clinic_prescriber','dental_prescriber']) r, unnest(ARRAY['product.view','price.view','prescription.write']) p;

CREATE UNIQUE INDEX "Sale_dispensingId_key" ON "Sale"("dispensingId");
CREATE UNIQUE INDEX "Dispensing_branchId_reference_key" ON "Dispensing"("branchId", "reference");
CREATE UNIQUE INDEX "DispensingReversal_branchId_reference_key" ON "DispensingReversal"("branchId", "reference");
CREATE UNIQUE INDEX "Prescriber_userId_key" ON "Prescriber"("userId");
CREATE UNIQUE INDEX "Script_number_key" ON "Script"("number");
CREATE UNIQUE INDEX "ScriptIssue_orderId_key" ON "ScriptIssue"("orderId");
CREATE UNIQUE INDEX "ScriptIssue_requestKey_key" ON "ScriptIssue"("requestKey");
CREATE INDEX "Script_siteId_status_createdAt_idx" ON "Script"("siteId", "status", "createdAt");
CREATE INDEX "Script_fromSiteId_createdAt_idx" ON "Script"("fromSiteId", "createdAt");
CREATE INDEX "Script_patientId_idx" ON "Script"("patientId");
CREATE INDEX "ScriptIssue_scriptId_createdAt_idx" ON "ScriptIssue"("scriptId", "createdAt");
CREATE INDEX "RegisterCheck_siteId_productId_createdAt_idx" ON "RegisterCheck"("siteId", "productId", "createdAt");
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_mainMemberId_fkey" FOREIGN KEY ("mainMemberId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Sale" ADD CONSTRAINT "Sale_dispensingId_fkey" FOREIGN KEY ("dispensingId") REFERENCES "Dispensing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Dispensing" ADD CONSTRAINT "Dispensing_branchId_fkey" FOREIGN KEY ("branchId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Dispensing" ADD CONSTRAINT "Dispensing_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispensingLine" ADD CONSTRAINT "DispensingLine_dispensingId_fkey" FOREIGN KEY ("dispensingId") REFERENCES "Dispensing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispensingLine" ADD CONSTRAINT "DispensingLine_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "StockBatch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispensingLine" ADD CONSTRAINT "DispensingLine_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispensingReversal" ADD CONSTRAINT "DispensingReversal_dispensingId_fkey" FOREIGN KEY ("dispensingId") REFERENCES "Dispensing"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DispensingReversal" ADD CONSTRAINT "DispensingReversal_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Prescriber" ADD CONSTRAINT "Prescriber_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Script" ADD CONSTRAINT "Script_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Script" ADD CONSTRAINT "Script_fromSiteId_fkey" FOREIGN KEY ("fromSiteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Script" ADD CONSTRAINT "Script_patientId_fkey" FOREIGN KEY ("patientId") REFERENCES "Patient"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Script" ADD CONSTRAINT "Script_prescriberId_fkey" FOREIGN KEY ("prescriberId") REFERENCES "Prescriber"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Script" ADD CONSTRAINT "Script_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "Script" ADD CONSTRAINT "Script_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScriptItem" ADD CONSTRAINT "ScriptItem_scriptId_fkey" FOREIGN KEY ("scriptId") REFERENCES "Script"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScriptItem" ADD CONSTRAINT "ScriptItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScriptIssue" ADD CONSTRAINT "ScriptIssue_scriptId_fkey" FOREIGN KEY ("scriptId") REFERENCES "Script"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScriptIssue" ADD CONSTRAINT "ScriptIssue_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "SaleOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScriptIssue" ADD CONSTRAINT "ScriptIssue_issuedById_fkey" FOREIGN KEY ("issuedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScriptIssueItem" ADD CONSTRAINT "ScriptIssueItem_issueId_fkey" FOREIGN KEY ("issueId") REFERENCES "ScriptIssue"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ScriptIssueItem" ADD CONSTRAINT "ScriptIssueItem_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RegisterCheck" ADD CONSTRAINT "RegisterCheck_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Branch"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RegisterCheck" ADD CONSTRAINT "RegisterCheck_productId_fkey" FOREIGN KEY ("productId") REFERENCES "Product"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "RegisterCheck" ADD CONSTRAINT "RegisterCheck_checkedById_fkey" FOREIGN KEY ("checkedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
