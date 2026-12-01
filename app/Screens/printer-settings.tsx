import { ReadableText as Text } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Animated, Easing, StatusBar, Platform, Modal, ScrollView, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { AuthKeyboardForm, AuthTextInput as TextInput } from '../../components/AuthKeyboardForm';
import { PrinterPreferences, readPrinterPreferences, savePrinterPreferences, validatePrinterPreferences, DEFAULT_PRINTER_PREFERENCES } from '../../services/printerPreferences';
import PrinterReceiptPreview from '../../components/PrinterReceiptPreview';
import { androidPrinterAvailable, connectAndroidPrinter, disconnectAndroidPrinter, printAndroidSample, scanAndroidPrinters, PrinterDevice } from '../../services/androidPrinter';

export default function PrinterSettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height, fontScale } = useWindowDimensions();
  const { colors: C, isDark } = useAuthTheme();
  const usableWidth = Math.max(0, width - insets.left - insets.right);
  const wide = usableWidth >= 650 && fontScale <= 1.3;
  const padding = usableWidth < 360 ? 18 : usableWidth < 650 ? 25 : 35;
  const available = Math.max(0, Math.min(1100, usableWidth) - padding * 2);
  const columnWidth = wide ? Math.floor((available - 22) / 2) : available;
  const s = useMemo(() => makeStyles(C), [C]);
  const entry = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(entry, { toValue: 1, duration: 300, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start(); return () => animation.stop();
  }, [entry]);
  const [p, setP] = useState(readPrinterPreferences);
  const [dirty, setDirty] = useState(false);
  const [panel, setPanel] = useState<'devices'|'sample'|'connection'|null>(null);
  const [connectionAction, setConnectionAction] = useState('Connect Printer');
  const [devices, setDevices] = useState<PrinterDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<PrinterDevice|null>(()=>p.bluetoothIdentifier?{id:p.bluetoothIdentifier,name:p.printerName||'Saved printer',paired:false}:null);
  const [connected, setConnected] = useState(false);
  const [busy, setBusy] = useState('');
  const operation = useRef(false);
  const alive = useRef(true);
  const [scanError, setScanError] = useState('');
  const [connectionMessage, setConnectionMessage] = useState('');
  useEffect(()=>{ alive.current=true; return ()=>{ alive.current=false; void disconnectAndroidPrinter().catch(()=>{}); }; },[]);
  const run = async (label: string, action:()=>Promise<void>) => {
    if(operation.current)return; operation.current=true;setBusy(label);
    try { await action(); } catch(error) {
      if(alive.current){setConnected(false);AppAlert.alert('Printer',error instanceof Error?error.message:'Printer operation failed.');}
    } finally { operation.current=false;if(alive.current)setBusy('');else void disconnectAndroidPrinter().catch(()=>{}); }
  };
  const scanPrinters = () => { setPanel('devices'); setScanError('');setDevices([]);void run('Searching for printers…',async()=>{
    setConnected(false);
    try {const rows=await scanAndroidPrinters();if(alive.current)setDevices(rows);}
    catch(error){if(alive.current)setScanError(error instanceof Error?error.message:'Could not search for printers.');throw error;}
  }); };
  const connect = (test=false) => { void run(test?'Testing connection…':'Connecting…',async()=>{
    const status=await connectAndroidPrinter(p);
    if(!alive.current)return;
    setConnected(status.connected);setConnectionAction(test?'Test Connection':'Connect Printer');
    setConnectionMessage(status.connected?'Connection opened successfully. This confirms the transport only; it does not verify paper, ESC/POS support or physical printing.':'Connection could not be opened.');setPanel('connection');
  }); };
  const check = () => connect(true);
  const sample = () => { const error=validatePrinterPreferences(p); if(error) { AppAlert.alert('Check printer settings',error); return; } if(!connected){AppAlert.alert('Printer not connected','Connect to the selected printer before printing a sample.');return;}setPanel('sample'); };
  const sendSample = () => { void run('Sending sample receipt…',async()=>{
    await printAndroidSample(p);if(!alive.current)return;setPanel(null);AppAlert.alert('Data sent to printer','Check the physical receipt before retrying. Successful transmission does not guarantee that printing completed.');
  }); };
  const update = <K extends keyof PrinterPreferences>(key: K, value: PrinterPreferences[K]) => {
    if(operation.current)return;
    if(['connection','address','port','bluetoothIdentifier'].includes(key)){setConnected(false);void disconnectAndroidPrinter().catch(()=>{});}
    setP(prev => ({ ...prev, [key]: value })); setDirty(true);
  };
  const back = () => dirty ? AppAlert.alert('Unsaved settings', 'Leave without saving printer preferences?', [{text:'Keep editing',style:'cancel'},{text:'Discard',style:'destructive',onPress:()=>router.back()}]) : router.back();
  const field = (label: string, key: 'printerName'|'address'|'port'|'customWidth'|'bluetoothIdentifier'|'feedLines', placeholder: string, numeric = false) => <View><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} style={s.input} editable={!busy} value={p[key]} onChangeText={v=>update(key,v)} placeholder={placeholder} placeholderTextColor={C.disabled} keyboardAppearance={isDark ? 'dark' : 'light'} keyboardType={numeric?'numeric':'default'} autoCapitalize="none" autoCorrect={false} maxLength={key==='printerName'?80:40}/></View>;
  const choices = <K extends 'connection'|'paper'|'font'|'margin'|'autoCut'>(key: K, options: {value:PrinterPreferences[K];label:string}[]) => <View style={s.choices}>{options.map(o=><TouchableOpacity key={o.value} accessibilityRole="button" accessibilityState={{selected:p[key]===o.value}} disabled={!!busy} onPress={()=>update(key,o.value)} style={[s.choice,p[key]===o.value&&s.selected]}><Text style={[s.choiceText,p[key]===o.value&&{color:C.primary,fontWeight:'700'}]}>{o.label}</Text></TouchableOpacity>)}</View>;
  return <View style={[s.root, { paddingTop: insets.top, paddingLeft: insets.left, paddingRight: insets.right }]}>
    <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={C.canvas} />
    <AuthKeyboardForm>
    <Animated.View style={{ opacity: entry, transform: [{ translateY: entry.interpolate({ inputRange: [0,1], outputRange: [8,0] }) }] }}>
      <View style={[s.header, { paddingHorizontal: padding }]}>
        <View style={s.row}><TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={s.back}><Ionicons name="arrow-back" size={21} color={C.primary}/></TouchableOpacity><Text style={s.eyebrow}>DEVICE PREFERENCES</Text><Text style={s.localTag}>LOCAL ONLY</Text></View>
        <Text style={s.title}>Printer settings.</Text><Text style={s.subtitle}>Set up your printer. Make every receipt clear.</Text>
      </View>
      <View style={[s.content, { paddingHorizontal: padding, paddingBottom: 24 }]}>
        <View style={s.platformNotice}><Text style={s.hint}>{Platform.OS==='android'?(androidPrinterAvailable()?'Android Bluetooth Classic / TCP printing. Select an ESC/POS-compatible printer.':'A new Android APK/development build is required to enable printer connectivity.'):'iOS: local settings and preview are available. This Android Bluetooth Classic transport is not supported here.'}</Text></View>
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 22 : 0 }}>
        <View style={{ width: columnWidth }}>
        <View style={s.sectionHeader}><Text style={s.sectionTitle}>01 / CONNECTION</Text><Text style={s.badge}>{connected?'Transport open':'Not connected'}</Text></View>
        <View style={s.card}>
          <View style={[s.row, { justifyContent: 'flex-start', marginBottom: 8 }]}><View style={s.iconBox}><Ionicons name="print-outline" size={20} color={C.primary}/></View><View style={{ flex: 1 }}><Text style={s.heading}>Choose your connection</Text><Text style={s.hint}>ESC/POS-compatible printers</Text></View></View>
          {choices('connection',[{value:'network',label:'Wi-Fi / IP'},{value:'bluetooth',label:'Bluetooth'}])}
          {p.connection==='network'?<>
            {field('Printer name','printerName','e.g. Counter printer')}
            <View style={[s.row, { flexWrap: 'nowrap', alignItems: 'flex-start' }]}><View style={{ flex: 1 }}>{field('Printer IP address','address','192.168.1.100')}</View><View style={{ width: 70 }}>{field('Port','port','9100',true)}</View></View>
            <Text style={s.hint}>The phone and printer must be reachable on the same network. Port 9100 is common; check your printer documentation.</Text>
          </>:<>
            <View style={s.notice}><Ionicons name="bluetooth-outline" size={28} color={C.primary}/><Text style={s.heading}>{selectedDevice?.name || 'No printer selected'}</Text><Text style={s.hint}>{selectedDevice ? selectedDevice.id : 'Scan → Select a printer → Connect'}</Text></View>
            <TouchableOpacity style={s.outline} disabled={!!busy} onPress={scanPrinters}><Text style={s.outlineText}>Scan for Printers</Text></TouchableOpacity>
            <Text style={s.hint}>Results may include non-printer devices. Select an ESC/POS Bluetooth Classic printer. BLE-only printers are not supported.</Text>
          </>}
          <View style={[s.row, { alignItems: 'stretch', marginTop: 4 }]}>
            <TouchableOpacity disabled={!!busy||(p.connection==='bluetooth'&&!selectedDevice)} accessibilityState={{disabled:!!busy||(p.connection==='bluetooth'&&!selectedDevice)}} style={[s.primary, {flex: 1}, (!!busy||(p.connection==='bluetooth'&&!selectedDevice))&&{opacity:0.4}]} onPress={()=>connect()}><Text style={s.primaryText}>Connect Printer</Text></TouchableOpacity>
            <TouchableOpacity disabled={!!busy} style={[s.outline, {flex: 1}]} onPress={check}><Text style={s.outlineText}>Test Connection</Text></TouchableOpacity>
          </View>
          <TouchableOpacity disabled={!!busy||!connected} accessibilityState={{disabled:!!busy||!connected}} style={[s.textButton, (!connected||!!busy)&&{opacity:0.4}]} onPress={()=>{void run('Disconnecting…',async()=>{await disconnectAndroidPrinter();if(alive.current)setConnected(false);});}}><Text style={s.textButtonText}>Disconnect</Text></TouchableOpacity>
          {!!busy&&<View style={s.row}><ActivityIndicator color={C.primary}/><Text style={[s.hint, {flex:1}]}>{busy}</Text></View>}
          <Text style={s.hint}>{connected?'Transport open. Print a sample to verify paper output.':'No active printer connection.'}</Text>
        </View>
        <View style={s.sectionHeader}><Text style={s.sectionTitle}>02 / PAPER & LAYOUT</Text></View>
        <View style={s.card}>
          <Text style={s.label}>Paper width</Text>{choices('paper',[{value:'58',label:'58 mm'},{value:'80',label:'80 mm'},{value:'custom',label:'Custom'}])}{p.paper==='custom'&&field('Paper width · mm (40–112)','customWidth','72',true)}
          <Text style={s.label}>Font size</Text>{choices('font',[{value:'small',label:'Small'},{value:'normal',label:'Normal'},{value:'large',label:'Large'}])}
          <Text style={s.label}>Side margins</Text>{choices('margin',[{value:'narrow',label:'Narrow'},{value:'normal',label:'Normal'},{value:'wide',label:'Wide'}])}
          <View style={s.settingRow}><View style={{flex:1}}><Text style={s.heading}>Receipt scale</Text><Text style={s.hint}>80–120%</Text></View><View style={s.row}><TouchableOpacity disabled={!!busy} accessibilityLabel="Reduce receipt scale" style={s.step} onPress={()=>update('receiptScale',String(Math.max(80,Number(p.receiptScale)-5)))}><Text style={s.outlineText}>−</Text></TouchableOpacity><Text style={s.heading}>{p.receiptScale}%</Text><TouchableOpacity disabled={!!busy} accessibilityLabel="Increase receipt scale" style={s.step} onPress={()=>update('receiptScale',String(Math.min(120,Number(p.receiptScale)+5)))}><Text style={s.outlineText}>＋</Text></TouchableOpacity></View></View>
          <View style={s.settingRow}><View style={{flex:1}}><Text style={s.heading}>Copies</Text><Text style={s.hint}>One receipt per print job</Text></View><Text style={s.badge}>1 copy · fixed</Text></View>
          <Text style={s.label}>Auto cut</Text>{choices('autoCut',[{value:'off',label:'Off'},{value:'on',label:'When supported'}])}<Text style={s.hint}>Only applies to printers with a supported cutter.</Text>
          {field('Paper feed lines','feedLines','0–8',true)}
          <Text style={s.hint}>Text wraps within the selected width. Hardware fonts are discrete; physical output may differ from the screen preview.</Text>
        </View>
        </View>
        <View style={{ width: columnWidth }}>
          <View style={s.sectionHeader}><Text style={s.sectionTitle}>03 / RECEIPT PREVIEW</Text></View>
          <View style={s.card}><View style={s.row}><Text style={[s.hint, {flex:1}]}>Example only · Not a live bill</Text><Text style={s.badge}>{p.paper==='custom'?p.customWidth:p.paper} mm · {p.receiptScale}%</Text></View>
            <View style={s.receiptCanvas}><PrinterReceiptPreview preferences={p}/></View>
            <Text style={s.hint}>Physical output depends on supported fonts, printable width, raster and cutter support.</Text>
            <TouchableOpacity style={s.outline} disabled={!!busy} onPress={sample}><View style={s.row}><Ionicons name="print-outline" size={19} color={C.primary}/><Text style={s.outlineText}>Print Sample Receipt</Text></View></TouchableOpacity>
            <Text style={[s.hint, {textAlign:'center', marginTop:16}]}>Preferences stay on this device. Printing does not save, settle or change a customer bill.</Text>
          </View>
          <TouchableOpacity style={s.textButton} disabled={!!busy} onPress={()=>AppAlert.alert('Reset printer settings?','Restore default preferences on this screen? Save to keep the reset.',[{text:'Cancel',style:'cancel'},{text:'Reset',style:'destructive',onPress:()=>{setP({...DEFAULT_PRINTER_PREFERENCES});setSelectedDevice(null);setConnected(false);void disconnectAndroidPrinter().catch(()=>{});setDirty(true);}}])}><Text style={s.textButtonText}>Reset to Defaults</Text></TouchableOpacity>
        </View>
        </View>
      </View>
    </Animated.View>
    </AuthKeyboardForm>
    <View style={[s.saveOuter, {paddingBottom: Math.max(8, insets.bottom)}]}><View style={s.savebar}><View style={{flex:1}}><Text style={s.heading}>Printer preferences</Text><Text style={s.hint}>{dirty ? 'Unsaved changes · ' : ''}Local storage · 1 copy</Text></View><TouchableOpacity accessibilityRole="button" accessibilityLabel="Save Printer Settings" style={[s.primary,{marginTop:0}]} disabled={!!busy} onPress={()=>{try{savePrinterPreferences(p);setDirty(false);AppAlert.alert('Settings saved','Printer preferences saved locally on this device.');}catch(e){AppAlert.alert('Unable to save',e instanceof Error?e.message:'Please check your preferences.');}}}><Text style={s.primaryText}>Save Settings</Text></TouchableOpacity></View></View>
    <Modal visible={panel!==null} transparent animationType="fade" onRequestClose={()=>setPanel(null)}>
      <View style={s.overlay}><View accessibilityViewIsModal style={[s.modal,{maxHeight:height-insets.top-insets.bottom-40}]}>
        <View style={s.row}><Text style={[s.heading,{flex:1}]}>{panel==='devices'?'Nearby Printers':panel==='sample'?'Print Sample Receipt':connectionAction}</Text><TouchableOpacity accessibilityLabel="Close" style={s.back} onPress={()=>setPanel(null)}><Ionicons name="close" size={24} color={C.primary}/></TouchableOpacity></View>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom:16}}>
          {!!busy&&<View style={s.row}><ActivityIndicator color={C.primary}/><Text style={s.hint}>{busy}</Text></View>}
          {panel==='devices'?<><Text style={s.hint}>Select a discovered printer, then connect from Printer Settings.</Text>
          {devices.map(device=><TouchableOpacity key={device.id} disabled={!!busy} style={s.outline} onPress={()=>{setSelectedDevice(device);update('printerName',device.name);update('bluetoothIdentifier',device.id);setPanel(null);}}><View style={s.row}><Ionicons name="print-outline" size={24} color={C.primary}/><View style={{flex:1}}><Text style={s.outlineText}>{device.name}</Text><Text style={s.hint}>{device.id}{device.paired?' · Paired':''}</Text></View><Ionicons name="chevron-forward" size={20} color={C.primary}/></View></TouchableOpacity>)}
          {!devices.length&&<View style={s.notice}><Ionicons name="bluetooth-outline" size={36} color={C.primary}/><Text style={s.label}>No printers available</Text><Text style={s.hint}>{busy?'Searching nearby devices…':scanError||'No devices found. Pair the printer in Android Bluetooth Settings, enable location services on older Android, and search again.'}</Text></View>}
          <TouchableOpacity style={s.outline} disabled={!!busy} onPress={scanPrinters}><Text style={s.outlineText}>Scan Again</Text></TouchableOpacity></>:panel==='sample'?<><Text style={s.hint}>{p.printerName.trim()||'Printer not selected'} · {p.connection==='network'?'Wi-Fi / IP':'Bluetooth'} · 1 copy</Text><PrinterReceiptPreview preferences={p}/><Text style={s.hint}>One physical sample will be sent. ESC/POS raster logo, text and cut support vary by printer. Check the paper before retrying.</Text><TouchableOpacity disabled={!!busy} style={s.primary} onPress={sendSample}><Text style={s.primaryText}>{busy||'Confirm & Print'}</Text></TouchableOpacity></>:<><Text style={s.label}>{connected?'Connected':'Not connected'}</Text><Text style={s.hint}>{p.connection==='network'?`${p.address || 'IP address not entered'} : ${p.port}`:'Bluetooth printer'}</Text><Text style={s.hint}>{connectionMessage}</Text></>}
        </ScrollView>
        <TouchableOpacity style={s.outline} onPress={()=>setPanel(null)}><Text style={s.outlineText}>{panel==='sample'?'Cancel':'Done'}</Text></TouchableOpacity>
      </View></View>
    </Modal>
  </View>;
}
const makeStyles = (C: AuthColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: C.canvas }, header: { width:'100%', maxWidth:1100, alignSelf:'center', paddingTop:17, paddingBottom:0 }, row: { flexDirection:'row', justifyContent:'space-between', alignItems:'center', flexWrap:'wrap', gap:10 },
  back: { width:42, minHeight:44, borderRadius:13, borderWidth:1, borderColor:C.border, backgroundColor:C.surface, alignItems:'center', justifyContent:'center' }, eyebrow: { fontSize:8, letterSpacing:1.5, color:C.muted, flex:1 }, localTag: { fontSize:8, color:C.muted, borderWidth:1, borderColor:C.border, borderRadius:20, padding:8 }, title: { fontSize:29, letterSpacing:-1, color:C.text, fontWeight:'700', marginTop:26 }, subtitle: { fontSize:12, lineHeight:21, color:C.muted, marginTop:8, marginBottom:23 },
  content: { width:'100%', maxWidth:1100, alignSelf:'center' }, platformNotice: { borderWidth:1, borderColor:C.border, backgroundColor:C.surfaceAlt, padding:12, borderRadius:12, marginBottom:20 }, sectionHeader: { flexDirection:'row', alignItems:'center', justifyContent:'space-between', flexWrap:'wrap', gap:8, marginBottom:11 }, sectionTitle: { fontSize:9, color:C.muted, letterSpacing:1.3, fontWeight:'600' }, card: { backgroundColor:C.surface, borderWidth:1, borderColor:C.border, borderRadius:18, padding:18, marginBottom:23 },
  heading: { fontSize:12, fontWeight:'700', color:C.text }, badge: { fontSize:9, color:C.primary, backgroundColor:C.surfaceAlt, borderWidth:1, borderColor:C.border, paddingHorizontal:7, paddingVertical:5, borderRadius:6 }, label: { fontSize:10, fontWeight:'600', color:C.text, marginTop:15, marginBottom:8 }, hint: { color:C.muted, fontSize:10, lineHeight:18, marginTop:5 }, input: { width:'100%', minWidth:0, borderWidth:1, borderColor:C.border, borderRadius:10, paddingHorizontal:12, paddingVertical:12, minHeight:44, fontSize:12, color:C.text, backgroundColor:C.canvas },
  choices: { flexDirection:'row', backgroundColor:C.surfaceAlt, borderRadius:9, padding:4, gap:5, marginTop:10, marginBottom:13 }, choice: { flex:1, minWidth:0, minHeight:44, paddingVertical:10, paddingHorizontal:4, alignItems:'center', justifyContent:'center', borderRadius:6 }, selected: { backgroundColor:C.surface }, choiceText: { color:C.muted, fontSize:10, textAlign:'center' }, iconBox: { width:35, height:35, borderRadius:10, backgroundColor:C.surfaceAlt, alignItems:'center', justifyContent:'center' },
  primary: { backgroundColor:C.primary, borderWidth:1, borderColor:C.primary, borderRadius:10, padding:12, minHeight:44, justifyContent:'center', alignItems:'center', marginTop:16 }, primaryText: { color:C.onPrimary, fontWeight:'700', fontSize:11, textAlign:'center' }, outline: { borderWidth:1, borderColor:C.border, borderRadius:10, padding:12, minHeight:44, justifyContent:'center', alignItems:'center', marginTop:16 }, outlineText: { color:C.primary, fontSize:11, fontWeight:'600', textAlign:'center' }, textButton: { minHeight:44, justifyContent:'center', alignItems:'center', padding:10 }, textButtonText: { color:C.muted, fontSize:10, textAlign:'center' },
  notice: { backgroundColor:C.canvas, borderWidth:1, borderStyle:'dashed', borderColor:C.border, borderRadius:12, padding:18, marginTop:5, alignItems:'center', gap:8 }, settingRow: { flexDirection:'row', alignItems:'center', flexWrap:'wrap', gap:10, paddingVertical:16, borderTopWidth:1, borderTopColor:C.border }, step: { width:36, minHeight:44, borderWidth:1, borderColor:C.border, borderRadius:8, backgroundColor:C.surfaceAlt, alignItems:'center', justifyContent:'center' }, receiptCanvas: { backgroundColor:C.surfaceAlt, borderRadius:12, marginTop:16, paddingHorizontal:8, paddingVertical:5 },
  saveOuter: { backgroundColor:C.surface, borderTopWidth:1, borderTopColor:C.border, paddingHorizontal:16, paddingTop:10 }, savebar: { flexDirection:'row', alignItems:'center', gap:12, width:'100%', maxWidth:1030, alignSelf:'center', paddingBottom:4 },
  overlay: { flex:1, backgroundColor:'rgba(25,19,13,0.55)', alignItems:'center', justifyContent:'center', padding:18 }, modal: { width:'100%', maxWidth:620, borderWidth:1, borderColor:C.border, backgroundColor:C.surface, borderRadius:23, padding:22, flexShrink:1 },
});
