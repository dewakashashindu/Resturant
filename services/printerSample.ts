import type { PrinterPreferences } from './printerPreferences';
// Printable ASCII calibration data; customer receipts need the separate live-bill flow.
export function buildPrinterSample(p: PrinterPreferences): number[] {
  const paper = p.paper === 'custom' ? Number(p.customWidth) : Number(p.paper);
  if (!Number.isFinite(paper) || paper < 40 || paper > 112) throw new Error('Choose a paper width from 40 to 112 mm.');
  const size = p.font === 'large' || Number(p.receiptScale) >= 115 ? 2 : 1;
  const base = Math.max(18, p.paper==='58'?32:p.paper==='80'?48:Math.floor(paper / 80 * 48));
  const columns = Math.max(12, Math.floor(base / size) - (p.margin === 'wide' ? 6 : p.margin === 'normal' ? 4 : 0));
  const lines: string[] = [];
  function wrap(text: string) { for (let i=0;i<text.length;i+=columns) lines.push(text.slice(i,i+columns)); }
  function row(left: string,right: string) { if(left.length+right.length+1>columns){wrap(left);lines.push(right.padStart(columns));}else lines.push(left+' '.repeat(columns-left.length-right.length)+right); }
  wrap('PRINTER SAMPLE');wrap('PROVISIONAL BILL');wrap('Not a payment receipt');wrap('Table - 05');wrap('Invoice: H00125');wrap('12:30  17 Nov 2026');lines.push('-'.repeat(columns));
  row('Chicken Fried Rice','2400.00');wrap('2 x 1200.00');row('Lime Juice','900.00');wrap('2 x 450.00');lines.push('-'.repeat(columns));row('Net Total (Lkr)','3300.00');lines.push('-'.repeat(columns));wrap('Thank you for dining with us');wrap('SAMPLE ONLY - NO SALE');
  const margin = p.margin === 'wide' ? 24 : p.margin === 'normal' ? 12 : 0;
  const out = [27,64,27,97,0,29,76,margin,0,27,77,p.font==='small'?1:0,29,33,size===2?17:0];
  for(const char of lines.join('\n')+'\n'.repeat(Math.max(1,Math.min(8,Number(p.feedLines)||0)) + 1))out.push(char.charCodeAt(0));
  if(p.autoCut==='on')out.push(29,86,0);
  return out;
}
export function bytesToBase64(bytes: number[]): string {
 const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';let out='';
 for(let i=0;i<bytes.length;i+=3){const a=bytes[i],b=bytes[i+1]??0,c=bytes[i+2]??0;const n=(a<<16)|(b<<8)|c;out+=alphabet[(n>>>18)&63]+alphabet[(n>>>12)&63]+(i+1<bytes.length?alphabet[(n>>>6)&63]:'=')+(i+2<bytes.length?alphabet[n&63]:'=');}return out;
}
