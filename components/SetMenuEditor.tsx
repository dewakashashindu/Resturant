import { ReadableText as NativeText } from './ReadableText';
import { AppAlert } from '../services/appAlert';
import { apiClient } from '../services/api';
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, TouchableOpacity, View, StatusBar } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AuthColors, useAuthTheme } from '../constants/authTheme';
import { AuthKeyboardForm, AuthTextInput as TextInput } from './AuthKeyboardForm';
import { useCartStore } from '../services/cartStore';
import useItemStore from '../services/itemStore';
import { ComboSelection, comboTotal, isMenuFlag } from '../services/setMenu';
import { useSetMenuEditor } from '../services/setMenuEditor';
let sequence = 0;
// Default foreground follows appearance even for inline editor labels.
function Text({ style, ...props }: React.ComponentProps<typeof NativeText>) {
 const { colors } = useAuthTheme();
 return <NativeText {...props} style={[{color:colors.text,fontSize:12},style]}/>;
}
export default function SetMenuEditor() {
 const { colors: C, isDark } = useAuthTheme();
 const s = makeStyles(C);

  const { draft, close } = useSetMenuEditor();
  const items = useItemStore(s => s.items);
  const [qty, setQty] = useState(1);
  const [plate, setPlate] = useState(1);
  const [selected, setSelected] = useState<ComboSelection[]>([]);
  const [search, setSearch] = useState('');
  const [comboRmks, setComboRmks] = useState('');
  const [itemRemarks, setItemRemarks] = useState('');
  const [remoteItems, setRemoteItems] = useState<Record<string, any>[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  useEffect(() => {
    if (!draft) return;
    let active = true;
    setRemoteItems(null); setLoading(true); setLoadError(false);
    apiClient.getComboItems().then(rows => { if (active) setRemoteItems(rows); }).catch(() => { if (active) setLoadError(true); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [draft]);
  useEffect(() => {
    if (!draft) return;
    const existing = useCartStore.getState().cartItems.find(x => x.menuItemCode === draft.menuItemCode);
    setComboRmks(existing?.comboRmks ?? ''); setItemRemarks(existing?.itemRemarks ?? draft.itemRemarks);
    setQty(draft.quantity); setPlate(1); setSearch('');
    setSelected((existing?.comboSelections ?? []).map(x => ({ ...x })));
  }, [draft]);
  const available = useMemo(() => {
    const unique = new Map<string, { code: string; description: string; price: number }>();
    for (const item of remoteItems ?? items) {
      if (isMenuFlag(item.AskForPrice) || !isMenuFlag(item.ComboItems) || item.ItemAvailable === false || isMenuFlag(item.ItemNotAvailable)) continue;
      const code = String(item.MenuItemCode ?? item.MenuItmId ?? '').trim();
      const description = String(item.MenuItmDes ?? item.DisplayItemDes ?? code);
      if (code && `${description} ${code}`.toLowerCase().includes(search.toLowerCase())) unique.set(code, { code, description, price: Number(item.SalesPrice) || 0 });
    }
    return [...unique.values()];
  }, [items, remoteItems, search]);
  if (!draft) return null;
  const cancel = () => AppAlert.alert('Discard changes?', 'Your saved cart will not change.', [{ text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: close }]);
  const decrease = () => {
    if (qty <= 1) return;
    const apply = () => { setSelected(x => x.filter(c => c.plateNumber < qty)); setQty(qty - 1); setPlate(Math.min(plate, qty - 1)); };
    if (selected.some(x => x.plateNumber === qty)) AppAlert.alert('Remove last plate?', 'Its combo items will also be removed.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', onPress: apply, style: 'destructive' }]);
    else apply();
  };
  const save = () => {
    if (comboRmks.trim().length > 50) { AppAlert.alert('Note too long', 'Combo group notes must not exceed 50 characters.'); return; }
    const current = useCartStore.getState().cartItems.find(x => x.menuItemCode === draft.menuItemCode);
    if (current?.readOnly || (current?.lockedQty ?? 0) > 0 || (current?.posQty ?? 0) > 0) { AppAlert.alert('Read-only item', 'Existing billed plates cannot be customised.'); return; }
    useCartStore.getState().upsertCartItem({ ...current, ...draft, quantity: qty, setMenu: true, comboSelections: selected, comboRmks: comboRmks.trim(), itemRemarks: itemRemarks.trim() }); close();
  };
  return <Modal visible animationType="slide" onRequestClose={cancel}><SafeAreaView style={s.root}><StatusBar backgroundColor={C.canvas} barStyle={isDark?'light-content':'dark-content'} />
    <View style={s.header}><TouchableOpacity onPress={cancel} style={s.button}><Text>‹ Back</Text></TouchableOpacity><View style={{flex:1}}><Text style={s.eyebrow}>ORDER CUSTOMISATION</Text><Text style={s.heading}>Build every plate.</Text></View></View>
    <AuthKeyboardForm><View style={s.content}>
      <View style={s.card}><Text style={s.eyebrow}>SET MENU · PER-PLATE OPTIONS</Text><Text style={s.title}>{draft.menuItmDes}</Text><Text>LKR {draft.salesPrice.toFixed(2)} per plate</Text><View style={s.row}><Text>Quantity / Plates</Text><TouchableOpacity style={s.button} onPress={decrease}><Text>−</Text></TouchableOpacity><Text>{qty}</Text><TouchableOpacity style={s.button} onPress={() => setQty(q => q + 1)}><Text>＋</Text></TouchableOpacity></View></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16 }} contentContainerStyle={{gap:8,paddingVertical:4}}>{Array.from({ length: qty }, (_, i) => <TouchableOpacity key={i} onPress={() => setPlate(i + 1)} style={[s.button, plate === i + 1 && s.active]}><Text style={{ color: plate === i + 1 ? C.onPrimary : C.text }}>Plate {i + 1} ({selected.filter(x => x.plateNumber === i + 1).length})</Text></TouchableOpacity>)}</ScrollView>
      <View style={s.card}><Text style={s.title}>Plate {plate} · Selected combos</Text>{!selected.some(x => x.plateNumber === plate) && <Text style={s.hint}>No combos selected. Add items below.</Text>}{selected.filter(x => x.plateNumber === plate).map(x => <View key={x.lineId} style={s.row}><View style={{ flex: 1 }}><Text>{x.description}</Text><Text style={s.hint}>Qty 1 · LKR {x.salesPrice.toFixed(2)} · Plate {x.plateNumber}</Text></View><TouchableOpacity accessibilityLabel={`Remove ${x.description}`} style={s.button} onPress={() => setSelected(rows => rows.filter(c => c.lineId !== x.lineId))}><Text>×</Text></TouchableOpacity></View>)}</View>
      <Text style={s.section}>ADD COMBO ITEMS</Text><TextInput placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={search} onChangeText={setSearch} placeholder="Search combo items…" style={s.input} />
      {loading && <Text style={s.hint}>Loading combo items…</Text>}
      {loadError && <Text style={s.hint}>Could not refresh combos. Showing synced items only. Reopen to retry.</Text>}
      {!available.length && <Text style={s.hint}>No eligible combo items found. Sync menu data if needed.</Text>}{available.map(x => <View key={x.code} style={[s.card, s.row]}><View style={{ flex: 1 }}><Text>{x.description}</Text><Text style={s.hint}>LKR {x.price.toFixed(2)}</Text></View><TouchableOpacity style={s.button} onPress={() => setSelected(rows => [...rows, { lineId: `combo-${Date.now()}-${++sequence}`, menuItemCode: x.code, description: x.description, salesPrice: x.price, plateNumber: plate, quantity: 1 }])}><Text>＋ Add</Text></TouchableOpacity></View>)}
      <Text style={s.section}>SET MENU NOTE</Text><TextInput placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} multiline maxLength={500} value={itemRemarks} onChangeText={setItemRemarks} placeholder="Main item note…" style={s.input} />
      <Text style={s.section}>COMBO GROUP NOTE</Text><TextInput placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} multiline maxLength={50} value={comboRmks} onChangeText={setComboRmks} placeholder="One group note (max 50 characters)…" style={s.input} />
      <Text style={s.hint}>Combo quantities are always 1. Combo prices are added to the set price.</Text>
    </View></AuthKeyboardForm><View style={s.bottom}><Text style={s.title}>LKR {(qty * draft.salesPrice + comboTotal(selected)).toFixed(2)}</Text><TouchableOpacity onPress={save} style={[s.button, s.active]}><Text style={{ color: C.onPrimary }}>Save to cart</Text></TouchableOpacity></View>
  </SafeAreaView></Modal>;
}
const makeStyles = (C: AuthColors) => StyleSheet.create({         badge: { fontSize: 11, fontWeight: '700', color: C.primary },    ...{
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
