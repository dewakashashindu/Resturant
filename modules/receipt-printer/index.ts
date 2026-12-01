import { requireOptionalNativeModule } from 'expo-modules-core';
export type PrinterDevice = { id: string; name: string; paired: boolean };
export type PrinterStatus = { connected: boolean; target: string };
export type PrinterNative = {
  scan(): Promise<PrinterDevice[]>;
  connect(kind: string, address: string, port: number): Promise<PrinterStatus>;
  writeBill(payload: string): Promise<void>;
  status(): Promise<PrinterStatus>;
  disconnect(): Promise<void>;
  write(base64: string, logoUri: string, printableDots: number): Promise<void>;
};
// Optional on iOS/web and older APKs: opening Settings must never crash there.
export default requireOptionalNativeModule<PrinterNative>('ReceiptPrinter');
