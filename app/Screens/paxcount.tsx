import { ReadableText as Text } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { OrderSetupForm } from '../../components/OrderSetupForm';
import { AuthTextInput } from '../../components/AuthKeyboardForm';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { apiClient } from '../../services/api';
import { CartItem, useCartStore } from '../../services/cartStore';
import { useMenuSessionStore } from '../../services/menuSessionStore';
import { useOrderStore } from '../../services/orderStore';

export default function PaxCountScreen() {
  const router = useRouter();
  const clearCart = useCartStore((state) => state.clearCart);
  const setCartItems = useCartStore((state) => state.setCartItems);
  const setOrderType = useCartStore((state) => state.setOrderType);
  const setDiningSession = useMenuSessionStore((state) => state.setDiningSession);
  const clearDiningSession = useMenuSessionStore((state) => state.clearDiningSession);
  const saveCartItems = useMenuSessionStore((state) => state.saveCartItems);
  const { width, fontScale } = useWindowDimensions();
  const { colors: C, isDark } = useAuthTheme();
  const styles = makeStyles(C);

  // Receives both regular Dining navigation and the Menu Card table flow.
  const {
    tableName,
    customTable,
    floor,
    menuFlow,
    groupId,
    groupLabel,
    tableId,
    existingInvoiceNo,
    existingLocalPax,
    existingForeignPax,
  } = useLocalSearchParams<{
    tableName: string;
    customTable?: string;
    floor?: string;
    menuFlow?: string;
    groupId?: string;
    groupLabel?: string;
    tableId?: string;
    existingInvoiceNo?: string;
    existingLocalPax?: string;
    existingForeignPax?: string;
  }>();

  const [localPax, setLocalPax] = useState(() => String(existingLocalPax ?? ''));
  const [foreignPax, setForeignPax] = useState(() => String(existingForeignPax ?? ''));
  const [continuing, setContinuing] = useState(false);

  // Validates that at least one of the inputs contains text
  const canContinue = localPax.trim() !== '' || foreignPax.trim() !== '';
  const activeExistingInvoiceNo = String(existingInvoiceNo ?? '').trim();

  const handleConfirm = async (): Promise<void> => {
    if (!canContinue || continuing) return;

    const localPaxValue = localPax.trim() || '0';
    const foreignPaxValue = foreignPax.trim() || '0';

    // An occupied-table choice means new customer items must append to the
    // current bill, never create a second invoice for the same table.
    if (menuFlow === '1' && activeExistingInvoiceNo) {
      setContinuing(true);
      try {
        const response = await apiClient.getActiveBillItems(
          String(tableName ?? ''),
          activeExistingInvoiceNo,
        );
        const bill = response.ok ? response.data?.data : null;
        const invoiceNo = String(bill?.invoiceNo ?? activeExistingInvoiceNo).trim();
        const existingItems: CartItem[] = Array.isArray(bill?.items)
          ? bill.items
              .map((item: any) => ({
                menuItemCode: String(item?.menuItemCode ?? item?.ItemCode ?? item?.itemCode ?? '').trim(),
                menuItmDes: String(item?.menuItmDes ?? item?.MenuItmDes ?? item?.ItemDescription ?? ''),
                salesPrice: Number(item?.salesPrice ?? item?.SalesPrice ?? 0) || 0,
                quantity: Math.max(0, Number(item?.quantity ?? item?.QTY ?? 0) || 0),
                itemRemarks: String(item?.itemRemarks ?? item?.ItemRemarks ?? ''),
              }))
              .filter((item: CartItem) => item.menuItemCode && item.quantity > 0)
          : [];

        if (!invoiceNo || existingItems.length === 0) {
          AppAlert.alert('Bill unavailable', 'The selected table bill is no longer available. Please select the table again.');
          return;
        }

        const resolvedLocalPax = String(bill?.lPax ?? bill?.LPax ?? localPaxValue);
        const resolvedForeignPax = String(bill?.fPax ?? bill?.FPax ?? foreignPaxValue);
        const resolvedTableNo = String(bill?.tableNo ?? tableName ?? '').trim();

        clearDiningSession();
        setCartItems(existingItems);
        setOrderType('DINING');
        useOrderStore.getState().setLastConfirmedOrder({
          orderType: String(bill?.orderType ?? 'DI') || 'DI',
          tableNo: resolvedTableNo,
          userId: String(bill?.userId ?? 'SYSTEM'),
          tableGrpId: String(bill?.tableGrpId ?? groupId ?? ''),
          lPax: Number(resolvedLocalPax) || 0,
          fPax: Number(resolvedForeignPax) || 0,
          invoiceNo,
          createdAt: new Date().toISOString(),
          items: existingItems,
        });
        setDiningSession({
          groupId: String(groupId ?? bill?.tableGrpId ?? ''),
          groupLabel: String(groupLabel ?? floor ?? ''),
          tableName: resolvedTableNo,
          tableNo: resolvedTableNo,
          floor: String(floor ?? ''),
          localPax: resolvedLocalPax,
          foreignPax: resolvedForeignPax,
          orderType: 'DINING',
          existingInvoiceNo: invoiceNo,
          existingBillItems: existingItems,
        });
        saveCartItems(existingItems);
        router.push('/menu/menu_welcome');
      } catch {
        AppAlert.alert('Bill unavailable', 'Unable to load the selected table bill. Please try again.');
      } finally {
        setContinuing(false);
      }
      return;
    }

    clearCart();
    clearDiningSession();
    useOrderStore.getState().clearLastConfirmedOrder();
    setOrderType('DINING');

    // Menu Card flow: persist the invisible table/pax context, then continue
    // through Welcome → Menu Card. The Cart receives these values later when
    // the user opens the real Dining cart.
    if (menuFlow === '1') {
      setDiningSession({
        groupId: String(groupId ?? ''),
        groupLabel: String(groupLabel ?? floor ?? ''),
        tableName: String(tableName ?? ''),
        tableNo: String(tableName ?? ''),
        floor: String(floor ?? ''),
        localPax: localPaxValue,
        foreignPax: foreignPaxValue,
        orderType: 'DINING',
      });
      router.push('/menu/menu_welcome');
      return;
    }

    router.push({
      pathname: '/Screens/selectitems',
      params: {
        tableName: tableName || '',
        customTable: customTable === '1' ? '1' : '',
        localPax: localPaxValue,
        foreignPax: foreignPaxValue,
        floor: floor || '',
        tableId: tableId || '',
        orderType: 'DINING',
      },
    });
  };

  const parsedTotal = Number(localPax || '0') + Number(foreignPax || '0');
  const totalLabel = /^\d*$/.test(localPax) && /^\d*$/.test(foreignPax) && Number.isSafeInteger(parsedTotal) ? String(parsedTotal) : '—';
  return <OrderSetupForm guests onBack={() => router.back()}>
    <View style={styles.badge}><Text style={{color:C.primary,fontSize:11}}>{String(tableName ?? '').trim() || 'Selected table'}{floor ? ` · ${floor}` : ''}</Text></View>
    <View style={{flexDirection:width>=360 && fontScale<=1.3?'row':'column',gap:13}}>
      <View style={{flex:1,minWidth:0}}><Text style={styles.label}>Local guests</Text><AuthTextInput accessibilityLabel="Local guests" placeholder="0" placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={localPax} onChangeText={setLocalPax} keyboardType="numeric" editable={!continuing} style={styles.input}/></View>
      <View style={{flex:1,minWidth:0}}><Text style={styles.label}>Foreign guests</Text><AuthTextInput accessibilityLabel="Foreign guests" placeholder="0" placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={foreignPax} onChangeText={setForeignPax} keyboardType="numeric" editable={!continuing} style={styles.input}/></View>
    </View>
    <View style={styles.total}><Text style={{color:C.muted,fontSize:11}}>Total guests</Text><Text style={{color:C.text,fontSize:23,fontWeight:'700'}}>{totalLabel}</Text></View>
    <TouchableOpacity accessibilityRole="button" accessibilityState={{disabled:!canContinue||continuing,busy:continuing}} style={[styles.button,(!canContinue||continuing)&&{opacity:0.4}]} disabled={!canContinue||continuing} onPress={() => void handleConfirm()}>
      {continuing ? <ActivityIndicator color={C.onPrimary}/> : <><Text style={styles.buttonText}>Confirm & continue</Text><Text style={styles.buttonText}>→</Text></>}
    </TouchableOpacity>
    <Text style={styles.note}>Continue to the menu when guest details are ready.</Text>
  </OrderSetupForm>;
}

const makeStyles = (C: AuthColors) => StyleSheet.create({
  label: { fontSize:11, fontWeight:'600', color:C.text, marginBottom:9 },
  input: { width:'100%', minHeight:48, borderWidth:1, borderColor:C.border, borderRadius:10, paddingHorizontal:14, paddingVertical:13, backgroundColor:C.canvas, color:C.text, fontSize:13 },
  hint: { fontSize:10, color:C.muted, lineHeight:18, marginTop:8 },
  button: { width:'100%', minHeight:47, padding:14, backgroundColor:C.primary, borderRadius:10, flexDirection:'row', justifyContent:'space-between', alignItems:'center', gap:10, marginTop:23 },
  buttonText: { color:C.onPrimary, fontSize:12, fontWeight:'600', flexShrink:1 },
  note: { fontSize:10, lineHeight:18, color:C.muted, textAlign:'center', marginTop:14 },
  badge: { padding:12, backgroundColor:C.surfaceAlt, borderRadius:10, marginBottom:24 },
  total: { flexDirection:'row', alignItems:'center', justifyContent:'space-between', gap:12, borderTopWidth:1, borderColor:C.border, paddingTop:18, marginTop:22 },
});
