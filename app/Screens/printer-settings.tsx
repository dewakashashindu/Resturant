import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OperationalColors as C } from '../../constants/operationalTheme';
import { PrinterPreferences, readPrinterPreferences, savePrinterPreferences, validatePrinterPreferences, DEFAULT_PRINTER_PREFERENCES } from '../../services/printerPreferences';
import PrinterReceiptPreview from '../../components/PrinterReceiptPreview';

export default function PrinterSettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const s = makeStyles(width, height);
  const [p, setP] = useState(readPrinterPreferences);
  const [dirty, setDirty] = useState(false);
  const [panel, setPanel] = useState<'devices'|'sample'|'connection'|null>(null);
  const [connectionAction, setConnectionAction] = useState('Connect Printer');
  const [devices] = useState<{id:string;name:string}[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<{id:string;name:string}|null>(null);
  const scanPrinters = () => { setPanel('devices'); };

  const unavailable = (action: string) => { setConnectionAction(action); setPanel('connection'); };
  const check = () => { const error = validatePrinterPreferences(p); if(error) { Alert.alert('Check printer settings',error); return; } unavailable('Test Connection'); };
  const sample = () => { const error=validatePrinterPreferences(p); if(error) { Alert.alert('Check printer settings',error); return; } setPanel('sample'); };

  const update = <K extends keyof PrinterPreferences>(key: K, value: PrinterPreferences[K]) => { setP(prev => ({ ...prev, [key]: value })); setDirty(true); };
  const back = () => dirty ? Alert.alert('Unsaved settings', 'Leave without saving printer preferences?', [{text:'Keep editing',style:'cancel'},{text:'Discard',style:'destructive',onPress:()=>router.back()}]) : router.back();
  const field = (label: string, key: 'printerName'|'address'|'port'|'customWidth'|'bluetoothIdentifier'|'feedLines', placeholder: string, numeric = false) => <View><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} style={s.input} value={p[key]} onChangeText={v=>update(key,v)} placeholder={placeholder} placeholderTextColor={C.disabled} keyboardType={numeric?'numeric':'default'} autoCapitalize="none" autoCorrect={false} maxLength={key==='printerName'?80:40}/></View>;
  const choices = <K extends 'connection'|'paper'|'font'|'margin'|'autoCut'>(key: K, options: {value:PrinterPreferences[K];label:string}[]) => <View style={s.choices}>{options.map(o=><TouchableOpacity key={o.value} accessibilityRole="button" accessibilityState={{selected:p[key]===o.value}} onPress={()=>update(key,o.value)} style={[s.choice,p[key]===o.value&&s.selected]}><Text style={[s.choiceText,p[key]===o.value&&{color:C.primary,fontWeight:'700'}]}>{o.label}</Text></TouchableOpacity>)}</View>;
  return <KeyboardAvoidingView style={s.root} behavior={Platform.OS==='ios'?'padding':undefined}>
    <View style={[s.header,{paddingTop:insets.top+s.header.paddingBottom}]}><TouchableOpacity accessibilityLabel="Back" onPress={back} style={s.back}><Ionicons name="arrow-back" size={s.title.fontSize} color={C.primary}/></TouchableOpacity><Text style={s.title}>Printer Settings</Text><View style={s.back}/></View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content,{paddingBottom:insets.bottom+24}]}>
      <Text style={s.hint}>Printer connection and receipt preferences. Saved only on this device.</Text><View style={s.notice}><Text style={s.hint}>Connection and printing are not enabled yet. Layout preview and saved preferences are available.</Text></View>
      <View style={s.card}><View style={s.row}><Text style={s.heading}>Connection</Text><Text style={s.badge}>Not connected</Text></View>
      {choices('connection',[{value:'bluetooth',label:'Bluetooth'},{value:'network',label:'Wi-Fi / IP'}])}
      {p.connection==='network'?<>{field('Printer name','printerName','Enter printer name')}{field('Printer IP address','address','e.g. 192.168.1.100')}{field('Port','port','9100',true)}<Text style={s.hint}>The phone and printer must be reachable on the same network. Port 9100 is common; check your printer documentation.</Text></>:<>
        <TouchableOpacity style={s.outline} onPress={scanPrinters}><View style={s.row}><Ionicons name="bluetooth-outline" size={22} color={C.primary}/><Text style={s.outlineText}>Scan for Printers</Text></View></TouchableOpacity>
        <View style={s.notice}><Text style={s.label}>{selectedDevice?.name || 'No printer selected'}</Text><Text style={s.hint}>{selectedDevice ? selectedDevice.id : 'Scan → Select a printer → Connect'}</Text></View>
        <Text style={s.hint}>Turn on the printer and keep it nearby. Bluetooth discovery is not enabled in this UI-only version.</Text>
      </>}
      <TouchableOpacity disabled={p.connection==='bluetooth'&&!selectedDevice} accessibilityState={{disabled:p.connection==='bluetooth'&&!selectedDevice}} style={[s.primary,p.connection==='bluetooth'&&!selectedDevice&&{opacity:0.4}]} onPress={()=>{const error=validatePrinterPreferences(p);if(error){Alert.alert('Check printer settings',error);return;}unavailable('Connect Printer');}}><Text style={s.primaryText}>Connect Printer</Text></TouchableOpacity>
      <TouchableOpacity style={s.outline} onPress={check}><Text style={s.outlineText}>Test Connection</Text></TouchableOpacity>
      <TouchableOpacity disabled accessibilityState={{disabled:true}} style={[s.outline,{opacity:0.4}]}><Text style={s.outlineText}>Disconnect</Text></TouchableOpacity>
      <Text style={s.hint}>No active printer connection.</Text></View>
      <View style={s.card}><Text style={s.heading}>Paper & Layout</Text><Text style={s.label}>Paper width</Text>{choices('paper',[{value:'58',label:'58 mm'},{value:'80',label:'80 mm'},{value:'custom',label:'Custom'}])}{p.paper==='custom'&&field('Paper width (mm)','customWidth','40–112',true)}
      <Text style={s.label}>Font size</Text>{choices('font',[{value:'small',label:'Small'},{value:'normal',label:'Normal'},{value:'large',label:'Large'}])}
      <Text style={s.label}>Side margins</Text>{choices('margin',[{value:'narrow',label:'Narrow'},{value:'normal',label:'Normal'},{value:'wide',label:'Wide'}])}
      <Text style={s.label}>Receipt scale</Text><View style={s.row}><TouchableOpacity accessibilityLabel="Reduce receipt scale" style={s.step} onPress={()=>update('receiptScale',String(Math.max(80,Number(p.receiptScale)-5)))}><Text style={s.outlineText}>−</Text></TouchableOpacity><Text style={s.heading}>{p.receiptScale}%</Text><TouchableOpacity accessibilityLabel="Increase receipt scale" style={s.step} onPress={()=>update('receiptScale',String(Math.min(120,Number(p.receiptScale)+5)))}><Text style={s.outlineText}>＋</Text></TouchableOpacity></View>
      <Text style={s.hint}>80–120%. Text wraps within the selected paper width. Physical printer scaling will be calibrated when printing is enabled.</Text>
      {field('Paper feed lines','feedLines','0–8',true)}
      <Text style={s.label}>Auto cut</Text>{choices('autoCut',[{value:'off',label:'Off'},{value:'on',label:'When supported'}])}
      <Text style={s.hint}>The cutter setting only applies to printers with a supported cutter.</Text>
      </View>
      <View style={s.card}><View style={s.row}><Text style={s.heading}>Bill Template</Text><Text style={s.badge}>{p.paper==='custom'?p.customWidth:p.paper} mm · {p.receiptScale}%</Text></View><Text style={s.hint}>Example receipt — amounts below illustrate the layout, not a live bill.</Text><PrinterReceiptPreview preferences={p}/><Text style={s.hint}>Physical output depends on the printer’s supported fonts and printable width. Paper width is selected manually.</Text></View>
      <TouchableOpacity style={s.outline} onPress={sample}><View style={s.row}><Ionicons name="print-outline" size={22} color={C.primary}/><Text style={s.outlineText}>Print Sample Receipt</Text></View></TouchableOpacity>
      <Text style={s.hint}>Review the template before printing. No customer bill will be saved, settled or changed.</Text>
      <TouchableOpacity style={s.outline} onPress={()=>Alert.alert('Reset printer settings?','Restore default preferences on this screen? Save to keep the reset.',[{text:'Cancel',style:'cancel'},{text:'Reset',style:'destructive',onPress:()=>{setP({...DEFAULT_PRINTER_PREFERENCES});setSelectedDevice(null);setDirty(true);}}])}><Text style={s.outlineText}>Reset to Defaults</Text></TouchableOpacity>
      <TouchableOpacity style={s.primary} onPress={()=>{try{savePrinterPreferences(p);setDirty(false);Alert.alert('Settings saved','Printer preferences saved locally on this device.');}catch(e){Alert.alert('Unable to save',e instanceof Error?e.message:'Please check your preferences.');}}}><Text style={s.primaryText}>Save Printer Settings</Text></TouchableOpacity>
    </ScrollView>
    <Modal visible={panel!==null} transparent animationType="fade" onRequestClose={()=>setPanel(null)}>
      <View style={s.overlay}><View accessibilityViewIsModal style={[s.modal,{maxHeight:height-insets.top-insets.bottom-40}]}>
        <View style={s.row}><Text style={[s.heading,{flex:1}]}>{panel==='devices'?'Nearby Printers':panel==='sample'?'Print Sample Receipt':connectionAction}</Text><TouchableOpacity accessibilityLabel="Close" style={s.back} onPress={()=>setPanel(null)}><Ionicons name="close" size={24} color={C.primary}/></TouchableOpacity></View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom:16}}>
          {panel==='devices'?<><Text style={s.hint}>Select a discovered printer, then connect from Printer Settings.</Text>
          {devices.map(device=><TouchableOpacity key={device.id} style={s.outline} onPress={()=>{setSelectedDevice(device);update('printerName',device.name);update('bluetoothIdentifier',device.id);setPanel(null);}}><View style={s.row}><Ionicons name="print-outline" size={24} color={C.primary}/><View style={{flex:1}}><Text style={s.outlineText}>{device.name}</Text><Text style={s.hint}>{device.id}</Text></View><Ionicons name="chevron-forward" size={20} color={C.primary}/></View></TouchableOpacity>)}
          {!devices.length&&<View style={s.notice}><Ionicons name="bluetooth-outline" size={36} color={C.primary}/><Text style={s.label}>No printers available</Text><Text style={s.hint}>Bluetooth discovery is not enabled in this version. No devices have been scanned or connected.</Text></View>}
          <TouchableOpacity style={s.outline} onPress={()=>Alert.alert('Scan for Printers','Bluetooth scanning is not enabled yet. No device search was performed.')}><Text style={s.outlineText}>Scan Again</Text></TouchableOpacity></>:panel==='sample'?<><Text style={s.hint}>{p.printerName.trim()||'Printer not selected'} · {p.connection==='network'?'Wi-Fi / IP':'Bluetooth'} · 1 copy</Text><PrinterReceiptPreview preferences={p}/><Text style={s.hint}>Printing is not enabled yet. Confirming will not send a physical print job.</Text><TouchableOpacity style={s.primary} onPress={()=>{setPanel(null);Alert.alert('Printing unavailable','No print job was sent. Printer connectivity must be enabled before printing.');}}><Text style={s.primaryText}>Confirm & Print</Text></TouchableOpacity></>:<><Text style={s.label}>Not connected</Text><Text style={s.hint}>{p.connection==='network'?`${p.address || 'IP address not entered'} : ${p.port}`:'Bluetooth printer'}</Text><Text style={s.hint}>Printer connectivity is not enabled in this version. No connection or network test was performed.</Text></>}
        </ScrollView>
        <TouchableOpacity style={s.outline} onPress={()=>setPanel(null)}><Text style={s.outlineText}>{panel==='sample'?'Cancel':'Done'}</Text></TouchableOpacity>
      </View></View>
    </Modal>
  </KeyboardAvoidingView>;
}
// Scale from the shorter edge so rotation does not turn a phone into a tablet.
function makeStyles(width: number, height: number) {
  const tablet = Math.min(width, height) >= 600;
  const factor = tablet ? Math.min(1.4, Math.max(1.2, Math.min(width, height) / 600 * 1.2)) : 1;
  const px = (value: number) => Math.round(value * factor);
  return StyleSheet.create({
    step: {minWidth:px(48),minHeight:px(48),alignItems:'center',justifyContent:'center',borderWidth:1,borderColor:C.border,borderRadius:8},
    overlay: {flex:1,backgroundColor:'rgba(40,30,20,0.5)',alignItems:'center',justifyContent:'center',padding:18},
    modal: {width:'100%',maxWidth:700,backgroundColor:C.canvas,borderRadius:18,padding:px(18),flexShrink:1},
    root: { flex: 1, backgroundColor: C.canvas },
    header: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.header, paddingBottom: px(14), paddingHorizontal: px(14) },
    back: { width: px(44), minHeight: 44, justifyContent: 'center', alignItems: 'center' },
    title: { flex: 1, textAlign: 'center', fontSize: px(20), fontWeight: '500', color: C.primary },
    content: { padding: tablet ? 28 : 18, width: '100%', maxWidth: tablet ? 900 : 650, alignSelf: 'center' },
    card: { backgroundColor: C.surface, borderColor: C.border, borderWidth: 1, borderRadius: px(14), padding: px(18), marginTop: px(18) },
    heading: { fontSize: px(18), fontWeight: '700', color: C.primary },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: px(8) },
    badge: { fontSize: px(12), color: C.muted, backgroundColor: C.surfaceAlt, padding: px(8), borderRadius: 7 },
    label: { fontSize: px(15), fontWeight: '600', color: C.text, marginTop: px(18), marginBottom: px(9) },
    input: { borderWidth: 1, borderColor: C.border, borderRadius: px(9), paddingHorizontal: px(14), paddingVertical: px(12), fontSize: px(16), color: C.text, backgroundColor: C.canvas, minHeight: px(50) },
    choices: { flexDirection: 'row', backgroundColor: C.surfaceAlt, borderRadius: px(10), padding: 4, marginTop: px(12), gap: 4 },
    choice: { flex: 1, minHeight: px(46), paddingVertical: px(12), paddingHorizontal: 3, alignItems: 'center', justifyContent: 'center', borderRadius: px(8) },
    selected: { backgroundColor: C.selected },
    choiceText: { color: C.muted, fontSize: px(14), textAlign: 'center' },
    hint: { color: C.muted, fontSize: px(14), lineHeight: px(22), marginTop: px(9) },
    notice: { backgroundColor: C.surfaceAlt, borderRadius: px(10), padding: px(14), marginTop: px(18) },
    outline: { borderWidth: 1, borderColor: C.primary, padding: px(15), minHeight: px(50), borderRadius: px(9), alignItems: 'center', justifyContent: 'center', marginTop: px(18) },
    outlineText: { color: C.primary, fontWeight: '700', fontSize: px(15), textAlign: 'center' },
    primary: { backgroundColor: C.primary, padding: px(17), minHeight: px(52), borderRadius: px(9), alignItems: 'center', justifyContent: 'center', marginTop: px(22) },
    primaryText: { color: C.onPrimary, fontWeight: '700', fontSize: px(16), textAlign: 'center' },
  });
}
