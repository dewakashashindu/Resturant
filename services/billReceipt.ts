export type BillReceiptLine={code:string;description:string;quantity:number;unitPrice:number;amount:number;remark:string};
export type BillReceipt={tableNo:string;invoiceNo:string;lines:BillReceiptLine[];grossTotal:number;netTotal:number;adjustment:number;issuedAt:string;version:string};
export function validateBillReceipt(bill:BillReceipt):void {
 if(!bill||!bill.tableNo||!bill.version||!Array.isArray(bill.lines)||!bill.lines.length||bill.lines.length>300)throw new Error('A current POS bill is required for printing.');
 if(!Number.isFinite(bill.netTotal)||bill.netTotal<=0||!Number.isFinite(bill.grossTotal)||!Number.isFinite(bill.adjustment)||!Number.isFinite(Date.parse(bill.issuedAt)))throw new Error('The POS total is not ready.');
 for(const line of bill.lines)if(!line.code||!line.description||line.description.length>500||line.remark.length>500||!Number.isFinite(line.quantity)||line.quantity<=0||!Number.isFinite(line.unitPrice)||line.unitPrice<0||!Number.isFinite(line.amount)||Math.abs(line.amount-Math.round(line.quantity*line.unitPrice*100)/100)>0.005)throw new Error('The POS bill has incomplete item details.');
 const sum=Math.round(bill.lines.reduce((s,line)=>s+line.amount,0)*100)/100;
 if(Math.abs(sum-bill.grossTotal)>0.005||Math.abs(bill.grossTotal+bill.adjustment-bill.netTotal)>0.005)throw new Error('The bill totals do not match. Reopen the bill.');
}
