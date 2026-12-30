-- ExpiryGuard retail platform: complete PostgreSQL schema. Mirror of the SQL Server migration in
-- ../migrations/, with quoted PascalCase identifiers so the same T-SQL queries (translated at
-- runtime in server/db-pg.js) can reference columns as "StoreId", tables as store."Stores" etc.
-- Applied once by server/db-pg.js, which records each file name in store."SchemaVersions".
CREATE SCHEMA IF NOT EXISTS store;

CREATE TABLE store."Stores" (
  "StoreId"          SERIAL PRIMARY KEY,
  "Name"             VARCHAR(100) NOT NULL,
  "Address"          VARCHAR(200) NOT NULL DEFAULT '',
  "IsDemo"           SMALLINT NOT NULL DEFAULT 0,
  "CriticalDays"     INTEGER NOT NULL DEFAULT 7,
  "SoonDays"         INTEGER NOT NULL DEFAULT 30,
  "SalesWindowDays"  INTEGER NOT NULL DEFAULT 30,
  "SellOnExpiryDay"  SMALLINT NOT NULL DEFAULT 0,
  "SoonDiscount"     NUMERIC(5,2) NOT NULL DEFAULT 20,
  "CriticalDiscount" NUMERIC(5,2) NOT NULL DEFAULT 40,
  "WriteOffApproval" SMALLINT NOT NULL DEFAULT 1,
  "CreatedAt"        TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "CK_Stores_Thresholds" CHECK ("CriticalDays" >= 1 AND "SoonDays" > "CriticalDays" AND "SoonDays" <= 365),
  CONSTRAINT "CK_Stores_Window" CHECK ("SalesWindowDays" BETWEEN 7 AND 365),
  CONSTRAINT "CK_Stores_Discounts" CHECK ("SoonDiscount" BETWEEN 1 AND 90 AND "CriticalDiscount" BETWEEN 1 AND 90)
);

CREATE TABLE store."Roles" (
  "RoleCode" VARCHAR(20) PRIMARY KEY,
  "Name"     VARCHAR(40) NOT NULL
);
INSERT INTO store."Roles" VALUES ('OPERATOR', 'Inventory Operator'), ('SHELF', 'Shelf Staff'), ('MANAGEMENT', 'Management');

