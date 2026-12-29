-- ExpiryGuard retail platform: complete schema. Applied once by server/db.js, which records it in
-- store.SchemaVersions. Everything lives in the schema "store", so tables of older versions
-- (dbo.Products, dbo.StockActions) stay as they are and serve as the backup of migrated records.
CREATE TABLE store.Stores (
  StoreId            INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Stores PRIMARY KEY,
  Name               NVARCHAR(100) NOT NULL,
  Address            NVARCHAR(200) NOT NULL CONSTRAINT DF_Stores_Address DEFAULT N'',
  IsDemo             BIT NOT NULL CONSTRAINT DF_Stores_IsDemo DEFAULT 0,
  CriticalDays       INT NOT NULL CONSTRAINT DF_Stores_Critical DEFAULT 7,
  SoonDays           INT NOT NULL CONSTRAINT DF_Stores_Soon DEFAULT 30,
  SalesWindowDays    INT NOT NULL CONSTRAINT DF_Stores_Window DEFAULT 30,
  SellOnExpiryDay    BIT NOT NULL CONSTRAINT DF_Stores_SellLastDay DEFAULT 0,
  SoonDiscount       DECIMAL(5,2) NOT NULL CONSTRAINT DF_Stores_SoonDiscount DEFAULT 20,
  CriticalDiscount   DECIMAL(5,2) NOT NULL CONSTRAINT DF_Stores_CriticalDiscount DEFAULT 40,
  WriteOffApproval   BIT NOT NULL CONSTRAINT DF_Stores_WriteOffApproval DEFAULT 1,
  CreatedAt          DATETIME2(0) NOT NULL CONSTRAINT DF_Stores_CreatedAt DEFAULT SYSDATETIME(),
  CONSTRAINT CK_Stores_Thresholds CHECK (CriticalDays >= 1 AND SoonDays > CriticalDays AND SoonDays <= 365),
  CONSTRAINT CK_Stores_Window CHECK (SalesWindowDays BETWEEN 7 AND 365),
  CONSTRAINT CK_Stores_Discounts CHECK (SoonDiscount BETWEEN 1 AND 90 AND CriticalDiscount BETWEEN 1 AND 90)
);

CREATE TABLE store.Roles (
  RoleCode VARCHAR(20) NOT NULL CONSTRAINT PK_Roles PRIMARY KEY,
  Name     NVARCHAR(40) NOT NULL
);
INSERT INTO store.Roles VALUES ('OPERATOR', N'Inventory Operator'), ('SHELF', N'Shelf Staff'), ('MANAGEMENT', N'Management');

CREATE TABLE store.Users (
  UserId             INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Users PRIMARY KEY,
  StoreId            INT NOT NULL CONSTRAINT FK_Users_Stores REFERENCES store.Stores,
  Username           NVARCHAR(40) NOT NULL CONSTRAINT UQ_Users_Username UNIQUE,
  FullName           NVARCHAR(80) NOT NULL,
  Phone              NVARCHAR(40) NOT NULL CONSTRAINT DF_Users_Phone DEFAULT N'',
  RoleCode           VARCHAR(20) NOT NULL CONSTRAINT FK_Users_Roles REFERENCES store.Roles,
  PasswordHash       VARCHAR(200) NOT NULL,
  IsActive           BIT NOT NULL CONSTRAINT DF_Users_IsActive DEFAULT 1,
  MustChangePassword BIT NOT NULL CONSTRAINT DF_Users_MustChange DEFAULT 0,
  FailedLogins       INT NOT NULL CONSTRAINT DF_Users_Failed DEFAULT 0,
  LockedUntil        DATETIME2(0) NULL,
  LastLoginAt        DATETIME2(0) NULL,
  CreatedAt          DATETIME2(0) NOT NULL CONSTRAINT DF_Users_CreatedAt DEFAULT SYSDATETIME()
);

-- Only the SHA-256 of the session token is stored: a copy of this table cannot be used to sign in.
CREATE TABLE store.Sessions (
  TokenHash CHAR(64) NOT NULL CONSTRAINT PK_Sessions PRIMARY KEY,
  UserId    INT NOT NULL CONSTRAINT FK_Sessions_Users REFERENCES store.Users,
  CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_Sessions_CreatedAt DEFAULT SYSDATETIME(),
  ExpiresAt DATETIME2(0) NOT NULL
);
CREATE INDEX IX_Sessions_User ON store.Sessions (UserId);

CREATE TABLE store.Categories (
  CategoryId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Categories PRIMARY KEY,
  StoreId    INT NOT NULL CONSTRAINT FK_Categories_Stores REFERENCES store.Stores,
  Name       NVARCHAR(40) NOT NULL,
  CONSTRAINT UQ_Categories UNIQUE (StoreId, Name)
);

