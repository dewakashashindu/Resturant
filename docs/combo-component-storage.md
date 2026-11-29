# Additional combo component storage

## Deployment
Apply this patch on top of the existing Temp-only open-item/set-menu implementation. `dbo.Tbl_AddRemovedComboItems` must already exist with the user-supplied schema in the configured backend database. No SQL migration or schema change is supplied. Do not hard-code the SSMS server path into application code.

## Storage contract
On successful new set-menu confirmation, the existing transaction additionally inserts selected component occurrences only. Parent rows remain in the existing Main/Temp flow and are NOT inserted into this table.

- ComboProNo: the same COM allocation as the Temp group; no second allocation or reset.
- SetMenuCode: parent code. ItemCode: child code. Qty: 1 per occurrence.
- PlateNo: child's plate number as CHAR(10); duplicate selections are separate rows.
- Tag=C, WhatGrid=C, Printed=N.
- InvNo: one ASCII space (' '), explicitly requested by the user. The cloud invoice remains unchanged in Main/Temp. This new table cannot be joined to cloud invoices through InvNo.
- UserID: verified bearer identity; combos require a valid signed-in session.
- lOCCODE: the one distinct, nonblank location in dbo.Tbl_UserDetails for that identity. Missing/ambiguous locations reject confirmation rather than defaulting or trusting the request body.
- CostPrice: dbo.Tbl_MenuItems.CostPrice at confirmation time. Missing, NULL, negative, nonfinite or ambiguous values reject the order; actual zero is permitted. One lookup per unique component.
- SalesPrice: previously catalog-validated child sales price.
- TxndateTime: SQL UTC time plus 330 minutes.
- ComboRmks: group note, maximum 50 characters; SQL conversion rejects values not losslessly representable in the database-default varchar encoding or exceeding 50 bytes. Verify actual target column collation/encoding on the deployment database, particularly for Sinhala.

Code fields are validated against CHAR(10); values are never truncated to fit. The UI now limits only the combo group note to 50; the separate main item note remains unchanged.

All writes occur in the same SERIALIZABLE confirmation transaction. Any failure in the additional insert rolls back Main/Temp writes and serial allocation updates as well. Existing normal order and open-item paths do not write component rows. No stock, payment, bill totals, printing or database schema changes are introduced.

## Scope limitations
No POS duplicate-writer coordination was added, per user direction. No durable request-id/idempotency mechanism was added: retrying an already committed confirmation after a lost response may create another order. This patch does not introduce automatic retries. Existing confirmed-combo edit/void/add-more restrictions remain. Billing reconstruction from this table is not implemented.

## Checks
Node tests with SQL mocks cover Main/Temp preservation, child-only rows, plate identities, constants, blank InvNo, server-derived cost/location and rollback. They do not replace a live SQL Server transaction test, target-collation test, native device check or POS integration check.

Run from repository root:
node --test tests/combo-orders.test.cjs tests/order-main-storage.test.cjs tests/open-items.test.cjs tests/public-errors.test.cjs
