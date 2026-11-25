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
  if(remarks.length>500) throw new Error('ComboRmks must not exceed 500 characters');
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
