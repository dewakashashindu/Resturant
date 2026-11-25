'use strict';
const flag=v=>v===true||v===1||['1','true','y'].includes(String(v??'').trim().toLowerCase());
const codeOf=x=>String(x.menuItemCode??x.itemCode??x.ItemCode??'').trim();
function validateOpenValue(raw) {
 const name=String(raw.openItemDes??'').trim(),price=Number(raw.salesPrice??raw.SalesPrice),qty=Number(raw.quantity??raw.QTY);
 if(!name||name.length>100)throw new Error('Enter an item name between 1 and 100 characters.');
 if(!Number.isFinite(price)||price<0.01||price>999999999999.99||Math.abs(price*100-Math.round(price*100))>0.000001)throw new Error('Enter a unit price greater than zero with no more than two decimal places.');
 if(!Number.isInteger(qty)||qty<1||qty>500)throw new Error('Enter a whole-number quantity between 1 and 500.');
 return {name,price,qty};
}
async function validate(context,sql,items) {
 const cache=new Map(),variants=new Map();
 for(const raw of items) {
  const code=codeOf(raw);
  if(!cache.has(code)) {
   const r=await new sql.Request(context).input('code',sql.VarChar(50),code).query('SELECT TOP (1) AskForPrice,SetMenu,Enable,ItemNotAvailable FROM dbo.Tbl_MenuItems WHERE MenuItmId=@code');
   cache.set(code,r.recordset?.[0]);
  }
  const catalog=cache.get(code),isOpen=raw.openItm==='Y';
  if(!flag(catalog?.AskForPrice)) { if(isOpen)throw new Error(`Item ${code} is not an open item`); continue; }
  if(!isOpen)throw new Error(`Item ${code} requires the open-item popup`);
  if(!flag(catalog.Enable)||flag(catalog.ItemNotAvailable))throw new Error(`Open item ${code} is unavailable`);
  if(flag(catalog.SetMenu)||raw.comboSelections?.length)throw new Error('An item cannot be both an open item and a set-menu/combo parent in this version');
  const value=validateOpenValue(raw),key=JSON.stringify([value.name,value.price]);
  if(variants.has(code)&&variants.get(code)!==key)throw new Error('Only one name/price variant per open-item code is supported per order');
  variants.set(code,key);
 }
 return variants.size>0;
}
async function hasOpenRows(context,sql,invoice) {
 if(!invoice)return false;
 const schema=await new sql.Request(context).query("SELECT COL_LENGTH('dbo.Tbl_HoldUpsCloudTemp','OpenItm') AS Id");
 if(!schema.recordset?.[0]?.Id)return false;
 const rows=await new sql.Request(context).input('invoice',sql.NVarChar(50),invoice).query("SELECT TOP (1) ItemCode FROM dbo.Tbl_HoldUpsCloudTemp WHERE InvoiceNo=@invoice AND OpenItm='Y'");
 return rows.recordset.length>0;
}
module.exports={validate,validateOpenValue,hasOpenRows};

