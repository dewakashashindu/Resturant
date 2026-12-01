import { ReadableText as NativeText } from './ReadableText';
import { AppAlert } from '../services/appAlert';
import React, { useEffect, useState } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, TouchableOpacity, View, StatusBar } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AuthColors, useAuthTheme } from '../constants/authTheme';
import { AuthKeyboardForm, AuthTextInput as TextInput } from './AuthKeyboardForm';
import { useOpenItemEditor, validateOpenDraft } from '../services/openItemEditor';
import { useCartStore } from '../services/cartStore';
import { useOrderStore } from '../services/orderStore';
import { apiClient, getCachedOrderDescriptions } from '../services/api';
// Default foreground follows appearance even for inline editor labels.
function Text({ style, ...props }: React.ComponentProps<typeof NativeText>) {
 const { colors } = useAuthTheme();
 return <NativeText {...props} style={[{color:colors.text,fontSize:12},style]}/>;
}
export default function OpenItemEditor() {
 const { colors: C, isDark } = useAuthTheme();
 const s = makeStyles(C);

 const {draft,close}=useOpenItemEditor();
 const [name,setName]=useState(''),[price,setPrice]=useState(''),[qty,setQty]=useState(1),[remarks,setRemarks]=useState(''),[error,setError]=useState('');
 const [presets,setPresets]=useState<string[]>([]);
 useEffect(()=>{if(!draft)return;setName(draft.openItemDes || draft.menuItmDes);setPrice(String(draft.salesPrice));setQty(draft.quantity);setRemarks(draft.itemRemarks || '');setError('');setPresets(getCachedOrderDescriptions());let active=true;apiClient.getOrderDescriptions().then(rows=>{if(active&&rows.length)setPresets(rows)}).catch(()=>{});return()=>{active=false}},[draft]);
 if(!draft)return null;
 const cancel=()=>AppAlert.alert('Discard changes?','Your saved cart will not change.',[{text:'Keep editing',style:'cancel'},{text:'Discard',style:'destructive',onPress:close}]);
 const save=()=>{
  const message=validateOpenDraft(name,Number(price),qty);if(message){setError(message);return}
  const current=useCartStore.getState().cartItems.find(x=>x.menuItemCode===draft.menuItemCode);
  const confirmed=useOrderStore.getState().lastConfirmedOrder?.items.some(x=>x.menuItemCode===draft.menuItemCode);
  if(current?.readOnly||(current?.posQty??0)>0||(current?.lockedQty??0)>0||confirmed){setError('This item is already on a bill and cannot be customised here.');return}
  useCartStore.getState().upsertCartItem({...current,...draft,menuItmDes:name.trim(),openItm:'Y',openItemDes:name.trim(),salesPrice:Number(price),quantity:qty,itemRemarks:remarks.trim()});close();
 };
 const total=Number(price)*qty;
 return <Modal visible animationType="slide" onRequestClose={cancel}><SafeAreaView style={s.root}><StatusBar backgroundColor={C.canvas} barStyle={isDark?'light-content':'dark-content'} /><View style={s.header}><TouchableOpacity onPress={cancel} style={s.button}><Text>‹ Back</Text></TouchableOpacity><View style={{flex:1}}><Text style={s.eyebrow}>ORDER CUSTOMISATION</Text><Text style={s.heading}>Personalise this item.</Text></View></View><AuthKeyboardForm><View style={s.content}><View style={s.identity}><Text style={s.eyebrow}>OPEN ITEM</Text><Text style={s.heading}>{draft.menuItmDes}</Text><Text style={s.hint}>Custom name · Custom price</Text></View><View style={s.card}><Text style={s.hint}>Item code: {draft.menuItemCode} · One name/price per item code in this order. Reopening edits the existing line.</Text><Text style={s.label}>Item name *</Text><TextInput placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} accessibilityLabel="Open item name" style={s.input} maxLength={100} value={name} onChangeText={setName}/><Text style={s.label}>Unit price (LKR) *</Text><TextInput placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} accessibilityLabel="Open item unit price" style={s.input} keyboardType="decimal-pad" value={price} onChangeText={setPrice} placeholder="Price must be greater than 0"/><View style={s.row}><Text style={s.label}>Quantity</Text><TouchableOpacity style={s.button} onPress={()=>setQty(q=>Math.max(1,q-1))}><Text>−</Text></TouchableOpacity><Text>{qty}</Text><TouchableOpacity style={s.button} onPress={()=>setQty(q=>Math.min(500,q+1))}><Text>＋</Text></TouchableOpacity></View><Text style={s.label}>Item remarks</Text><TextInput placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} accessibilityLabel="Open item remarks" multiline maxLength={500} style={[s.input,{minHeight:90}]} value={remarks} onChangeText={setRemarks}/><View style={{flexDirection:'row',flexWrap:'wrap',gap:7}}>{presets.map((text,i)=><TouchableOpacity key={`${i}-${text}`} style={s.button} onPress={()=>setRemarks(old=>{const tags=old.split(',').map(x=>x.trim()).filter(Boolean);return tags.includes(text)?old:[...tags,text].join(', ').slice(0,500)})}><Text>{text}</Text></TouchableOpacity>)}</View><Text style={s.hint}>Edit or remove remarks directly in the note field.</Text></View>{!!error&&<Text accessibilityRole="alert" style={{color:'#a33d2b',marginTop:15}}>{error}</Text>}</View></AuthKeyboardForm><View style={s.bottom}><Text style={s.title}>LKR {Number.isFinite(total)&&total>0?total.toFixed(2):'0.00'}</Text><TouchableOpacity style={[s.button,{backgroundColor:C.primary}]} onPress={save}><Text style={{color:C.onPrimary,fontWeight:'600',fontSize:12}}>Save to cart →</Text></TouchableOpacity></View></SafeAreaView></Modal>;
}
const makeStyles=(C: AuthColors)=>StyleSheet.create({badge:{fontWeight:'800',fontSize:12,color:C.primary,marginBottom:12}, ...{
 root:{flex:1,backgroundColor:C.canvas},
 header:{paddingHorizontal:22,paddingTop:17,paddingBottom:20,flexDirection:'row' as const,alignItems:'center' as const,gap:14,backgroundColor:C.canvas,borderBottomWidth:1,borderColor:C.border},
 heading:{fontSize:23,fontWeight:'700' as const,letterSpacing:-0.7,color:C.text,marginTop:6},
 eyebrow:{fontSize:9,letterSpacing:1.5,color:C.muted},
 section:{fontSize:10,fontWeight:'600' as const,letterSpacing:1.3,color:C.muted,marginTop:15,marginBottom:5},
 content:{padding:22,width:'100%' as const,maxWidth:860,alignSelf:'center' as const,paddingBottom:30},
 identity:{padding:20,borderRadius:16,backgroundColor:C.surfaceAlt,marginBottom:20,gap:5},
 card:{backgroundColor:C.surface,padding:20,borderRadius:17,borderWidth:1,borderColor:C.border,marginBottom:16},
 title:{fontSize:15,fontWeight:'700' as const,color:C.text,marginVertical:8},
 hint:{fontSize:11,color:C.muted,lineHeight:19,marginVertical:8},
 label:{fontSize:11,fontWeight:'600' as const,color:C.text,marginTop:17,marginBottom:9},
 input:{backgroundColor:C.canvas,borderWidth:1,borderColor:C.border,borderRadius:10,padding:14,minHeight:48,color:C.text,fontSize:13,marginVertical:10},
 button:{minHeight:44,minWidth:44,padding:12,borderWidth:1,borderColor:C.border,borderRadius:10,alignItems:'center' as const,justifyContent:'center' as const,backgroundColor:C.surface},
 active:{backgroundColor:C.primary,borderColor:C.primary},
 row:{flexDirection:'row' as const,flexWrap:'wrap' as const,alignItems:'center' as const,gap:12,marginVertical:10},
 bottom:{paddingHorizontal:22,paddingVertical:14,borderTopWidth:1,borderColor:C.border,backgroundColor:C.surface,flexDirection:'row' as const,flexWrap:'wrap' as const,gap:14,alignItems:'center' as const,justifyContent:'space-between' as const},
}});
