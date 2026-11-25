-- TEMP TABLE ONLY. No main-table/key changes and no helper tables.
-- Back up the DB and test on staging first.
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.Tbl_HoldUpsCloudTemp','U') IS NULL
  RAISERROR('Tbl_HoldUpsCloudTemp is missing',16,1);
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItm') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD OpenItm CHAR(1) NOT NULL CONSTRAINT DF_AppOpenItm DEFAULT('N') WITH VALUES;
 IF COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItemDes') IS NULL
  ALTER TABLE dbo.Tbl_HoldUpsCloudTemp ADD OpenItemDes VARCHAR(100) NOT NULL CONSTRAINT DF_AppOpenItemDes DEFAULT('') WITH VALUES;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
 DECLARE @Message NVARCHAR(4000);
 SET @Message=ERROR_MESSAGE();
 RAISERROR(@Message,16,1);
END CATCH;
-- Existing columns are not altered. Verify their type, NOT NULL and defaults if already present.
-- VARCHAR name support depends on the database code page/collation.
