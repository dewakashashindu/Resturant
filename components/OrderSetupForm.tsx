import { ReadableText as Text } from './ReadableText';
import React from 'react';
import { StatusBar, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuthTheme } from '../constants/authTheme';
import { AuthKeyboardForm } from './AuthKeyboardForm';

export function OrderSetupForm({ guests, onBack, children }: { guests?: boolean; onBack: () => void; children: React.ReactNode }) {
  const { colors: C, isDark } = useAuthTheme();
  const { width, fontScale } = useWindowDimensions();
  const wide = width >= 700 && fontScale <= 1.3;
  return <SafeAreaView edges={['top','left','right']} style={{flex:1,backgroundColor:C.canvas}}>
    <StatusBar backgroundColor={C.canvas} barStyle={isDark?'light-content':'dark-content'} />
    <AuthKeyboardForm><View style={{width:'100%',maxWidth:1060,alignSelf:'center',paddingHorizontal:width<360?18:wide?38:25,paddingTop:17,paddingBottom:36}}>
      <View style={{flexDirection:'row',alignItems:'center',gap:12}}><TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={{width:40,minHeight:44,borderWidth:1,borderColor:C.border,borderRadius:12,backgroundColor:C.surface,alignItems:'center',justifyContent:'center'}}><Ionicons name="arrow-back" size={21} color={C.primary}/></TouchableOpacity><Text style={{flex:1,fontSize:9,letterSpacing:1.5,color:C.muted}}>ORDER TAKING · {guests?'GUEST DETAILS':'TABLE SETUP'}</Text></View>
      <Text style={{fontSize:wide?33:29,letterSpacing:-1,fontWeight:'700',color:C.text,marginTop:24}}>{guests?'Who’s joining?':'Define a table.'}</Text>
      <Text style={{fontSize:12,lineHeight:20,color:C.muted,marginTop:8}}>{guests?'Add the guest count before taking the order.':'Give this order a table name to continue.'}</Text>
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:14,marginVertical:26}}>{['01 / Table','—','02 / Guests','—','03 / Order'].map((step,i)=><Text key={i} style={{fontSize:9,color:i===(guests?2:0)?C.primary:C.muted,fontWeight:i===(guests?2:0)?'700':'400'}}>{step}</Text>)}</View>
      <View style={{flexDirection:wide?'row':'column',gap:wide?45:24,marginTop:wide?39:0,alignItems:wide?'flex-start':'stretch'}}>
        <View style={{flex:wide?1:undefined,paddingTop:15}}><View style={{width:wide?74:60,height:wide?74:60,borderRadius:19,backgroundColor:C.surfaceAlt,alignItems:'center',justifyContent:'center',marginBottom:20}}><Ionicons name={guests?'people-outline':'restaurant-outline'} size={32} color={C.primary}/></View><Text style={{fontSize:9,letterSpacing:1.6,color:C.muted}}>{guests?'EVERY GUEST COUNTS':'A PLACE FOR EVERY ORDER'}</Text><Text style={{fontSize:wide?26:21,fontWeight:'700',letterSpacing:-0.6,color:C.text,marginTop:10,marginBottom:8}}>{guests?'Make room for everyone.':'Start with the table.'}</Text><Text style={{fontSize:12,lineHeight:20,color:C.muted,maxWidth:320}}>{guests?'Enter local and foreign guest counts for this table.':'Use a clear, recognisable name so your team can identify this order.'}</Text></View>
        <View style={{flex:wide?1.05:undefined,minWidth:0,padding:23,borderRadius:19,borderWidth:1,borderColor:C.border,backgroundColor:C.surface}}><Text style={{fontSize:9,letterSpacing:1.6,color:C.muted,marginBottom:23}}>{guests?'GUEST DETAILS':'TABLE DETAILS'}</Text>{children}</View>
      </View>
    </View></AuthKeyboardForm>
  </SafeAreaView>;
}
