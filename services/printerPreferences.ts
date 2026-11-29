import { storage } from './storage';

export type PrinterPreferences = {
  connection: 'bluetooth' | 'network';
  printerName: string;
  address: string;
  port: string;
  paper: '58' | '80' | 'custom';
  customWidth: string;
  font: 'small' | 'normal' | 'large';
  margin: 'narrow' | 'normal' | 'wide';
  /** Fixed one receipt per job; retained for backward-compatible callers. */
  copies: string;
  bluetoothIdentifier: string;
  receiptScale: string;
  autoCut: 'on' | 'off';
  feedLines: string;
};
export const DEFAULT_PRINTER_PREFERENCES: PrinterPreferences = {
  connection: 'network', printerName: '', address: '', port: '9100',
  paper: '80', customWidth: '72', font: 'normal', margin: 'normal', copies: '1',
  bluetoothIdentifier: '', receiptScale: '100', autoCut: 'off', feedLines: '3',
};
const KEY = 'printer_ui_preferences_v1';
export function validatePrinterPreferences(p: PrinterPreferences): string | null {
  if (!['bluetooth','network'].includes(p.connection)) return 'Choose a valid connection type.';
  if (!['58','80','custom'].includes(p.paper)) return 'Choose a valid paper width.';
  if (!['small','normal','large'].includes(p.font)) return 'Choose a valid font size.';
  if (!['narrow','normal','wide'].includes(p.margin)) return 'Choose valid side margins.';
  if (p.connection === 'network') {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(p.address.trim()) || p.address.trim().split('.').some(v => Number(v) > 255)) return 'Enter a valid printer IPv4 address.';
    if (!/^\d+$/.test(p.port) || Number(p.port) < 1 || Number(p.port) > 65535) return 'Enter a port between 1 and 65535.';
  }
  if (p.paper === 'custom' && (!/^\d+(\.\d+)?$/.test(p.customWidth) || Number(p.customWidth) < 40 || Number(p.customWidth) > 112)) return 'Enter a paper width between 40 and 112 mm.';
  if (!/^\d+$/.test(p.receiptScale) || Number(p.receiptScale)<80 || Number(p.receiptScale)>120) return 'Choose a receipt scale from 80 to 120 percent.';
  if (!/^[0-8]$/.test(p.feedLines)) return 'Choose 0 to 8 paper feed lines.';
  if (!['on','off'].includes(p.autoCut)) return 'Choose a valid paper cutter setting.';
  if (p.copies !== '1') return 'Only one copy per print job is supported.';
  return null;
}
export function readPrinterPreferences(): PrinterPreferences {
  try {
    const value = JSON.parse(storage.getString(KEY) || 'null');
    if (!value || typeof value !== 'object') return { ...DEFAULT_PRINTER_PREFERENCES };
    const p = { ...DEFAULT_PRINTER_PREFERENCES };
    for (const key of Object.keys(p) as (keyof PrinterPreferences)[]) {
      if (typeof value[key] === 'string') (p as Record<string, string>)[key] = value[key];
    }
    if (!['bluetooth','network'].includes(p.connection)) p.connection = 'network';
    if (!['58','80','custom'].includes(p.paper)) p.paper = '80';
    if (!['small','normal','large'].includes(p.font)) p.font = 'normal';
    if (!['narrow','normal','wide'].includes(p.margin)) p.margin = 'normal';
    if (!['on','off'].includes(p.autoCut)) p.autoCut='off';
    if (!/^\d+$/.test(p.receiptScale) || Number(p.receiptScale)<80 || Number(p.receiptScale)>120) p.receiptScale='100';
    if (!/^[0-8]$/.test(p.feedLines)) p.feedLines='3';
    p.copies = '1';
    return p;
  } catch { return { ...DEFAULT_PRINTER_PREFERENCES }; }
}
export function savePrinterPreferences(p: PrinterPreferences): void {
  // Whitelist profile fields; never persist transient device/connection status.
  const next = { ...DEFAULT_PRINTER_PREFERENCES };
  for (const key of Object.keys(next) as (keyof PrinterPreferences)[]) {
    if (key !== 'copies' && typeof p[key] === 'string') (next as Record<string, string>)[key] = p[key];
  }
  next.copies = '1';
  next.address = next.address.trim();
  next.printerName = next.printerName.trim();
  next.bluetoothIdentifier = next.bluetoothIdentifier.trim();
  const error = validatePrinterPreferences(next);
  if (error) throw new Error(error);
  // Existing storage is react-native-mmkv on both Android and iOS. No API/DB call.
  storage.set(KEY, JSON.stringify(next));
}
