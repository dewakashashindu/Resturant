-- FINAL: add metadata ONLY to Tbl_HoldUpsCloudTemp.
-- No main-table changes, key/index changes, helper tables or serial-row inserts.
-- Back up the DB and verify on staging before deployment.
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.Tbl_HoldUpsCloudTemp','U') IS NULL
  RAISERROR('Tbl_HoldUpsCloudTemp is missing.',16,1);
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItm') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD OpenItm CHAR(1) NOT NULL CONSTRAINT DF_AppTempOpenItm DEFAULT('N') WITH VALUES;
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItemDes') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD OpenItemDes VARCHAR(100) NOT NULL CONSTRAINT DF_AppTempOpenItemDes DEFAULT('') WITH VALUES;
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboProNo') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD ComboProNo CHAR(10) NOT NULL CONSTRAINT DF_AppTempComboProNo DEFAULT(' ') WITH VALUES;
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','PlateNo') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD PlateNo INT NOT NULL CONSTRAINT DF_AppTempPlateNo DEFAULT(1) WITH VALUES;
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboRmks') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD ComboRmks NVARCHAR(500) NOT NULL CONSTRAINT DF_AppTempComboRmks DEFAULT('') WITH VALUES;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 DECLARE @Message NVARCHAR(4000);
 SET @Message=ERROR_MESSAGE();
 RAISERROR(@Message,16,1);
END CATCH;
-- Existing columns are not altered: verify types, NOT NULL and defaults manually.
-- Use the EXISTING COM serial row; this script never inserts/resets/deletes it.
