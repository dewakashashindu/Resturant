import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { BillReceipt } from '../services/billReceipt';
import { PrinterPreferences } from '../services/printerPreferences';
export default function BillPrintPreview({bill,preferences:p}:{bill:BillReceipt;preferences:PrinterPreferences}) {
 const font=Math.round((p.font==='large'?16:p.font==='small'?11:13)*Number(p.receiptScale)/100);
 const text={fontSize:font,color:'#222',lineHeight:Math.round(font*1.5)};
 const row=(label:string,value:number)=><View style={s.row}><Text style={[text,{flex:1}]}>{label}</Text><Text style={text}>{value.toFixed(2)}</Text></View>;
 return <View style={[s.paper,{width:p.paper==='58'?'85%':'100%',paddingHorizontal:p.margin==='wide'?24:p.margin==='narrow'?8:15}]}>
  <Image source={require('../assets/images/millamirissa.png')} resizeMode="contain" style={s.logo}/>
  <Text style={[text,s.center,{fontWeight:'700',fontSize:font+3}]}>Table - {bill.tableNo}</Text>
  <Text style={[text,s.center]}>Invoice: {bill.invoiceNo||'POS bill'}</Text>
  <Text style={[text,s.center]}>{new Date(bill.issuedAt).toLocaleString('en-GB',{timeZone:'Asia/Colombo'})}</Text>
  <Text style={[text,s.center,{fontWeight:'700',marginTop:12}]}>PROVISIONAL BILL</Text><Text style={[text,s.center]}>Not a payment receipt</Text>
  <View style={s.divider}/>{bill.lines.map((line,index)=><View key={index} style={{marginBottom:12}}><Text style={[text,{fontWeight:'600'}]}>{line.description}</Text>{row(`${line.quantity} × ${line.unitPrice.toFixed(2)}`,line.amount)}{!!line.remark&&<Text style={text}>{line.remark}</Text>}</View>)}
  <View style={s.divider}/>{row('Gross Total (Lkr)',bill.grossTotal)}{Math.abs(bill.adjustment)>0.005&&row('POS adjustments (net)',bill.adjustment)}{row('Net Total (Lkr)',bill.netTotal)}
  <View style={s.divider}/><Text style={[text,s.center]}>Thank you for dining with us</Text>
 </View>;
}
const s=StyleSheet.create({paper:{alignSelf:'center',maxWidth:600,backgroundColor:'#fff',paddingVertical:22,marginVertical:16,borderWidth:1,borderColor:'#DDD1BF'},logo:{alignSelf:'center',width:'75%',height:95,marginBottom:10},center:{textAlign:'center'},row:{flexDirection:'row',justifyContent:'space-between',gap:10,marginTop:3},divider:{borderTopWidth:1,borderColor:'#bbb',borderStyle:'dashed',marginVertical:14}});
