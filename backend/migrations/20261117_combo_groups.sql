-- Run against the restaurant database BEFORE deploying the new backend.
-- Back up and validate on staging first. Compatible with SQL Server 2008+.
SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF OBJECT_ID('dbo.Tbl_HoldUpsCloudTemp','U') IS NULL
BEGIN RAISERROR('Tbl_HoldUpsCloudTemp is missing',16,1); ROLLBACK; RETURN; END;
IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboProNo') IS NULL
 ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD ComboProNo CHAR(10) NOT NULL CONSTRAINT DF_AppComboProNo DEFAULT(' ') WITH VALUES;
IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','PlateNo') IS NULL
 ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD PlateNo INT NOT NULL CONSTRAINT DF_AppPlateNo DEFAULT(1) WITH VALUES;
IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboRmks') IS NULL
 ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD ComboRmks NVARCHAR(500) NOT NULL CONSTRAINT DF_AppComboRmks DEFAULT('') WITH VALUES;
COMMIT;
-- Uses the EXISTING COM row in Tbl_Serials; this script never inserts/resets it.
