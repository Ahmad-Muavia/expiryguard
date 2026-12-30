-- A deleted employee keeps the row, because sales, movements and the activity history point to it.
ALTER TABLE store.Users ADD DeletedAt DATETIME2(0) NULL;
