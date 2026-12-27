ALTER TYPE "RequestStatus" ADD VALUE 'DISPATCHED';
ALTER TYPE "RequestStatus" ADD VALUE 'RECEIVED';
ALTER TABLE "RequestItem" ADD COLUMN "productId" TEXT REFERENCES "Product"("id");
CREATE TABLE "Dispatch" ("id" TEXT PRIMARY KEY, "requestId" TEXT NOT NULL UNIQUE REFERENCES "StockRequest"("id"), "dispatchedById" TEXT NOT NULL REFERENCES "User"("id"), "dispatchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "receivedById" TEXT REFERENCES "User"("id"), "receivedAt" TIMESTAMP(3), "receiptNote" TEXT);
CREATE TABLE "DispatchAllocation" ("id" TEXT PRIMARY KEY, "dispatchId" TEXT NOT NULL REFERENCES "Dispatch"("id"), "itemId" TEXT NOT NULL REFERENCES "RequestItem"("id"), "batchId" TEXT NOT NULL REFERENCES "StockBatch"("id"), "quantity" INTEGER NOT NULL CHECK ("quantity" > 0), "receivedQuantity" INTEGER CHECK ("receivedQuantity" >= 0 AND "receivedQuantity" <= "quantity"), UNIQUE ("itemId", "batchId"));
