import { BillReceipt, validateBillReceipt } from './billReceipt';
import { Image, PermissionsAndroid, Platform } from 'react-native';
import native, { PrinterDevice } from '../modules/receipt-printer';
import { PrinterPreferences, validatePrinterPreferences } from './printerPreferences';
import { buildPrinterSample, bytesToBase64 } from './printerSample';
export type { PrinterDevice };
export function androidPrinterAvailable() { return Platform.OS==='android' && !!native; }
function moduleOrThrow() {
 if(Platform.OS!=='android')throw new Error('This connection method is currently implemented for Android only. iOS needs a compatible printer and a separate transport.');
 if(!native)throw new Error('Install a new Android development build/APK containing the printer module. Expo Go and the previous APK do not include it.');
 return native;
}
async function permissions() {
 if(Platform.OS!=='android')return;
 const names=Number(Platform.Version)>=31?[PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT]:[PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION];
 const result=await PermissionsAndroid.requestMultiple(names);
 if(names.some(name=>result[name]!==PermissionsAndroid.RESULTS.GRANTED))throw new Error('Bluetooth permission was not granted. Allow Nearby devices (or location on older Android) in app settings.');
}
let busy=false;
async function exclusive<T>(action:()=>Promise<T>):Promise<T>{if(busy)throw new Error('Another printer operation is running. Please wait.');busy=true;try{return await action();}finally{busy=false;}}
export function scanAndroidPrinters():Promise<PrinterDevice[]> {return exclusive(async()=>{const m=moduleOrThrow();await permissions();await m.disconnect();return m.scan();});}
export function connectAndroidPrinter(p:PrinterPreferences) {return exclusive(async()=>{const m=moduleOrThrow();const error=validatePrinterPreferences(p);if(error)throw new Error(error);if(p.connection==='bluetooth'){if(!p.bluetoothIdentifier)throw new Error('Scan and select a Bluetooth printer first.');await permissions();}return m.connect(p.connection,p.connection==='network'?p.address.trim():p.bluetoothIdentifier,Number(p.port));});}
export function disconnectAndroidPrinter(){return exclusive(()=>moduleOrThrow().disconnect());}
export async function androidPrinterStatus(){return moduleOrThrow().status();}
export function printAndroidSample(p:PrinterPreferences){return exclusive(async()=>{const m=moduleOrThrow();const error=validatePrinterPreferences(p);if(error)throw new Error(error);const status=await m.status();const target=p.connection==='network'?`network:${p.address.trim()}:${Number(p.port)}`:`bluetooth:${p.bluetoothIdentifier}`;if(!status.connected||status.target!==target)throw new Error('Connect to the selected printer before printing.');const logo=Image.resolveAssetSource(require('../assets/images/millamirissa.png'));const width=p.paper==='custom'?Number(p.customWidth):Number(p.paper);await m.write(bytesToBase64(buildPrinterSample(p)),logo?.uri||'',p.paper==='58'?384:p.paper==='80'?576:Math.min(832,Math.max(192,Math.round(width/80*576))));});}

/** Exactly one user-confirmed POS bill; no automatic write retries. */
export function printAndroidBill(p:PrinterPreferences,bill:BillReceipt,beforeWrite:()=>Promise<void>){return exclusive(async()=>{
 const m=moduleOrThrow();validateBillReceipt(bill);const error=validatePrinterPreferences(p);if(error)throw new Error(error);
 if(typeof m.writeBill!=='function')throw new Error('Install the updated Android build before printing a bill.');
 if(p.connection==='bluetooth'){if(!p.bluetoothIdentifier)throw new Error('Select and save a Bluetooth printer in Printer Settings.');await permissions();}
 const target=p.connection==='network'?`network:${p.address.trim()}:${Number(p.port)}`:`bluetooth:${p.bluetoothIdentifier}`;
 const status=await m.status();
 if(!status.connected||status.target!==target)await m.connect(p.connection,p.connection==='network'?p.address.trim():p.bluetoothIdentifier,Number(p.port));
 const logo=Image.resolveAssetSource(require('../assets/images/millamirissa.png'));
 const width=p.paper==='custom'?Number(p.customWidth):Number(p.paper);
 // Recheck readiness/content after any slow connection, immediately before dispatch.
 await beforeWrite();
 await m.writeBill(JSON.stringify({bill,logoUri:logo?.uri||'',dots:p.paper==='58'?384:p.paper==='80'?576:Math.min(832,Math.max(192,Math.round(width/80*576))),font:p.font,scale:Number(p.receiptScale)/100,margin:p.margin,feed:Number(p.feedLines),cut:p.autoCut==='on'}));
});}
