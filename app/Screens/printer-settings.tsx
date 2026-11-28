import React, { useState } from 'react';
import { Alert, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { OperationalColors as C } from '../../constants/operationalTheme';
import { PrinterPreferences, readPrinterPreferences, savePrinterPreferences } from '../../services/printerPreferences';
import PrinterReceiptPreview from '../../components/PrinterReceiptPreview';

export default function PrinterSettingsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const s = makeStyles(width, height);
  const [p, setP] = useState(readPrinterPreferences);
  const [dirty, setDirty] = useState(false);
  const update = <K extends keyof PrinterPreferences>(key: K, value: PrinterPreferences[K]) => { setP(prev => ({ ...prev, [key]: value })); setDirty(true); };
  const back = () => dirty ? Alert.alert('Unsaved settings', 'Leave without saving printer preferences?', [{text:'Keep editing',style:'cancel'},{text:'Discard',style:'destructive',onPress:()=>router.back()}]) : router.back();
  const field = (label: string, key: 'printerName'|'address'|'port'|'customWidth'|'copies', placeholder: string, numeric = false) => <View><Text style={s.label}>{label}</Text><TextInput accessibilityLabel={label} style={s.input} value={p[key]} onChangeText={v=>update(key,v)} placeholder={placeholder} placeholderTextColor={C.disabled} keyboardType={numeric?'numeric':'default'} autoCapitalize="none" autoCorrect={false} maxLength={key==='printerName'?80:40}/></View>;
  const choices = <K extends 'connection'|'paper'|'font'|'margin'>(key: K, options: {value:PrinterPreferences[K];label:string}[]) => <View style={s.choices}>{options.map(o=><TouchableOpacity key={o.value} accessibilityRole="button" accessibilityState={{selected:p[key]===o.value}} onPress={()=>update(key,o.value)} style={[s.choice,p[key]===o.value&&s.selected]}><Text style={[s.choiceText,p[key]===o.value&&{color:C.primary,fontWeight:'700'}]}>{o.label}</Text></TouchableOpacity>)}</View>;
  return <KeyboardAvoidingView style={s.root} behavior={Platform.OS==='ios'?'padding':undefined}>
    <View style={[s.header,{paddingTop:insets.top+s.header.paddingBottom}]}><TouchableOpacity accessibilityLabel="Back" onPress={back} style={s.back}><Ionicons name="arrow-back" size={s.title.fontSize} color={C.primary}/></TouchableOpacity><Text style={s.title}>Printer Settings</Text><View style={s.back}/></View>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[s.content,{paddingBottom:insets.bottom+24}]}>
      <Text style={s.hint}>Configure receipt preferences for this device.</Text>
      <View style={s.card}><View style={s.row}><Text style={s.heading}>Connection</Text><Text style={s.badge}>Not connected</Text></View>
      {choices('connection',[{value:'bluetooth',label:'Bluetooth'},{value:'network',label:'Wi-Fi / IP'}])}
      {field('Printer name','printerName','Enter printer name')}
      {p.connection==='network'?<>{field('Printer IP address','address','e.g. 192.168.1.100')}{field('Port','port','9100',true)}<Text style={s.hint}>The phone and printer must be reachable on the same network.</Text></>:<View style={s.notice}><Text style={s.hint}>No printer selected. Bluetooth discovery and device selection will be available when printer connectivity is enabled.</Text></View>}
      <TouchableOpacity style={s.outline} onPress={()=>Alert.alert('Printer connection','Printer connectivity is not enabled yet. You can save connection and receipt preferences.')}><Text style={s.outlineText}>Connect Printer</Text></TouchableOpacity></View>
      <View style={s.card}><Text style={s.heading}>Paper & Layout</Text><Text style={s.label}>Paper width</Text>{choices('paper',[{value:'58',label:'58 mm'},{value:'80',label:'80 mm'},{value:'custom',label:'Custom'}])}{p.paper==='custom'&&field('Paper width (mm)','customWidth','40–112',true)}
      <Text style={s.label}>Font size</Text>{choices('font',[{value:'small',label:'Small'},{value:'normal',label:'Normal'},{value:'large',label:'Large'}])}
      <Text style={s.label}>Side margins</Text>{choices('margin',[{value:'narrow',label:'Narrow'},{value:'normal',label:'Normal'},{value:'wide',label:'Wide'}])}{field('Copies','copies','1–5',true)}</View>
      <View style={s.card}><Text style={s.heading}>Bill Template</Text><Text style={s.hint}>Example receipt — amounts below illustrate the layout, not a live bill.</Text><PrinterReceiptPreview preferences={p}/><Text style={s.hint}>Physical output depends on the printer’s supported fonts and printable width. Paper width is selected manually.</Text></View>
      <View style={s.notice}><Text style={s.hint}>Printer connection and printing are not enabled yet. Saving preferences does not connect a printer or send a print job.</Text></View>
      <TouchableOpacity style={s.primary} onPress={()=>{try{savePrinterPreferences(p);setDirty(false);Alert.alert('Settings saved','Printer preferences saved on this device.');}catch(e){Alert.alert('Unable to save',e instanceof Error?e.message:'Please check your preferences.');}}}><Text style={s.primaryText}>Save Printer Settings</Text></TouchableOpacity>
    </ScrollView>
  </KeyboardAvoidingView>;
}
// Scale from the shorter edge so rotation does not turn a phone into a tablet.
function makeStyles(width: number, height: number) {
  const tablet = Math.min(width, height) >= 600;
  const factor = tablet ? Math.min(1.4, Math.max(1.2, Math.min(width, height) / 600 * 1.2)) : 1;
  const px = (value: number) => Math.round(value * factor);
  return StyleSheet.create({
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
