import React from 'react';
import { StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { PrinterPreferences } from '../services/printerPreferences';

type Props = { preferences: PrinterPreferences };
export default function PrinterReceiptPreview({ preferences: p }: Props) {
  const window = useWindowDimensions();
  // Display-only enlargement; saved printer font preferences remain unchanged.
  const displayScale = Math.min(window.width, window.height) >= 600 ? 1.35 : 1;
  const width = p.paper === 'custom' ? Number(p.customWidth) || 72 : Number(p.paper);
  const narrow = width < 70;
  const fontSize = Math.round((p.font === 'small' ? 10 : p.font === 'large' ? 14 : 12) * displayScale);
  const text = { fontSize, color: '#252525' };
  const row = (label: string, amount: string) => <View style={s.row}><Text style={[text, { flex: 1 }]}>{label}</Text><Text style={text}>{amount}</Text></View>;
  return <View style={[s.paper, { maxWidth: 560 * displayScale, width: `${Math.min(100, Math.max(65, width / 80 * 100))}%`, paddingHorizontal: p.margin === 'wide' ? 22 : p.margin === 'narrow' ? 8 : 15 }]}>
    <Text style={[text, s.center, { fontWeight: '700', fontSize: fontSize + 3 }]}>RESTAURANT</Text>
    <Text style={[text, s.center]}>BILL TEMPLATE</Text>
    <Text style={[text, s.center, { marginTop: 8 }]}>PROVISIONAL BILL</Text>
    <Text style={[text, s.center]}>Not a payment receipt</Text>
    <View style={s.divider} />
    {row('Invoice: H00125', 'Table: 05')}
    <View style={s.divider} />
    {narrow ? <><Text style={text}>Chicken Fried Rice</Text>{row('2 × 1200.00', '2400.00')}<Text style={[text,{marginTop:8}]}>Lime Juice</Text>{row('2 × 450.00','900.00')}</> : <>{row('Chicken Fried Rice × 2','2400.00')}{row('Lime Juice × 2','900.00')}</>}
    <View style={s.divider} />{row('Gross Total (Lkr)','3300.00')}{row('Net Total (Lkr)','3300.00')}
    <View style={s.divider} /><Text style={[text,s.center]}>Thank you for dining with us</Text>
  </View>;
}
const s = StyleSheet.create({ paper: { alignSelf:'center', backgroundColor:'#FFFFFF', paddingVertical:24, marginVertical:16, borderWidth:1, borderColor:'#DDD1BF' }, center:{textAlign:'center'}, row:{ flexDirection:'row', justifyContent:'space-between', gap:8, marginVertical:4 }, divider:{borderTopWidth:1,borderStyle:'dashed',borderColor:'#AAA',marginVertical:12} });
