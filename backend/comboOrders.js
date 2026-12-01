'use strict';
const flag = v => v === true || v === 1 || ['1','true','y'].includes(String(v ?? '').trim().toLowerCase());
const codeOf = x => String(x.menuItemCode ?? x.ItemCode ?? x.itemCode ?? '').trim();
function prepareComboOrder(items) {
 const groups=[], flat=[];
 for(const raw of items) {
  const selections = raw.comboSelections ?? [];
  if(!Array.isArray(selections)) throw new Error('Invalid comboSelections');
  if(!flag(raw.setMenu) && !selections.length) { flat.push(raw); continue; }
  const code=codeOf(raw), qty=Number(raw.quantity ?? raw.QTY);
  if(!code || code.length>50 || !Number.isInteger(qty) || qty<1 || qty>500) throw new Error('Invalid set-menu quantity/code');
  const remarks=String(raw.comboRmks ?? '').trim();
  if(remarks.length>50) throw new Error('Combo group notes must not exceed 50 characters');
  const parent={...raw,menuItemCode:code,quantity:qty};
  const rows=[];
  for(let p=1;p<=qty;p++)rows.push({...parent,quantity:1,plateNumber:p,isParent:true});
  for(const child of selections) {
   const plate=Number(child.plateNumber), childCode=codeOf(child);
   if(!childCode || childCode.length>50 || !Number.isInteger(plate)||plate<1||plate>qty||Number(child.quantity)!==1)throw new Error('Invalid combo item / PlateNo / quantity');
   rows.push({...child,menuItemCode:childCode,quantity:1,plateNumber:plate,itemRemarks:'',isParent:false});
  }
  groups.push({parent,rows,comboRmks:remarks});
  flat.push(parent,...rows.filter(x=>!x.isParent));
 }
 return {groups,flat};
}
async function validateCatalog(context,sql,groups) {
 const cache=new Map();
 for(const group of groups)for(const row of group.rows) {
  const code=codeOf(row);
  if(!cache.has(code)) {
   const result=await new sql.Request(context).input('code',sql.VarChar(50),code).query(`SELECT TOP (1) m.SetMenu,m.ComboItem,m.AskForPrice,m.Enable,m.ItemNotAvailable,a.SalesPrice FROM dbo.Tbl_MenuItems m INNER JOIN dbo.Vw_MenuAssignment a ON a.MenuItemCode=m.MenuItmId WHERE m.MenuItmId=@code AND a.MenuAssiEnable='1' AND a.MenuItemEnable='1' ORDER BY a.SalesPrice`);
   cache.set(code,result.recordset?.[0]);
  }
  const item=cache.get(code);
  if(!row.isParent && flag(item?.SetMenu))throw new Error('Nested set menus cannot be used as addon items.');
  if(flag(item?.AskForPrice))throw new Error('Open items cannot be selected as combo components in this version');
  if(!item||!flag(item.Enable)||flag(item.ItemNotAvailable)||!flag(row.isParent?item.SetMenu:item.ComboItem))throw new Error(`Unavailable or ineligible combo item: ${code}`);
  if(!Number.isFinite(Number(row.salesPrice ?? row.SalesPrice))||Math.abs(Number(row.salesPrice ?? row.SalesPrice)-Number(item.SalesPrice))>0.005)throw new Error(`Price changed for ${code}. Sync menu and try again.`);
 }
}
async function allocate(context,sql) {
 const req=new sql.Request(context);
 // Lock the source row before reading; never reset COM per day.
 const result=await req.query(`SELECT SeriNo FROM dbo.Tbl_Serials WITH(UPDLOCK,HOLDLOCK) WHERE SeriCode='COM'`);
 if(result.recordset?.length!==1)throw new Error('Exactly one COM serial row is required');
 const raw=String(result.recordset[0].SeriNo??'').trim();
 if(!/^\d+$/.test(raw))throw new Error('COM serial must be numeric');
 const next=BigInt(raw)+1n;
 if(next>9999999999n)throw new Error('COM serial exceeds CHAR(10)');
 await new sql.Request(context).input('next',sql.Char(10),String(next)).query(`UPDATE dbo.Tbl_Serials SET SeriNo=@next WHERE SeriCode='COM'`);
 return String(next);
}
module.exports={prepareComboOrder,validateCatalog,allocate};

