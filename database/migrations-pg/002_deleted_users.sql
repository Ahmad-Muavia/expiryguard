-- A deleted employee keeps the row, because sales, movements and the activity history point to it.
ALTER TABLE store."Users" ADD COLUMN "DeletedAt" TIMESTAMP(0) NULL;