CREATE TABLE store.StockLocations (
  LocationId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StockLocations PRIMARY KEY,
  StoreId    INT NOT NULL CONSTRAINT FK_StockLocations_Stores REFERENCES store.Stores,
  Zone       VARCHAR(12) NOT NULL CONSTRAINT CK_StockLocations_Zone CHECK (Zone IN ('WAREHOUSE', 'SHELF')),
  Name       NVARCHAR(40) NOT NULL,
  CONSTRAINT UQ_StockLocations UNIQUE (StoreId, Zone, Name)
);

CREATE TABLE store.Suppliers (
  SupplierId       INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Suppliers PRIMARY KEY,
  StoreId          INT NOT NULL CONSTRAINT FK_Suppliers_Stores REFERENCES store.Stores,
  Name             NVARCHAR(100) NOT NULL,
  ContactName      NVARCHAR(80) NOT NULL CONSTRAINT DF_Suppliers_Contact DEFAULT N'',
  Phone            NVARCHAR(40) NOT NULL CONSTRAINT DF_Suppliers_Phone DEFAULT N'',
  Email            NVARCHAR(120) NOT NULL CONSTRAINT DF_Suppliers_Email DEFAULT N'',
  AcceptsReturns   BIT NOT NULL CONSTRAINT DF_Suppliers_Accepts DEFAULT 0,
  AcceptsExpired   BIT NOT NULL CONSTRAINT DF_Suppliers_Expired DEFAULT 0,
  ReturnNoticeDays INT NOT NULL CONSTRAINT DF_Suppliers_Notice DEFAULT 0, -- stock must be sent back at least this many days before expiry
  CreditPercent    DECIMAL(5,2) NOT NULL CONSTRAINT DF_Suppliers_Credit DEFAULT 0,
  PolicyNote       NVARCHAR(300) NOT NULL CONSTRAINT DF_Suppliers_Policy DEFAULT N'',
  IsActive         BIT NOT NULL CONSTRAINT DF_Suppliers_Active DEFAULT 1,
  CONSTRAINT UQ_Suppliers UNIQUE (StoreId, Name),
  CONSTRAINT CK_Suppliers_Policy CHECK (ReturnNoticeDays BETWEEN 0 AND 365 AND CreditPercent BETWEEN 0 AND 100)
);

CREATE TABLE store.Products (
  ProductId      INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StoreProducts PRIMARY KEY,
  StoreId        INT NOT NULL CONSTRAINT FK_Products_Stores REFERENCES store.Stores,
  CategoryId     INT NOT NULL CONSTRAINT FK_Products_Categories REFERENCES store.Categories,
  Subcategory    NVARCHAR(40) NOT NULL CONSTRAINT DF_SProducts_Sub DEFAULT N'',
  Name           NVARCHAR(120) NOT NULL,
  Brand          NVARCHAR(60) NOT NULL CONSTRAINT DF_SProducts_Brand DEFAULT N'',
  Sku            NVARCHAR(32) NOT NULL,
  Barcode        NVARCHAR(32) NULL,
  CartonBarcode  NVARCHAR(32) NULL,
  UnitsPerCarton INT NULL CONSTRAINT CK_SProducts_Carton CHECK (UnitsPerCarton BETWEEN 1 AND 10000),
  Unit           NVARCHAR(20) NOT NULL CONSTRAINT DF_SProducts_Unit DEFAULT N'piece',
  SellingPrice   DECIMAL(12,2) NULL CONSTRAINT CK_SProducts_Price CHECK (SellingPrice >= 0),
  Description    NVARCHAR(500) NOT NULL CONSTRAINT DF_SProducts_Description DEFAULT N'',
  IsActive       BIT NOT NULL CONSTRAINT DF_SProducts_Active DEFAULT 1,
  CreatedBy      INT NULL CONSTRAINT FK_SProducts_Users REFERENCES store.Users,
  CreatedAt      DATETIME2(0) NOT NULL,
  CONSTRAINT UQ_SProducts_Sku UNIQUE (StoreId, Sku)
);
CREATE UNIQUE INDEX UQ_SProducts_Barcode ON store.Products (StoreId, Barcode) WHERE Barcode IS NOT NULL;
CREATE UNIQUE INDEX UQ_SProducts_CartonBarcode ON store.Products (StoreId, CartonBarcode) WHERE CartonBarcode IS NOT NULL;
CREATE INDEX IX_SProducts_Category ON store.Products (CategoryId);

