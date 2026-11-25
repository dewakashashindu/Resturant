-- OPTIONAL CLEANUP for the previous patch only.
-- First deploy the columns-only backend (server.js AND comboOrders.js).
-- Stop order submissions, back up/export these tables, then run in the correct DB.
-- DESTRUCTIVE: removes stored group snapshots and request history if present.
-- Does NOT remove ComboProNo / PlateNo / ComboRmks columns.
-- Does NOT delete or reset the existing COM serial or any order/temp rows.
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.Tbl_AppComboRequests','U') IS NOT NULL
  DROP TABLE dbo.Tbl_AppComboRequests;
 IF OBJECT_ID('dbo.Tbl_AppComboGroups','U') IS NOT NULL
  DROP TABLE dbo.Tbl_AppComboGroups;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION;
 DECLARE @Message NVARCHAR(4000);
 SET @Message = ERROR_MESSAGE();
 RAISERROR(@Message,16,1);
END CATCH;
