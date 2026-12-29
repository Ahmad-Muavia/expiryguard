-- ExpiryGuard table for SQL Server. The app runs this by itself on first use (see
-- server/sqlServer.js), inside the database named by SQLSERVER_DATABASE.
--
-- DaysRemaining and Status are computed columns: SQL Server works them out from today's date each
-- time the table is read, so they never go out of date. They use the expiry date, or the best
-- before date if there is no expiry date.
-- Month-only dates: MfgDate holds the first day of the month, ExpiryDate and BestBeforeDate the
-- last, and the matching ...MonthOnly column is 1.
IF OBJECT_ID(N'dbo.Products', N'U') IS NULL
CREATE TABLE dbo.Products (
  ProductId           INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_Products PRIMARY KEY,
  ProductName         NVARCHAR(120) NOT NULL,
  Quantity            INT NOT NULL CONSTRAINT DF_Products_Quantity DEFAULT 1
                      CONSTRAINT CK_Products_Quantity CHECK (Quantity >= 1),
  MfgDate             DATE NULL,
  ExpiryDate          DATE NULL,
  BestBeforeDate      DATE NULL,
  DaysRemaining AS DATEDIFF(DAY, GETDATE(), COALESCE(ExpiryDate, BestBeforeDate)),
  Status AS CASE
    WHEN COALESCE(ExpiryDate, BestBeforeDate) IS NULL THEN 'Unknown'
    WHEN DATEDIFF(DAY, GETDATE(), COALESCE(ExpiryDate, BestBeforeDate)) < 0 THEN 'Expired'
    WHEN DATEDIFF(DAY, GETDATE(), COALESCE(ExpiryDate, BestBeforeDate)) = 0 THEN 'Expires Today'
    WHEN DATEDIFF(DAY, GETDATE(), COALESCE(ExpiryDate, BestBeforeDate)) <= 7 THEN 'Urgent'
    WHEN DATEDIFF(DAY, GETDATE(), COALESCE(ExpiryDate, BestBeforeDate)) <= 30 THEN 'Expiring Soon'
    ELSE 'Safe'
  END,
  ScannedAt           DATETIME2(0) NOT NULL CONSTRAINT DF_Products_ScannedAt DEFAULT SYSDATETIME(),
  UpdatedAt           DATETIME2(0) NULL,
  MfgMonthOnly        BIT NOT NULL CONSTRAINT DF_Products_MfgMonthOnly DEFAULT 0,
  ExpiryMonthOnly     BIT NOT NULL CONSTRAINT DF_Products_ExpiryMonthOnly DEFAULT 0,
  BestBeforeMonthOnly BIT NOT NULL CONSTRAINT DF_Products_BestBeforeMonthOnly DEFAULT 0,
  OcrText             NVARCHAR(MAX) NULL,
  LocalId             NVARCHAR(64) NULL -- id of a product copied from browser storage
);

-- Which Supabase product became which row here (npm run sync). A row stays after its product is
-- deleted from dbo.Products, so that the next sync does not bring the product back.
IF OBJECT_ID(N'dbo.CloudSync', N'U') IS NULL
CREATE TABLE dbo.CloudSync (
  CloudId   CHAR(36) NOT NULL CONSTRAINT PK_CloudSync PRIMARY KEY,
  ProductId INT NOT NULL
);

-- Inventory columns, added to tables created before they existed.
IF COL_LENGTH(N'dbo.Products', N'BatchNo') IS NULL
ALTER TABLE dbo.Products ADD
  Barcode   NVARCHAR(32) NULL,
  BatchNo   NVARCHAR(40) NULL,
  Category  NVARCHAR(40) NULL,
  UnitCost  DECIMAL(12,2) NULL,
  StockCost AS Quantity * UnitCost;

-- A sold-out batch has quantity 0.
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_Products_Quantity' AND definition LIKE N'%(1)%')
BEGIN
  ALTER TABLE dbo.Products DROP CONSTRAINT CK_Products_Quantity;
  ALTER TABLE dbo.Products ADD CONSTRAINT CK_Products_Quantity CHECK (Quantity >= 0);
END;

-- What was done with the stock: sold, removed, returned, received, and finished tasks.
IF OBJECT_ID(N'dbo.StockActions', N'U') IS NULL
CREATE TABLE dbo.StockActions (
  ActionId   INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_StockActions PRIMARY KEY,
  ProductId  INT NOT NULL CONSTRAINT FK_StockActions_Products REFERENCES dbo.Products (ProductId) ON DELETE CASCADE,
  ActionType VARCHAR(20) NOT NULL,
  Quantity   INT NOT NULL,
  Note       NVARCHAR(200) NOT NULL CONSTRAINT DF_StockActions_Note DEFAULT N'',
  CreatedAt  DATETIME2(3) NOT NULL CONSTRAINT DF_StockActions_CreatedAt DEFAULT SYSDATETIME()
);