CREATE TABLE store.ProductImages (
  ProductId INT NOT NULL CONSTRAINT PK_ProductImages PRIMARY KEY CONSTRAINT FK_ProductImages_Products REFERENCES store.Products,
  MimeType  VARCHAR(20) NOT NULL,
  Data      VARBINARY(MAX) NOT NULL,
  Version   INT NOT NULL CONSTRAINT DF_ProductImages_Version DEFAULT 1
);

-- One row per product + expiry date + lot + supplier + purchase price. Month-only dates hold the
-- first (manufacturing) or last (expiry) day of the month and set the matching ...MonthOnly column.
CREATE TABLE store.Batches (
  BatchId             INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Batches PRIMARY KEY,
  StoreId             INT NOT NULL CONSTRAINT FK_Batches_Stores REFERENCES store.Stores,
  ProductId           INT NOT NULL CONSTRAINT FK_Batches_Products REFERENCES store.Products,
  SupplierId          INT NULL CONSTRAINT FK_Batches_Suppliers REFERENCES store.Suppliers,
  BatchCode           AS CAST('B' + CASE WHEN BatchId < 1000 THEN RIGHT('00' + CAST(BatchId AS VARCHAR(10)), 3) ELSE CAST(BatchId AS VARCHAR(10)) END AS VARCHAR(12)),
  LotNumber           NVARCHAR(40) NULL,
  MfgDate             DATE NULL,
  MfgMonthOnly        BIT NOT NULL CONSTRAINT DF_Batches_MfgMonth DEFAULT 0,
  ExpiryDate          DATE NULL,
  ExpiryMonthOnly     BIT NOT NULL CONSTRAINT DF_Batches_ExpMonth DEFAULT 0,
  DateKind            VARCHAR(3) NOT NULL CONSTRAINT DF_Batches_Kind DEFAULT 'EXP' CONSTRAINT CK_Batches_Kind CHECK (DateKind IN ('EXP', 'BB')),
  DateVerified        BIT NOT NULL, -- 0: a person still has to check the date
  ReceivedDate        DATE NOT NULL,
  InitialQuantity     INT NOT NULL CONSTRAINT CK_Batches_Initial CHECK (InitialQuantity >= 0),
  UnitCost            DECIMAL(12,2) NULL CONSTRAINT CK_Batches_Cost CHECK (UnitCost >= 0),
  UnitPrice           DECIMAL(12,2) NULL CONSTRAINT CK_Batches_Price CHECK (UnitPrice >= 0),
  WarehouseLocationId INT NULL CONSTRAINT FK_Batches_Warehouse REFERENCES store.StockLocations,
  ShelfLocationId     INT NULL CONSTRAINT FK_Batches_Shelf REFERENCES store.StockLocations,
  OcrText             NVARCHAR(MAX) NULL,
  LegacyId            NVARCHAR(80) NULL, -- id of the record it was migrated from
  CreatedBy           INT NULL CONSTRAINT FK_Batches_Users REFERENCES store.Users,
  CreatedAt           DATETIME2(0) NOT NULL,
  CONSTRAINT CK_Batches_Dates CHECK (MfgDate IS NULL OR ExpiryDate IS NULL OR ExpiryDate >= MfgDate)
);
CREATE INDEX IX_Batches_Product ON store.Batches (ProductId, ExpiryDate);
CREATE INDEX IX_Batches_Expiry ON store.Batches (StoreId, ExpiryDate);
CREATE UNIQUE INDEX UQ_Batches_Legacy ON store.Batches (StoreId, LegacyId) WHERE LegacyId IS NOT NULL;

CREATE TABLE store.Receipts (
  ReceiptId      INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Receipts PRIMARY KEY,
  StoreId        INT NOT NULL CONSTRAINT FK_Receipts_Stores REFERENCES store.Stores,
  BatchId        INT NOT NULL CONSTRAINT FK_Receipts_Batches REFERENCES store.Batches,
  SupplierId     INT NULL CONSTRAINT FK_Receipts_Suppliers REFERENCES store.Suppliers,
  Quantity       INT NOT NULL CONSTRAINT CK_Receipts_Quantity CHECK (Quantity > 0),
  Cartons        INT NULL,
  UnitsPerCarton INT NULL,
  UnitCost       DECIMAL(12,2) NULL,
  ReceivedDate   DATE NOT NULL,
  Source         VARCHAR(10) NOT NULL CONSTRAINT CK_Receipts_Source CHECK (Source IN ('SCAN', 'MANUAL', 'MIGRATION')),
  UserId         INT NOT NULL CONSTRAINT FK_Receipts_Users REFERENCES store.Users,
  CreatedAt      DATETIME2(0) NOT NULL
);
CREATE INDEX IX_Receipts_Batch ON store.Receipts (BatchId);
CREATE INDEX IX_Receipts_Date ON store.Receipts (StoreId, CreatedAt);

