import { apiClient } from '../services/api';
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Modal, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OperationalColors as C } from '../constants/operationalTheme';
import { useCartStore } from '../services/cartStore';
import useItemStore from '../services/itemStore';
import { ComboSelection, comboTotal, isMenuFlag } from '../services/setMenu';
import { useSetMenuEditor } from '../services/setMenuEditor';
let sequence = 0;
export default function SetMenuEditor() {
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
  const cancel = () => Alert.alert('Discard changes?', 'Your saved cart will not change.', [{ text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: close }]);
  const decrease = () => {
    if (qty <= 1) return;
    const apply = () => { setSelected(x => x.filter(c => c.plateNumber < qty)); setQty(qty - 1); setPlate(Math.min(plate, qty - 1)); };
    if (selected.some(x => x.plateNumber === qty)) Alert.alert('Remove last plate?', 'Its combo items will also be removed.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', onPress: apply, style: 'destructive' }]);
    else apply();
  };
  const save = () => {
    if (comboRmks.trim().length > 50) { Alert.alert('Note too long', 'Combo group notes must not exceed 50 characters.'); return; }
    const current = useCartStore.getState().cartItems.find(x => x.menuItemCode === draft.menuItemCode);
    if (current?.readOnly || (current?.lockedQty ?? 0) > 0 || (current?.posQty ?? 0) > 0) { Alert.alert('Read-only item', 'Existing billed plates cannot be customised.'); return; }
    useCartStore.getState().upsertCartItem({ ...current, ...draft, quantity: qty, setMenu: true, comboSelections: selected, comboRmks: comboRmks.trim(), itemRemarks: itemRemarks.trim() }); close();
  };
  return <Modal visible animationType="slide" onRequestClose={cancel}><SafeAreaView style={s.root}>
    <View style={s.header}><TouchableOpacity onPress={cancel} style={s.button}><Text>‹ Back</Text></TouchableOpacity><Text style={s.title}>Customise set menu</Text></View>
    <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
      <View style={s.card}><Text style={s.badge}>SET MENU</Text><Text style={s.title}>{draft.menuItmDes}</Text><Text>LKR {draft.salesPrice.toFixed(2)} per plate</Text><View style={s.row}><Text>Quantity / Plates</Text><TouchableOpacity style={s.button} onPress={decrease}><Text>−</Text></TouchableOpacity><Text>{qty}</Text><TouchableOpacity style={s.button} onPress={() => setQty(q => q + 1)}><Text>＋</Text></TouchableOpacity></View></View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 16 }}>{Array.from({ length: qty }, (_, i) => <TouchableOpacity key={i} onPress={() => setPlate(i + 1)} style={[s.button, plate === i + 1 && s.active]}><Text style={{ color: plate === i + 1 ? '#fff' : C.text }}>Plate {i + 1} ({selected.filter(x => x.plateNumber === i + 1).length})</Text></TouchableOpacity>)}</ScrollView>
      <View style={s.card}><Text style={s.title}>Plate {plate} · Selected combos</Text>{!selected.some(x => x.plateNumber === plate) && <Text style={s.hint}>No combos selected. Add items below.</Text>}{selected.filter(x => x.plateNumber === plate).map(x => <View key={x.lineId} style={s.row}><View style={{ flex: 1 }}><Text>{x.description}</Text><Text style={s.hint}>Qty 1 · LKR {x.salesPrice.toFixed(2)} · Plate {x.plateNumber}</Text></View><TouchableOpacity accessibilityLabel={`Remove ${x.description}`} style={s.button} onPress={() => setSelected(rows => rows.filter(c => c.lineId !== x.lineId))}><Text>×</Text></TouchableOpacity></View>)}</View>
      <Text style={s.title}>Add combo items</Text><TextInput value={search} onChangeText={setSearch} placeholder="Search combo items…" style={s.input} />
      {loading && <Text style={s.hint}>Loading combo items…</Text>}
      {loadError && <Text style={s.hint}>Could not refresh combos. Showing synced items only. Reopen to retry.</Text>}
      {!available.length && <Text style={s.hint}>No eligible combo items found. Sync menu data if needed.</Text>}{available.map(x => <View key={x.code} style={[s.card, s.row]}><View style={{ flex: 1 }}><Text>{x.description}</Text><Text style={s.hint}>LKR {x.price.toFixed(2)}</Text></View><TouchableOpacity style={s.button} onPress={() => setSelected(rows => [...rows, { lineId: `combo-${Date.now()}-${++sequence}`, menuItemCode: x.code, description: x.description, salesPrice: x.price, plateNumber: plate, quantity: 1 }])}><Text>＋ Add</Text></TouchableOpacity></View>)}
      <Text style={s.title}>Set menu note</Text><TextInput multiline maxLength={500} value={itemRemarks} onChangeText={setItemRemarks} placeholder="Main item note…" style={s.input} />
      <Text style={s.title}>Combo group note</Text><TextInput multiline maxLength={50} value={comboRmks} onChangeText={setComboRmks} placeholder="One group note (max 50 characters)…" style={s.input} />
      <Text style={s.hint}>Combo quantities are always 1. Combo prices are added to the set price.</Text>
    </ScrollView><View style={s.bottom}><Text style={s.title}>LKR {(qty * draft.salesPrice + comboTotal(selected)).toFixed(2)}</Text><TouchableOpacity onPress={save} style={[s.button, s.active]}><Text style={{ color: '#fff' }}>Save to cart</Text></TouchableOpacity></View>
  </SafeAreaView></Modal>;
}
const s = StyleSheet.create({ root: { flex: 1, backgroundColor: C.canvas }, header: { flexDirection: 'row', alignItems: 'center', padding: 14, gap: 12, backgroundColor: C.header }, title: { fontSize: 17, fontWeight: '700', color: C.text, marginVertical: 7 }, content: { padding: 16 }, card: { backgroundColor: C.surface, padding: 16, borderRadius: 14, borderWidth: 1, borderColor: C.border, marginBottom: 14 }, row: { flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 10 }, button: { minHeight: 44, minWidth: 44, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: C.border, justifyContent: 'center', alignItems: 'center', marginRight: 5 }, active: { backgroundColor: C.primary }, badge: { fontSize: 11, fontWeight: '700', color: C.primary }, hint: { color: C.muted, fontSize: 12, marginVertical: 7 }, input: { padding: 14, borderWidth: 1, borderColor: C.border, borderRadius: 10, marginVertical: 14 }, bottom: { padding: 14, borderTopWidth: 1, borderColor: C.border, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' } });
