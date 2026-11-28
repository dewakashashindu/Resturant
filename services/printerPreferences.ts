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
  copies: string;
};
export const DEFAULT_PRINTER_PREFERENCES: PrinterPreferences = {
  connection: 'network', printerName: '', address: '', port: '9100',
  paper: '80', customWidth: '72', font: 'normal', margin: 'normal', copies: '1',
};
const KEY = 'printer_ui_preferences_v1';
export function validatePrinterPreferences(p: PrinterPreferences): string | null {
  if (p.connection === 'network') {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(p.address.trim()) || p.address.trim().split('.').some(v => Number(v) > 255)) return 'Enter a valid printer IPv4 address.';
    if (!/^\d+$/.test(p.port) || Number(p.port) < 1 || Number(p.port) > 65535) return 'Enter a port between 1 and 65535.';
  }
  if (p.paper === 'custom' && (!/^\d+(\.\d+)?$/.test(p.customWidth) || Number(p.customWidth) < 40 || Number(p.customWidth) > 112)) return 'Enter a paper width between 40 and 112 mm.';
  if (!/^[1-5]$/.test(p.copies)) return 'Choose between 1 and 5 copies.';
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
    return p;
  } catch { return { ...DEFAULT_PRINTER_PREFERENCES }; }
}
export function savePrinterPreferences(p: PrinterPreferences): void {
  const error = validatePrinterPreferences(p);
  if (error) throw new Error(error);
  storage.set(KEY, JSON.stringify({ ...p, address: p.address.trim(), printerName: p.printerName.trim() }));
}
