'use strict';
const fallback="We couldn't complete your request. Please try again. If the issue continues, contact support.";
function publicMessage(value) {
 const text=String(value??'');
 if(/Price changed for/i.test(text))return 'A menu price has changed. Please refresh the menu and review your order.';
 if(/database is starting/i.test(text))return 'The service is getting ready. Please try again shortly.';
 if(/database is not connected|database error|internal server database error|open a database transaction/i.test(text))return 'The service is temporarily unavailable. Please try again shortly.';
 if(/main-table schema upgrade|existing-bill customisation/i.test(text))return 'Open items can currently be added to new orders only. Please start a new order.';
 if(/backend menu data is missing/i.test(text))return 'Menu information could not be updated. Please contact support.';
 if(/COM serial|INV.*row.*Tbl_Serials|Tbl_TxnNumbers/i.test(text))return 'Order numbering is unavailable. Please contact support before trying again.';
 if(/invalid (column|object) name|primary key|foreign key|constraint|cannot insert|conversion failed|arithmetic overflow|string or binary data|timeout expired|login failed for user|deadlock|mssql|sql provider|sql server|SQLSTATE|nvarchar|varchar|\bSELECT\b.+\bFROM\b|\bat .*:\d+:\d+/i.test(text))return fallback;
 if(/backend\/migrations|schema|\bdatabase\b|\bcolumn\b|\bsql\b|dbo\.|Tbl_|sysConfig|DB_NAME|SeriCode|SeriNo|CHAR\(10\)|column expects|database column/i.test(text))return 'This feature is not ready to use. Please contact support.';
 return text;
}
function sanitize(payload,status) {
 if(status<400 && payload?.ok!==false && payload?.success!==false && !payload?.error)return payload;
 if(typeof payload==='string')return status>=500?fallback:publicMessage(payload);
 const businessCodes=new Set([50010,50011,50012,50013,50014,50015,50016,50017,50018,50019]);
 const hideUnknown=status>=500 || (payload?.errorNumber && !businessCodes.has(Number(payload.errorNumber)));
 function clean(value) {
  if(Array.isArray(value))return value.map(clean);
  if(typeof value==='string')return hideUnknown?fallback:publicMessage(value);
  if(!value||typeof value!=='object')return value;
  const out={};
  for(const [key,item] of Object.entries(value)) {
   if(['stack','originalError','precedingErrors','errorNumber','serverName','lineNumber','procName','sql','query','details','database','server','connectionString','sqlState','sqlMessage'].includes(key))continue;
   if(key==='errors'){out.error=fallback;continue}
   if(key==='message'||key==='error'){ const mapped=typeof item==='string'?publicMessage(item):fallback; out[key]=(hideUnknown && mapped===item)?fallback:mapped; }
   else out[key]=clean(item);
  }
  return out;
 }
 return clean(payload);
}
function middleware(req,res,next) {
 const json=res.json.bind(res);
 res.json=body=>{
  if(res.statusCode>=400||body?.ok===false||body?.success===false||body?.error)console.error('[API response error]',req.method,req.path,body);
  return json(sanitize(body,res.statusCode));
 };
 next();
}
module.exports={publicMessage,sanitize,middleware,fallback};
