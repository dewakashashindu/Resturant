import React from 'react';
import { Text, View } from 'react-native';
import useItemStore from '../services/itemStore';
import { isMenuFlag } from '../services/setMenu';

/** Separate badge: never truncated with a long item description. */
export default function SetMenuBadge({ itemCode }: { itemCode?: string }) {
  const flags = useItemStore(state => { const item = state.items.find(item =>
    String(item.MenuItemCode ?? item.MenuItmId ?? '').trim() === String(itemCode ?? '').trim()
  ); return item ? (isMenuFlag(item.AskForPrice) ? 'OPEN ITEM' : isMenuFlag(item.SetMenu) ? 'SET MENU' : '') : ''; });
  if (!itemCode || !flags) return null;
  return <View accessibilityLabel={flags} style={{ alignSelf: 'flex-start', backgroundColor: '#E8DAC0', borderRadius: 6, paddingHorizontal: 8, paddingVertical: 4, marginTop: 6, marginBottom: 4 }}><Text style={{ color: '#563B24', fontSize: 10, fontWeight: '800' }}>{flags}</Text></View>;
}