CREATE TABLE store."Users" (
  "UserId"             SERIAL PRIMARY KEY,
  "StoreId"            INTEGER NOT NULL REFERENCES store."Stores",
  "Username"           VARCHAR(40) NOT NULL UNIQUE,
  "FullName"           VARCHAR(80) NOT NULL,
  "Phone"              VARCHAR(40) NOT NULL DEFAULT '',
  "RoleCode"           VARCHAR(20) NOT NULL REFERENCES store."Roles",
  "PasswordHash"       VARCHAR(200) NOT NULL,
  "IsActive"           SMALLINT NOT NULL DEFAULT 1,
  "MustChangePassword" SMALLINT NOT NULL DEFAULT 0,
  "FailedLogins"       INTEGER NOT NULL DEFAULT 0,
  "LockedUntil"        TIMESTAMP(0) NULL,
  "LastLoginAt"        TIMESTAMP(0) NULL,
  "CreatedAt"          TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE store."Sessions" (
  "TokenHash" CHAR(64) PRIMARY KEY,
  "UserId"    INTEGER NOT NULL REFERENCES store."Users",
  "CreatedAt" TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "ExpiresAt" TIMESTAMP(0) NOT NULL
);
CREATE INDEX "IX_Sessions_User" ON store."Sessions" ("UserId");

CREATE TABLE store."Categories" (
  "CategoryId" SERIAL PRIMARY KEY,
  "StoreId"    INTEGER NOT NULL REFERENCES store."Stores",
  "Name"       VARCHAR(40) NOT NULL,
  CONSTRAINT "UQ_Categories" UNIQUE ("StoreId", "Name")
);

CREATE TABLE store."StockLocations" (
  "LocationId" SERIAL PRIMARY KEY,
  "StoreId"    INTEGER NOT NULL REFERENCES store."Stores",
  "Zone"       VARCHAR(12) NOT NULL CHECK ("Zone" IN ('WAREHOUSE', 'SHELF')),
  "Name"       VARCHAR(40) NOT NULL,
  CONSTRAINT "UQ_StockLocations" UNIQUE ("StoreId", "Zone", "Name")
);

CREATE TABLE store."Suppliers" (
  "SupplierId"       SERIAL PRIMARY KEY,
  "StoreId"          INTEGER NOT NULL REFERENCES store."Stores",
  "Name"             VARCHAR(100) NOT NULL,
  "ContactName"      VARCHAR(80) NOT NULL DEFAULT '',
  "Phone"            VARCHAR(40) NOT NULL DEFAULT '',
  "Email"            VARCHAR(120) NOT NULL DEFAULT '',
  "AcceptsReturns"   SMALLINT NOT NULL DEFAULT 0,
  "AcceptsExpired"   SMALLINT NOT NULL DEFAULT 0,
  "ReturnNoticeDays" INTEGER NOT NULL DEFAULT 0,
  "CreditPercent"    NUMERIC(5,2) NOT NULL DEFAULT 0,
  "PolicyNote"       VARCHAR(300) NOT NULL DEFAULT '',
  "IsActive"         SMALLINT NOT NULL DEFAULT 1,
  CONSTRAINT "UQ_Suppliers" UNIQUE ("StoreId", "Name"),
  CONSTRAINT "CK_Suppliers_Policy" CHECK ("ReturnNoticeDays" BETWEEN 0 AND 365 AND "CreditPercent" BETWEEN 0 AND 100)
);

CREATE TABLE store."Products" (
  "ProductId"      SERIAL PRIMARY KEY,
  "StoreId"        INTEGER NOT NULL REFERENCES store."Stores",
  "CategoryId"     INTEGER NOT NULL REFERENCES store."Categories",
  "Subcategory"    VARCHAR(40) NOT NULL DEFAULT '',
  "Name"           VARCHAR(120) NOT NULL,
  "Brand"          VARCHAR(60) NOT NULL DEFAULT '',
  "Sku"            VARCHAR(32) NOT NULL,
  "Barcode"        VARCHAR(32) NULL,
  "CartonBarcode"  VARCHAR(32) NULL,
  "UnitsPerCarton" INTEGER NULL CHECK ("UnitsPerCarton" BETWEEN 1 AND 10000),
  "Unit"           VARCHAR(20) NOT NULL DEFAULT 'piece',
  "SellingPrice"   NUMERIC(12,2) NULL CHECK ("SellingPrice" >= 0),
  "Description"    VARCHAR(500) NOT NULL DEFAULT '',
  "IsActive"       SMALLINT NOT NULL DEFAULT 1,
  "CreatedBy"      INTEGER NULL REFERENCES store."Users",
  "CreatedAt"      TIMESTAMP(0) NOT NULL,
  CONSTRAINT "UQ_SProducts_Sku" UNIQUE ("StoreId", "Sku")
);
CREATE UNIQUE INDEX "UQ_SProducts_Barcode" ON store."Products" ("StoreId", "Barcode") WHERE "Barcode" IS NOT NULL;
CREATE UNIQUE INDEX "UQ_SProducts_CartonBarcode" ON store."Products" ("StoreId", "CartonBarcode") WHERE "CartonBarcode" IS NOT NULL;
CREATE INDEX "IX_SProducts_Category" ON store."Products" ("CategoryId");

CREATE TABLE store."ProductImages" (
  "ProductId" INTEGER PRIMARY KEY REFERENCES store."Products",
  "MimeType"  VARCHAR(20) NOT NULL,
  "Data"      BYTEA NOT NULL,
  "Version"   INTEGER NOT NULL DEFAULT 1
);

-- Batches: one row per product + expiry + lot + supplier + cost. BatchCode is generated from the id.
CREATE TABLE store."Batches" (
  "BatchId"             SERIAL PRIMARY KEY,
  "StoreId"             INTEGER NOT NULL REFERENCES store."Stores",
  "ProductId"           INTEGER NOT NULL REFERENCES store."Products",
  "SupplierId"          INTEGER NULL REFERENCES store."Suppliers",
  "BatchCode"           VARCHAR(12) GENERATED ALWAYS AS ('B' || LPAD("BatchId"::text, 3, '0')) STORED,
  "LotNumber"           VARCHAR(40) NULL,
  "MfgDate"             DATE NULL,
  "MfgMonthOnly"        SMALLINT NOT NULL DEFAULT 0,
  "ExpiryDate"          DATE NULL,
  "ExpiryMonthOnly"     SMALLINT NOT NULL DEFAULT 0,
  "DateKind"            VARCHAR(3) NOT NULL DEFAULT 'EXP' CHECK ("DateKind" IN ('EXP', 'BB')),
  "DateVerified"        SMALLINT NOT NULL,
  "ReceivedDate"        DATE NOT NULL,
  "InitialQuantity"     INTEGER NOT NULL CHECK ("InitialQuantity" >= 0),
  "UnitCost"            NUMERIC(12,2) NULL CHECK ("UnitCost" >= 0),
  "UnitPrice"           NUMERIC(12,2) NULL CHECK ("UnitPrice" >= 0),
  "WarehouseLocationId" INTEGER NULL REFERENCES store."StockLocations",
  "ShelfLocationId"     INTEGER NULL REFERENCES store."StockLocations",
  "OcrText"             TEXT NULL,
  "LegacyId"            VARCHAR(80) NULL,
  "CreatedBy"           INTEGER NULL REFERENCES store."Users",
  "CreatedAt"           TIMESTAMP(0) NOT NULL,
  CONSTRAINT "CK_Batches_Dates" CHECK ("MfgDate" IS NULL OR "ExpiryDate" IS NULL OR "ExpiryDate" >= "MfgDate")
);
CREATE INDEX "IX_Batches_Product" ON store."Batches" ("ProductId", "ExpiryDate");
CREATE INDEX "IX_Batches_Expiry" ON store."Batches" ("StoreId", "ExpiryDate");
CREATE UNIQUE INDEX "UQ_Batches_Legacy" ON store."Batches" ("StoreId", "LegacyId") WHERE "LegacyId" IS NOT NULL;

CREATE TABLE store."Receipts" (
  "ReceiptId"      SERIAL PRIMARY KEY,
  "StoreId"        INTEGER NOT NULL REFERENCES store."Stores",
  "BatchId"        INTEGER NOT NULL REFERENCES store."Batches",
  "SupplierId"     INTEGER NULL REFERENCES store."Suppliers",
  "Quantity"       INTEGER NOT NULL CHECK ("Quantity" > 0),
  "Cartons"        INTEGER NULL,
  "UnitsPerCarton" INTEGER NULL,
  "UnitCost"       NUMERIC(12,2) NULL,
  "ReceivedDate"   DATE NOT NULL,
  "Source"         VARCHAR(10) NOT NULL CHECK ("Source" IN ('SCAN', 'MANUAL', 'MIGRATION')),
  "UserId"         INTEGER NOT NULL REFERENCES store."Users",
  "CreatedAt"      TIMESTAMP(0) NOT NULL
);
CREATE INDEX "IX_Receipts_Batch" ON store."Receipts" ("BatchId");
CREATE INDEX "IX_Receipts_Date" ON store."Receipts" ("StoreId", "CreatedAt");

CREATE TABLE store."InventoryBalances" (
  "BatchId"  INTEGER NOT NULL REFERENCES store."Batches",
  "Zone"     VARCHAR(12) NOT NULL CHECK ("Zone" IN ('WAREHOUSE', 'SHELF', 'QUARANTINE')),
  "Quantity" INTEGER NOT NULL CHECK ("Quantity" >= 0),
  PRIMARY KEY ("BatchId", "Zone")
);

CREATE TABLE store."Tasks" (
  "TaskId"          SERIAL PRIMARY KEY,
  "StoreId"         INTEGER NOT NULL REFERENCES store."Stores",
  "BatchId"         INTEGER NOT NULL REFERENCES store."Batches",
  "Action"          VARCHAR(12) NOT NULL CHECK ("Action" IN ('PLACE', 'ROTATE', 'DISCOUNT', 'RETURN', 'QUARANTINE', 'DISPOSE')),
  "Reason"          VARCHAR(500) NOT NULL,
  "Quantity"        INTEGER NOT NULL CHECK ("Quantity" > 0),
  "DoneQuantity"    INTEGER NOT NULL DEFAULT 0,
  "DiscountPercent" NUMERIC(5,2) NULL CHECK ("DiscountPercent" BETWEEN 1 AND 90),
  "Priority"        VARCHAR(6) NOT NULL CHECK ("Priority" IN ('HIGH', 'MEDIUM', 'LOW')),
  "ApprovalStatus"  VARCHAR(12) NOT NULL CHECK ("ApprovalStatus" IN ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED')),
  "Status"          VARCHAR(18) NOT NULL CHECK ("Status" IN ('PENDING', 'AWAITING_APPROVAL', 'APPROVED', 'REJECTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  "Stage"           VARCHAR(8) NOT NULL,
  "AssignedTo"      INTEGER NULL REFERENCES store."Users",
  "CreatedBy"       INTEGER NULL REFERENCES store."Users",
  "CreatedAt"       TIMESTAMP(0) NOT NULL,
  "DueAt"           TIMESTAMP(0) NOT NULL,
  "CompletedBy"     INTEGER NULL REFERENCES store."Users",
  "CompletedAt"    TIMESTAMP(0) NULL,
  "Notes"           VARCHAR(500) NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX "UQ_Tasks_Open" ON store."Tasks" ("BatchId", "Action") WHERE "Status" IN ('PENDING', 'AWAITING_APPROVAL', 'APPROVED', 'IN_PROGRESS');
CREATE INDEX "IX_Tasks_Store" ON store."Tasks" ("StoreId", "Status", "CreatedAt");

CREATE TABLE store."Approvals" (
  "ApprovalId" SERIAL PRIMARY KEY,
  "TaskId"     INTEGER NOT NULL REFERENCES store."Tasks",
  "Decision"   VARCHAR(8) NOT NULL CHECK ("Decision" IN ('APPROVED', 'REJECTED')),
  "DecidedBy"  INTEGER NOT NULL REFERENCES store."Users",
  "DecidedAt"  TIMESTAMP(0) NOT NULL,
  "Note"       VARCHAR(300) NOT NULL DEFAULT ''
);
CREATE INDEX "IX_Approvals_Task" ON store."Approvals" ("TaskId");

CREATE TABLE store."Sales" (
  "SaleId"      SERIAL PRIMARY KEY,
  "StoreId"     INTEGER NOT NULL REFERENCES store."Stores",
  "SoldAt"      TIMESTAMP(0) NOT NULL,
  "Source"      VARCHAR(8) NOT NULL CHECK ("Source" IN ('MANUAL', 'IMPORT', 'POS')),
  "ExternalRef" VARCHAR(60) NULL,
  "Total"       NUMERIC(14,2) NOT NULL,
  "UserId"      INTEGER NOT NULL REFERENCES store."Users"
);
CREATE INDEX "IX_Sales_Date" ON store."Sales" ("StoreId", "SoldAt");
CREATE UNIQUE INDEX "UQ_Sales_External" ON store."Sales" ("StoreId", "ExternalRef") WHERE "ExternalRef" IS NOT NULL;

CREATE TABLE store."SaleItems" (
  "SaleItemId"       SERIAL PRIMARY KEY,
  "SaleId"           INTEGER NOT NULL REFERENCES store."Sales",
  "ProductId"        INTEGER NOT NULL REFERENCES store."Products",
  "BatchId"          INTEGER NOT NULL REFERENCES store."Batches",
  "Quantity"         INTEGER NOT NULL CHECK ("Quantity" > 0),
  "ReturnedQuantity" INTEGER NOT NULL DEFAULT 0,
  "ListPrice"        NUMERIC(12,2) NOT NULL,
  "UnitPrice"        NUMERIC(12,2) NOT NULL CHECK ("UnitPrice" >= 0),
  "UnitCost"         NUMERIC(12,2) NULL,
  "BatchAssumed"     SMALLINT NOT NULL,
  CONSTRAINT "CK_SaleItems_Returned" CHECK ("ReturnedQuantity" BETWEEN 0 AND "Quantity")
);
CREATE INDEX "IX_SaleItems_Sale" ON store."SaleItems" ("SaleId");
CREATE INDEX "IX_SaleItems_Batch" ON store."SaleItems" ("BatchId") INCLUDE ("Quantity", "ReturnedQuantity");
CREATE INDEX "IX_SaleItems_Product" ON store."SaleItems" ("ProductId");

CREATE TABLE store."Discounts" (
  "DiscountId" SERIAL PRIMARY KEY,
  "BatchId"    INTEGER NOT NULL REFERENCES store."Batches",
  "TaskId"     INTEGER NOT NULL REFERENCES store."Tasks",
  "Percent"    NUMERIC(5,2) NOT NULL CHECK ("Percent" BETWEEN 1 AND 90),
  "StartsAt"   TIMESTAMP(0) NOT NULL,
  "EndsAt"     TIMESTAMP(0) NULL
);
CREATE UNIQUE INDEX "UQ_Discounts_Active" ON store."Discounts" ("BatchId") WHERE "EndsAt" IS NULL;

CREATE TABLE store."SupplierReturns" (
  "ReturnId"       SERIAL PRIMARY KEY,
  "StoreId"        INTEGER NOT NULL REFERENCES store."Stores",
  "TaskId"         INTEGER NOT NULL REFERENCES store."Tasks",
  "BatchId"        INTEGER NOT NULL REFERENCES store."Batches",
  "SupplierId"     INTEGER NOT NULL REFERENCES store."Suppliers",
  "Quantity"       INTEGER NOT NULL CHECK ("Quantity" > 0),
  "Cost"           NUMERIC(14,2) NOT NULL,
  "ExpectedCredit" NUMERIC(14,2) NOT NULL,
  "CreditAmount"   NUMERIC(14,2) NULL,
  "Status"         VARCHAR(8) NOT NULL CHECK ("Status" IN ('SENT', 'CREDITED', 'REFUSED')),
  "SentAt"         TIMESTAMP(0) NOT NULL,
  "SettledAt"      TIMESTAMP(0) NULL,
  "SettledBy"      INTEGER NULL REFERENCES store."Users",
  "Reference"      VARCHAR(60) NOT NULL DEFAULT ''
);
CREATE INDEX "IX_Returns_Store" ON store."SupplierReturns" ("StoreId", "SentAt");

CREATE TABLE store."FinancialRecords" (
  "RecordId"  SERIAL PRIMARY KEY,
  "StoreId"   INTEGER NOT NULL REFERENCES store."Stores",
  "Kind"      VARCHAR(16) NOT NULL CHECK ("Kind" IN ('WRITE_OFF', 'RETURN_COST', 'SUPPLIER_CREDIT', 'STOCK_DIFFERENCE')),
  "BatchId"   INTEGER NOT NULL REFERENCES store."Batches",
  "ReturnId"  INTEGER NULL REFERENCES store."SupplierReturns",
  "TaskId"    INTEGER NULL REFERENCES store."Tasks",
  "Quantity"  INTEGER NOT NULL,
  "Amount"    NUMERIC(14,2) NULL,
  "UserId"    INTEGER NOT NULL REFERENCES store."Users",
  "CreatedAt" TIMESTAMP(0) NOT NULL
);
CREATE INDEX "IX_Financial_Store" ON store."FinancialRecords" ("StoreId", "CreatedAt");

CREATE TABLE store."Issues" (
  "IssueId"    SERIAL PRIMARY KEY,
  "StoreId"    INTEGER NOT NULL REFERENCES store."Stores",
  "BatchId"    INTEGER NULL REFERENCES store."Batches",
  "Kind"       VARCHAR(12) NOT NULL CHECK ("Kind" IN ('DIFFERENCE', 'OTHER')),
  "Zone"       VARCHAR(12) NULL,
  "Expected"   INTEGER NULL,
  "Counted"    INTEGER NULL,
  "Note"       VARCHAR(500) NOT NULL DEFAULT '',
  "Status"     VARCHAR(10) NOT NULL CHECK ("Status" IN ('OPEN', 'ADJUSTED', 'CLOSED')),
  "ReportedBy" INTEGER NOT NULL REFERENCES store."Users",
  "CreatedAt"  TIMESTAMP(0) NOT NULL,
  "ResolvedBy" INTEGER NULL REFERENCES store."Users",
  "ResolvedAt" TIMESTAMP(0) NULL
);

CREATE TABLE store."StockMovements" (
  "MovementId" SERIAL PRIMARY KEY,
  "StoreId"    INTEGER NOT NULL REFERENCES store."Stores",
  "BatchId"    INTEGER NOT NULL REFERENCES store."Batches",
  "Type"       VARCHAR(16) NOT NULL CHECK ("Type" IN ('RECEIPT', 'TO_SHELF', 'TO_WAREHOUSE', 'SALE', 'CUSTOMER_RETURN', 'SUPPLIER_RETURN', 'QUARANTINE', 'DISPOSAL', 'ADJUSTMENT')),
  "FromZone"   VARCHAR(12) NULL,
  "ToZone"     VARCHAR(12) NULL,
  "Quantity"   INTEGER NOT NULL CHECK ("Quantity" > 0),
  "UserId"     INTEGER NOT NULL REFERENCES store."Users",
  "CreatedAt"  TIMESTAMP(0) NOT NULL,
  "ReceiptId"  INTEGER NULL REFERENCES store."Receipts",
  "SaleId"     INTEGER NULL REFERENCES store."Sales",
  "TaskId"     INTEGER NULL REFERENCES store."Tasks",
  "IssueId"    INTEGER NULL REFERENCES store."Issues",
  "Notes"      VARCHAR(300) NOT NULL DEFAULT '',
  CONSTRAINT "CK_Movements_Zones" CHECK ("FromZone" IS NOT NULL OR "ToZone" IS NOT NULL)
);
CREATE INDEX "IX_Movements_Batch" ON store."StockMovements" ("BatchId", "MovementId") INCLUDE ("Type");
CREATE INDEX "IX_Movements_Store" ON store."StockMovements" ("StoreId", "CreatedAt");

CREATE TABLE store."Recommendations" (
  "RecommendationId" SERIAL PRIMARY KEY,
  "StoreId"          INTEGER NOT NULL REFERENCES store."Stores",
  "BatchId"          INTEGER NOT NULL REFERENCES store."Batches",
  "Action"           VARCHAR(16) NOT NULL,
  "Reason"           VARCHAR(500) NOT NULL,
  "Confidence"       VARCHAR(6) NOT NULL,
  "DailySales"       NUMERIC(12,3) NOT NULL,
  "ExpectedSales"    INTEGER NOT NULL,
  "UnsoldUnits"      INTEGER NOT NULL,
  "IsCurrent"        SMALLINT NOT NULL,
  "CreatedAt"        TIMESTAMP(0) NOT NULL,
  "UpdatedAt"        TIMESTAMP(0) NOT NULL
);
CREATE UNIQUE INDEX "UQ_Recommendations_Current" ON store."Recommendations" ("BatchId") WHERE "IsCurrent" = 1;

CREATE TABLE store."ExpiryAlerts" (
  "AlertId"   SERIAL PRIMARY KEY,
  "StoreId"   INTEGER NOT NULL REFERENCES store."Stores",
  "BatchId"   INTEGER NOT NULL REFERENCES store."Batches",
  "Stage"     VARCHAR(8) NOT NULL,
  "Units"     INTEGER NOT NULL,
  "CreatedAt" TIMESTAMP(0) NOT NULL,
  CONSTRAINT "UQ_ExpiryAlerts" UNIQUE ("BatchId", "Stage")
);

CREATE TABLE store."Notifications" (
  "NotificationId" SERIAL PRIMARY KEY,
  "StoreId"        INTEGER NOT NULL REFERENCES store."Stores",
  "RoleCode"       VARCHAR(20) NULL REFERENCES store."Roles",
  "UserId"         INTEGER NULL REFERENCES store."Users",
  "Kind"           VARCHAR(20) NOT NULL,
  "Title"          VARCHAR(120) NOT NULL,
  "Body"           VARCHAR(300) NOT NULL,
  "Link"           VARCHAR(80) NOT NULL,
  "EventKey"       VARCHAR(80) NOT NULL,
  "CreatedAt"      TIMESTAMP(0) NOT NULL,
  CONSTRAINT "UQ_Notifications_Event" UNIQUE ("StoreId", "EventKey")
);
CREATE TABLE store."NotificationReads" (
  "NotificationId" INTEGER NOT NULL REFERENCES store."Notifications",
  "UserId"         INTEGER NOT NULL REFERENCES store."Users",
  "ReadAt"         TIMESTAMP(0) NOT NULL,
  PRIMARY KEY ("NotificationId", "UserId")
);

CREATE TABLE store."AuditLog" (
  "AuditId"   SERIAL PRIMARY KEY,
  "StoreId"   INTEGER NULL REFERENCES store."Stores",
  "UserId"    INTEGER NULL REFERENCES store."Users",
  "Action"    VARCHAR(40) NOT NULL,
  "Entity"    VARCHAR(20) NOT NULL,
  "EntityId"  INTEGER NULL,
  "Detail"    VARCHAR(500) NOT NULL,
  "CreatedAt" TIMESTAMP(0) NOT NULL
);
CREATE INDEX "IX_Audit_Store" ON store."AuditLog" ("StoreId", "CreatedAt");

CREATE TABLE store."Requests" (
  "RequestId" VARCHAR(64) NOT NULL,
  "UserId"    INTEGER NOT NULL REFERENCES store."Users",
  "Response"  TEXT NOT NULL,
  "CreatedAt" TIMESTAMP(0) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("UserId", "RequestId")
);

-- Append-only triggers: SQL Server used INSTEAD OF UPDATE, DELETE. Postgres uses BEFORE triggers
-- that raise, which prevents the operation the same way.
CREATE OR REPLACE FUNCTION store.tr_stockmovements_appendonly() RETURNS trigger AS $BODY$
BEGIN
  RAISE EXCEPTION 'Stock movements cannot be changed or deleted. Record a correcting movement instead.';
END;
$BODY$ LANGUAGE plpgsql;
CREATE TRIGGER "TR_StockMovements_AppendOnly" BEFORE UPDATE OR DELETE ON store."StockMovements"
  FOR EACH ROW EXECUTE FUNCTION store.tr_stockmovements_appendonly();

CREATE OR REPLACE FUNCTION store.tr_auditlog_appendonly() RETURNS trigger AS $BODY$
BEGIN
  RAISE EXCEPTION 'The audit log cannot be changed or deleted.';
END;
$BODY$ LANGUAGE plpgsql;
CREATE TRIGGER "TR_AuditLog_AppendOnly" BEFORE UPDATE OR DELETE ON store."AuditLog"
  FOR EACH ROW EXECUTE FUNCTION store.tr_auditlog_appendonly();

-- Table-valued function BatchesOn: SQL Server used an inline TVF, Postgres uses RETURNS TABLE.
CREATE OR REPLACE FUNCTION store."BatchesOn"(p_storeid INTEGER, p_today DATE) RETURNS TABLE (
  "BatchId" INTEGER, "StoreId" INTEGER, "ProductId" INTEGER, "SupplierId" INTEGER,
  "BatchCode" VARCHAR(12), "LotNumber" VARCHAR(40), "MfgDate" DATE, "MfgMonthOnly" SMALLINT,
  "ExpiryDate" DATE, "ExpiryMonthOnly" SMALLINT, "DateKind" VARCHAR(3), "DateVerified" SMALLINT,
  "ReceivedDate" DATE, "InitialQuantity" INTEGER, "UnitCost" NUMERIC(12,2), "UnitPrice" NUMERIC(12,2),
  "WarehouseLocationId" INTEGER, "ShelfLocationId" INTEGER, "OcrText" TEXT, "LegacyId" VARCHAR(80),
  "CreatedBy" INTEGER, "CreatedAt" TIMESTAMP(0),
  "ProductName" VARCHAR(120), "Brand" VARCHAR(60), "Sku" VARCHAR(32), "Barcode" VARCHAR(32),
  "CategoryId" INTEGER, "Category" VARCHAR(40), "Supplier" VARCHAR(100),
  "Warehouse" INTEGER, "Shelf" INTEGER, "Quarantined" INTEGER, "Remaining" INTEGER,
  "DaysLeft" INTEGER, "Discount" NUMERIC(5,2),
  "WarehouseLocation" VARCHAR(40), "ShelfLocation" VARCHAR(40),
  "ExpiryStatus" TEXT, "StockStatus" TEXT, "Sold" INTEGER
) AS $BODY$
  SELECT b."BatchId", b."StoreId", b."ProductId", b."SupplierId",
    b."BatchCode", b."LotNumber", b."MfgDate", b."MfgMonthOnly",
    b."ExpiryDate", b."ExpiryMonthOnly", b."DateKind", b."DateVerified",
    b."ReceivedDate", b."InitialQuantity", b."UnitCost", b."UnitPrice",
    b."WarehouseLocationId", b."ShelfLocationId", b."OcrText", b."LegacyId",
    b."CreatedBy", b."CreatedAt",
    p."Name" AS "ProductName", p."Brand", p."Sku", p."Barcode",
    p."CategoryId", c."Name" AS "Category", s."Name" AS "Supplier",
    q."Warehouse"::int, q."Shelf"::int, q."Quarantined"::int, (q."Warehouse" + q."Shelf" + q."Quarantined")::int AS "Remaining",
    (b."ExpiryDate" - p_today)::int AS "DaysLeft", d."Percent" AS "Discount",
    wl."Name" AS "WarehouseLocation", sl."Name" AS "ShelfLocation",
    CASE
      WHEN b."DateVerified" = 0 OR b."ExpiryDate" IS NULL THEN 'UNKNOWN'
      WHEN (b."ExpiryDate" - p_today) < 0 THEN 'EXPIRED'
      WHEN (b."ExpiryDate" - p_today) = 0 THEN 'TODAY'
      WHEN (b."ExpiryDate" - p_today) <= st."CriticalDays" THEN 'CRITICAL'
      WHEN (b."ExpiryDate" - p_today) <= st."SoonDays" THEN 'SOON'
      ELSE 'SAFE'
    END AS "ExpiryStatus",
    CASE
      WHEN (q."Warehouse" + q."Shelf" + q."Quarantined") = 0 THEN
        CASE lm.last_type WHEN 'SUPPLIER_RETURN' THEN 'RETURNED' WHEN 'DISPOSAL' THEN 'DISPOSED' ELSE 'SOLD_OUT' END
      WHEN (q."Warehouse" + q."Shelf") = 0 THEN 'QUARANTINED'
      WHEN so."Sold" > 0 THEN 'PARTIALLY_SOLD'
      WHEN q."Shelf" > 0 THEN 'ON_SHELF'
      ELSE 'IN_WAREHOUSE'
    END AS "StockStatus",
    so."Sold"::int
  FROM store."Batches" b
  JOIN store."Stores" st ON st."StoreId" = b."StoreId"
  JOIN store."Products" p ON p."ProductId" = b."ProductId"
  JOIN store."Categories" c ON c."CategoryId" = p."CategoryId"
  LEFT JOIN store."Suppliers" s ON s."SupplierId" = b."SupplierId"
  LEFT JOIN store."StockLocations" wl ON wl."LocationId" = b."WarehouseLocationId"
  LEFT JOIN store."StockLocations" sl ON sl."LocationId" = b."ShelfLocationId"
  LEFT JOIN store."Discounts" d ON d."BatchId" = b."BatchId" AND d."EndsAt" IS NULL
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(CASE WHEN "Zone" = 'WAREHOUSE' THEN "Quantity" END), 0) AS "Warehouse",
           COALESCE(SUM(CASE WHEN "Zone" = 'SHELF' THEN "Quantity" END), 0) AS "Shelf",
           COALESCE(SUM(CASE WHEN "Zone" = 'QUARANTINE' THEN "Quantity" END), 0) AS "Quarantined"
    FROM store."InventoryBalances" WHERE "BatchId" = b."BatchId"
  ) q
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM("Quantity" - "ReturnedQuantity"), 0) AS "Sold"
    FROM store."SaleItems" WHERE "BatchId" = b."BatchId"
  ) so
  LEFT JOIN LATERAL (
    SELECT "Type" AS last_type FROM store."StockMovements"
    WHERE "BatchId" = b."BatchId" ORDER BY "MovementId" DESC LIMIT 1
  ) lm ON TRUE
  WHERE b."StoreId" = p_storeid;
$BODY$ LANGUAGE sql STABLE;

CREATE OR REPLACE VIEW store."CurrentStock" AS
SELECT st."Name" AS "Store", b."BatchCode", b."ProductName", b."Category", b."Supplier",
  b."MfgDate", b."ExpiryDate", b."DaysLeft",
  b."ExpiryStatus", b."StockStatus", b."Warehouse", b."Shelf", b."Quarantined", b."Remaining",
  b."Sold", b."UnitCost", b."UnitPrice"
FROM store."Stores" st
CROSS JOIN LATERAL store."BatchesOn"(st."StoreId", CURRENT_DATE) b;