-- What is where now. Changed only together with a row in StockMovements (server/services/stock.js).
CREATE TABLE store.InventoryBalances (
  BatchId  INT NOT NULL CONSTRAINT FK_Balances_Batches REFERENCES store.Batches,
  Zone     VARCHAR(12) NOT NULL CONSTRAINT CK_Balances_Zone CHECK (Zone IN ('WAREHOUSE', 'SHELF', 'QUARANTINE')),
  Quantity INT NOT NULL CONSTRAINT CK_Balances_Quantity CHECK (Quantity >= 0),
  CONSTRAINT PK_InventoryBalances PRIMARY KEY (BatchId, Zone)
);

-- Tasks: work to be done with a batch. A recommendation that needs action becomes one.
CREATE TABLE store.Tasks (
  TaskId          INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Tasks PRIMARY KEY,
  StoreId         INT NOT NULL CONSTRAINT FK_Tasks_Stores REFERENCES store.Stores,
  BatchId         INT NOT NULL CONSTRAINT FK_Tasks_Batches REFERENCES store.Batches,
  Action          VARCHAR(12) NOT NULL CONSTRAINT CK_Tasks_Action CHECK (Action IN ('PLACE', 'ROTATE', 'DISCOUNT', 'RETURN', 'QUARANTINE', 'DISPOSE')),
  Reason          NVARCHAR(500) NOT NULL,
  Quantity        INT NOT NULL CONSTRAINT CK_Tasks_Quantity CHECK (Quantity > 0),
  DoneQuantity    INT NOT NULL CONSTRAINT DF_Tasks_Done DEFAULT 0,
  DiscountPercent DECIMAL(5,2) NULL CONSTRAINT CK_Tasks_Discount CHECK (DiscountPercent BETWEEN 1 AND 90),
  Priority        VARCHAR(6) NOT NULL CONSTRAINT CK_Tasks_Priority CHECK (Priority IN ('HIGH', 'MEDIUM', 'LOW')),
  ApprovalStatus  VARCHAR(12) NOT NULL CONSTRAINT CK_Tasks_Approval CHECK (ApprovalStatus IN ('NOT_REQUIRED', 'PENDING', 'APPROVED', 'REJECTED')),
  Status          VARCHAR(18) NOT NULL CONSTRAINT CK_Tasks_Status CHECK (Status IN ('PENDING', 'AWAITING_APPROVAL', 'APPROVED', 'REJECTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
  Stage           VARCHAR(8) NOT NULL, -- expiry status of the batch when the task was created
  AssignedTo      INT NULL CONSTRAINT FK_Tasks_Assigned REFERENCES store.Users, -- NULL: any shelf staff
  CreatedBy       INT NULL CONSTRAINT FK_Tasks_CreatedBy REFERENCES store.Users, -- NULL: the system
  CreatedAt       DATETIME2(0) NOT NULL,
  DueAt           DATETIME2(0) NOT NULL,
  CompletedBy     INT NULL CONSTRAINT FK_Tasks_CompletedBy REFERENCES store.Users,
  CompletedAt     DATETIME2(0) NULL,
  Notes           NVARCHAR(500) NOT NULL CONSTRAINT DF_Tasks_Notes DEFAULT N''
);
-- One open task per batch and action.
CREATE UNIQUE INDEX UQ_Tasks_Open ON store.Tasks (BatchId, Action) WHERE Status IN ('PENDING', 'AWAITING_APPROVAL', 'APPROVED', 'IN_PROGRESS');
CREATE INDEX IX_Tasks_Store ON store.Tasks (StoreId, Status, CreatedAt);

CREATE TABLE store.Approvals (
  ApprovalId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Approvals PRIMARY KEY,
  TaskId     INT NOT NULL CONSTRAINT FK_Approvals_Tasks REFERENCES store.Tasks,
  Decision   VARCHAR(8) NOT NULL CONSTRAINT CK_Approvals_Decision CHECK (Decision IN ('APPROVED', 'REJECTED')),
  DecidedBy  INT NOT NULL CONSTRAINT FK_Approvals_Users REFERENCES store.Users,
  DecidedAt  DATETIME2(0) NOT NULL,
  Note       NVARCHAR(300) NOT NULL CONSTRAINT DF_Approvals_Note DEFAULT N''
);
CREATE INDEX IX_Approvals_Task ON store.Approvals (TaskId);

CREATE TABLE store.Sales (
  SaleId      INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Sales PRIMARY KEY,
  StoreId     INT NOT NULL CONSTRAINT FK_Sales_Stores REFERENCES store.Stores,
  SoldAt      DATETIME2(0) NOT NULL,
  Source      VARCHAR(8) NOT NULL CONSTRAINT CK_Sales_Source CHECK (Source IN ('MANUAL', 'IMPORT', 'POS')),
  ExternalRef NVARCHAR(60) NULL, -- number of the receipt in the POS system
  Total       DECIMAL(14,2) NOT NULL,
  UserId      INT NOT NULL CONSTRAINT FK_Sales_Users REFERENCES store.Users
);
CREATE INDEX IX_Sales_Date ON store.Sales (StoreId, SoldAt);
CREATE UNIQUE INDEX UQ_Sales_External ON store.Sales (StoreId, ExternalRef) WHERE ExternalRef IS NOT NULL;

CREATE TABLE store.SaleItems (
  SaleItemId       INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SaleItems PRIMARY KEY,
  SaleId           INT NOT NULL CONSTRAINT FK_SaleItems_Sales REFERENCES store.Sales,
  ProductId        INT NOT NULL CONSTRAINT FK_SaleItems_Products REFERENCES store.Products,
  BatchId          INT NOT NULL CONSTRAINT FK_SaleItems_Batches REFERENCES store.Batches,
  Quantity         INT NOT NULL CONSTRAINT CK_SaleItems_Quantity CHECK (Quantity > 0),
  ReturnedQuantity INT NOT NULL CONSTRAINT DF_SaleItems_Returned DEFAULT 0,
  ListPrice        DECIMAL(12,2) NOT NULL, -- price without discount
  UnitPrice        DECIMAL(12,2) NOT NULL CONSTRAINT CK_SaleItems_Price CHECK (UnitPrice >= 0),
  UnitCost         DECIMAL(12,2) NULL,
  BatchAssumed     BIT NOT NULL, -- 1: the batch was chosen first-expired-first-out, not read from the pack
  CONSTRAINT CK_SaleItems_Returned CHECK (ReturnedQuantity BETWEEN 0 AND Quantity)
);
CREATE INDEX IX_SaleItems_Sale ON store.SaleItems (SaleId);
CREATE INDEX IX_SaleItems_Batch ON store.SaleItems (BatchId) INCLUDE (Quantity, ReturnedQuantity);
CREATE INDEX IX_SaleItems_Product ON store.SaleItems (ProductId);

CREATE TABLE store.Discounts (
  DiscountId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Discounts PRIMARY KEY,
  BatchId    INT NOT NULL CONSTRAINT FK_Discounts_Batches REFERENCES store.Batches,
  TaskId     INT NOT NULL CONSTRAINT FK_Discounts_Tasks REFERENCES store.Tasks,
  [Percent]  DECIMAL(5,2) NOT NULL CONSTRAINT CK_Discounts_Percent CHECK ([Percent] BETWEEN 1 AND 90),
  StartsAt   DATETIME2(0) NOT NULL,
  EndsAt     DATETIME2(0) NULL
);
CREATE UNIQUE INDEX UQ_Discounts_Active ON store.Discounts (BatchId) WHERE EndsAt IS NULL;

CREATE TABLE store.SupplierReturns (
  ReturnId       INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SupplierReturns PRIMARY KEY,
  StoreId        INT NOT NULL CONSTRAINT FK_Returns_Stores REFERENCES store.Stores,
  TaskId         INT NOT NULL CONSTRAINT FK_Returns_Tasks REFERENCES store.Tasks,
  BatchId        INT NOT NULL CONSTRAINT FK_Returns_Batches REFERENCES store.Batches,
  SupplierId     INT NOT NULL CONSTRAINT FK_Returns_Suppliers REFERENCES store.Suppliers,
  Quantity       INT NOT NULL CONSTRAINT CK_Returns_Quantity CHECK (Quantity > 0),
  Cost           DECIMAL(14,2) NOT NULL,
  ExpectedCredit DECIMAL(14,2) NOT NULL,
  CreditAmount   DECIMAL(14,2) NULL,
  Status         VARCHAR(8) NOT NULL CONSTRAINT CK_Returns_Status CHECK (Status IN ('SENT', 'CREDITED', 'REFUSED')),
  SentAt         DATETIME2(0) NOT NULL,
  SettledAt      DATETIME2(0) NULL,
  SettledBy      INT NULL CONSTRAINT FK_Returns_Users REFERENCES store.Users,
  Reference      NVARCHAR(60) NOT NULL CONSTRAINT DF_Returns_Reference DEFAULT N''
);
CREATE INDEX IX_Returns_Store ON store.SupplierReturns (StoreId, SentAt);

-- Money lost and recovered, one row per event. Sales are in SaleItems.
--   WRITE_OFF         acquisition cost of units that were disposed of
--   RETURN_COST       acquisition cost of units sent back, once the supplier has settled
--   SUPPLIER_CREDIT   what the supplier paid or credited for them
--   STOCK_DIFFERENCE  cost of units missing (or found, negative) at a stock check
CREATE TABLE store.FinancialRecords (
  RecordId   INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_FinancialRecords PRIMARY KEY,
  StoreId    INT NOT NULL CONSTRAINT FK_Financial_Stores REFERENCES store.Stores,
  Kind       VARCHAR(16) NOT NULL CONSTRAINT CK_Financial_Kind CHECK (Kind IN ('WRITE_OFF', 'RETURN_COST', 'SUPPLIER_CREDIT', 'STOCK_DIFFERENCE')),
  BatchId    INT NOT NULL CONSTRAINT FK_Financial_Batches REFERENCES store.Batches,
  ReturnId   INT NULL CONSTRAINT FK_Financial_Returns REFERENCES store.SupplierReturns,
  TaskId     INT NULL CONSTRAINT FK_Financial_Tasks REFERENCES store.Tasks,
  Quantity   INT NOT NULL,
  Amount     DECIMAL(14,2) NULL, -- NULL: the purchase cost is not known
  UserId     INT NOT NULL CONSTRAINT FK_Financial_Users REFERENCES store.Users,
  CreatedAt  DATETIME2(0) NOT NULL
);
CREATE INDEX IX_Financial_Store ON store.FinancialRecords (StoreId, CreatedAt);

-- Problems reported from the shop floor. A stock difference holds the counted number.
CREATE TABLE store.Issues (
  IssueId    INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Issues PRIMARY KEY,
  StoreId    INT NOT NULL CONSTRAINT FK_Issues_Stores REFERENCES store.Stores,
  BatchId    INT NULL CONSTRAINT FK_Issues_Batches REFERENCES store.Batches,
  Kind       VARCHAR(12) NOT NULL CONSTRAINT CK_Issues_Kind CHECK (Kind IN ('DIFFERENCE', 'OTHER')),
  Zone       VARCHAR(12) NULL,
  Expected   INT NULL,
  Counted    INT NULL,
  Note       NVARCHAR(500) NOT NULL CONSTRAINT DF_Issues_Note DEFAULT N'',
  Status     VARCHAR(10) NOT NULL CONSTRAINT CK_Issues_Status CHECK (Status IN ('OPEN', 'ADJUSTED', 'CLOSED')),
  ReportedBy INT NOT NULL CONSTRAINT FK_Issues_Users REFERENCES store.Users,
  CreatedAt  DATETIME2(0) NOT NULL,
  ResolvedBy INT NULL CONSTRAINT FK_Issues_Resolved REFERENCES store.Users,
  ResolvedAt DATETIME2(0) NULL
);

-- Every change of stock. Rows are only ever added.
CREATE TABLE store.StockMovements (
  MovementId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StockMovements PRIMARY KEY,
  StoreId    INT NOT NULL CONSTRAINT FK_Movements_Stores REFERENCES store.Stores,
  BatchId    INT NOT NULL CONSTRAINT FK_Movements_Batches REFERENCES store.Batches,
  Type       VARCHAR(16) NOT NULL CONSTRAINT CK_Movements_Type CHECK (Type IN ('RECEIPT', 'TO_SHELF', 'TO_WAREHOUSE', 'SALE', 'CUSTOMER_RETURN', 'SUPPLIER_RETURN', 'QUARANTINE', 'DISPOSAL', 'ADJUSTMENT')),
  FromZone   VARCHAR(12) NULL,
  ToZone     VARCHAR(12) NULL,
  Quantity   INT NOT NULL CONSTRAINT CK_Movements_Quantity CHECK (Quantity > 0),
  UserId     INT NOT NULL CONSTRAINT FK_Movements_Users REFERENCES store.Users,
  CreatedAt  DATETIME2(0) NOT NULL,
  ReceiptId  INT NULL CONSTRAINT FK_Movements_Receipts REFERENCES store.Receipts,
  SaleId     INT NULL CONSTRAINT FK_Movements_Sales REFERENCES store.Sales,
  TaskId     INT NULL CONSTRAINT FK_Movements_Tasks REFERENCES store.Tasks,
  IssueId    INT NULL CONSTRAINT FK_Movements_Issues REFERENCES store.Issues,
  Notes      NVARCHAR(300) NOT NULL CONSTRAINT DF_Movements_Notes DEFAULT N'',
  CONSTRAINT CK_Movements_Zones CHECK (FromZone IS NOT NULL OR ToZone IS NOT NULL)
);
CREATE INDEX IX_Movements_Batch ON store.StockMovements (BatchId, MovementId) INCLUDE (Type);
CREATE INDEX IX_Movements_Store ON store.StockMovements (StoreId, CreatedAt);

-- The current recommendation of each batch, and the older ones (IsCurrent = 0).
CREATE TABLE store.Recommendations (
  RecommendationId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Recommendations PRIMARY KEY,
  StoreId          INT NOT NULL CONSTRAINT FK_Recommendations_Stores REFERENCES store.Stores,
  BatchId          INT NOT NULL CONSTRAINT FK_Recommendations_Batches REFERENCES store.Batches,
  Action           VARCHAR(16) NOT NULL,
  Reason           NVARCHAR(500) NOT NULL,
  Confidence       VARCHAR(6) NOT NULL,
  DailySales       DECIMAL(12,3) NOT NULL,
  ExpectedSales    INT NOT NULL,
  UnsoldUnits      INT NOT NULL,
  IsCurrent        BIT NOT NULL,
  CreatedAt        DATETIME2(0) NOT NULL,
  UpdatedAt        DATETIME2(0) NOT NULL
);
CREATE UNIQUE INDEX UQ_Recommendations_Current ON store.Recommendations (BatchId) WHERE IsCurrent = 1;

-- Each expiry stage a batch has reached, once.
CREATE TABLE store.ExpiryAlerts (
  AlertId   INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ExpiryAlerts PRIMARY KEY,
  StoreId   INT NOT NULL CONSTRAINT FK_Alerts_Stores REFERENCES store.Stores,
  BatchId   INT NOT NULL CONSTRAINT FK_Alerts_Batches REFERENCES store.Batches,
  Stage     VARCHAR(8) NOT NULL,
  Units     INT NOT NULL,
  CreatedAt DATETIME2(0) NOT NULL,
  CONSTRAINT UQ_ExpiryAlerts UNIQUE (BatchId, Stage)
);

CREATE TABLE store.Notifications (
  NotificationId INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Notifications PRIMARY KEY,
  StoreId        INT NOT NULL CONSTRAINT FK_Notifications_Stores REFERENCES store.Stores,
  RoleCode       VARCHAR(20) NULL CONSTRAINT FK_Notifications_Roles REFERENCES store.Roles,
  UserId         INT NULL CONSTRAINT FK_Notifications_Users REFERENCES store.Users,
  Kind           VARCHAR(20) NOT NULL,
  Title          NVARCHAR(120) NOT NULL,
  Body           NVARCHAR(300) NOT NULL,
  Link           VARCHAR(80) NOT NULL,
  EventKey       VARCHAR(80) NOT NULL, -- the same event is announced once
  CreatedAt      DATETIME2(0) NOT NULL,
  CONSTRAINT UQ_Notifications_Event UNIQUE (StoreId, EventKey)
);
CREATE TABLE store.NotificationReads (
  NotificationId INT NOT NULL CONSTRAINT FK_Reads_Notifications REFERENCES store.Notifications,
  UserId         INT NOT NULL CONSTRAINT FK_Reads_Users REFERENCES store.Users,
  ReadAt         DATETIME2(0) NOT NULL,
  CONSTRAINT PK_NotificationReads PRIMARY KEY (NotificationId, UserId)
);

CREATE TABLE store.AuditLog (
  AuditId   INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AuditLog PRIMARY KEY,
  StoreId   INT NULL CONSTRAINT FK_Audit_Stores REFERENCES store.Stores,
  UserId    INT NULL CONSTRAINT FK_Audit_Users REFERENCES store.Users,
  Action    VARCHAR(40) NOT NULL,
  Entity    VARCHAR(20) NOT NULL,
  EntityId  INT NULL,
  Detail    NVARCHAR(500) NOT NULL,
  CreatedAt DATETIME2(0) NOT NULL
);
CREATE INDEX IX_Audit_Store ON store.AuditLog (StoreId, CreatedAt);

-- Ids of requests that changed something. A repeated request (double click, retry) gets the first answer.
CREATE TABLE store.Requests (
  RequestId VARCHAR(64) NOT NULL,
  UserId    INT NOT NULL CONSTRAINT FK_Requests_Users REFERENCES store.Users,
  Response  NVARCHAR(MAX) NOT NULL,
  CreatedAt DATETIME2(0) NOT NULL CONSTRAINT DF_Requests_CreatedAt DEFAULT SYSDATETIME(),
  CONSTRAINT PK_Requests PRIMARY KEY (UserId, RequestId)
);
GO
CREATE TRIGGER store.TR_StockMovements_AppendOnly ON store.StockMovements INSTEAD OF UPDATE, DELETE AS
BEGIN
  THROW 50001, 'Stock movements cannot be changed or deleted. Record a correcting movement instead.', 1;
END;
GO
CREATE TRIGGER store.TR_AuditLog_AppendOnly ON store.AuditLog INSTEAD OF UPDATE, DELETE AS
BEGIN
  THROW 50002, 'The audit log cannot be changed or deleted.', 1;
END;
GO
-- Every batch as it stands on @Today: quantities per zone, days left, expiry status and stock status.
-- Both statuses are worked out when read, so they are never out of date.
CREATE FUNCTION store.BatchesOn (@StoreId INT, @Today DATE) RETURNS TABLE AS RETURN
SELECT b.*, p.Name AS ProductName, p.Brand, p.Sku, p.Barcode, p.CategoryId, c.Name AS Category, s.Name AS Supplier,
  q.Warehouse, q.Shelf, q.Quarantined, q.Warehouse + q.Shelf + q.Quarantined AS Remaining,
  x.DaysLeft, d.[Percent] AS Discount, wl.Name AS WarehouseLocation, sl.Name AS ShelfLocation,
  CASE
    WHEN b.DateVerified = 0 OR x.DaysLeft IS NULL THEN 'UNKNOWN'
    WHEN x.DaysLeft < 0 THEN 'EXPIRED'
    WHEN x.DaysLeft = 0 THEN 'TODAY'
    WHEN x.DaysLeft <= st.CriticalDays THEN 'CRITICAL'
    WHEN x.DaysLeft <= st.SoonDays THEN 'SOON'
    ELSE 'SAFE'
  END AS ExpiryStatus,
  CASE
    WHEN q.Warehouse + q.Shelf + q.Quarantined = 0 THEN
      CASE lm.Type WHEN 'SUPPLIER_RETURN' THEN 'RETURNED' WHEN 'DISPOSAL' THEN 'DISPOSED' ELSE 'SOLD_OUT' END
    WHEN q.Warehouse + q.Shelf = 0 THEN 'QUARANTINED'
    WHEN so.Sold > 0 THEN 'PARTIALLY_SOLD'
    WHEN q.Shelf > 0 THEN 'ON_SHELF'
    ELSE 'IN_WAREHOUSE'
  END AS StockStatus,
  so.Sold
FROM store.Batches b
JOIN store.Stores st ON st.StoreId = b.StoreId
JOIN store.Products p ON p.ProductId = b.ProductId
JOIN store.Categories c ON c.CategoryId = p.CategoryId
LEFT JOIN store.Suppliers s ON s.SupplierId = b.SupplierId
LEFT JOIN store.StockLocations wl ON wl.LocationId = b.WarehouseLocationId
LEFT JOIN store.StockLocations sl ON sl.LocationId = b.ShelfLocationId
LEFT JOIN store.Discounts d ON d.BatchId = b.BatchId AND d.EndsAt IS NULL
CROSS APPLY (SELECT ISNULL(SUM(CASE WHEN Zone = 'WAREHOUSE' THEN Quantity END), 0) AS Warehouse,
    ISNULL(SUM(CASE WHEN Zone = 'SHELF' THEN Quantity END), 0) AS Shelf,
    ISNULL(SUM(CASE WHEN Zone = 'QUARANTINE' THEN Quantity END), 0) AS Quarantined
  FROM store.InventoryBalances WHERE BatchId = b.BatchId) q
CROSS APPLY (SELECT DATEDIFF(DAY, @Today, b.ExpiryDate) AS DaysLeft) x
CROSS APPLY (SELECT ISNULL(SUM(Quantity - ReturnedQuantity), 0) AS Sold FROM store.SaleItems WHERE BatchId = b.BatchId) so
OUTER APPLY (SELECT TOP 1 Type FROM store.StockMovements WHERE BatchId = b.BatchId ORDER BY MovementId DESC) lm
WHERE b.StoreId = @StoreId;
GO
-- For SSMS: one line per batch, as of today.
CREATE VIEW store.CurrentStock AS
SELECT st.Name AS Store, b.BatchCode, b.ProductName, b.Category, b.Supplier, b.MfgDate, b.ExpiryDate, b.DaysLeft,
  b.ExpiryStatus, b.StockStatus, b.Warehouse, b.Shelf, b.Quarantined, b.Remaining, b.Sold, b.UnitCost, b.UnitPrice
FROM store.Stores st CROSS APPLY store.BatchesOn(st.StoreId, CAST(GETDATE() AS DATE)) b;
