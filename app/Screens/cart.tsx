import { ReadableText as Text, ReadableTextInput as TextInput } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import { useOpenItemEditor } from '../../services/openItemEditor';
import { comboTotal } from '../../services/setMenu';
import { useSetMenuEditor } from '../../services/setMenuEditor';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { default as React, useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Image, Modal, ScrollView, StatusBar, StyleSheet, TouchableOpacity, TouchableWithoutFeedback, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiClient, getCachedOrderDescriptions } from '../../services/api';
import { useAuthStore } from '../../services/authStore';
import { CartItem, useCartStore } from '../../services/cartStore';
import useItemStore from '../../services/itemStore';
import { useOrderStore } from '../../services/orderStore';
import { useMenuSessionStore } from '../../services/menuSessionStore';
import { armCustomerPrompt, disarmCustomerPrompt } from '../../services/customerPromptStore';

type CartDisplayItem = CartItem & {
  isExisting?: boolean;
};

export default function CartScreen() {
  const router = useRouter();
  const {
    tableName,
    customTable,
    tableId,
    tableNo,          // ← extracted so handleConfirm can use it for fromBilling
    localPax,
    foreignPax,
    floor,
    status,
    fromBilling,
    invoiceNo: routeInvoiceNo,
    orderType: routeOrderType, // ← BUG FIX: passed by BillingScreen→selectitems for TA
    contactNumber: routeContactNumber,
    customerName:  routeCustomerName,
    remark:        routeRemark,
    menuCardOrder,
  } = useLocalSearchParams<{
    tableName?: string;
    customTable?: string;
    tableId?: string;
    tableNo?: string;
    localPax?: string;
    foreignPax?: string;
    floor?: string;
    status?: string;
    fromBilling?: string;
    invoiceNo?: string;
    orderType?: string;
    contactNumber?: string;
    customerName?: string;
    remark?: string;
    menuCardOrder?: string;
  }>();

  const isFromBilling = fromBilling === '1';
  const isMenuCardOrder = menuCardOrder === '1';
  const cartStoreOrderType = useCartStore((state) => state.orderType);
  // BUG FIX: when fromBilling, cartStore.orderType may be null (cleared on Add More).
  // Fall back to the route param which BillingScreen passed explicitly.
  const orderType = cartStoreOrderType ?? (routeOrderType as 'TA' | 'DINING' | null) ?? null;
  const customerInfo = useCartStore((state) => state.customerInfo);
  const { width, height, fontScale } = useWindowDimensions();
  const { colors: OperationalColors, isDark } = useAuthTheme();
  const styles = makeStyles(OperationalColors);
  const wide = width >= 700 && fontScale <= 1.3;
  const insets = useSafeAreaInsets();

  const isTablet = width >= 600;
  const isSmall = height < 700;

  const predefinedRemarks = [
    'No Spicy',
    'Extra Spicy',
    'Less Sugar',
    'No Onions',
    'Takeaway',
  ];

  const hPad = width < 360 ? 18 : 25;
  const headerMT = isTablet ? 60 : isSmall ? 12 : 20;
  const titleFs = isTablet ? 32 : isSmall ? 20 : 24;
  const itemTitleFs = 13;
  const priceFs = 11;
  const clearCartFs = 10;
  const remarkFs = 11;
  const qtyFs = 12;
  const qtyBtnSize = 40;
  const btnH = 48;
  const listBottomPad = 15;
  const footerPad = 22;

  const badgeFs = isTablet ? 14 : isSmall ? 11 : 12;
  const badgePadH = isTablet ? 16 : isSmall ? 10 : 12;
  const badgePadV = isTablet ? 8 : isSmall ? 5 : 6;

  const cartItems = useCartStore((state) => state.cartItems);
  const updateQuantityInCart = useCartStore((state) => state.updateQuantity);
  const clearCartInStore = useCartStore((state) => state.clearCart);
  const setCartItemsInStore = useCartStore((state) => state.setCartItems);
  const lastConfirmedOrder = useOrderStore((s) => s.lastConfirmedOrder);

  // ── Existing bill items (read-only) when coming from billing ──────────────
  const existingBillItems = useMemo<CartDisplayItem[]>(() => {
    if (!isFromBilling || !lastConfirmedOrder?.items?.length) return [];

    return lastConfirmedOrder.items.map((item) => ({
      menuItemCode: item.menuItemCode,
      menuItmDes: item.menuItmDes ?? '',
      salesPrice: Number(item.salesPrice ?? 0),
      quantity: Math.max(0, Number(item.quantity ?? 0)),
      itemRemarks: item.itemRemarks ?? '',
      isExisting: true,
    }));
  }, [isFromBilling, lastConfirmedOrder]);

  const confirmedQtyByCode = useMemo(() => {
    const map = new Map<string, number>();
    if (!isFromBilling || !lastConfirmedOrder?.items?.length) return map;

    for (const item of lastConfirmedOrder.items) {
      const code = item.menuItemCode;
      map.set(
        code,
        (map.get(code) ?? 0) + Math.max(0, Number(item.quantity ?? 0)),
      );
    }
    return map;
  }, [isFromBilling, lastConfirmedOrder]);

  // ── Editable (delta) cart items ───────────────────────────────────────────
  const editableCartItems = useMemo<CartDisplayItem[]>(() => {
    if (!isFromBilling) {
      return cartItems.map((item) => ({ ...item, isExisting: false }));
    }

    if (!lastConfirmedOrder?.items?.length) {
      return cartItems.map((item) => ({ ...item, isExisting: false }));
    }

    return cartItems
      .map((item): CartDisplayItem | null => {
        const confirmedQty = confirmedQtyByCode.get(item.menuItemCode) ?? 0;
        const currentQty = Math.max(0, Number(item.quantity ?? 0));
        const deltaQty = currentQty - confirmedQty;

        if (deltaQty <= 0) return null;

        return {
          ...item,
          quantity: deltaQty,
          isExisting: false,
        };
      })
      .filter((item): item is CartDisplayItem => item !== null);
  }, [cartItems, confirmedQtyByCode, isFromBilling, lastConfirmedOrder]);

  // ── Combined display list ─────────────────────────────────────────────────
  const displayCartItems = useMemo<CartDisplayItem[]>(() => {
    if (!isFromBilling) {
      return editableCartItems;
    }

    const seen = new Set<string>();
    const merged: CartDisplayItem[] = [];

    for (const item of [...existingBillItems, ...editableCartItems]) {
      const dedupKey = `${item.menuItemCode}::${item.isExisting ? 'existing' : 'new'}`;
      if (!seen.has(dedupKey)) {
        seen.add(dedupKey);
        merged.push(item);
      }
    }

    return merged;
  }, [editableCartItems, existingBillItems, isFromBilling]);

  // ── Only the new items we actually send to the server ─────────────────────
  const newCartItemsForConfirm = useMemo(
    () => displayCartItems.filter((item) => !item.isExisting),
    [displayCartItems],
  );

  // For add-more confirmations the cart store holds FINAL item quantities
  // (existing bill qty + newly added qty).  The UI displays only the delta, but
  // the backend needs the final quantity so it can update the existing invoice
  // and log the correct difference.
  const confirmCartItemsForPayload = useMemo<CartDisplayItem[]>(() => {
    if (!isFromBilling) return displayCartItems;
    if (!lastConfirmedOrder?.items?.length) {
      return cartItems.map((item) => ({ ...item, isExisting: false }));
    }

    return cartItems
      .filter((item) => {
        const confirmedQty = confirmedQtyByCode.get(item.menuItemCode) ?? 0;
        const currentQty = Math.max(0, Number(item.quantity ?? 0));
        return currentQty > confirmedQty;
      })
      .map((item) => ({ ...item, isExisting: false }));
  }, [cartItems, confirmedQtyByCode, displayCartItems, isFromBilling, lastConfirmedOrder]);

  const currentInvoiceNo = isFromBilling && routeInvoiceNo !== undefined
    ? String(routeInvoiceNo).trim()
    : routeInvoiceNo
    ? String(routeInvoiceNo)
    : lastConfirmedOrder?.invoiceNo
      ? String(lastConfirmedOrder.invoiceNo)
      : null;

  // ── Item store — used to look up Category per cart item ───────────────────
  const storeItems = useItemStore((state) => state.items);

  const categoryByCode = useMemo(() => {
    const map: Record<string, string> = {};
    for (const item of storeItems) {
      const code = String(item.MenuItemCode ?? item.ItemCode ?? '').trim();
      const cat = String(item.Category ?? '').trim();
      if (code && cat) map[code] = cat;
    }
    return map;
  }, [storeItems]);

  const CATEGORY_LABELS: Record<string, string> = {
    F: 'Foods',
    B: 'Beverages',
    S: 'Siga',
    O: 'Others',
  };

  const CATEGORY_ORDER = ['F', 'B', 'S', 'O'];

  type CartSection = { categoryCode: string; label: string; items: CartDisplayItem[] };

  const cartSections = useMemo((): CartSection[] => {
    const buckets: Record<string, CartDisplayItem[]> = {};

    for (const item of displayCartItems) {
      const cat = categoryByCode[item.menuItemCode] ?? 'O';
      if (!buckets[cat]) buckets[cat] = [];
      buckets[cat].push(item);
    }

    const knownOrder = CATEGORY_ORDER.filter((c) => buckets[c]);
    const unknownOrder = Object.keys(buckets)
      .filter((c) => !CATEGORY_ORDER.includes(c))
      .sort();

    return [...knownOrder, ...unknownOrder].map((cat) => ({
      categoryCode: cat,
      label: CATEGORY_LABELS[cat] ?? cat,
      items: buckets[cat],
    }));
  }, [displayCartItems, categoryByCode]);

  const [dropdownVisible, setDropdownVisible] = useState(false);
  const [remarkVisible, setRemarkVisible] = useState(false);
  const [activeRemarkItemId, setActiveRemarkItemId] = useState<string | null>(null);
  const [activeRemarkItemName, setActiveRemarkItemName] = useState('');
  const [remarkDraft, setRemarkDraft] = useState('');
  const [remarksByCode, setRemarksByCode] = useState<Record<string, string>>({});
  const [modalTags, setModalTags] = useState<string[]>([]);
  const [isViewingRemarkPresets, setIsViewingRemarkPresets] = useState(false);
  const [remarkOptions, setRemarkOptions] = useState<string[]>(() =>
    getCachedOrderDescriptions(),
  );
  const [loadingRemarkOptions, setLoadingRemarkOptions] = useState(false);
  const [editingTagIndex, setEditingTagIndex] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);

  const displayTable = tableName ?? tableId ?? 'GF 1';

  const resolvePaxValue = (...values: unknown[]) => {
    for (const value of values) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  };

  // In Add-More/fromBilling flow, route params can occasionally arrive as
  // missing/0.  Prefer the active bill's pax from orderStore so Dining orders
  // do not get overwritten with 0 on confirm.
  const resolvedLocalPax = isFromBilling
    ? resolvePaxValue(lastConfirmedOrder?.lPax, localPax)
    : resolvePaxValue(localPax);
  const resolvedForeignPax = isFromBilling
    ? resolvePaxValue(lastConfirmedOrder?.fPax, foreignPax)
    : resolvePaxValue(foreignPax);

  const displayLocalPax = String(resolvedLocalPax);
  const displayForeignPax = String(resolvedForeignPax);
  const tableInfo = [
    { label: 'Table', value: displayTable },
    { label: 'Floor', value: floor ?? '—' },
    { label: 'Local Pax', value: displayLocalPax },
    { label: 'Foreign Pax', value: displayForeignPax },
    { label: 'Status', value: status ?? 'Active' },
  ];

  const totalItemsCount = displayCartItems.length;
  const currentUser = useAuthStore((state) => state.user);

  useEffect(() => {
    setRemarkOptions(getCachedOrderDescriptions());
  }, []);

  const openRemarkModal = (item: CartItem) => {
    setActiveRemarkItemId(item.menuItemCode);
    setActiveRemarkItemName(item.menuItmDes);
    const existing = (item.itemRemarks ?? remarksByCode[item.menuItemCode] ?? '').trim();
    const parts = existing
      ? existing
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    setModalTags(parts);
    setRemarkDraft('');
    setEditingTagIndex(null);
    setIsViewingRemarkPresets(false);
    setRemarkVisible(true);
  };

  const loadRemarkOptions = async () => {
    setLoadingRemarkOptions(true);
    try {
      const descriptions = await apiClient.getOrderDescriptions();
      if (descriptions.length > 0) {
        setRemarkOptions(descriptions);
      } else {
        setRemarkOptions(predefinedRemarks);
      }
    } catch (error) {
      setRemarkOptions(predefinedRemarks);
    } finally {
      setLoadingRemarkOptions(false);
    }
  };

  const editTag = (tag: string, index: number) => {
    setRemarkDraft(tag);
    setEditingTagIndex(index);
    setModalTags((prev) => prev.filter((_, i) => i !== index));
  };

  const addTag = (tag: string) => {
    const t = String(tag || '').trim();
    if (!t) return;
    setModalTags((prev) => {
      if (editingTagIndex !== null) {
        const next = [...prev];
        const insertAt = Math.max(0, Math.min(editingTagIndex, next.length));
        next.splice(insertAt, 0, t);
        return next;
      }
      return prev.includes(t) ? prev : [...prev, t];
    });
    setRemarkDraft('');
    setEditingTagIndex(null);
    setIsViewingRemarkPresets(false);
  };

  const removeTag = (tag: string) => {
    setModalTags((prev) => {
      const removeIndex = prev.indexOf(tag);
      if (removeIndex === -1) return prev;
      const next = prev.filter((_, i) => i !== removeIndex);
      setEditingTagIndex((current) => {
        if (current === null) return null;
        if (current === removeIndex) return null;
        return current > removeIndex ? current - 1 : current;
      });
      return next;
    });
  };

  const saveRemarks = () => {
    if (!activeRemarkItemId) return;
    const trimmedDraft = remarkDraft.trim();
    const finalTags = [...modalTags];

    if (trimmedDraft) {
      if (editingTagIndex !== null) {
        const insertAt = Math.max(0, Math.min(editingTagIndex, finalTags.length));
        finalTags.splice(insertAt, 0, trimmedDraft);
      } else if (!finalTags.includes(trimmedDraft)) {
        finalTags.push(trimmedDraft);
      }
    }

    const compiled = finalTags.join(', ');
    const currentItem = cartItems.find(
      (item) => item.menuItemCode === activeRemarkItemId,
    );

    if (currentItem) {
      useCartStore.getState().upsertCartItem({
        ...currentItem,
        menuItemCode: currentItem.menuItemCode,
        menuItmDes: currentItem.menuItmDes,
        salesPrice: currentItem.salesPrice,
        quantity: currentItem.quantity,
        itemRemarks: compiled,
      });
    }

    setRemarksByCode((items) => ({
      ...items,
      [activeRemarkItemId]: compiled,
    }));
    setRemarkVisible(false);
    setActiveRemarkItemId(null);
    setActiveRemarkItemName('');
    setEditingTagIndex(null);
    setIsViewingRemarkPresets(false);
  };

  const total = displayCartItems.reduce(
    (sum, item) => sum + item.salesPrice * item.quantity + comboTotal(item.comboSelections),
    0,
  );

  const removeItem = (item: CartItem) => {
    if ((item as CartDisplayItem).isExisting) return;
    updateQuantityInCart(item.menuItemCode, -item.quantity);
    setRemarksByCode((items) => {
      const next = { ...items };
      delete next[item.menuItemCode];
      return next;
    });
  };

  // ── handleConfirm ──────────────────────────────────────────────────────────
  const handleConfirm = async () => {
    // ── Guard: prevent double-tap before React re-renders the disabled button ─
    if (confirming) return;

    if (!displayCartItems || displayCartItems.length === 0) {
      AppAlert.alert('Cart is empty', 'Please add items before confirming.');
      return;
    }

    const isFromBilling = fromBilling === '1';
    const confirmItems = isFromBilling ? confirmCartItemsForPayload : displayCartItems;

    if (isFromBilling && newCartItemsForConfirm.length === 0) {
      router.push({
        pathname: '/Screens/BillingScreen',
        params: {
          tableName: tableName ?? displayTable,
          tableNo: String(lastConfirmedOrder?.tableNo ?? tableNo ?? tableName ?? ''),
          invoiceNo: String(currentInvoiceNo ?? ''),
          localPax: displayLocalPax,
          foreignPax: displayForeignPax,
          floor: floor ?? '',
          status: status ?? '',
          customTable: customTable === '1' ? '1' : '',
        },
      });
      return;
    }

    // No invoice guard here any more. The bill belongs to the table: a bill
    // opened at the POS has no invoice at all, and the server works out which
    // invoice the table's bill carries when the items are written.

    // ── FIX: finalTableNo resolution ──────────────────────────────────────────
    // When fromBilling === '1':
    //   1. Trust lastConfirmedOrder.tableNo (most authoritative — set by the
    //      server and stored in orderStore when the order was first confirmed).
    //   2. Fall back to the route param `tableNo` (passed explicitly by
    //      BillingScreen through selectitems so it survives the nav hop).
    //   3. Last resort: tableName (still a valid table identifier).
    // For TA orders, lastConfirmedOrder.tableNo is '' (empty string) — this
    // is intentional. We must NOT replace '' with displayTable/tableName
    // because the backend validates an empty tableNo for TA orders.
    //
    // When fromBilling !== '1' (normal new-order flow):
    //   TA orders send ''  ; dine-in orders send tableName ?? displayTable.
    const finalTableNo: string = isFromBilling
      ? (
          tableNo !== undefined
            ? String(tableNo)       // server-assigned ('' for TA) / route param from BillingScreen
            : String(tableName ?? '')                 // last resort
        )
      : orderType === 'TA'
        ? ''
        : (tableName ?? displayTable);

    // ── Consolidate duplicate items by menuItemCode ───────────────────────────
    const consolidatedItems = confirmItems.reduce((acc: any[], current: any) => {
      const existing = acc.find(
        (item) => item.menuItemCode === current.menuItemCode,
      );
      if (existing) {
        existing.quantity += current.quantity;
      } else {
        acc.push({ ...current });
      }
      return acc;
    }, []);

    // ── finalOrderType ────────────────────────────────────────────────────────
    const finalOrderType: string = isFromBilling
      ? (lastConfirmedOrder?.orderType ?? 'DI')
      : (orderType ?? 'DI');

    // ── finalTableGrpID ───────────────────────────────────────────────────────
    // TA orders have no tableGrpId — send empty string, never a space.
    const finalTableGrpID: string = isFromBilling
      ? (lastConfirmedOrder?.tableGrpId ?? '')
      : tableId === 'TA-PENDING'
        ? ''
        : (tableId ?? '');

    // ── Build API payload ─────────────────────────────────────────────────────
    const payload = {
      customTable: customTable === '1',
      OrderType: finalOrderType,
      orderType: finalOrderType,
      TableNo: finalTableNo,
      tableNo: finalTableNo,
      tableId: finalTableNo,
      UserID: currentUser?.userName
        ? String(currentUser.userName)
        : currentUser?.userId
          ? String(currentUser.userId)
          : 'SYSTEM',
      userId: currentUser?.userName
        ? String(currentUser.userName)
        : currentUser?.userId
          ? String(currentUser.userId)
          : 'SYSTEM',
      TabelGrpID: finalTableGrpID,
      TableGrpID: finalTableGrpID,
      tableGrpId: finalTableGrpID,
      lPax: resolvedLocalPax,
      fPax: resolvedForeignPax,
      // A hint only - the server resolves which invoice the table's bill
      // carries, so a POS-opened bill with no invoice still appends to it.
      existingInvoiceNo: isFromBilling ? currentInvoiceNo : null,
      mode: isFromBilling ? 'add-more' : 'new',
      // Tell the server this is a brand-new order — do NOT reuse any old open
      // invoice for this table (prevents stale-bill append after app restart).
      comboRequestId: useCartStore.getState().checkoutRequestId,
      forceNewInvoice: !isFromBilling,
      items: consolidatedItems.map((i: any) => ({
        openItm: i.openItm, openItemDes: i.openItemDes,
        menuItmDes: i.menuItmDes,
        setMenu: i.setMenu, comboSelections: i.comboSelections, comboRmks: i.comboRmks,
        ItemCode: i.menuItemCode,
        itemCode: i.menuItemCode,
        QTY: i.quantity,
        quantity: i.quantity,
        SalesPrice: i.salesPrice,
        salesPrice: i.salesPrice,
        ItemRemarks: i.itemRemarks || remarksByCode[i.menuItemCode] || '',
        itemRemarks: i.itemRemarks || remarksByCode[i.menuItemCode] || '',
      })),
      customerDetails:
        finalOrderType === 'TA'
          ? {
              // Fall back to route params if cartStore.customerInfo was cleared
              regTel: customerInfo?.contactNumber || routeContactNumber || '',
              cusName: customerInfo?.customerName || routeCustomerName || '',
              rmks:    customerInfo?.remark       || routeRemark       || '',
            }
          : null,
    };

    // ── Set confirming synchronously so the button disables before the first await
    setConfirming(true);

    try {
      let confirmedServerItems: any[] | null = null;
      let generatedTableNo = lastConfirmedOrder?.tableNo;
      let finalInvoiceNo = currentInvoiceNo;

      const isPending = !generatedTableNo || generatedTableNo === 'TA-PENDING';

      // For add-more (isFromBilling), only call confirmCart when there are
      // actual new items in the payload — avoids duplicate-key errors caused
      // by re-entering the cart without adding anything new.
      const shouldCallApi = isPending || (isFromBilling && confirmCartItemsForPayload.length > 0);

      if (shouldCallApi) {
        const res = await apiClient.confirmCart(payload as any);

        if (res.ok || (res.data && res.data.ok)) {
          if (Array.isArray(res.data?.data?.billItems)) confirmedServerItems = res.data.data.billItems;
          generatedTableNo =
            res.data?.data?.tableNo ||
            res.data?.data?.TableNo ||
            generatedTableNo;

          finalInvoiceNo =
            res.data?.data?.invoiceNo ||
            res.data?.data?.InvoiceNo ||
            res.data?.invoiceNo ||
            currentInvoiceNo;
        } else {
          const serverMsg =
            res.data && (res.data.message || JSON.stringify(res.data));
          AppAlert.alert('Error', serverMsg || 'Failed to save order');
          return;
        }
      }

      if (!isFromBilling) {
        const currentNewItems = (payload.items as any[]).map((it) => {
          const code = it.ItemCode || it.itemCode;
          const source = confirmItems.find((c) => c.menuItemCode === code);
          return {
            ...it,
            salesPrice: source?.salesPrice ?? 0,
            menuItmDes: source?.menuItmDes ?? '',
            // The POS lock belongs to the line, not to the screen showing it.
            billSource: source?.billSource,
            readOnly: source?.readOnly === true,
            lockedQty: Number(source?.lockedQty ?? 0) || 0,
            posQty: Number(source?.posQty ?? 0) || 0,
          };
        });

        (useOrderStore.getState() as any).setLastConfirmedOrder({
          ...payload,
          tableNo: generatedTableNo ?? '',
          items: confirmedServerItems ?? currentNewItems,
          createdAt: lastConfirmedOrder?.createdAt ?? new Date().toISOString(),
          invoiceNo: finalInvoiceNo,
        });
      }

      // The Menu Card handoff is now safely stored as a real Dining bill.
      // Remove only its persisted table/pax/cart snapshot so Dashboard → Menu
      // Card cannot later resume and submit the same customer order again.
      if (isMenuCardOrder) {
        useMenuSessionStore.getState().clearDiningSession();
      }

      // Ask for the customer details on the bill screen that is about to open -
      // armed here, spent once there. A bill opened by hand from the list never
      // arms this, so it never raises the popup.
      armCustomerPrompt(generatedTableNo, finalInvoiceNo);

      router.push({
        pathname: '/Screens/BillingScreen',
        params: {
          tableName: tableName ?? displayTable,
          tableNo: generatedTableNo,
          invoiceNo: finalInvoiceNo || '',
          localPax: displayLocalPax,
          foreignPax: displayForeignPax,
          floor: floor ?? '',
          status: status ?? '',
          fromBilling: isFromBilling ? '1' : undefined,
          fromCart: isFromBilling ? '1' : undefined,
          forceRefresh: Date.now().toString(),
          customTable: customTable === '1' ? '1' : '',
        },
      });
    } catch (error) {
      console.error('confirmCart exception', error);
      // Nothing was saved, so nothing should be asked when the steward next
      // opens a bill - not even this one.
      disarmCustomerPrompt();
      AppAlert.alert('Error', 'Failed to save order');
    } finally {
      setConfirming(false);
    }
  };

  const decrementItem = (item: CartItem) => {
    if (item.quantity <= 1) {
      removeItem(item);
      return;
    }
    updateQuantityInCart(item.menuItemCode, -1);
  };

  const incrementItem = (item: CartItem) => {
    updateQuantityInCart(item.menuItemCode, 1);
  };

  const renderItem = ({
    item,
    itemKey,
  }: {
    item: CartDisplayItem;
    itemKey: string;
  }) => {
    const itemTotal = item.salesPrice * item.quantity + comboTotal(item.comboSelections);
    const remarkText = (
      item.itemRemarks ||
      remarksByCode[item.menuItemCode] ||
      ''
    ).trim();
    const isReadOnly = Boolean(item.isExisting);
    const isNewFromBilling = isFromBilling && !isReadOnly;

    return (
      <View
        key={itemKey}
        style={[
          styles.itemContainer,
          isReadOnly && styles.itemContainerReadOnly,
          isNewFromBilling && styles.itemContainerNew,
        ]}
      >
        {isReadOnly && <Text style={{fontSize:8,letterSpacing:1,color:OperationalColors.muted,marginBottom:10}}>CONFIRMED · LOCKED</Text>}
        <View style={styles.itemHeader}>
          <View
            style={{
              flex: 1,
              flexDirection: 'row',
              alignItems: 'center',
              flexShrink: 1,
              minWidth: 0,
              marginRight: 8,
              gap: 6,
            }}
          >
            <Text
              style={[
                styles.itemName,
                { fontSize: itemTitleFs, flex: 1 },
                isReadOnly && styles.itemNameReadOnly,
              ]}
            >
              {item.menuItmDes}
            </Text>
            {isNewFromBilling && (
              <View style={styles.newBadge}>
                <Text style={styles.newBadgeText}>NEW</Text>
              </View>
            )}
          </View>
          <TouchableOpacity
            onPress={() => removeItem(item)}
            disabled={isReadOnly}
          >
            <Ionicons
              name="trash-outline"
              size={isTablet ? 28 : 22}
              color={OperationalColors.muted}
            />
          </TouchableOpacity>
        </View>

        <Text
          style={[
            styles.itemPrice,
            { fontSize: priceFs },
            isReadOnly && styles.itemPriceReadOnly,
          ]}
        >
          Lkr {item.salesPrice.toFixed(2)} × {item.quantity} = Lkr{' '}
          {(item.salesPrice * item.quantity).toFixed(2)}
        </Text>

        {item.openItm === 'Y' && <View style={{ paddingVertical: 8 }}><Text style={{ color: OperationalColors.primary, fontWeight: '700' }}>OPEN ITEM</Text>{!isReadOnly && <TouchableOpacity style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => useOpenItemEditor.getState().open(item)}><Text style={{color:OperationalColors.primary}}>Edit name / price / remarks →</Text></TouchableOpacity>}</View>}
        {item.setMenu && <View style={{ paddingVertical: 10 }}>
          <Text style={{ color: OperationalColors.primary, fontWeight: '700' }}>SET MENU · {item.quantity} plates</Text>
          {(item.comboSelections ?? []).map(c => <Text key={c.lineId} style={{ paddingTop: 7, color:OperationalColors.text }}>Plate {c.plateNumber} · {c.description} × 1 · LKR {c.salesPrice.toFixed(2)}</Text>)}
          <Text style={{ fontSize: 12, paddingTop: 10, color:OperationalColors.text }}>Addons total: LKR {comboTotal(item.comboSelections).toFixed(2)}</Text>
          <Text style={{ color:OperationalColors.text, fontSize: 12, paddingTop: 5, fontWeight: '700' }}>Set menu + addons: LKR {itemTotal.toFixed(2)}</Text>
          {!!item.comboRmks && <Text style={{ fontSize: 12, paddingTop: 8, color:OperationalColors.text }}>Combo note: {item.comboRmks}</Text>}
          {!isReadOnly && <TouchableOpacity style={{ minHeight: 44, justifyContent: 'center' }} onPress={() => useSetMenuEditor.getState().open(item)}><Text style={{ color: OperationalColors.primary }}>Edit plates / combos →</Text></TouchableOpacity>}
        </View>}
        {!!remarkText && (
          <TouchableOpacity
            style={styles.itemRemarkBlock}
            activeOpacity={0.8}
            onPress={() => (!isReadOnly ? openRemarkModal(item) : undefined)}
            disabled={isReadOnly}
          >
            <Text
              style={[
                styles.remarkPreview,
                { fontSize: remarkFs - 1 },
                isReadOnly && styles.remarkPreviewReadOnly,
              ]}
              numberOfLines={2}
            >
              {remarkText}
            </Text>
          </TouchableOpacity>
        )}

        <View style={styles.itemFooter}>
          <TouchableOpacity
            style={styles.remarkBtn}
            onPress={() => (!isReadOnly ? openRemarkModal(item) : undefined)}
            disabled={isReadOnly}
          >
            <Text
              style={[
                styles.remarkText,
                { fontSize: remarkFs },
                isReadOnly && styles.remarkTextReadOnly,
              ]}
            >
              {remarkText ? 'Edit Order Remark' : 'Add Order Remark'}
            </Text>
          </TouchableOpacity>

          <View style={styles.quantityContainer}>
            <TouchableOpacity
              style={[
                styles.qtyBtn,
                {
                  width: qtyBtnSize,
                  height: qtyBtnSize,
                  borderRadius: qtyBtnSize / 2,
                },
                isReadOnly && styles.qtyBtnDisabled,
              ]}
              disabled={isReadOnly}
              onPress={() => decrementItem(item)}
            >
              <Text
                style={[styles.qtyText, isReadOnly && styles.qtyTextDisabled]}
              >
                -
              </Text>
            </TouchableOpacity>
            <Text
              style={[
                styles.qtyValue,
                { fontSize: qtyFs },
                isReadOnly && styles.qtyValueReadOnly,
              ]}
            >
              {item.quantity}
            </Text>
            <TouchableOpacity
              style={[
                styles.qtyBtn,
                {
                  width: qtyBtnSize,
                  height: qtyBtnSize,
                  borderRadius: qtyBtnSize / 2,
                },
                isReadOnly && styles.qtyBtnDisabled,
              ]}
              disabled={isReadOnly}
              onPress={() => incrementItem(item)}
            >
              <Text
                style={[styles.qtyText, isReadOnly && styles.qtyTextDisabled]}
              >
                +
              </Text>
            </TouchableOpacity>
          </View>
        </View>
        <View style={styles.divider} />
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar backgroundColor={OperationalColors.canvas} barStyle={isDark?'light-content':'dark-content'}/>
      <View style={{paddingHorizontal:hPad,paddingTop:17,paddingBottom:12}}>
        <View style={{flexDirection:'row',alignItems:'center',gap:12}}><TouchableOpacity accessibilityLabel="Back" onPress={() => router.back()} style={styles.backButtonAbsolute}><Ionicons name="arrow-back" size={21} color={OperationalColors.primary}/></TouchableOpacity><Text style={{fontSize:9,letterSpacing:1.6,color:OperationalColors.muted}}>ORDER TAKING · REVIEW</Text></View>
        <Text style={styles.headerTitle}>Your order.</Text><Text style={{color:OperationalColors.muted,fontSize:12,lineHeight:20,marginTop:8}}>Review items and guest details before confirming.</Text>
        <TouchableOpacity style={styles.tableBadge} onPress={() => setDropdownVisible(true)}><View style={{flex:1}}><Text style={{color:OperationalColors.primary,fontSize:12,fontWeight:'700'}}>{displayTable}</Text><Text style={{fontSize:10,color:OperationalColors.muted,marginTop:5}}>{floor || 'Dining'} · {displayLocalPax} local · {displayForeignPax} foreign</Text></View><Text style={{fontSize:10,color:OperationalColors.primary}}>Details ⌄</Text></TouchableOpacity>
      </View>

      {/* TABLE INFO MODAL */}
      <Modal
        visible={dropdownVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setDropdownVisible(false)}
      >
        <TouchableWithoutFeedback onPress={() => setDropdownVisible(false)}>
          <View style={styles.modalOverlay}>
            <TouchableWithoutFeedback>
              <View
                style={[
                  styles.dropdown,
                  {
                    right: hPad,
                    top: headerMT + 70,
                    minWidth: isTablet ? 240 : 200,
                  },
                ]}
              >
                <View style={styles.dropdownHeader}>
                  <Text
                    style={[
                      styles.dropdownTitle,
                      { fontSize: isTablet ? 16 : 14 },
                    ]}
                  >
                    Table Info
                  </Text>
                  <TouchableOpacity onPress={() => setDropdownVisible(false)}>
                    <Text
                      style={[
                        styles.dropdownClose,
                        { fontSize: isTablet ? 16 : 14 },
                      ]}
                    >
                      ✕
                    </Text>
                  </TouchableOpacity>
                </View>

                <View style={styles.ddDivider} />

                {tableInfo.map((info, i) => (
                  <View key={i} style={styles.dropdownRow}>
                    <Text
                      style={[
                        styles.dropdownLabel,
                        { fontSize: isTablet ? 14 : 13 },
                      ]}
                    >
                      {info.label}
                    </Text>
                    <Text
                      style={[
                        styles.dropdownValue,
                        { fontSize: isTablet ? 14 : 13 },
                      ]}
                    >
                      {info.value}
                    </Text>
                  </View>
                ))}

                <View style={styles.ddDivider} />

                <TouchableOpacity
                  style={[
                    styles.changeTableBtn,
                    { paddingVertical: isTablet ? 12 : 10 },
                  ]}
                  onPress={() => {
                    setDropdownVisible(false);
                    if (orderType === 'TA') {
                      router.push('/Screens/operation');
                    } else {
                      clearCartInStore();
                      setRemarksByCode({});
                      router.push('/Screens/tableselection');
                    }
                  }}
                >
                  <Text
                    style={[
                      styles.changeTableText,
                      { fontSize: isTablet ? 14 : 13 },
                    ]}
                  >
                    {orderType === 'TA' ? 'Change Order' : 'Change Table'}
                  </Text>
                </TouchableOpacity>
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {/* ORDER REMARK OVERLAY */}
      <Modal
        visible={remarkVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setRemarkVisible(false)}
      >
        <TouchableWithoutFeedback onPress={() => setRemarkVisible(false)}>
          <View style={styles.remarkModalOverlay}>
            <TouchableWithoutFeedback>
              <View style={styles.remarkCard}>
                {!isViewingRemarkPresets ? (
                  <>
                    <View style={styles.remarkCardHeader}>
                      <Text style={styles.remarkCardHeaderTitle}>
                        Order Remark
                      </Text>
                      <TouchableOpacity
                        onPress={() => setRemarkVisible(false)}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="close" size={22} color={OperationalColors.text} />
                      </TouchableOpacity>
                    </View>

                    <View style={styles.remarkCardBody}>
                      <ScrollView
                        showsVerticalScrollIndicator
                        contentContainerStyle={styles.remarkCardContent}
                        style={styles.remarkScrollArea}
                      >
                        <View style={styles.tagsWrap}>
                          {modalTags.map((t, index) => (
                            <View key={`${t}-${index}`} style={styles.tagBadge}>
                              <TouchableOpacity
                                onPress={() => editTag(t, index)}
                                style={styles.tagLabelBtn}
                                activeOpacity={0.75}
                              >
                                <Text style={styles.tagText}>{t}</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                onPress={() => removeTag(t)}
                                style={styles.tagClose}
                              >
                                <Ionicons
                                  name="close"
                                  size={14}
                                  color={OperationalColors.onPrimary}
                                />
                              </TouchableOpacity>
                            </View>
                          ))}
                        </View>

                        <View style={styles.remarkInputRow}>
                          <View style={styles.remarkInputShell}>
                            <TextInput
                              value={remarkDraft}
                              onChangeText={setRemarkDraft}
                              placeholder="Type custom remark"
                              placeholderTextColor="rgba(0,0,0,0.5)"
                              style={styles.remarkInput}
                            />
                            <TouchableOpacity
                              onPress={() => setIsViewingRemarkPresets(true)}
                              style={styles.remarkDropdownIconBtn}
                              activeOpacity={0.8}
                            >
                              <Ionicons
                                name="chevron-down"
                                size={20}
                                color={OperationalColors.primary}
                              />
                            </TouchableOpacity>
                          </View>

                          <TouchableOpacity
                            style={styles.addTagBtn}
                            onPress={() => addTag(remarkDraft)}
                          >
                            <Text style={styles.addTagText}>Add Tag</Text>
                          </TouchableOpacity>
                        </View>
                      </ScrollView>

                      <TouchableOpacity
                        style={styles.saveRemarkBtn}
                        onPress={saveRemarks}
                        activeOpacity={0.85}
                      >
                        <Text style={styles.saveRemarkText}>Save Remarks</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <>
                    <View style={styles.remarkCardHeader}>
                      <TouchableOpacity
                        onPress={() => setIsViewingRemarkPresets(false)}
                        activeOpacity={0.8}
                        style={styles.remarkHeaderIconBtn}
                      >
                        <Ionicons name="arrow-back" size={22} color={OperationalColors.text} />
                      </TouchableOpacity>
                      <Text style={styles.remarkCardHeaderTitle}>
                        Select Preset Remark
                      </Text>
                      <TouchableOpacity
                        onPress={() => setRemarkVisible(false)}
                        activeOpacity={0.8}
                        style={styles.remarkHeaderIconBtn}
                      >
                        <Ionicons name="close" size={22} color={OperationalColors.text} />
                      </TouchableOpacity>
                    </View>

                    <View style={styles.presetsDivider} />

                    {loadingRemarkOptions ? (
                      <View style={styles.presetsLoaderWrap}>
                        <ActivityIndicator size="small" color={OperationalColors.primary} />
                      </View>
                    ) : (
                      <ScrollView
                        showsVerticalScrollIndicator
                        contentContainerStyle={styles.presetsListContent}
                      >
                        {remarkOptions.map((r, idx) => (
                          <TouchableOpacity
                            key={`${r}-${idx}`}
                            style={styles.presetsRow}
                            onPress={() => addTag(r)}
                          >
                            <Text style={styles.presetsRowText}>{r}</Text>
                          </TouchableOpacity>
                        ))}
                      </ScrollView>
                    )}
                  </>
                )}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      <ScrollView style={{flex:1}} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingHorizontal:hPad,paddingBottom:24}}>
      <View style={{width:'100%',maxWidth:1100,alignSelf:'center',flexDirection:wide?'row':'column',gap:wide?24:20,alignItems:'flex-start'}}>
      <View style={{flex:wide?1.4:undefined,width:wide?undefined:'100%',minWidth:0}}>
      {/* ITEMS COUNT & CLEAR CART */}
      <View style={[styles.actionHeaderRow, { paddingHorizontal: 0 }]}>
        <Text style={[styles.itemsCountText, { fontSize: clearCartFs + 1 }]}>
          Items: {totalItemsCount}
        </Text>
        <TouchableOpacity
          style={styles.clearCartBtn}
          onPress={() => {
            if (isFromBilling && lastConfirmedOrder?.items?.length) {
              setCartItemsInStore(
                lastConfirmedOrder.items.map((item) => ({
                  menuItemCode: item.menuItemCode,
                  menuItmDes: item.menuItmDes ?? '',
                  salesPrice: Number(item.salesPrice ?? 0) || 0,
                  quantity: Math.max(0, Number(item.quantity ?? 0) || 0),
                  itemRemarks: item.itemRemarks ?? '',
                })),
              );
            } else {
              clearCartInStore();
            }
            setRemarksByCode({});
          }}
        >
          <Text style={[styles.clearCartText, { fontSize: clearCartFs }]}>
            Clear Cart
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.listContent}>
        {displayCartItems.length === 0 ? (
          <View style={styles.emptyContainer}>
            <Text style={styles.emptyText}>Your cart is empty</Text>
          </View>
        ) : (
          <>
            {cartSections.map((section, sectionIndex) => (
              <View key={section.categoryCode ?? `section-${sectionIndex}`}>
                <View style={styles.sectionHeader}>
                  <Text style={styles.sectionHeaderText}>{section.label}</Text>
                  <View style={styles.sectionHeaderLine} />
                </View>

                {section.items.map((item, itemIndex) => {
                  const itemKey = item.menuItemCode
                    ? `${item.menuItemCode}-${item.isExisting ? 'ex' : 'new'}-${itemIndex}`
                    : `item-${itemIndex}`;
                  return renderItem({ item, itemKey });
                })}
              </View>
            ))}

            {/* Add More button */}
            <View style={styles.addMoreWrap}>
              <TouchableOpacity
                style={styles.addMoreBtn}
                activeOpacity={0.85}
                onPress={() =>
                  router.push({
                    pathname: '/Screens/selectitems',
                    params: {
                      tableName: tableName ?? displayTable,
                      // ── FIX: pass tableNo through so it survives the nav hop ──
                      tableNo: tableNo ?? lastConfirmedOrder?.tableNo ?? '',
                      localPax: displayLocalPax,
                      foreignPax: displayForeignPax,
                      floor: floor ?? '',
                      status: status ?? '',
                      customTable: customTable === '1' ? '1' : '',
                      invoiceNo: currentInvoiceNo ?? '',
                      fromBilling: isFromBilling ? '1' : undefined,
                      orderType: String(orderType ?? lastConfirmedOrder?.orderType ?? 'DI'),
                    },
                  })
                }
              >
                <Text style={styles.addMoreText}>Add More</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </View>
      </View>

      {/* FOOTER */}
      <View style={[styles.footer, { padding: footerPad, flex:wide?1:undefined, width:wide?undefined:'100%',minWidth:0 }]}><Text style={{fontSize:9,letterSpacing:1.4,color:OperationalColors.muted,marginBottom:20}}>ORDER SUMMARY</Text><View style={{flexDirection:'row',justifyContent:'space-between',marginBottom:20}}><Text style={{fontSize:11,color:OperationalColors.muted}}>Items</Text><Text style={{fontSize:12,color:OperationalColors.text}}>{totalItemsCount}</Text></View>
        <View style={styles.totalRow}>
          <Text style={[styles.totalLabel, { fontSize: 14 }]}>
            Gross Total (Lkr)
          </Text>
          <Text style={[styles.totalValue, { fontSize: 14 }]}>
            {total.toFixed(2)}
          </Text>
        </View>
        <TouchableOpacity
          style={[styles.confirmBtn, { height: btnH }]}
          onPress={handleConfirm}
          activeOpacity={0.85}
          disabled={confirming}
        >
          {confirming ? (
            <ActivityIndicator size="small" color={OperationalColors.onPrimary} />
          ) : (
            <>
              <Text
                style={[
                  styles.confirmText,
                  { fontSize: 12 },
                ]}
              >
                Confirm order
              </Text>
              <Ionicons
                name="checkmark-circle-outline"
                size={isTablet ? 28 : 24}
                color={OperationalColors.onPrimary}
                style={{ marginLeft: 8 }}
              />
            </>
          )}
        </TouchableOpacity>
        <Text style={{fontSize:10,lineHeight:18,color:OperationalColors.muted,marginTop:14}}>Gross item total only. This is not a payment or settlement screen.</Text>
      </View>
      </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const makeStyles = (OperationalColors: AuthColors) => StyleSheet.create({


  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
    position: 'relative',
  },




  tableBadgeText: { color: OperationalColors.text, fontWeight: '600' },
  dropdownArrow: {
    width: 0,
    height: 0,
    borderLeftWidth: 4,
    borderRightWidth: 4,
    borderTopWidth: 5,
    borderStyle: 'solid',
    backgroundColor: 'transparent',
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: OperationalColors.text,
  },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' },
  dropdown: {
    position: 'absolute',
    backgroundColor: OperationalColors.canvas,
    borderRadius: 14,
    paddingVertical: 8,
    elevation: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.15,
    shadowRadius: 8,
  },
  dropdownHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  dropdownTitle: { fontWeight: '700', color: OperationalColors.primary },
  dropdownClose: { color: OperationalColors.muted, fontWeight: '600' },
  ddDivider: { height: 1, backgroundColor: OperationalColors.surfaceAlt, marginVertical: 4 },
  dropdownRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  dropdownLabel: { color: OperationalColors.muted, fontWeight: '500' },
  dropdownValue: { color: OperationalColors.text, fontWeight: '700' },
  changeTableBtn: {
    marginHorizontal: 12,
    marginTop: 4,
    marginBottom: 6,
    backgroundColor: OperationalColors.primary,
    borderRadius: 10,
    alignItems: 'center',
  },
  changeTableText: { color: OperationalColors.onPrimary, fontWeight: '700' },



  clearCartBtn: { alignSelf: 'flex-end' },



  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 60,
  },
  emptyText: { color: OperationalColors.disabled, fontSize: 16, fontWeight: '500' },
  addMoreWrap: { marginTop: 8, marginBottom: 4 },






  newBadge: {
    backgroundColor: OperationalColors.primary,
    borderRadius: 6,
    paddingHorizontal: 7,
    paddingVertical: 2,
    flexShrink: 0,
  },
  newBadgeText: {
    color: OperationalColors.onPrimary,
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  itemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
  },




  itemRemarkBlock: { marginTop: 6, alignSelf: 'stretch' },

  remarkBtn: { flexShrink: 1 },

  remarkTextReadOnly: { color: OperationalColors.muted },
  remarkPreview: {
    color: OperationalColors.muted,
    fontSize: 12,
    maxWidth: '100%',
    textAlign: 'left',
  },
  remarkPreviewReadOnly: { color: OperationalColors.muted },
  quantityContainer: { flexDirection: 'row', alignItems: 'center', gap: 15 },

  qtyBtnDisabled: { borderColor: OperationalColors.border, backgroundColor: OperationalColors.canvas },

  qtyTextDisabled: { color: OperationalColors.muted },











  remarkModalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  remarkCard: {
    width: '90%',
    maxWidth: 560,
    height: 320,
    borderRadius: 20,
    backgroundColor: OperationalColors.canvas,
    padding: 16,
    overflow: 'hidden',
    elevation: 18,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.22,
    shadowRadius: 16,
  },
  remarkCardHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  remarkCardHeaderTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: OperationalColors.text,
    flex: 1,
    textAlign: 'center',
  },
  remarkHeaderIconBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  remarkCardBody: { flex: 1 },
  remarkScrollArea: { flex: 1 },
  remarkCardContent: { paddingBottom: 4 },
  presetsDivider: { height: 1, backgroundColor: OperationalColors.border, marginBottom: 8 },
  presetsLoaderWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 18,
  },
  remarkInput: {
    height: 48,
    paddingHorizontal: 12,
    fontSize: 16,
    color: OperationalColors.text,
    textAlignVertical: 'center',
    flex: 1,
  },
  saveRemarkBtn: {
    marginTop: 14,
    height: 48,
    borderRadius: 8,
    backgroundColor: OperationalColors.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveRemarkText: { color: OperationalColors.onPrimary, fontSize: 16, fontWeight: '600' },
  tagsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  tagBadge: {
    backgroundColor: OperationalColors.primary,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 16,
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: 8,
    marginBottom: 8,
  },
  tagLabelBtn: { paddingRight: 4 },
  tagText: { color: OperationalColors.onPrimary, fontSize: 13, marginRight: 6 },
  tagClose: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: 'rgba(0,0,0,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  remarkInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 2,
  },
  remarkInputShell: { flex: 1, position: 'relative' },
  remarkDropdownIconBtn: {
    position: 'absolute',
    right: 8,
    top: 0,
    bottom: 0,
    width: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  addTagBtn: {
    backgroundColor: OperationalColors.primary,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
  },
  addTagText: { color: OperationalColors.onPrimary, fontWeight: '700' },
  presetsListContent: { paddingVertical: 2 },
  presetsRow: {
    paddingVertical: 12,
    borderBottomWidth: 1,
    borderBottomColor: OperationalColors.surfaceAlt,
  },
  presetsRowText: { color: OperationalColors.primary, fontWeight: '600' },

  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 22,
    marginBottom: 4,
  },


  ...{
    container: { flex:1,backgroundColor:OperationalColors.canvas },
    headerTitle: { fontSize:29,fontWeight:'700' as const,letterSpacing:-1,color:OperationalColors.text,marginTop:22 },
    backButtonAbsolute: { width:40,minHeight:44,borderWidth:1,borderColor:OperationalColors.border,backgroundColor:OperationalColors.surface,borderRadius:12,alignItems:'center' as const,justifyContent:'center' as const },
    tableBadge: { flexDirection:'row' as const,gap:12,alignItems:'center' as const,borderWidth:1,borderColor:OperationalColors.border,backgroundColor:OperationalColors.surface,borderRadius:12,padding:14,marginTop:18 },
    actionHeaderRow: { flexDirection:'row' as const,justifyContent:'space-between' as const,alignItems:'center' as const,marginTop:4,marginBottom:14 },
    itemsCountText: { fontSize:10,letterSpacing:1,color:OperationalColors.muted },
    clearCartText: { fontSize:10,color:OperationalColors.primary },
    listContent: { paddingBottom:10 },
    itemContainer: { backgroundColor:OperationalColors.surface,borderWidth:1,borderColor:OperationalColors.border,borderRadius:16,padding:17,marginBottom:13 },
    itemContainerReadOnly: { backgroundColor:OperationalColors.surfaceAlt },
    itemContainerNew: { borderColor:OperationalColors.primary },
    itemName: { fontSize:13,fontWeight:'600' as const,color:OperationalColors.text },
    itemNameReadOnly: { color:OperationalColors.text },
    itemPrice: { fontSize:11,color:OperationalColors.muted,marginTop:10 },
    itemPriceReadOnly: { color:OperationalColors.muted },
    itemFooter: { flexDirection:'row' as const,flexWrap:'wrap' as const,justifyContent:'space-between' as const,alignItems:'center' as const,gap:12,marginTop:16 },
    remarkText: { color:OperationalColors.primary,fontSize:11 },
    qtyBtn: { backgroundColor:OperationalColors.surfaceAlt,alignItems:'center' as const,justifyContent:'center' as const },
    qtyText: { color:OperationalColors.primary,fontSize:18 },
    qtyValue: { color:OperationalColors.text,fontSize:12 },
    qtyValueReadOnly: { color:OperationalColors.muted },
    footer: { backgroundColor:OperationalColors.surface,borderWidth:1,borderColor:OperationalColors.border,borderRadius:17 },
    totalRow: { flexDirection:'row' as const,flexWrap:'wrap' as const,gap:12,alignItems:'center' as const,justifyContent:'space-between' as const,marginBottom:22 },
    totalLabel: { color:OperationalColors.muted,fontSize:12 },
    totalValue: { color:OperationalColors.text,fontSize:22,fontWeight:'700' as const },
    confirmBtn: { borderRadius:10,backgroundColor:OperationalColors.primary,flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'center' as const,minHeight:48 },
    confirmText: { color:OperationalColors.onPrimary,fontSize:12,fontWeight:'600' as const },
    addMoreBtn: { minHeight:46,borderWidth:1,borderStyle:'dashed' as const,borderColor:OperationalColors.border,borderRadius:11,alignItems:'center' as const,justifyContent:'center' as const },
    addMoreText: { color:OperationalColors.primary,fontSize:11 },
    divider: { height:0 },
    sectionHeaderText: { color:OperationalColors.muted,fontSize:9,letterSpacing:1,flexShrink:1 },
    sectionHeaderLine: { height:1,backgroundColor:OperationalColors.border,flex:1 },
  },
});
