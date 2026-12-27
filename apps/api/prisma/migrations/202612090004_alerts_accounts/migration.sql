ALTER TABLE "User" ADD COLUMN "isActive" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "Product" ADD COLUMN "lowStockThreshold" INTEGER CHECK ("lowStockThreshold" >= 0);
CREATE TABLE "AuditEvent" ("id" TEXT PRIMARY KEY, "actorId" TEXT NOT NULL REFERENCES "User"("id"), "action" TEXT NOT NULL, "targetType" TEXT NOT NULL, "targetId" TEXT NOT NULL, "description" TEXT NOT NULL, "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "AuditEvent_createdAt_idx" ON "AuditEvent"("createdAt");