async function hasGroups(context,sql,invoiceNo) {
 if(!invoiceNo)return false;
 const exists=await new sql.Request(context).query("SELECT COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','ComboProNo') AS Id");
 if(!exists.recordset?.[0]?.Id)return false;
 const rows=await new sql.Request(context).input('invoice',sql.NVarChar(50),invoiceNo).query("SELECT TOP (1) ComboProNo FROM dbo.Tbl_HoldUpsCloudTemp WHERE InvoiceNo=@invoice AND LTRIM(RTRIM(ComboProNo))<>''");
 return rows.recordset.length>0;
}
module.exports.hasGroups=hasGroups;

function shortCode(value, label) {
 const text=String(value??'').trim();
 if(!text || text.length>10)throw new Error(`${label} must contain 1–10 characters.`);
 return text;
}
async function loadComponentContext(context,sql,groups,userId) {
 const user=shortCode(userId,'User ID');
 const users=await new sql.Request(context).input('user',sql.Char(10),user).query(`
  SELECT DISTINCT LTRIM(RTRIM(LOCCODE)) AS LocCode FROM dbo.Tbl_UserDetails
  WHERE LTRIM(RTRIM(UserId))=@user`);
 const locations=[...new Set((users.recordset??[]).map(x=>String(x.LocCode??'').trim()))];
 if(locations.length!==1 || !locations[0])throw new Error('A single valid user location is required to confirm this set menu.');
 const location=shortCode(locations[0],'Location code'), costs=new Map();
 for(const group of groups) {
  shortCode(group.parent.menuItemCode,'Set-menu code');
  for(const row of group.rows.filter(x=>!x.isParent)) {
   const code=shortCode(row.menuItemCode,'Component code');
   if(costs.has(code))continue;
   const result=await new sql.Request(context).input('code',sql.Char(10),code).query('SELECT CostPrice FROM dbo.Tbl_MenuItems WHERE MenuItmId=@code');
   const rows=result.recordset??[], value=rows[0]?.CostPrice;
   if(rows.length!==1 || value===null || value===undefined || !Number.isFinite(Number(value)) || Number(value)<0)throw new Error('A selected combo item has no valid cost price. Please contact your administrator.');
   costs.set(code,Number(value));
  }
 }
 return {user,location,costs};
}
async function writeComponents(context,sql,group,comboProNo,invoiceNo,metadata) {
 const combo=shortCode(comboProNo,'Combo number');
 // POS owns InvNo: the mobile app deliberately writes one space, not its cloud invoice.
 const invoice=' ';
 const setCode=shortCode(group.parent.menuItemCode,'Set-menu code');
 for(const row of group.rows.filter(x=>!x.isParent)) {
  const code=shortCode(row.menuItemCode,'Component code');
  if(!metadata.costs.has(code))throw new Error('A selected combo item has no cost price.');
  const request=new sql.Request(context);
  request.input('ComboProNo',sql.Char(10),combo).input('SetMenuCode',sql.Char(10),setCode)
   .input('ItemCode',sql.Char(10),code).input('Qty',sql.Float,1)
   .input('SalesPrice',sql.Float,Number(row.salesPrice??row.SalesPrice))
   .input('UserID',sql.Char(10),metadata.user).input('InvNo',sql.Char(10),invoice)
   .input('PlateNo',sql.Char(10),shortCode(row.plateNumber,'Plate number'))
   .input('CostPrice',sql.Float,metadata.costs.get(code)).input('LocCode',sql.Char(10),metadata.location)
   .input('ComboNoteUnicode',sql.NVarChar(50),group.comboRmks||null);
  // Validate varchar conversion on SQL Server: reject lossy Unicode or byte overflow.
  await request.query(`
   DECLARE @ComboRmks varchar(max)=CONVERT(varchar(max),@ComboNoteUnicode);
   IF @ComboNoteUnicode IS NOT NULL AND
      (DATALENGTH(@ComboRmks)>50 OR CONVERT(varbinary(max),CONVERT(nvarchar(max),@ComboRmks))<>CONVERT(varbinary(max),@ComboNoteUnicode))
    BEGIN RAISERROR('The combo note cannot be stored. Use supported characters within 50 bytes.',16,1); RETURN; END;
   INSERT INTO dbo.Tbl_AddRemovedComboItems
    (ComboProNo,SetMenuCode,ItemCode,Qty,SalesPrice,Tag,WhatGrid,UserID,TxndateTime,InvNo,PlateNo,Printed,CostPrice,lOCCODE,ComboRmks)
   VALUES (@ComboProNo,@SetMenuCode,@ItemCode,@Qty,@SalesPrice,'N','C',@UserID,
    DATEADD(MINUTE,330,GETUTCDATE()),@InvNo,@PlateNo,'N',@CostPrice,@LocCode,@ComboRmks)`);
 }
}
module.exports.loadComponentContext=loadComponentContext;
module.exports.writeComponents=writeComponents;
