CREATE TABLE "Branch" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "type" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "phone" TEXT,
  "hours" TEXT,
  "mapsUrl" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT INTO "Branch" ("id", "name", "type", "address", "phone", "hours", "mapsUrl") VALUES
('chinhoyi', 'Health Direct Pharmacy', 'Pharmacy', '123 Chinhoyi St', '078 129 4681', NULL, 'https://www.google.com/maps/place/?q=place_id:ChIJ-ZyKYwClMRkRi30tF8PpaG4'),
('gumbe', 'Health Direct Pharmacy', 'Pharmacy', 'Spaceman Shops, 7602 Gumbe Rd', '077 338 5366', NULL, 'https://www.google.com/maps/place/?q=place_id:ChIJRaniSAChMRkRmAf-jZ1jUjg'),
('mashwede', 'Health Direct 24hr Pharmacy', 'Pharmacy', '11215 Crner Higlen, Mashwede Complex, and Main St', '077 338 5366', '24 hours', 'https://www.google.com/maps/place/?q=place_id:ChIJi23eIgChMRkRxD-x_crUxFg'),
('high-glen', 'Health Direct Pharmacy & Clinic', 'Pharmacy & Clinic', 'STAND, 27277 High Glen Rd', '078 859 7122', NULL, 'https://www.google.com/maps/place/?q=place_id:ChIJIybMd7GhMRkR3xfOGkKAC5s'),
('chitubu', 'Health Direct Pharmacy - Chitubu Shops Glen Norah', 'Pharmacy', '8555 Chitubu Shopping Center Glen Norah A', NULL, NULL, 'https://www.google.com/maps/place/?q=place_id:ChIJtxYhF-yhMRkR9B9mBtBJWNw'),
('highfield-clinic', 'Health Direct 24hr Clinic', 'Clinic', '11215 Highfield', '077 366 5351', '24 hours', 'https://www.google.com/maps/place/?q=place_id:ChIJf5ryagChMRkRk8N6sUERdRc');
