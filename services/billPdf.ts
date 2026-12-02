import { BILL_PDF_LOGO } from './billPdfLogo';
import * as FileSystem from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';
import { BillReceipt, validateBillReceipt } from './billReceipt';
import { PrinterPreferences, validatePrinterPreferences } from './printerPreferences';

// PDF validates layout only; a physical printer/address is deliberately not required.
export function validatePdfPreferences(p: PrinterPreferences): string | null {
  return validatePrinterPreferences({ ...p, connection: 'network', address: '127.0.0.1', port: '9100' });
}
const escapeHtml = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function buildBillPdf(bill: BillReceipt, p: PrinterPreferences, logo: string) {
  validateBillReceipt(bill);
  const error = validatePdfPreferences(p); if (error) throw new Error(error);
  const mm = p.paper === 'custom' ? Number(p.customWidth) : Number(p.paper);
  const dots = p.paper === '58' ? 384 : p.paper === '80' ? 576 : Math.min(832, Math.max(192, Math.round(mm / 80 * 576)));
  const width = mm * 72 / 25.4; // Expo Print page sizes are points, not CSS pixels.
  const dotToPt = width / dots;
  const font = (p.font === 'small' ? 20 : p.font === 'large' ? 30 : 24) * Number(p.receiptScale) / 100 * dotToPt;
  const pad = (p.margin === 'wide' ? 28 : p.margin === 'narrow' ? 6 : 16) * dotToPt;
  const feed = Number(p.feedLines) * font * 1.25;
  const chars = Math.max(8, Math.floor((width - pad * 2) / (font * .56)));
  const wrapped = (s: string) => s.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil(l.length / chars)), 0);
  // Conservative page estimate prevents ordinary receipts splitting; long receipts paginate.
  const estimated = 180 + bill.lines.reduce((n, l) => n + (wrapped(l.description) + 2 + (l.remark ? wrapped(l.remark) : 0)) * font * 1.5 + 18, 0) + font * 17 + feed;
  const height = Math.min(14000, Math.max(360, estimated));
  const money = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const amount = (label: string, value: number, bold = false) => `<div class="amount ${bold ? 'bold' : ''}"><div>${escapeHtml(label)}</div><div class="right">${money(value)}</div></div>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
  @page{size:${width}pt ${height}pt;margin:0}*{box-sizing:border-box}body{margin:0;padding:${pad}pt;font-family:Arial,sans-serif;font-size:${font}pt;line-height:1.35;color:#000;background:#fff;overflow-wrap:anywhere}.center{text-align:center}.logo{display:block;margin:0 auto 8pt;width:75%;height:65pt;object-fit:contain}.bold{font-weight:bold}.rule{border-top:1px dashed #777;margin:10pt 0}.line{margin-bottom:10pt;break-inside:avoid}.amount{margin-top:3pt;break-inside:avoid}.right{text-align:right}.note{white-space:pre-wrap;margin-top:4pt}.footer{margin-top:12pt;padding-bottom:${feed}pt}
  </style></head><body><img class="logo" src="${escapeHtml(logo)}"><div class="center"><div class="bold">Table - ${escapeHtml(bill.tableNo)}</div><div>Invoice: ${escapeHtml(bill.invoiceNo || 'POS bill')}</div><div>${escapeHtml(new Date(bill.issuedAt).toLocaleString('en-GB', {timeZone:'Asia/Colombo'}))}</div><br><div class="bold">PROVISIONAL BILL</div><div>Not a payment receipt</div></div><div class="rule"></div>${bill.lines.map(l => `<div class="line"><div class="bold">${escapeHtml(l.description)}</div>${amount(`${l.quantity} x ${money(l.unitPrice)}`, l.amount)}${l.remark ? `<div class="note">${escapeHtml(l.remark)}</div>` : ''}</div>`).join('')}<div class="rule"></div>${amount('Gross Total (Lkr)', bill.grossTotal)}${Math.abs(bill.adjustment) > .005 ? amount('POS adjustments (net)', bill.adjustment) : ''}${amount('Net Total (Lkr)', bill.netTotal, true)}<div class="center footer">Thank you for dining with us</div></body></html>`;
  return { html, width, height };
}
export async function exportBillPdf(bill: BillReceipt, p: PrinterPreferences, beforeShare: () => Promise<void>) {
  if (!await Sharing.isAvailableAsync()) throw new Error('PDF sharing is not available on this device.');
  const options = buildBillPdf(bill, p, BILL_PDF_LOGO);
  let uri: string | undefined;
  try {
    const result = await Print.printToFileAsync({ ...options, margins: {left:0,right:0,top:0,bottom:0} });
    uri = result.uri;
    await beforeShare(); // Revalidate after PDF generation, before exposing the file.
    await Sharing.shareAsync(uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: 'Save or share bill PDF' });
  } finally {
    if (uri) await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => {});
  }
}
