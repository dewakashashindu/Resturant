'use strict';
const crypto=require('crypto');
function problem(message,status=409){const e=new Error(message);e.printStatus=status;throw e;}
const text=value=>String(value??'').trim();
function makeSnapshot(tableNo,expectedInvoice,pos,cloud,pendingCount,issuedAt=new Date().toISOString()) {
 if(!pos.length)problem('The POS bill is not ready or has been closed. Reopen the bill before printing.');
 if(pendingCount>0)problem('The POS is still processing this table. Please wait before printing.');
 const invoices=[...new Set(pos.map(x=>text(x.CloudInvNo)).filter(Boolean))];
 if(invoices.length>1)problem('This table has mixed invoice references. Please ask the cashier to review the bill.');
 const invoice=invoices[0]||'';
 if(expectedInvoice && invoice!==expectedInvoice)problem('A different bill is open on this table. Reopen the bill before printing.');
 const lines=pos.map(row=>{
  const quantity=Number(row.Qty),unitPrice=Number(row.SalesPrice),description=text(row.ItemDes),code=text(row.ItemCode);
  if(!code||!description||!Number.isFinite(quantity)||quantity<=0||!Number.isFinite(unitPrice)||unitPrice<0)problem('The POS bill has incomplete item details. Please ask the cashier to review it.');
  if(description.length>500||text(row.Remark).length>500)problem('A bill description is too long to print safely.');
  return {code,description,quantity,unitPrice,amount:Math.round(quantity*unitPrice*100)/100,remark:text(row.Remark)};
 });
 if(lines.length>300)problem('This bill is too long for one receipt. Please print it from the POS.');
 const totals=pos.filter(row=>row.BillNetTotal!==null&&row.BillNetTotal!==undefined).map(row=>Number(row.BillNetTotal));
 if(!totals.length||totals.some(v=>!Number.isFinite(v)||v<=0)||totals.some(v=>Math.abs(v-totals[0])>0.005))problem('The POS total is not ready. Please wait or ask the cashier to review the bill.');
 const netTotal=Math.round(totals[0]*100)/100;
 const key=(code,price)=>JSON.stringify([text(code),Math.round(Number(price)*100)]);
 const posted=new Map();
 for(const row of lines){const k=key(row.code,row.unitPrice);posted.set(k,(posted.get(k)||0)+row.quantity);}
 const expected=new Map();
 for(const row of cloud){const qty=Number(row.QTY),price=Number(row.SalesPrice);if(!Number.isFinite(qty)||qty<0||!Number.isFinite(price)||price<0)problem('The bill is still being updated. Please reopen it.');const k=key(row.ItemCode,price);expected.set(k,(expected.get(k)||0)+qty);}
 for(const [k,qty] of expected){if(Math.abs((posted.get(k)||0)-qty)>0.0001)problem('Some bill changes have not reached the POS yet. Please wait before printing.');}
 // Sort to avoid random SQL row ordering falsely flagging an unchanged bill.
 lines.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 const grossTotal=Math.round(lines.reduce((sum,row)=>sum+row.amount,0)*100)/100;
 const core={tableNo,invoiceNo:invoice,lines,grossTotal,netTotal,adjustment:Math.round((netTotal-grossTotal)*100)/100};
 return {...core,issuedAt,version:crypto.createHash('sha256').update(JSON.stringify(core)).digest('hex')};
}
function createHandler({sql,getPool,authorize}) {
 return async(req,res)=>{
  if(!authorize(req))return res.status(401).json({ok:false,message:'Please sign in again before printing.'});
  const tableNo=text(req.query?.tableNo),invoiceNo=text(req.query?.invoiceNo);
  if(!tableNo||tableNo.length>50||invoiceNo.length>50)return res.status(400).json({ok:false,message:'A valid table and invoice reference are required.'});
  let txn;
  try {
   const pool=await getPool();txn=new sql.Transaction(pool);await txn.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
   const query=q=>new sql.Request(txn).input('table',sql.NVarChar(50),tableNo).query(q);
   const pos=await query(`SELECT ItemCode,ItemDes,Qty,SalesPrice,BillNetTotal,CloudInvNo,ISNULL(KOTBOTAddings,'') AS Remark
    FROM dbo.Tbl_HoldUps WITH(HOLDLOCK) WHERE LTRIM(RTRIM(TableNo))=@table AND ISNULL(CANCEL,0)=0`);
   const pending=await query(`SELECT COUNT(*) AS PendingCount FROM dbo.Tbl_HoldUpsCloudTemp WITH(HOLDLOCK) WHERE LTRIM(RTRIM(TabelNo))=@table`);
   const cloud=await query(`SELECT ItemCode,QTY,SalesPrice FROM dbo.Tbl_HoldUpsCloud WITH(HOLDLOCK)
    WHERE LTRIM(RTRIM(TabelNo))=@table AND (IsPaid=0 OR IsPaid IS NULL)`);
   const data=makeSnapshot(tableNo,invoiceNo,pos.recordset??[],cloud.recordset??[],Number(pending.recordset?.[0]?.PendingCount??0));
   await txn.commit();res.set?.('Cache-Control','no-store');return res.json({ok:true,data});
  } catch(error){if(txn)try{await txn.rollback();}catch(_){}console.error('[Print snapshot]',error);return res.status(error.printStatus||500).json({ok:false,message:error.printStatus?error.message:'The bill could not be prepared for printing. Please try again.'});}
 };
}
module.exports={makeSnapshot,createHandler};
