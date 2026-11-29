import React from 'react';
import { Image, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { PrinterPreferences } from '../services/printerPreferences';

type Props = { preferences: PrinterPreferences };
export default function PrinterReceiptPreview({ preferences: p }: Props) {
  const window = useWindowDimensions();
  // Display-only enlargement; saved printer font preferences remain unchanged.
  const displayScale = Math.min(window.width, window.height) >= 600 ? 1.35 : 1;
  const width = p.paper === 'custom' ? Number(p.customWidth) || 72 : Number(p.paper);
  const narrow = width < 70;
  const fontSize = Math.round((p.font === 'small' ? 10 : p.font === 'large' ? 14 : 12) * displayScale * Math.min(1.2,Math.max(0.8,(Number(p.receiptScale)||100)/100)));
  const text = { fontSize, color: '#252525' };
  const row = (label: string, amount: string) => <View style={s.row}><Text style={[text, { flex: 1 }]}>{label}</Text><Text style={text}>{amount}</Text></View>;
  return <View style={[s.paper, { maxWidth: 560 * displayScale, width: `${Math.min(100, Math.max(65, width / 80 * 100))}%`, paddingHorizontal: p.margin === 'wide' ? 22 : p.margin === 'narrow' ? 8 : 15 }]}>
    <Image source={require('../assets/images/millamirissa.png')} resizeMode="contain" accessibilityLabel="Restaurant logo" style={{width:'75%',maxWidth:190*displayScale,height:85*displayScale,alignSelf:'center',marginBottom:10}} />
    <Text style={[text,s.center,{fontSize:fontSize+4,fontWeight:'500',marginBottom:5}]}>Table - 05</Text>
    <Text style={[text,s.center]}>Invoice: H00125</Text>
    <Text style={[text,s.center,{marginTop:5}]}>12:30　17 Nov 2026</Text>
    <Text style={[text,s.center,{marginTop:12,fontWeight:'700'}]}>PROVISIONAL BILL</Text>
    <Text style={[text,s.center]}>Not a payment receipt</Text>
    <View style={s.divider} />
    {narrow ? <><Text style={text}>Chicken Fried Rice</Text>{row('2 × 1200.00', '2400.00')}<Text style={[text,{marginTop:8}]}>Lime Juice</Text>{row('2 × 450.00','900.00')}</> : <>{row('Chicken Fried Rice × 2','2400.00')}{row('Lime Juice × 2','900.00')}</>}
    <View style={s.divider} />{row('Gross Total (Lkr)','3300.00')}{row('Net Total (Lkr)','3300.00')}
    <View style={s.divider} /><Text style={[text,s.center]}>Thank you for dining with us</Text><View style={{height:Math.max(0,Math.min(8,Number(p.feedLines)||0))*8}} />
  </View>;
}
const s = StyleSheet.create({ paper: { alignSelf:'center', backgroundColor:'#FFFFFF', paddingVertical:24, marginVertical:16, borderWidth:1, borderColor:'#DDD1BF' }, center:{textAlign:'center'}, row:{ flexDirection:'row', justifyContent:'space-between', gap:8, marginVertical:4 }, divider:{borderTopWidth:1,borderStyle:'dashed',borderColor:'#AAA',marginVertical:12} });
