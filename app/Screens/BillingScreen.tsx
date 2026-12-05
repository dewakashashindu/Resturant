import { ReadableText as Text, ReadableTextInput as TextInput } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Alert, BackHandler, Image, Modal, ScrollView, StatusBar, StyleSheet, TouchableOpacity, TouchableWithoutFeedback, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiClient } from '../../services/api';
import { useAuthStore } from '../../services/authStore';
import { CartItem, useCartStore } from '../../services/cartStore';
import useItemStore from '../../services/itemStore';
import { useOrderStore } from '../../services/orderStore';
import { performLogout } from '../../services/sessionActions';
import { useAppSettingsStore } from '../../services/appSettings';
import { consumeCustomerPrompt } from '../../services/customerPromptStore';
import BillPrintPreview from '../../components/BillPrintPreview';
import { exportBillPdf, validatePdfPreferences } from '../../services/billPdf';
import { BillReceipt, validateBillReceipt } from '../../services/billReceipt';
import { PrinterPreferences, readPrinterPreferences, validatePrinterPreferences } from '../../services/printerPreferences';
import { androidPrinterAvailable, printAndroidBill } from '../../services/androidPrinter';


// ─── Types ────────────────────────────────────────────────────────────────────
type VoidPresetItem = {
  VoidRmkId?: string | number;
  VoidDescription?: string;
};

// ─── Static data (outside component — never recreated) ────────────────────────
const VOID_REMARK_PRESETS = [
  'No Spicy',
  'Extra Spicy',
  'Less Spicy',
  'No Onion',
  'No Garlic',
  'Take Away',
];

const isConfirmedOpenItem = (item: any) => item?.openItm === 'Y' || useItemStore.getState().items.some(c => String(c.MenuItemCode ?? c.MenuItmId ?? '').trim() === String(item?.menuItemCode ?? '').trim() && ['1','true','y'].includes(String(c.AskForPrice ?? '').toLowerCase()));

// ─── Component ────────────────────────────────────────────────────────────────
export default function BillingScreen() {
  const router = useRouter();
  const {
    tableName,
    tableNo,
    localPax,
    foreignPax,
    floor,
    invoiceNo: routeInvoiceNo,
    fromCart,
    billFingerprint: routeBillFingerprint,
    forceRefresh,
    customTable,
  } = useLocalSearchParams<{
    tableName?: string;
    tableNo?: string;
    localPax?: string;
    foreignPax?: string;
    floor?: string;
    invoiceNo?: string;
    fromBilling?: string;
    fromCart?: string;
    billFingerprint?: string;
    forceRefresh?: string;
    customTable?: string;
  }>();

  const { width, height } = useWindowDimensions();
  const { colors: OperationalColors, isDark } = useAuthTheme();
  const insets = useSafeAreaInsets();
  const s = getDynamicStyles(width - insets.left - insets.right, height, insets.bottom, OperationalColors);

  // ── Zustand stores ─────────────────────────────────────────────────────────
  const cartItems = useCartStore((state) => state.cartItems);
  const updateQuantityInCart = useCartStore((state) => state.updateQuantity);
  const setCartItemsInStore = useCartStore((state) => state.setCartItems);

  const lastConfirmedOrder = useOrderStore((state) => state.lastConfirmedOrder);

  // How much of each dish the POS already holds, per item code, taken from
  // Tbl_HoldUps. It is declared here because the rows below are built with it -
  // reading it from further down the component would run before it exists.
  const [posLockByCode, setPosLockByCode] = useState<Record<string, number>>({});

  const displayedItems = useMemo(() => {
    // A missing or half-hydrated store must never take the screen down: both
    // lists are checked before they are read, and empty rows are dropped.
    const orderItems: any[] = Array.isArray(lastConfirmedOrder?.items)
      ? lastConfirmedOrder.items
      : [];
    const cartList: any[] = Array.isArray(cartItems) ? cartItems : [];

    const source: any[] = orderItems.length
      ? orderItems.filter(Boolean).map((it) => ({
          ...it,
          menuItemCode: it.menuItemCode,
          menuItmDes: it.menuItmDes ?? '',
          salesPrice: it.salesPrice ?? 0,
          quantity: it.quantity,
          itemRemarks: it.itemRemarks ?? '',
          billSource: it.billSource,
          readOnly: it.readOnly,
          lockedQty: it.lockedQty,
          posQty: it.posQty,
        }))
      : cartList.filter(Boolean);

    // Every line is editable now, the POS lines too. How much of a line the POS
    // already holds is kept only so the screen can show it, never to block it.
    return source
      .filter((item) => item && typeof item === 'object')
      .map((item) => {
        const code = String(item.menuItemCode ?? '').trim();
        const posQty = Math.max(
          Number(item.posQty ?? 0) || 0,
          Number(item.lockedQty ?? 0) || 0,
          posLockByCode[code] ?? 0,
        );
        return {
          ...item,
          posQty,
          lockedQty: 0,
          readOnly: isConfirmedOpenItem(item),
        };
      });
  }, [lastConfirmedOrder, cartItems, posLockByCode]);

  // ── Item store — used for category grouping ────────────────────────────────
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

  const BILLING_CATEGORY_LABELS: Record<string, string> = {
    F: 'Foods',
    B: 'Beverages',
    S: 'Siga',
    O: 'Others',
  };
  const BILLING_CATEGORY_ORDER = ['F', 'B', 'S', 'O'];

  type BillingSection = {
    categoryCode: string;
    label: string;
    items: typeof displayedItems;
  };

  const billingSections = useMemo((): BillingSection[] => {
    const buckets: Record<string, typeof displayedItems> = {};
    for (const item of displayedItems) {
      const cat = categoryByCode[item.menuItemCode] ?? 'O';
      if (!buckets[cat]) buckets[cat] = [];
      buckets[cat].push(item);
    }
    const knownOrder = BILLING_CATEGORY_ORDER.filter((c) => buckets[c]);
    const unknownOrder = Object.keys(buckets)
      .filter((c) => !BILLING_CATEGORY_ORDER.includes(c))
      .sort();
    return [...knownOrder, ...unknownOrder].map((cat) => ({
      categoryCode: cat,
      label: BILLING_CATEGORY_LABELS[cat] ?? cat,
      items: buckets[cat],
    }));
  }, [displayedItems, categoryByCode]);

  // ── State ──────────────────────────────────────────────────────────────────
  const [isVoidModalVisible, setIsVoidModalVisible] = useState(false);
  const [activeVoidItem, setActiveVoidItem] = useState<CartItem | null>(null);
  const [pendingVoidItemId, setPendingVoidItemId] = useState<string | null>(null);
  const [voidQuantity, setVoidQuantity] = useState(1);
  const [voidRemark, setVoidRemark] = useState('');
  const [managerName, setManagerName] = useState('');
  const [managerPassword, setManagerPassword] = useState('');
  const [isManagerAuthView, setIsManagerAuthView] = useState(false);
  const [managerVerifying, setManagerVerifying] = useState(false);
  const [managerIdError, setManagerIdError] = useState('');
  const [managerPasswordError, setManagerPasswordError] = useState('');
  const [isPresetListView, setIsPresetListView] = useState(false);
  const [voidPresetItems, setVoidPresetItems] = useState<VoidPresetItem[]>([]);
  const [billingHasChanges, setBillingHasChanges] = useState(false);
  const [isHydratingBill, setIsHydratingBill] = useState(false);
  const [pendingAdditions, setPendingAdditions] = useState<Record<string, number>>({});
  const [voidMetadata, setVoidMetadata] = useState<
    Record<string, { remark: string; manager: string; managerId: string }>
  >({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [dbInvoiceNo, setDbInvoiceNo] = useState<string | null>(null);
  const [dbLPax, setDbLPax] = useState<number | null>(null);
  const [dbFPax, setDbFPax] = useState<number | null>(null);
  const [isLoadingBillFromDb, setIsLoadingBillFromDb] = useState(false);
  const [netTotal, setNetTotal] = useState<number | null>(null);

  // ── Bill sync with the POS ─────────────────────────────────────────────
  // The central system merges an app order into the POS bill a second or two
  // after it is confirmed. Until that happens the order exists only on our
  // side, so the screen says so instead of showing an empty bill.
  const [billSyncPhase, setBillSyncPhase] = useState<
    'idle' | 'syncing' | 'onbill' | 'pending' | 'error'
  >('idle');
  const [billSyncInfo, setBillSyncInfo] = useState<{
    items: number;
    qty: number;
    netTotal: number | null;
    pendingQty: number;
    billType: 'app' | 'pos' | null;
  } | null>(null);
  const [billSyncError, setBillSyncError] = useState('');
  const billSyncSinceRef = useRef<number>(0);
  // Whether the bill still exists, and the value that changes when a different
  // bill appears on this table. Both come from the server on every load.
  const [billIsOpen, setBillIsOpen] = useState(true);
  const [billClosedNotice, setBillClosedNotice] = useState('');
  const billFingerprintRef = useRef<string>(String(routeBillFingerprint ?? ''));

  const [billingRemarkVisible, setBillingRemarkVisible] = useState(false);
  const [billingRemarkItemId, setBillingRemarkItemId] = useState<string | null>(null);
  const [billingRemarkItemName, setBillingRemarkItemName] = useState('');
  const [billingRemarkDraft, setBillingRemarkDraft] = useState('');
  const [billingModalTags, setBillingModalTags] = useState<string[]>([]);
  const [billingEditingTagIndex, setBillingEditingTagIndex] = useState<number | null>(null);
  const [billingIsViewingPresets, setBillingIsViewingPresets] = useState(false);
  const [billingRemarkOptions, setBillingRemarkOptions] = useState<string[]>([]);
  const [billingLoadingPresets, setBillingLoadingPresets] = useState(false);

  // ── Refs ───────────────────────────────────────────────────────────────────
  const originalQuantitiesRef = useRef<Record<string, number>>({});
  const originalTableNoRef = useRef('');
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ── Derived values ─────────────────────────────────────────────────────────
  const isTablet = width >= 600;
  const isSmall = height < 700;

  const resolvePaxValue = useCallback((...values: unknown[]) => {
    for (const value of values) {
      const parsed = Number(value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }, []);

  const activeTableNo = String(lastConfirmedOrder?.tableNo ?? tableName ?? '').trim();
  const activeOrderTypeLabel = (lastConfirmedOrder as any)?.orderType === 'TA'
    ? 'TAKE AWAY -'
    : 'TABLE -';
  const grossTotal = displayedItems.reduce((sum, item: any) => {
    return (
      sum + (Number(item.salesPrice ?? 0) || 0) * (Number(item.quantity ?? 0) || 0)
    );
  }, 0);
  // ── Save Changes button state ──────────────────────────────────────────────
  // isBillChanged mirrors billingHasChanges; kept as a named alias so the
  // intent is explicit and matches the requirement terminology.
  const isBillChanged = billingHasChanges;
  // ── Customer details popup (per TABLE, never part of the bill) ───────────
  const [isCustomerModalVisible, setIsCustomerModalVisible] = useState(false);
  // One sign-out per answered popup, however many times a button is tapped.
  const customerAutoLogoutRef = useRef(false);
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerError, setCustomerError] = useState('');
  // A phone number OR an email address — one of them, never both.
  const [customerContactMode, setCustomerContactMode] = useState<'phone' | 'email'>('phone');
  const [customerLookupState, setCustomerLookupState] = useState<'idle' | 'checking' | 'found' | 'new'>('idle');
  const [customerLookupCusCode, setCustomerLookupCusCode] = useState('');
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);
  const [hasCustomerRecord, setHasCustomerRecord] = useState(false);
  // Nothing is written to storage any more: the popup is not a "once per bill"
  // question. It is asked when the bill screen is entered from the cart, and it
  // is skipped only when the details are already saved for this table.
  const customerLoadSeqRef = useRef(0);
  // Lookup fires 450 ms after the steward stops typing, and again the moment the
  // field loses focus — either way the name comes back without a tap.
  const customerLookupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The name we filled in ourselves, so a change of contact can drop it again.
  const customerAutoNameRef = useRef('');

  const [isSavingBillingChanges, setIsSavingBillingChanges] = useState(false);
  const billingSaveInFlightRef = useRef(false);
  const [printBusy, setPrintBusy] = useState(false);
  const [preparedPrint, setPreparedPrint] = useState<{bill:BillReceipt;preferences:PrinterPreferences}|null>(null);
  const printInFlight = useRef(false);
  const printFocused = useRef(false);
  const printStateChanged = useRef(false);
  printStateChanged.current = isBillChanged;
  useFocusEffect(useCallback(()=>{ printFocused.current=true;return()=>{printFocused.current=false;setPreparedPrint(null);}; },[]));
  const prepareBillPrint = async () => {
    if(printInFlight.current)return;
    if(isBillChanged){AppAlert.alert('Unsaved Changes','Please save your changes before printing this bill.');return;}
    const preferences=readPrinterPreferences();const error=validatePdfPreferences(preferences);
    if(error){
      AppAlert.alert('Printer Settings',error||'Select and save a printer first.',[{text:'Cancel',style:'cancel'},{text:'Open Settings',onPress:()=>router.push('/Screens/printer-settings')}]);return;
    }
    printInFlight.current=true;setPrintBusy(true);
    try {
      const bill=await apiClient.fetchPrintSnapshot(String(tableName??tableNo??'').trim(),String(dbInvoiceNo??lastConfirmedOrder?.invoiceNo??routeInvoiceNo??'').trim());
      validateBillReceipt(bill);
      if(printFocused.current&&!printStateChanged.current)setPreparedPrint({bill,preferences});
    } catch(error){if(printFocused.current)AppAlert.alert('Bill not ready',error instanceof Error?error.message:'Could not prepare the POS bill.');}
    finally{printInFlight.current=false;setPrintBusy(false);}
  };
  const exportPreparedPdf = async () => {
    if(printInFlight.current || !preparedPrint)return;
    const job=preparedPrint;
    if(printStateChanged.current){setPreparedPrint(null);AppAlert.alert('Bill changed','Save changes and prepare a new preview.');return;}
    printInFlight.current=true;setPrintBusy(true);
    try {
      await exportBillPdf(job.bill,job.preferences,async()=>{
        if(!printFocused.current || printStateChanged.current)throw new Error('PDF export cancelled because the bill screen changed.');
        const fresh=await apiClient.fetchPrintSnapshot(job.bill.tableNo,job.bill.invoiceNo);
        validateBillReceipt(fresh);
        if(!printFocused.current || printStateChanged.current || fresh.version!==job.bill.version)throw new Error('The bill changed. Prepare a new preview before exporting.');
      });
    } catch(error){if(printFocused.current)AppAlert.alert('PDF export not completed',error instanceof Error?error.message:'Could not export the bill PDF.');}
    finally{printInFlight.current=false;setPrintBusy(false);}
  };
  const sendBillPrint = async () => {
    if(printInFlight.current||!preparedPrint)return;
    if(printStateChanged.current){setPreparedPrint(null);AppAlert.alert('Bill changed','Save your changes and prepare a new preview.');return;}
    if(!androidPrinterAvailable()){AppAlert.alert('Android printer build required','Install the updated Android APK to print. You can export a PDF without a printer.');return;}
    const printerError=validatePrinterPreferences(preparedPrint.preferences);
    if(printerError || (preparedPrint.preferences.connection==='bluetooth'&&!preparedPrint.preferences.bluetoothIdentifier)){AppAlert.alert('Printer Settings',printerError||'Select and save a Bluetooth printer first.');return;}
    const job=preparedPrint;printInFlight.current=true;setPrintBusy(true);
    try {
      await printAndroidBill(job.preferences,job.bill,async()=>{
        if(!printFocused.current||printStateChanged.current)throw new Error('Printing cancelled because the bill screen changed.');
        const fresh=await apiClient.fetchPrintSnapshot(job.bill.tableNo,job.bill.invoiceNo);
        validateBillReceipt(fresh);
        if(!printFocused.current||printStateChanged.current)throw new Error('Printing cancelled because the bill screen changed.');
        if(fresh.version!==job.bill.version)throw new Error('The POS bill changed. Close this preview and prepare it again. No print job was sent.');
      });
      if(printFocused.current){setPreparedPrint(null);AppAlert.alert('Data sent to printer','Check the receipt before printing again. The bill remains open and unchanged.');}
    }catch(error){if(printFocused.current)AppAlert.alert('Print not completed',error instanceof Error?error.message:'Check the printer before retrying.');}
    finally{printInFlight.current=false;setPrintBusy(false);}
  };

  // A second tap while the first save is still running would fire a second set
  // of requests against the same invoice — exactly the concurrent pattern that
  // deadlocked SQL Server. The label also tells the steward that work is going.
  const footerButtonLabel = isSavingBillingChanges
    ? 'Saving…'
    : !billIsOpen
      ? 'Bill closed'
      : 'Save Changes';
  const footerButtonBackgroundColor =
    isBillChanged && billIsOpen ? OperationalColors.primary : OperationalColors.muted;

  const now = new Date();
  const timeStr = now.toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const dateStr = now.toLocaleDateString('en-US', {
    weekday: 'long',
    day: '2-digit',
    year: 'numeric',
  });

  // ── loadTableBill ──────────────────────────────────────────────────────────
  // Reads the bill the POS holds for this table. waitMs asks the server to hold
  // the request open until the merge lands, so a freshly confirmed order shows
  // up by itself rather than needing the screen to poll.
  const loadTableBill = useCallback(async (waitMs = 0) => {
    const targetTableNo = String(tableName ?? tableNo ?? '').trim();
    if (!targetTableNo) {
      setBillSyncPhase('idle');
      return;
    }

    setBillSyncPhase((current) => (current === 'onbill' ? current : 'syncing'));
    setBillSyncError('');

    try {
      const response = await apiClient.fetchBillByTable(targetTableNo, {
        waitMs,
        since: billSyncSinceRef.current,
      });

      if (!response.ok || !response.data?.data) {
        setBillSyncPhase('error');
        setBillSyncError(
          String((response.data as any)?.message ?? 'Could not reach the POS bill.'),
        );
        return;
      }

      const data = response.data.data;
      const posLines = Array.isArray(data.posLines) ? data.posLines : [];
      const pendingLines = Array.isArray(data.pendingLines) ? data.pendingLines : [];

      if (typeof data.billIsOpen === 'boolean') setBillIsOpen(data.billIsOpen);
      if (data.fingerprint) billFingerprintRef.current = String(data.fingerprint);

      const lockMap: Record<string, number> = {};
      posLines.forEach((line: any) => {
        const code = String(line?.itemCode ?? '').trim();
        if (!code) return;
        const qty = Number(line?.quantity ?? 0) || 0;
        lockMap[code] = Math.round(((lockMap[code] ?? 0) + qty) * 1000) / 1000;
      });
      setPosLockByCode(lockMap);
      const latest = [...posLines, ...pendingLines]
        .map((line: any) => (line?.time ? new Date(String(line.time)).getTime() : 0))
        .reduce((max: number, value: number) => (Number.isFinite(value) && value > max ? value : max), 0);
      if (latest > 0) billSyncSinceRef.current = latest;

      setBillSyncInfo({
        items: posLines.length + pendingLines.length,
        qty: posLines.reduce((sum: number, line: any) => sum + (Number(line.quantity) || 0), 0),
        netTotal: data.netTotal ?? null,
        pendingQty: Number(data.pendingQty) || 0,
        billType: data.billType ?? null,
      });

      if (posLines.length > 0) {
        setBillSyncPhase('onbill');
        if (data.netTotal !== null && data.netTotal !== undefined) {
          setNetTotal(Number(data.netTotal));
        }
        return;
      }

      setBillSyncPhase(pendingLines.length > 0 ? 'pending' : 'syncing');
    } catch (error) {
      setBillSyncPhase('error');
      setBillSyncError('Could not reach the POS bill.');
      console.log('[BillingScreen] table bill failed', (error as any)?.message ?? error);
    }
  }, [tableName, tableNo]);

  // ── fetchOrderDetails ──────────────────────────────────────────────────────
  const fetchOrderDetails = useCallback(async (invoiceNo?: string) => {
    console.log('Refreshing bill data from DB...');

    setCartItemsInStore([]);
    useOrderStore.getState().clearLastConfirmedOrder();

    const targetInvoiceNo = invoiceNo
      ? String(invoiceNo)
      : String(routeInvoiceNo ?? '').trim() || undefined;
    const targetTableNo = String(tableName ?? tableNo ?? '').trim();

    if (!targetTableNo && !targetInvoiceNo) {
      return;
    }

    setIsLoadingBillFromDb(true);

    try {
      const response = await apiClient.getActiveBillItems(
        targetTableNo,
        targetInvoiceNo,
      );

      if (!response.ok || !response.data?.data) {
        console.warn('[BillingScreen] Fetch failed or empty data');
        return;
      }

      const data = response.data.data;
      const freshItems = Array.isArray(data.items) ? data.items : [];

      setCartItemsInStore(freshItems);

      // FIX: Prefer server-returned tableNo, fall back to route param
      const resolvedTableNo = String(data.tableNo ?? targetTableNo ?? '').trim();

      useOrderStore.getState().setLastConfirmedOrder({
        orderType: data.orderType || 'DI',
        tableNo: resolvedTableNo,
        userId: data.userId || 'SYSTEM',
        tableGrpId: data.tableGrpId || '',
        lPax: resolvePaxValue(data.lPax, (data as any).LPax, localPax),
        fPax: resolvePaxValue(data.fPax, (data as any).FPax, foreignPax),
        invoiceNo: targetInvoiceNo ?? data.invoiceNo ?? undefined,
        createdAt: data.createdAt || new Date().toISOString(),
        items: freshItems.map((item: any) => ({
          ...item,
          menuItemCode: item.menuItemCode || item.ItemCode || item.itemCode,
          openItm: item.openItm === 'Y' ? 'Y' : 'N',
          openItemDes: item.openItemDes ?? '',
          menuItmDes: item.menuItmDes || item.ItemDescription || '',
          salesPrice: Number(item.salesPrice ?? item.SalesPrice ?? 0),
          quantity: Number(item.quantity ?? item.QTY ?? 0),
          itemRemarks: item.itemRemarks || item.ItemRemarks || '',
          // Lines the POS already holds are shown but never edited.
          billSource: item.billSource === 'pos' ? 'pos' : item.billSource === 'app' ? 'app' : undefined,
          readOnly: item.readOnly === true,
          lockedQty: Number(item.lockedQty ?? 0) || 0,
        })),
      });

      setDbInvoiceNo(targetInvoiceNo ?? data.invoiceNo ?? null);
      setDbLPax(resolvePaxValue(data.lPax, (data as any).LPax, localPax));
      setDbFPax(resolvePaxValue(data.fPax, (data as any).FPax, foreignPax));
      // Capture BillNetTotal from Tbl_HoldUps (null when not yet posted)
      setNetTotal(data.billNetTotal !== undefined && data.billNetTotal !== null ? Number(data.billNetTotal) : null);

      // When returning from Cart after confirming Add-More items, the DB data
      // we just fetched is the new baseline.  Without resetting this baseline
      // here, DI bills can compare the freshly saved quantities against the
      // old pre-cart quantities and incorrectly show "Confirm Changes".
      if (fromCart === '1') {
        originalQuantitiesRef.current = freshItems.reduce(
          (acc: Record<string, number>, item: any) => {
            const code = item.menuItemCode || item.ItemCode || item.itemCode;
            if (code) acc[code] = Number(item.quantity ?? item.QTY ?? 0) || 0;
            return acc;
          },
          {} as Record<string, number>,
        );
        originalTableNoRef.current = resolvedTableNo;
        setPendingAdditions({});
        // voidMetadata clear නොකරනවා — manager verify කළාට පස්සෙ
        // bill re-fetch වෙද්දී managerId wipe වෙනවා නිසා
        setPendingVoidItemId(null);
        setActiveVoidItem(null);
        setBillingHasChanges(false);
      }
    } catch (error) {
      console.error('[BillingScreen] Error fetching bill:', error);
    } finally {
      setIsLoadingBillFromDb(false);
    }
  }, [routeInvoiceNo, tableName, tableNo, localPax, foreignPax, fromCart, resolvePaxValue]);

  // ── Bill closed handling ───────────────────────────────────────────────────
  // The central system deletes a bill's rows when the cashier settles it. If a
  // save comes back saying so, nothing was written - this only tells the
  // steward why, and lets them reload the bill or walk away from it.
  const handleBillGone = useCallback((code: string, message: string) => {
    setBillIsOpen(false);
    setBillClosedNotice(message);
    const isDifferentBill = code === 'BILL_CHANGED';
    AppAlert.alert(
      isDifferentBill ? 'Different bill on this table' : 'Bill already closed',
      message,
      [
        {
          text: 'Reload bill',
          onPress: () => {
            setBillClosedNotice('');
            void loadTableBill(0);
            void fetchOrderDetails();
          },
        },
        {
          text: 'Back to bills',
          style: 'destructive',
          onPress: () => {
            setCartItemsInStore([]);
            useOrderStore.getState().clearLastConfirmedOrder();
            router.replace('/Screens/operation');
          },
        },
      ],
      { cancelable: false },
    );
  }, [loadTableBill, fetchOrderDetails, setCartItemsInStore, router]);

  // ── useFocusEffect ─────────────────────────────────────────────────────────
  useFocusEffect(
    useCallback(() => {
      const currentInvoice = routeInvoiceNo ? String(routeInvoiceNo) : undefined;
      fetchOrderDetails(currentInvoice);
      let active = true;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const syncQuietly = async () => {
        if (!active) return;
        if (AppState.currentState === 'active') await loadTableBill(0);
        if (active) timer = setTimeout(syncQuietly, 5000);
      };
      void syncQuietly();

      return () => {
        active = false;
        if (timer) clearTimeout(timer);
        // The popup is a native overlay: closing it on the way out is what stops
        // it from painting over the screen that comes next.
        setIsCustomerModalVisible(false);
      };
    }, [fetchOrderDetails, loadTableBill, routeInvoiceNo])
  );

  // ── Callbacks & Handlers ───────────────────────────────────────────────────
  const upsertVoidMetadata = useCallback(
    (menuItemCode: string, remark: string, manager: string, managerId?: string) => {
      setVoidMetadata((current) => ({
        ...current,
        [menuItemCode]: {
          remark: String(remark || '').trim(),
          manager: String(manager || '').trim(),
          managerId: String(managerId || '').trim(),
        },
      }));
    },
    [],
  );

  const deleteVoidMetadata = useCallback((menuItemCode: string) => {
    setVoidMetadata((current) => {
      if (!current[menuItemCode]) return current;
      const next = { ...current };
      delete next[menuItemCode];
      return next;
    });
  }, []);

  const resetVoidState = useCallback(() => {
    setIsVoidModalVisible(false);
    setActiveVoidItem(null);
    setPendingVoidItemId(null);
    setVoidQuantity(1);
    setVoidRemark('');
    setManagerName('');
    setManagerPassword('');
    setIsManagerAuthView(false);
    setIsPresetListView(false);
    setManagerIdError('');
    setManagerPasswordError('');
  }, []);

  const openBillingRemarkModal = useCallback((item: any) => {
    if(printInFlight.current)return;
    if (isConfirmedOpenItem(item)) { AppAlert.alert('Read-only item', 'Existing open items cannot be changed.'); return; }
    setBillingRemarkItemId(item.menuItemCode);
    setBillingRemarkItemName(item.menuItmDes ?? '');
    const existing = String(item.itemRemarks ?? '').trim();
    const parts = existing
      ? existing
          .split(',')
          .map((s: string) => s.trim())
          .filter(Boolean)
      : [];
    setBillingModalTags(parts);
    setBillingRemarkDraft('');
    setBillingEditingTagIndex(null);
    setBillingIsViewingPresets(false);
    setBillingRemarkVisible(true);
  }, []);

  const billingAddTag = useCallback(
    (tag: string) => {
      const t = String(tag || '').trim();
      if (!t) return;
      setBillingModalTags((prev) => {
        if (billingEditingTagIndex !== null) {
          const next = [...prev];
          const insertAt = Math.max(0, Math.min(billingEditingTagIndex, next.length));
          next.splice(insertAt, 0, t);
          setBillingEditingTagIndex(null);
          return next;
        }
        return prev.includes(t) ? prev : [...prev, t];
      });
      setBillingRemarkDraft('');
      setBillingIsViewingPresets(false);
    },
    [billingEditingTagIndex],
  );

  const billingEditTag = useCallback((tag: string, index: number) => {
    setBillingRemarkDraft(tag);
    setBillingEditingTagIndex(index);
    setBillingModalTags((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const billingRemoveTag = useCallback((tag: string) => {
    setBillingModalTags((prev) => {
      const removeIndex = prev.indexOf(tag);
      if (removeIndex === -1) return prev;
      return prev.filter((_, i) => i !== removeIndex);
    });
  }, []);

  const saveBillingRemarks = useCallback(() => {
    if (!billingRemarkItemId) return;
    const trimmedDraft = billingRemarkDraft.trim();
    const finalTags = [...billingModalTags];
    if (trimmedDraft) {
      if (billingEditingTagIndex !== null) {
        const insertAt = Math.max(0, Math.min(billingEditingTagIndex, finalTags.length));
        finalTags.splice(insertAt, 0, trimmedDraft);
      } else if (!finalTags.includes(trimmedDraft)) {
        finalTags.push(trimmedDraft);
      }
    }
    const compiled = finalTags.join(', ');

    if (lastConfirmedOrder) {
      useOrderStore.getState().setLastConfirmedOrder({
        ...lastConfirmedOrder,
        items: lastConfirmedOrder.items.map((it) =>
          it.menuItemCode === billingRemarkItemId
            ? { ...it, itemRemarks: compiled }
            : it,
        ),
      });
    } else {
      useCartStore.getState().upsertCartItem({
        ...(cartItems.find((c) => c.menuItemCode === billingRemarkItemId) as any),
        itemRemarks: compiled,
      });
    }

    setBillingRemarkVisible(false);
    setBillingRemarkItemId(null);
    setBillingRemarkItemName('');
    setBillingEditingTagIndex(null);
    setBillingIsViewingPresets(false);
  }, [
    billingEditingTagIndex,
    billingModalTags,
    billingRemarkDraft,
    billingRemarkItemId,
    cartItems,
    lastConfirmedOrder,
  ]);

  const loadBillingRemarkPresets = useCallback(async () => {
    setBillingLoadingPresets(true);
    try {
      const response = await apiClient.getVoidPresets();
      if (response.ok && Array.isArray(response.data)) {
        setBillingRemarkOptions(
          response.data
            .map((d: any) => String(d.VoidDescription ?? '').trim())
            .filter(Boolean),
        );
      } else {
        setBillingRemarkOptions([]);
      }
    } catch {
      setBillingRemarkOptions([]);
    } finally {
      setBillingLoadingPresets(false);
    }
  }, []);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastMessage(message);
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);

  const clearPendingChanges = useCallback(() => {
    setPendingAdditions({});
    setBillingHasChanges(false);
  }, []);

  const getBaselineQuantity = useCallback((menuItemCode: string) => {
    return Number(originalQuantitiesRef.current[menuItemCode] ?? 0) || 0;
  }, []);

  const hasQuantityChangesFromBaseline = useCallback(() => {
    const baseline = originalQuantitiesRef.current;
    const currentMap = displayedItems.reduce<Record<string, number>>(
      (acc, item: any) => {
        acc[item.menuItemCode] = Number(item.quantity ?? 0) || 0;
        return acc;
      },
      {},
    );
    const allCodes = new Set<string>([
      ...Object.keys(baseline),
      ...Object.keys(currentMap),
    ]);
    for (const code of allCodes) {
      if (
        (Number(baseline[code] ?? 0) || 0) !==
        (Number(currentMap[code] ?? 0) || 0)
      )
        return true;
    }
    return false;
  }, [displayedItems]);

  const rollbackItemToBaseline = useCallback(
    (menuItemCode: string) => {
      const baselineQty = getBaselineQuantity(menuItemCode);
      if (lastConfirmedOrder) {
        if (
          !lastConfirmedOrder.items.some(
            (item) => item.menuItemCode === menuItemCode,
          )
        )
          return;
        useOrderStore.getState().setLastConfirmedOrder({
          ...lastConfirmedOrder,
          items: lastConfirmedOrder.items
            .map((item) =>
              item.menuItemCode === menuItemCode
                ? { ...item, quantity: baselineQty }
                : item,
            )
            .filter((item) => Number(item.quantity ?? 0) > 0),
        });
        return;
      }
      if (!cartItems.some((item) => item.menuItemCode === menuItemCode)) return;
      setCartItemsInStore(
        cartItems
          .map((item) =>
            item.menuItemCode === menuItemCode
              ? { ...item, quantity: baselineQty }
              : item,
          )
          .filter((item) => Number(item.quantity ?? 0) > 0),
      );
      deleteVoidMetadata(menuItemCode);
    },
    [
      cartItems,
      deleteVoidMetadata,
      getBaselineQuantity,
      lastConfirmedOrder,
      setCartItemsInStore,
    ],
  );

  const rollbackAllToBaseline = useCallback(() => {
    const baseline = originalQuantitiesRef.current;
    if (lastConfirmedOrder) {
      useOrderStore.getState().setLastConfirmedOrder({
        ...lastConfirmedOrder,
        items: lastConfirmedOrder.items
          .map((item) => ({
            ...item,
            quantity: Number(baseline[item.menuItemCode] ?? 0) || 0,
          }))
          .filter((item) => Number(item.quantity ?? 0) > 0),
      });
    } else {
      setCartItemsInStore(
        cartItems
          .map((item) => ({
            ...item,
            quantity: Number(baseline[item.menuItemCode] ?? 0) || 0,
          }))
          .filter((item) => Number(item.quantity ?? 0) > 0),
      );
    }
    clearPendingChanges();
    setVoidMetadata({});
    resetVoidState();
  }, [
    cartItems,
    clearPendingChanges,
    lastConfirmedOrder,
    resetVoidState,
    setCartItemsInStore,
  ]);

  const adjustPendingAddition = (menuItemCode: string, delta: number) => {
    if (
      !menuItemCode ||
      menuItemCode === 'undefined' ||
      menuItemCode === 'null'
    ) {
      console.warn(
        '[BillingScreen] Prevented pending addition for an invalid/undefined item code.',
      );
      return;
    }
    setPendingAdditions((current) => {
      const next = { ...current };
      const nextValue = Math.max(0, (next[menuItemCode] ?? 0) + delta);
      if (nextValue > 0) next[menuItemCode] = nextValue;
      else delete next[menuItemCode];
      return next;
    });
  };

  const handleNewOrder = useCallback(() => {
    clearPendingChanges();
    setVoidMetadata({});
    resetVoidState();
    originalQuantitiesRef.current = {};
    originalTableNoRef.current = '';
    setBillingHasChanges(false);
    setCartItemsInStore([]);
    useOrderStore.getState().clearLastConfirmedOrder();
    router.replace('/Screens/operation');
  }, [clearPendingChanges, resetVoidState, router, setCartItemsInStore]);

  // ── Customer details handlers ──────────────────────────────────────────────
  // Phone OR email is captured per TABLE into dbo.Tbl_CusTableContact. A known
  // contact loads its name from Tbl_CustomerMaster; an unknown one becomes a new
  // master row whose CusCode comes from Tbl_TxnNumbers (TxnType 'CC').
  const customerTableKey = String(activeTableNo || '').trim();
  const customerInvoiceNo = String(dbInvoiceNo ?? lastConfirmedOrder?.invoiceNo ?? '').trim();
  const authLocCode = useAuthStore((state) => state.user?.locCode ?? '');

  const resetCustomerForm = useCallback(() => {
    setCustomerPhone('');
    setCustomerName('');
    setCustomerEmail('');
    setCustomerContactMode('phone');
    setCustomerLookupState('idle');
    setCustomerLookupCusCode('');
    setCustomerError('');
    customerAutoNameRef.current = '';
  }, []);

  const lookupCustomer = useCallback(async (contact: { phone?: string; email?: string }) => {
    const phone = String(contact.phone ?? '').trim();
    const email = String(contact.email ?? '').trim();
    if (phone && email) return;                     // never both
    if (!phone && !email) {
      setCustomerLookupState('idle');
      setCustomerLookupCusCode('');
      return;
    }
    if (phone && !/^[0-9+\-\s()]{6,}$/.test(phone)) return;
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;

    setCustomerLookupState('checking');
    const result = await apiClient.lookupKdsCustomer(phone ? { phone } : { email });
    const row = result.ok ? (result.data as any)?.data : null;
    if (row?.found) {
      setCustomerLookupState('found');
      setCustomerLookupCusCode(String(row.cusCode ?? ''));
      if (row.cusName) {
        const loadedName = String(row.cusName);
        customerAutoNameRef.current = loadedName;
        setCustomerName(loadedName);
      }
    } else {
      setCustomerLookupState('new');
      setCustomerLookupCusCode('');
      // The name belonged to the previous contact — do not keep it for a new one.
      const staleName = customerAutoNameRef.current;
      customerAutoNameRef.current = '';
      if (staleName) setCustomerName((prev) => (prev === staleName ? '' : prev));
    }
  }, []);

  // Returns the stored row (already saved for this table) or null, so the caller
  // can decide whether the popup still has to be shown.
  const loadCustomerContact = useCallback(async () => {
    const key = String(customerTableKey || '').trim();
    if (!key) return null;
    const sequence = ++customerLoadSeqRef.current;
    const result = await apiClient.getKdsCustomerContact(key);
    if (sequence !== customerLoadSeqRef.current) return null;
    if (!result.ok) {
      // Say it out loud: a missing table must not look like "no customer yet".
      resetCustomerForm();
      setHasCustomerRecord(false);
      setCustomerError(String((result.data as any)?.message ?? 'Unable to read the saved customer details.'));
      return null;
    }
    const row = result.ok ? (result.data as any)?.data : null;
    if (!row) {
      // A new table starts empty — never carry the previous table's details.
      setHasCustomerRecord(false);
      resetCustomerForm();
      return null;
    }
    setHasCustomerRecord(true);
    const phone = String(row.contactNo ?? '').trim();
    const email = String(row.cusEmail ?? '').trim();
    setCustomerContactMode(phone ? 'phone' : 'email');
    setCustomerPhone(phone);
    setCustomerEmail(email);
    setCustomerName(String(row.cusName ?? ''));
    setCustomerLookupCusCode(String(row.cusCode ?? ''));
    setCustomerLookupState(row.cusCode ? 'found' : 'idle');
    return row as { contactNo?: string; cusEmail?: string; cusName?: string; cusCode?: string };
  }, [customerTableKey, resetCustomerForm]);

  const openCustomerModal = useCallback(() => {
    setCustomerError('');
    setIsCustomerModalVisible(true);
    void loadCustomerContact();
  }, [loadCustomerContact]);

  const closeCustomerModal = useCallback(() => {
    setCustomerError('');
    setIsCustomerModalVisible(false);
  }, []);

  // The popup counts as answered when Skip or the X is used, and when the
  // details are saved. If Settings -> Auto Logout is on, that is the end of the
  // session: the popup is closed first so it can never be left floating over
  // the sign-in screen, then the device is signed out exactly like the Logout
  // button does it - workstation released, session cleared, back to the lock.
  //
  // It does not matter how the popup got there. One that opened by itself after
  // an order and one opened by hand from the bill header are answered the same
  // way, and both end the session. A failed save is not an answer, so it does
  // not sign anybody out.
  const finishCustomerPrompt = useCallback(() => {
    closeCustomerModal();
    const autoLogout = useAppSettingsStore.getState().autoLogoutAfterCustomerPrompt === true;
    if (!autoLogout) return;
    if (customerAutoLogoutRef.current) return;
    customerAutoLogoutRef.current = true;
    void performLogout(router, { clearOrder: true });
  }, [closeCustomerModal, router]);

  // Typing a phone switches the form to phone mode and clears the email, and
  // the other way round: the two can never both be filled.
  // Whichever field has text wins; the other one is cleared and locked. An empty
  // form leaves BOTH fields usable, so the steward can start with either one.
  const changeCustomerPhone = useCallback((text: string) => {
    setCustomerPhone(text);
    if (text.trim()) {
      setCustomerContactMode('phone');
      setCustomerEmail('');
    }
    setCustomerLookupState('idle');
    setCustomerLookupCusCode('');
    if (customerError) setCustomerError('');
  }, [customerError]);

  const changeCustomerEmail = useCallback((text: string) => {
    setCustomerEmail(text);
    if (text.trim()) {
      setCustomerContactMode('email');
      setCustomerPhone('');
    }
    setCustomerLookupState('idle');
    setCustomerLookupCusCode('');
    if (customerError) setCustomerError('');
  }, [customerError]);

  // Leaving the field (any way: next field, keyboard down, Save) looks the
  // contact up at once, so the name is already filled when focus moves on.
  const blurCustomerPhone = useCallback(() => {
    void lookupCustomer({ phone: customerPhone });
  }, [lookupCustomer, customerPhone]);

  const blurCustomerEmail = useCallback(() => {
    void lookupCustomer({ email: customerEmail });
  }, [lookupCustomer, customerEmail]);

  // Auto-lookup 450 ms after typing stops, so the name appears even when the
  // steward never leaves the field.
  useEffect(() => {
    if (!isCustomerModalVisible) return;
    if (customerLookupTimerRef.current) clearTimeout(customerLookupTimerRef.current);
    const phone = customerPhone.trim();
    const email = customerEmail.trim();
    const ready =
      (phone && /^[0-9+\-\s()]{6,}$/.test(phone)) ||
      (email && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email));
    if (!ready) return;
    customerLookupTimerRef.current = setTimeout(() => {
      void lookupCustomer(phone ? { phone } : { email });
    }, 450);
    return () => {
      if (customerLookupTimerRef.current) clearTimeout(customerLookupTimerRef.current);
    };
  }, [customerPhone, customerEmail, isCustomerModalVisible, lookupCustomer]);

  const saveCustomerContact = useCallback(async () => {
    const key = String(customerTableKey || '').trim();
    if (!key) {
      setCustomerError('No table is selected for this bill yet.');
      return;
    }
    // The two fields lock each other, so at most one of them has text here.
    const phone = customerPhone.trim();
    const email = customerEmail.trim();
    if (!phone && !email) {
      setCustomerError('Enter a phone number or an email address.');
      return;
    }
    if (phone && !/^[0-9+\-\s()]{6,}$/.test(phone)) {
      setCustomerError('Enter a valid phone number.');
      return;
    }
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      setCustomerError('Enter a valid email address.');
      return;
    }
    if (customerLookupState !== 'found' && !customerName.trim()) {
      setCustomerError('Enter the customer name.');
      return;
    }
    setIsSavingCustomer(true);
    setCustomerError('');
    try {
      const result = await apiClient.captureKdsCustomer({
        tableNo: key,
        phone,
        email,
        customerName: customerName.trim(),
        locCode: String(authLocCode ?? '').trim() || undefined,
        updatedBy: 'Billing',
      });
      if (!result.ok || !result.data?.ok) {
        setCustomerError(String((result.data as any)?.message ?? 'Unable to save the customer details.'));
        return;
      }
      const saved = (result.data as any)?.data ?? {};
      setHasCustomerRecord(true);
      setCustomerLookupCusCode(String(saved.cusCode ?? ''));
      setCustomerLookupState(String(saved.cusCode ?? '') ? 'found' : 'idle');
      finishCustomerPrompt();
      showToast(saved.cusCode
        ? `Customer saved · ${saved.cusCode}`
        : 'Customer details saved');
    } catch (error) {
      console.log('[Billing] customer capture failed', error);
      setCustomerError('Unable to save the customer details. Please try again.');
    } finally {
      setIsSavingCustomer(false);
    }
  }, [customerTableKey, customerContactMode, customerPhone, customerEmail, customerName, customerLookupState, authLocCode, showToast, finishCustomerPrompt]);

  // Ask for the customer details when the bill screen is entered from the cart
  // - the first order and every add-more after it. Nothing happens when the
  // bill is opened from the bill list, and nothing happens when the details are
  // already saved for this table: those are shown under the logo instead, and
  // the header button re-opens the popup for anyone who wants to change them.
  //
  // The cart leaves a one-shot flag behind (services/customerPromptStore) and
  // this spends it. A flag rather than a route param on purpose: a param is
  // still there after a remount or a back press, so the popup used to be able
  // to reappear over a bill the steward had picked by hand. The flag is gone
  // after the first read, and a hand-opened bill never set one.
  //
  // Skipping counts for this visit only, so the popup never re-opens while the
  // steward is working on the same bill.
  useEffect(() => {
    if (!customerTableKey && !customerInvoiceNo) return;
    if (!consumeCustomerPrompt(customerTableKey, customerInvoiceNo)) return;
    let cancelled = false;
    void (async () => {
      const stored = await loadCustomerContact();
      if (cancelled) return;
      if (stored) return;                        // already saved for this table
      setIsCustomerModalVisible(true);
    })();
    return () => { cancelled = true; };
  }, [customerTableKey, customerInvoiceNo, loadCustomerContact]);

const goBack = useCallback(() => {
  if (isBillChanged) {
    AppAlert.alert(
      'Unsaved Changes',
      'You have unsaved changes. Please save before going back.',
      [{ text: 'OK', style: 'default' }]
    );
    return;
  }
  router.replace('/(tabs)');
}, [isBillChanged, router]);

  const openVoidModal = (menuItemCode: string, editOnly = false) => {
    const item =
      displayedItems.find(
        (entry: any) => entry.menuItemCode === menuItemCode,
      ) ?? null;
    if (!item) return;
    const existingMeta = voidMetadata[menuItemCode] ?? {
      remark: '',
      manager: '',
    };
    const prefilledRemark =
      existingMeta.remark || (editOnly ? (item.itemRemarks ?? '') : '');
    setActiveVoidItem(item);
    setVoidQuantity(editOnly ? 0 : 1);
    setVoidRemark(prefilledRemark);
    setManagerName(existingMeta.manager || '');
    setManagerPassword('');
    setIsManagerAuthView(false);
    setIsVoidModalVisible(true);
  };

  const handleVoidPreview = (menuItemCode: string) => {
    const item =
      displayedItems.find(
        (entry: any) => entry.menuItemCode === menuItemCode,
      ) ?? null;
    if (!item) return;
    if (
      pendingVoidItemId === menuItemCode &&
      activeVoidItem &&
      activeVoidItem.quantity
    ) {
      setVoidQuantity(
        Math.min(activeVoidItem.quantity, (voidQuantity || 1) + 1),
      );
      setBillingHasChanges(true);
      return;
    }
    setActiveVoidItem(item as CartItem);
    setPendingVoidItemId(menuItemCode);
    setVoidQuantity(1);
    setVoidRemark('');
    setManagerName('');
    setManagerIdError('');
    setManagerPasswordError('');
  };

  const handleVoidConfirm = async () => {
    if (!activeVoidItem) return;
    if (isManagerAuthView) {
      const trimmedManagerUsername = String(managerName || '').trim();
      const trimmedManagerPassword = String(managerPassword || '').trim();
      const nextManagerIdError = trimmedManagerUsername
        ? ''
        : 'Manager username is required!';
      const nextManagerPasswordError = trimmedManagerPassword
        ? ''
        : 'Password is required!';
      setManagerIdError(nextManagerIdError);
      setManagerPasswordError(nextManagerPasswordError);
      if (nextManagerIdError || nextManagerPasswordError) return;
      if (managerVerifying) return;
      setManagerVerifying(true);
      try {
        const verifyResult = await apiClient.verifyManager(
          trimmedManagerUsername,
          trimmedManagerPassword,
        );
        if (!verifyResult.ok) {
          setManagerPasswordError(
            verifyResult.data?.message || 'Invalid manager credentials',
          );
          return;
        }
        const verifiedMgrId = String(verifyResult.data?.manager?.userId ?? '').trim();
        const itemCode = activeVoidItem.menuItemCode;
        const trimmedRemark = String(voidRemark || '').trim();
        const trimmedManager = String(managerName || '').trim();
        upsertVoidMetadata(itemCode, trimmedRemark, trimmedManager, verifiedMgrId);
        resetVoidState();
        return;
      } catch (error) {
        setManagerPasswordError(
          'Could not verify manager. Check connection and try again.',
        );
        return;
      } finally {
        setManagerVerifying(false);
      }
    }
    const itemCode = activeVoidItem.menuItemCode;
    const baselineQty = getBaselineQuantity(itemCode);
    const currentItem = displayedItems.find(
      (it: any) => it.menuItemCode === itemCode,
    );
    const currentQty = Number(currentItem?.quantity ?? 0) || 0;
    const isTrueVoidReduction = currentQty < baselineQty;
    const trimmedRemark = String(voidRemark || '').trim();
    const trimmedManager = String(managerName || '').trim();
    if (isTrueVoidReduction && (!trimmedRemark || !trimmedManager)) {
      AppAlert.alert(
        'Validation Error',
        'Void Remark and Manager Username are required',
      );
      return;
    }
    if (trimmedRemark || trimmedManager)
      upsertVoidMetadata(itemCode, trimmedRemark, trimmedManager, voidMetadata[itemCode]?.managerId);
    if (lastConfirmedOrder && !isTrueVoidReduction) {
      useOrderStore.getState().setLastConfirmedOrder({
        ...lastConfirmedOrder,
        items: lastConfirmedOrder.items.map((it) =>
          it.menuItemCode === itemCode
            ? { ...it, itemRemarks: trimmedRemark || it.itemRemarks }
            : it,
        ),
      });
    }
    resetVoidState();
  };

  const updateDisplayedQuantity = (menuItemCode: string, delta: number) => {
    if(printInFlight.current)return;
    if (isConfirmedOpenItem({ menuItemCode })) { AppAlert.alert('Read-only item', 'Existing open items cannot be changed.'); return; }
    if (lastConfirmedOrder) {
      const currentItem = lastConfirmedOrder.items.find(
        (it) => it.menuItemCode === menuItemCode,
      );
      if (!currentItem) return;

      // No lock: a line the POS opened can be increased and decreased like any
      // other. Decreasing below the original quantity opens the void flow, which
      // writes an AoR='R' record for the central system to apply.
      const originalQuantity =
        originalQuantitiesRef.current[menuItemCode] ??
        (Number(currentItem.quantity ?? 0) || 0);
      const nextQuantity = Math.max(
        0,
        Number(currentItem.quantity ?? 0) + delta,
      );
      const shouldOpenVoidRemark = delta < 0 && nextQuantity < originalQuantity;
      useOrderStore.getState().setLastConfirmedOrder((current) => {
        if (!current) return current;
        return {
          ...current,
          items: current.items.map((it) =>
            it.menuItemCode === menuItemCode
              ? {
                  ...it,
                  quantity: Math.max(0, Math.floor(it.quantity + delta)),
                }
              : it,
          ),
        };
      });
      adjustPendingAddition(menuItemCode, delta);
      const updatedItem = useOrderStore
        .getState()
        .lastConfirmedOrder?.items.find(
          (it) => it.menuItemCode === menuItemCode,
        );
      if (shouldOpenVoidRemark && updatedItem) {
        setPendingVoidItemId(menuItemCode);
        setActiveVoidItem(updatedItem as CartItem);
      } else if (pendingVoidItemId === menuItemCode) {
        setPendingVoidItemId(null);
        setActiveVoidItem(null);
        setVoidQuantity(1);
        setVoidRemark('');
      }
    } else {
      const cartItem =
        cartItems.find((c) => c.menuItemCode === menuItemCode) ?? null;
      const originalQuantity =
        originalQuantitiesRef.current[menuItemCode] ??
        (Number(cartItem?.quantity ?? 0) || 0);
      const nextQuantity = Math.max(
        0,
        Number(cartItem?.quantity ?? 0) + delta,
      );
      const shouldOpenVoidRemark = delta < 0 && nextQuantity < originalQuantity;
      updateQuantityInCart(menuItemCode, delta);
      adjustPendingAddition(menuItemCode, delta);
      if (shouldOpenVoidRemark && cartItem) {
        setPendingVoidItemId(menuItemCode);
        setActiveVoidItem(cartItem);
      } else if (pendingVoidItemId === menuItemCode) {
        setPendingVoidItemId(null);
        setActiveVoidItem(null);
        setVoidQuantity(1);
        setVoidRemark('');
      }
    }
  };

  const handleVoidCancel = () => {
    if (activeVoidItem) {
      rollbackItemToBaseline(activeVoidItem.menuItemCode);
      deleteVoidMetadata(activeVoidItem.menuItemCode);
    }
    resetVoidState();
  };

  // ── handleSaveChanges ──────────────────────────────────────────────────────
  // Only runs when isBillChanged is true. Persists add/void changes to the DB.
  // On success → isBillChanged (billingHasChanges) resets to false so the
  // button returns to its inactive/greyed state.
  // The "Print" action and all payBill / IsPaid / Vacant DB updates have been
  // removed entirely per requirements.
  const handleSaveChanges = () => {
    if (!isBillChanged) return; // button is inactive — nothing to do
    // Re-entry guard: the footer button is also disabled while saving, but the
    // ref covers a fast double tap that lands before the next render.
    if (billingSaveInFlightRef.current) return;
    billingSaveInFlightRef.current = true;
    setIsSavingBillingChanges(true);

    void (async () => {
      try {
        const voidCandidates = displayedItems.filter((item: any) => {
          return (
            (Number(item.quantity ?? 0) || 0) <
            getBaselineQuantity(
              item.menuItemCode || item.ItemCode || item.itemCode,
            )
          );
        });

        const voidCandidateMissingMeta = voidCandidates.some(
          (candidate: any) => {
            const itemCode =
              candidate.menuItemCode ||
              candidate.ItemCode ||
              candidate.itemCode;
            const itemMeta = voidMetadata[itemCode] || {
              remark: '',
              manager: '',
            };
            return (
              !String(itemMeta.remark).trim() ||
              !String(itemMeta.manager).trim()
            );
          },
        );

        if (voidCandidateMissingMeta) {
          AppAlert.alert(
            'Validation Error',
            'Void Remark and Manager Approval are required',
          );
          return;
        }

        const pendingEntries = Object.entries(pendingAdditions).filter(
          ([code, qty]) =>
            qty > 0 && code && code !== 'undefined' && code !== 'null',
        );

        if (pendingEntries.length === 0 && voidCandidates.length === 0) {
          clearPendingChanges();
          AppAlert.alert('Confirmed', 'No pending changes to save.');
          return;
        }

        // ─── Robust tableNo resolution ───────────────────────────────────
        // Priority: lastConfirmedOrder.tableNo → tableNo param → tableName param → ''
        // For TA orders, lastConfirmedOrder.tableNo holds the TA serial (e.g. "TA-0012")
        // For DI orders, it holds the server table number
        const tNo = String(
          lastConfirmedOrder?.tableNo ??
          tableNo ??
          tableName ??
          ''
        ).trim();

        // ─── Robust tableGrpId resolution ────────────────────────────────
        const tableGrpId = String(
          lastConfirmedOrder?.tableGrpId ?? ''
        ).trim();

        const lPax = resolvePaxValue(
          lastConfirmedOrder?.lPax,
          localPax,
          dbLPax,
        );
        const fPax = resolvePaxValue(
          lastConfirmedOrder?.fPax,
          foreignPax,
          dbFPax,
        );
        const userId = lastConfirmedOrder?.userId ?? 'SYSTEM';
        const orderType = (lastConfirmedOrder as any)?.orderType || 'DI';

        // ─── Guard: backend requires tableNo ─────────────────────────────
        if (!tNo) {
          AppAlert.alert(
            'Missing Table',
            'Could not determine the table number. Please go back and reopen the bill.',
          );
          return;
        }

        console.log('[BillingScreen] handleSaveChanges payload meta:', {
          tNo,
          tableGrpId,
          orderType,
          lPax,
          fPax,
          userId,
        });

        // Thunks, NOT promises: the request must not leave the device until the
        // loop below reaches it. map() used to call apiClient immediately, so
        // every line was sent at the same moment and the SERIALIZABLE +
        // UPDLOCK/HOLDLOCK transactions deadlocked each other (SQL 1205).
        const addTasks = pendingEntries.map(
          ([menuItemCode, deltaQty]) => async () => {
            const currentItem = displayedItems.find(
              (item: any) =>
                item.menuItemCode === menuItemCode ||
                item.ItemCode === menuItemCode ||
                item.itemCode === menuItemCode,
            );

            if (!currentItem) {
              console.error(
                `[BillingScreen] Missing details for item: ${menuItemCode}`,
              );
              return { ok: true, data: {} } as any;
            }

            // invoiceNo is required so the server can find the existing row
            // via the PK (TabelNo, ItemCode, InvoiceNo) and UPDATE instead
            // of INSERT — prevents "PRIMARY KEY constraint" errors.
            return apiClient.addBillingItem({
              tableNo: tNo,
              tableGrpId,
              invoiceNo: dbInvoiceNo ?? lastConfirmedOrder?.invoiceNo ?? (routeInvoiceNo ? String(routeInvoiceNo) : undefined),
              itemCode: menuItemCode,
              qty: deltaQty,
              QTY: deltaQty,
              AoR: 'A',
              salesPrice: Number(currentItem.salesPrice ?? 0) || 0,
              itemRemarks: currentItem.itemRemarks ?? '',
              userId,
              orderType,
              lPax,
              fPax,
              mgrId: String(
                voidMetadata[menuItemCode]?.managerId ?? '',
              ).trim(),
              expectedFingerprint: billFingerprintRef.current || undefined,
            } as any);
          },
        );

        const voidTasks = voidCandidates.map((item: any) => async () => {
          const baselineQty = getBaselineQuantity(item.menuItemCode);
          const currentQty = Number(item.quantity ?? 0) || 0;
          const removeQtyDelta = Math.max(0, baselineQty - currentQty);
          const itemMeta = voidMetadata[item.menuItemCode] || {
            remark: '',
            manager: '',
            managerId: '',
          };

          if (removeQtyDelta <= 0)
            return { ok: true, data: {} };

          // invoiceNo is required so the server can match the correct row
          // in Tbl_HoldUpsCloud and write InvoiceNo (not NULL) to
          // Tbl_HoldUpsCloudTemp for void (AoR='R') records.
          return apiClient.removeBillingItem({
            tableNo: tNo,
            tableGrpId,
            invoiceNo: dbInvoiceNo ?? lastConfirmedOrder?.invoiceNo ?? (routeInvoiceNo ? String(routeInvoiceNo) : undefined),
            itemCode: item.menuItemCode,
            qty: removeQtyDelta,
            QTY: removeQtyDelta,
            qtyDifference: removeQtyDelta,
            AoR: 'R',
            salesPrice: Number(item.salesPrice ?? 0) || 0,
            itemRemarks: '',
            voidRemark: String(itemMeta.remark).trim(),
            userId,
            orderType,
            lPax,
            fPax,
            mgrId: String(itemMeta.managerId ?? '').trim(),
            expectedFingerprint: billFingerprintRef.current || undefined,
          } as any);
        });

        // One request at a time, in order (adds first, then voids). Each
        // transaction commits — releasing its locks — before the next one is
        // sent, so the same invoice is never written by two connections at
        // once. This also avoids the PK violation the old comment warned about.
        const results: Array<{ ok: boolean; data?: any }> = [];
        for (const runTask of [...addTasks, ...voidTasks]) {
          results.push(await runTask());
        }
        const failed = results.find((result) => !result.ok);
        if (failed) {
          const failedCode = String((failed.data as any)?.code ?? '');
          // The bill was settled, or a different bill took over the table while
          // this screen was open. Nothing was written - say so plainly.
          if (failedCode === 'BILL_CLOSED' || failedCode === 'BILL_CHANGED') {
            handleBillGone(
              failedCode,
              String(
                (failed.data as any)?.message ??
                  'This bill can no longer be changed.',
              ),
            );
            return;
          }
          const serverMsg =
            failed.data &&
            (failed.data.message || JSON.stringify(failed.data));
          throw new Error(serverMsg || 'Failed to save billing changes');
        }

        // Update baseline so future comparisons are correct
        originalQuantitiesRef.current = displayedItems.reduce<
          Record<string, number>
        >((acc, item: any) => {
          acc[item.menuItemCode] = Number(item.quantity ?? 0) || 0;
          return acc;
        }, {});

        // Reset isBillChanged → false (button returns to inactive/grey state)
        clearPendingChanges();
        setVoidMetadata((current) => {
          const next = { ...current };
          voidCandidates.forEach((candidate: any) => {
            delete next[candidate.menuItemCode];
          });
          return next;
        });
        resetVoidState();
        AppAlert.alert('Saved', 'Billing changes saved successfully.');
      } catch (error) {
        AppAlert.alert(
          'Save failed',
          error instanceof Error
            ? error.message
            : 'Failed to save billing changes',
        );
      } finally {
        billingSaveInFlightRef.current = false;
        setIsSavingBillingChanges(false);
      }
    })();
  };

  // ── Effects ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isPresetListView) return;
    let isMounted = true;
    void (async () => {
      try {
        const response = await apiClient.getVoidPresets();
        if (!isMounted) return;
        setVoidPresetItems(
          response.ok && Array.isArray(response.data) ? response.data : [],
        );
      } catch {
        if (isMounted) setVoidPresetItems([]);
      }
    })();
    return () => {
      isMounted = false;
    };
  }, [isPresetListView]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // ── fromCart effect ────────────────────────────────────────────────────────
  useEffect(() => {
    const targetTableNo = String(tableName ?? tableNo ?? '').trim();
    const targetInvoiceNo = String(routeInvoiceNo ?? '').trim() || undefined;
    const returningFromCart = fromCart === '1';

    if (!targetTableNo) return;

    if (
      !returningFromCart &&
      lastConfirmedOrder &&
      String(lastConfirmedOrder.tableNo ?? '').trim() === targetTableNo
    ) {
      return;
    }

    let isMounted = true;

    if (returningFromCart) {
      useOrderStore.getState().clearLastConfirmedOrder();
      setCartItemsInStore([]);
    }

    setIsLoadingBillFromDb(true);

    // Capture as a stable local boolean so the async closure always reads
    // the value from *this* effect invocation — avoids stale-closure lint errors.
    const isFromCart = returningFromCart;

    const fetchBillData = async () => {
      try {
        const response = await apiClient.getActiveBillItems(
          targetTableNo,
          targetInvoiceNo,
        );

        if (!isMounted || !response.ok || !response.data?.data) return;

        const data = response.data.data;
        const freshItems = Array.isArray(data.items) ? data.items : [];

        setCartItemsInStore(freshItems);

        // FIX: Prefer server-returned tableNo, fall back to route param
        const resolvedTableNo = String(data.tableNo ?? targetTableNo ?? '').trim();

        useOrderStore.getState().setLastConfirmedOrder({
          orderType: data.orderType || 'DI',
          tableNo: resolvedTableNo,
          userId: data.userId || 'SYSTEM',
          tableGrpId: data.tableGrpId || '',
          lPax: resolvePaxValue(data.lPax, (data as any).LPax, localPax),
          fPax: resolvePaxValue(data.fPax, (data as any).FPax, foreignPax),
          invoiceNo: targetInvoiceNo ?? data.invoiceNo ?? undefined,
          createdAt: data.createdAt || new Date().toISOString(),
          items: freshItems.map((item: any) => ({
          ...item,
            menuItemCode: item.menuItemCode || item.ItemCode || item.itemCode,
            menuItmDes: item.menuItmDes || item.ItemDescription || '',
            salesPrice: Number(item.salesPrice ?? item.SalesPrice ?? 0),
            quantity: Number(item.quantity ?? item.QTY ?? 0),
            itemRemarks: item.itemRemarks || item.ItemRemarks || '',
          })),
        });

        // ✅ FIX: When coming from cart, establish fresh baseline and clear changes flag
        if (isFromCart && isMounted) {
          originalQuantitiesRef.current = freshItems.reduce(
            (acc: Record<string, number>, item: any) => {
              const code = item.menuItemCode || item.ItemCode || item.itemCode;
              acc[code] = Number(item.quantity ?? item.QTY ?? 0) || 0;
              return acc;
            },
            {} as Record<string, number>,
          );
          originalTableNoRef.current = resolvedTableNo;
          setBillingHasChanges(false);
          setPendingAdditions({});
          setVoidMetadata({});
        }

        setDbInvoiceNo(targetInvoiceNo ?? data.invoiceNo ?? null);
        setDbLPax(resolvePaxValue(data.lPax, (data as any).LPax, localPax));
        setDbFPax(resolvePaxValue(data.fPax, (data as any).FPax, foreignPax));
        // Capture BillNetTotal from Tbl_HoldUps (null when not yet posted)
        if (isMounted) {
          setNetTotal(data.billNetTotal !== undefined && data.billNetTotal !== null ? Number(data.billNetTotal) : null);
        }
      } catch (error) {
        console.error('[BillingScreen] Error fetching bill:', error);
      } finally {
        if (isMounted) setIsLoadingBillFromDb(false);
      }
    };

    fetchBillData();

    return () => {
      isMounted = false;
    };
  }, [tableName, tableNo, routeInvoiceNo, fromCart, forceRefresh, localPax, foreignPax, resolvePaxValue]);

  useEffect(() => {
    if (!activeTableNo) {
      originalQuantitiesRef.current = {};
      originalTableNoRef.current = '';
      return;
    }

    // ✅ FIX: Don't reinitialize baseline if already set for this table
    const hasBaseline =
      originalTableNoRef.current === activeTableNo &&
      Object.keys(originalQuantitiesRef.current).length > 0;
    if (hasBaseline) return;

    const sourceItems = lastConfirmedOrder?.items?.length
      ? lastConfirmedOrder.items
      : cartItems;
    if (!sourceItems.length) return;

    originalQuantitiesRef.current = sourceItems.reduce<Record<string, number>>(
      (acc, item) => {
        acc[item.menuItemCode] = Number(item.quantity ?? 0) || 0;
        return acc;
      },
      {},
    );
    originalTableNoRef.current = activeTableNo;

    // ✅ FIX: Ensure changes flag is false when baseline is freshly set
    setBillingHasChanges(false);
  }, [activeTableNo, cartItems, lastConfirmedOrder?.items]);

  useEffect(() => {
    setBillingHasChanges(hasQuantityChangesFromBaseline());
  }, [hasQuantityChangesFromBaseline]);

 useEffect(() => {
  const handler = () => {
    if (isBillChanged) {
      AppAlert.alert(
        'Unsaved Changes',
        'You have unsaved changes. Please save before going back.',
        [{ text: 'OK', style: 'default' }]
      );
      return true;
    }
    router.replace('/(tabs)');
    return true;
  };
  const subscription = BackHandler.addEventListener(
    'hardwareBackPress',
    handler,
  );
  return () => subscription.remove();
}, [isBillChanged, router]);

  // ── JSX ────────────────────────────────────────────────────────────────────
  return (
    <View style={[s.container,{paddingLeft:insets.left,paddingRight:insets.right}]}>
      <StatusBar barStyle={isDark?'light-content':'dark-content'} backgroundColor={OperationalColors.canvas} />

      {/* HEADER */}
      <View style={[s.header, { paddingTop: insets.top+18, minHeight: (height<500?78:104)+insets.top }]}>
        <Text pointerEvents="none" style={{position:'absolute',top:insets.top+5,left:0,right:0,textAlign:'center',fontSize:7,letterSpacing:1.7,color:OperationalColors.muted}}>ORDER MANAGEMENT</Text>
        <View style={s.headerTopRow}>
          <TouchableOpacity
            style={s.backButton}
            onPress={goBack}
            disabled={isHydratingBill}
          >
            <Image
              source={require('../../assets/icons/blackback.png')}
              style={s.backIcon}
              resizeMode="contain"
            />
          </TouchableOpacity>

          <Text style={s.headerTitle}>Billing</Text>

          <View style={s.headerActions}>
            {/* Customer details: opens the same popup any time, even after Skip. */}
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={openCustomerModal}
              style={s.customerButton}
              accessibilityRole="button"
              accessibilityLabel="Open customer details"
            >
              <Ionicons name="person-outline" size={16} color={OperationalColors.primary} />
              {hasCustomerRecord ? <View style={s.customerButtonDot} /> : null}
            </TouchableOpacity>

            <TouchableOpacity
              activeOpacity={0.85}
              onPress={handleNewOrder}
              style={s.newOrderButton}
            >
              <Ionicons name="add" size={14} color={OperationalColors.onPrimary} />
              <Text style={s.newOrderButtonText}>New Order</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>

      {/* TOAST BANNER */}
      {toastMessage && (
        <View style={s.toastBanner} pointerEvents="none">
          <Text style={s.toastBannerText}>{toastMessage}</Text>
        </View>
      )}

      {/* TABLE INFO */}
      <View style={s.fixedInfo}>
        <View style={s.logoContainer}>
          <Image
            source={require('../../assets/images/millamirissa.png')}
            style={s.logo}
            resizeMode="contain"
          />
        </View>

        {/* Show DB-resolved tableNo (TA-XXXX for take-away, table name for dine-in) */}
        <Text style={s.tableNumber}>
          {(lastConfirmedOrder as any)?.orderType === 'TA'
            ? `Take Away - ${activeTableNo || lastConfirmedOrder?.tableNo || '—'}`
            : `Table - ${activeTableNo || tableName || tableNo || '—'}`}
        </Text>

        {/* Invoice number — shown once confirmed */}
        {!!(dbInvoiceNo || lastConfirmedOrder?.invoiceNo) && (
          <Text style={[s.dateText, { fontSize: isTablet ? 14 : isSmall ? 10 : 11, marginTop: 2, opacity: 0.8 }]}>
            Invoice: {dbInvoiceNo || lastConfirmedOrder?.invoiceNo}
          </Text>
        )}

        {/* Order type badge */}
        <Text style={s.dateText}>
          {timeStr}{'  '}{dateStr}
        </Text>

        {/* Saved customer for this table — always BELOW the date, in the same
            small style. Name + the phone OR email captured once in the popup.
            includeFontPadding is off so the icon sits exactly on the text
            baseline instead of floating above it on Android. */}
        {hasCustomerRecord && (customerName.trim() || customerPhone.trim() || customerEmail.trim()) ? (
          <View style={s.customerSummaryRow}>
            <Ionicons
              name="person-circle-outline"
              size={isTablet ? 14 : isSmall ? 11 : 12}
              color={OperationalColors.primary}
              style={s.customerSummaryIcon}
            />
            <Text
              style={[s.dateText, s.customerSummaryText, { fontSize: isTablet ? 14 : isSmall ? 10 : 11 }]}
              numberOfLines={1}
            >
              {[
                customerName.trim() || customerLookupCusCode.trim(),
                customerPhone.trim() || customerEmail.trim(),
              ].filter(Boolean).join('  ·  ')}
            </Text>
          </View>
        ) : null}
      </View>

      {/* ITEMS LIST */}
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={[s.content, { paddingBottom: insets.bottom }]}
      >
        {!billIsOpen ? (
          <View style={[s.billSyncCard, s.billSyncCardError]}>
            <Text style={[s.billSyncTitle, s.billSyncTitleError]}>Bill closed</Text>
            <Text style={s.billSyncText}>
              {billClosedNotice ||
                'This bill was settled or voided at the cashier. Nothing can be saved.'}
            </Text>
            <TouchableOpacity
              style={s.billSyncRetry}
              activeOpacity={0.85}
              onPress={() => {
                setBillClosedNotice('');
                void loadTableBill(0);
                void fetchOrderDetails();
              }}
            >
              <Text style={s.billSyncRetryText}>Reload bill</Text>
            </TouchableOpacity>
          </View>
        ) : null}

        {isLoadingBillFromDb ? (
          <View style={s.loadingCard}>
            <ActivityIndicator size="large" color={OperationalColors.primary} />
            <Text style={s.loadingText}>Loading bill...</Text>
          </View>
        ) : (
          <>
            {billingSections.map((section) => (
              <React.Fragment key={section.categoryCode}>
                <View style={s.billingSectionHeader}>
                  <Text style={s.billingSectionHeaderText}>
                    {section.label}
                  </Text>
                  <View style={s.billingSectionHeaderLine} />
                </View>

                {section.items.map((item: any, index: number) => (
                  <View
                    key={`${item.menuItemCode}-${index}`}
                    style={s.billItemBlock}
                  >
                    <View style={s.itemRow}>
                      <Text style={s.itemName} numberOfLines={2}>
                        {item.menuItmDes}
                      </Text>
                      <View style={s.itemRightBlock}>
                        <Text style={s.itemPrice}>
                          Lkr{' '}
                          {(
                            Number(item.salesPrice ?? 0) *
                            Number(item.quantity ?? 0)
                          ).toFixed(2)}
                        </Text>
                        <View style={s.qtyPill}>
                          <TouchableOpacity
                            disabled={item.openItm === 'Y' || useItemStore.getState().items.some(c => String(c.MenuItemCode ?? c.MenuItmId ?? '').trim() === item.menuItemCode && ['1','true','y'].includes(String(c.AskForPrice ?? '').toLowerCase()))}
                            onPress={() =>
                              updateDisplayedQuantity(item.menuItemCode, -1)
                            }
                            onLongPress={() =>
                              openVoidModal(item.menuItemCode)
                            }
                            style={s.qtyBtn}
                            delayLongPress={300}
                          >
                            <Ionicons
                              name="remove"
                              size={isTablet ? 16 : 12}
                              color={OperationalColors.text}
                            />
                          </TouchableOpacity>
                          <Text style={s.qtyText}>{item.quantity}</Text>
                          <TouchableOpacity
                            disabled={item.openItm === 'Y' || useItemStore.getState().items.some(c => String(c.MenuItemCode ?? c.MenuItmId ?? '').trim() === item.menuItemCode && ['1','true','y'].includes(String(c.AskForPrice ?? '').toLowerCase()))}
                            onPress={() =>
                              updateDisplayedQuantity(item.menuItemCode, 1)
                            }
                            style={s.qtyBtn}
                          >
                            <Ionicons
                              name="add"
                              size={isTablet ? 16 : 12}
                              color={OperationalColors.text}
                            />
                          </TouchableOpacity>
                        </View>
                        {Number(item.posQty ?? 0) > 0 ? (
                          <Text style={s.qtyLockedTag}>
                            {`${item.posQty} on POS`}
                          </Text>
                        ) : null}
                      </View>
                    </View>

                    {pendingVoidItemId === item.menuItemCode && (
                      <TouchableOpacity
                        activeOpacity={0.85}
                        style={s.inlineVoidActionBtn}
                        onPress={() => openVoidModal(item.menuItemCode)}
                      >
                        <View
                          style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          <Text style={s.inlineVoidActionText}>
                            Add Void Remark
                          </Text>
                        </View>
                      </TouchableOpacity>
                    )}

                    {'itemRemarks' in item && item.itemRemarks ? (
                      <TouchableOpacity
                        activeOpacity={0.8}
                        onPress={() => openBillingRemarkModal(item)}
                        style={s.billingRemarkRow}
                      >
                        <Text style={s.billingRemarkText} numberOfLines={2}>
                          {item.itemRemarks}
                        </Text>
                      </TouchableOpacity>
                    ) : null}

                    {index < section.items.length - 1 ? (
                      <View style={s.itemDivider} />
                    ) : null}
                  </View>
                ))}
              </React.Fragment>
            ))}

            {/* ── ADD MORE BUTTON ── */}
            <View style={s.addMoreWrap}>
              <TouchableOpacity
                style={s.addMoreBtn}
                activeOpacity={0.85}
                onPress={() => {
                  if (printInFlight.current) return;
                  if (!billIsOpen) {
                    AppAlert.alert(
                      'Bill closed',
                      'This bill was settled or voided at the cashier. Reopen the bill to add items.',
                    );
                    return;
                  }
                  const activeOrderType: string =
                    (lastConfirmedOrder as any)?.orderType ||
                    String(useOrderStore.getState().lastConfirmedOrder?.orderType ?? '') ||
                    'DI';

                  if (displayedItems.length > 0) {
                    const activeTable = String(
                      tableName ?? tableNo ?? '',
                    ).trim();
                    const activeInvoice = String(
                      dbInvoiceNo ?? routeInvoiceNo ?? '',
                    ).trim();
                    useOrderStore.getState().setLastConfirmedOrder({
                      orderType: activeOrderType,
                      tableNo: activeTable,
                      userId: 'SYSTEM',
                      tableGrpId: '',
                      lPax: resolvePaxValue(dbLPax, localPax),
                      fPax: resolvePaxValue(dbFPax, foreignPax),
                      invoiceNo: activeInvoice || undefined,
                      createdAt: new Date().toISOString(),
                      items: displayedItems.map((item) => ({
                        menuItemCode: item.menuItemCode,
                        menuItmDes: item.menuItmDes ?? '',
                        salesPrice: item.salesPrice ?? 0,
                        quantity: item.quantity,
                        itemRemarks: item.itemRemarks ?? '',
                      })),
                    } as any);
                  }

                  const activeConfirmedOrder =
                    useOrderStore.getState().lastConfirmedOrder ?? lastConfirmedOrder;
                  const confirmedBaseline = activeConfirmedOrder?.items?.length ? activeConfirmedOrder.items : displayedItems;
                  const comboBill = confirmedBaseline.some((item: any) => item.setMenu || item.comboSelections?.length || useItemStore.getState().items.some(c =>
                    String(c.MenuItemCode ?? c.MenuItmId ?? '').trim() === item.menuItemCode &&
                    [c.SetMenu, c.ComboItems].some(value => ['1','true','y'].includes(String(value ?? '').trim().toLowerCase()))));
                  const baseItemsForSelection = (
                    activeConfirmedOrder?.items?.length
                      ? activeConfirmedOrder.items
                      : displayedItems
                  ).map((item: any) => ({
                    ...item,
                    readOnly: comboBill || item.readOnly === true || item.openItm === 'Y' || useItemStore.getState().items.some(c => String(c.MenuItemCode ?? c.MenuItmId ?? '').trim() === item.menuItemCode && ['1','true','y'].includes(String(c.AskForPrice ?? '').toLowerCase())),
                    menuItemCode: item.menuItemCode,
                    menuItmDes: item.menuItmDes ?? '',
                    salesPrice: Number(item.salesPrice ?? 0) || 0,
                    quantity: Math.max(0, Number(item.quantity ?? 0) || 0),
                    itemRemarks: item.itemRemarks ?? '',
                  }));

                  useCartStore.getState().setCartItems(baseItemsForSelection);

                  const resolvedTableNo = String(
                    lastConfirmedOrder?.tableNo ??
                      tableNo ??
                      tableName ??
                      '',
                  );

                  const resolvedTableName = String(
                    tableName ??
                      lastConfirmedOrder?.tableNo ??
                      '',
                  );

                  router.push({
                    pathname: '/Screens/selectitems',
                    params: {
                      tableName: resolvedTableName,
                      tableNo: resolvedTableNo,
                      invoiceNo: String(
                        dbInvoiceNo ??
                          routeInvoiceNo ??
                          lastConfirmedOrder?.invoiceNo ??
                          '',
                      ),
                      localPax: String(
                        resolvePaxValue(lastConfirmedOrder?.lPax, localPax, dbLPax),
                      ),
                      foreignPax: String(
                        resolvePaxValue(lastConfirmedOrder?.fPax, foreignPax, dbFPax),
                      ),
                      floor: String(floor ?? ''),
                      fromBilling: '1',
                      status: 'Active',
                      orderType: activeOrderType,
                      customTable: customTable === '1' ? '1' : '',
                    },
                  });
                }}
              >
                <Text style={s.addMoreText}>+ Add More</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </ScrollView>

      {/* FOOTER */}
      <View style={s.footer}>
        <View style={s.topDivider} />
        <View style={s.totalRow}>
          <Text style={s.totalLabel}>Gross Total (Lkr)</Text>
          <Text style={s.totalValue}>{grossTotal.toFixed(2)}</Text>
        </View>
        {netTotal !== null && (
          <View style={s.totalRow}>
            <Text style={s.netTotalLabel}>Net Total (Lkr)</Text>
            <Text style={s.netTotalValue}>{netTotal.toFixed(2)}</Text>
          </View>
        )}
        <View style={{ flexDirection: 'row', gap: 8 }}>
        <TouchableOpacity
          style={[
            s.printBtn,
            { flex: 1, backgroundColor: footerButtonBackgroundColor },
            !isBillChanged && { opacity: 0.6 },
          ]}
          activeOpacity={isBillChanged && billIsOpen && !isSavingBillingChanges ? 0.85 : 1}
          onPress={handleSaveChanges}
          disabled={!isBillChanged || !billIsOpen || isSavingBillingChanges || printBusy}
        >
          <Text style={[s.printText, { fontSize: isTablet ? 17 : 12 }]}>{footerButtonLabel}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Print Confirmation"
          disabled={!billIsOpen || isSavingBillingChanges || isHydratingBill || isLoadingBillFromDb || printBusy}
          style={[s.printBtn, { flex: 1, backgroundColor: OperationalColors.primary },
            (!billIsOpen || isSavingBillingChanges || isHydratingBill || isLoadingBillFromDb || printBusy) && { opacity: 0.5 }]}
          onPress={prepareBillPrint}>
          <Text style={[s.printText, { fontSize: isTablet ? 17 : 12 }]}>{printBusy?'Preparing / Printing…':'Print Confirmation'}</Text>
        </TouchableOpacity>
        </View>
      </View>

      <Modal visible={preparedPrint!==null} transparent animationType="fade" onRequestClose={()=>{if(!printBusy)setPreparedPrint(null);}}>
        <View style={{flex:1,backgroundColor:'rgba(40,30,20,0.55)',justifyContent:'center',alignItems:'center',padding:16}}>
          <View accessibilityViewIsModal style={{backgroundColor:OperationalColors.canvas,borderRadius:18,padding:18,width:'100%',maxWidth:720,maxHeight:'92%'}}>
            <Text style={{fontSize:20,fontWeight:'700',color:OperationalColors.primary}}>Print Confirmation</Text>
            <ScrollView contentContainerStyle={{paddingBottom:12}}>
              {preparedPrint&&<><Text style={{color:OperationalColors.muted,marginTop:10}}>{preparedPrint.preferences.printerName||'Saved printer'} · {preparedPrint.preferences.paper==='custom'?preparedPrint.preferences.customWidth:preparedPrint.preferences.paper} mm · 1 copy</Text>
              <BillPrintPreview bill={preparedPrint.bill} preferences={preparedPrint.preferences}/></>}
              <Text style={{color:OperationalColors.muted,lineHeight:20}}>Posted POS items only. Print does not save, settle or close this bill. Check the receipt before retrying an interrupted print.</Text>
            </ScrollView>
            <Text style={{color:OperationalColors.muted,fontSize:12,marginTop:8}}>PDF uses saved paper width, font, scale, margins and feed spacing. No printer connection needed. Auto-cut does not apply to PDF.</Text>
            <TouchableOpacity disabled={printBusy} onPress={exportPreparedPdf} style={{borderWidth:1,borderColor:OperationalColors.primary,padding:14,borderRadius:10,alignItems:'center',marginTop:12,opacity:printBusy?0.6:1}}><Text style={{color:OperationalColors.primary,fontWeight:'700'}}>{printBusy?'Please wait…':'Export PDF'}</Text></TouchableOpacity>
            <TouchableOpacity disabled={printBusy} onPress={sendBillPrint} style={{backgroundColor:OperationalColors.primary,padding:16,borderRadius:10,alignItems:'center',marginTop:12,opacity:printBusy?0.6:1}}><Text style={{color:'#fff',fontWeight:'700'}}>{printBusy?'Connecting / Printing…':'Confirm & Print'}</Text></TouchableOpacity>
            <TouchableOpacity disabled={printBusy} onPress={()=>setPreparedPrint(null)} style={{padding:14,alignItems:'center'}}><Text style={{color:OperationalColors.primary}}>Cancel</Text></TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* VOID MODAL */}
      <Modal
        visible={isVoidModalVisible}
        animationType="fade"
        transparent
        onRequestClose={handleVoidCancel}
      >
        <TouchableWithoutFeedback onPress={handleVoidCancel}>
          <View style={s.voidModalOverlay}>
            <TouchableWithoutFeedback>
              <View style={s.voidCard}>
                {isManagerAuthView ? (
                  <View style={s.managerAuthCardBody}>
                    <View style={s.managerAuthHeaderRow}>
                      <Text style={s.managerAuthTitle}>
                        Manager Authentication
                      </Text>
                      <TouchableOpacity
                        onPress={() => setIsManagerAuthView(false)}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="close" size={22} color={OperationalColors.text} />
                      </TouchableOpacity>
                    </View>

                    <View style={s.managerAuthFieldGroup}>
                      <Text style={s.managerAuthLabel}>
                        Manager Username:
                      </Text>
                      <View
                        style={[
                          s.managerAuthInputBox,
                          managerIdError
                            ? s.managerAuthInputBoxError
                            : null,
                        ]}
                      >
                        <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                          style={s.managerAuthInput}
                          placeholder="Enter Manager Username"
                          placeholderTextColor="rgba(0, 0, 0, 0.25)"
                          value={managerName}
                          onChangeText={(text) => {
                            setManagerName(text);
                            if (managerIdError) setManagerIdError('');
                          }}
                          onFocus={() => setIsManagerAuthView(true)}
                        />
                      </View>
                      {!!managerIdError && (
                        <Text style={s.managerAuthErrorText}>
                          {managerIdError}
                        </Text>
                      )}
                    </View>

                    <View style={s.managerAuthFieldGroup}>
                      <Text style={s.managerAuthLabel}>
                        Manager Password:
                      </Text>
                      <View
                        style={[
                          s.managerAuthInputBox,
                          managerPasswordError
                            ? s.managerAuthInputBoxError
                            : null,
                        ]}
                      >
                        <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                          style={s.managerAuthInput}
                          placeholder="Enter Password"
                          placeholderTextColor="rgba(0, 0, 0, 0.25)"
                          value={managerPassword}
                          onChangeText={(text) => {
                            setManagerPassword(text);
                            if (managerPasswordError)
                              setManagerPasswordError('');
                          }}
                          secureTextEntry
                        />
                      </View>
                      {!!managerPasswordError && (
                        <Text style={s.managerAuthErrorText}>
                          {managerPasswordError}
                        </Text>
                      )}
                    </View>

                    <View style={s.managerAuthFooter}>
                      <TouchableOpacity
                        style={[
                          s.confirmActionButtonPrimary,
                          managerVerifying ? { opacity: 0.6 } : null,
                        ]}
                        onPress={handleVoidConfirm}
                        activeOpacity={0.85}
                        disabled={managerVerifying}
                      >
                        <View style={s.confirmIconWrap}>
                          <Ionicons
                            name="checkmark"
                            size={18}
                            color={OperationalColors.onPrimary}
                          />
                        </View>
                        <Text style={s.confirmButtonLabelInlineText}>
                          {managerVerifying ? 'Verifying...' : 'Confirm'}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                ) : isPresetListView ? (
                  <View style={s.presetListCardBody}>
                    <View style={s.presetListHeaderRow}>
                      <TouchableOpacity
                        style={s.presetBackButton}
                        activeOpacity={0.8}
                        onPress={() => setIsPresetListView(false)}
                      >
                        <Ionicons
                          name="arrow-back"
                          size={18}
                          color={OperationalColors.text}
                        />
                      </TouchableOpacity>
                      <Text style={s.presetListTitle}>
                        Select Preset Remark
                      </Text>
                      <View style={s.presetBackButtonSpacer} />
                    </View>
                    <ScrollView
                      showsVerticalScrollIndicator={false}
                      contentContainerStyle={s.presetListContent}
                    >
                      {voidPresetItems.length > 0 ? (
                        voidPresetItems.map((item, index) => (
                          <TouchableOpacity
                            key={String(item.VoidRmkId ?? index)}
                            activeOpacity={0.82}
                            style={s.presetListRow}
                            onPress={() => {
                              setVoidRemark(
                                String(item.VoidDescription ?? '').trim(),
                              );
                              setIsPresetListView(false);
                            }}
                          >
                            <Text style={s.presetListRowText}>
                              {String(item.VoidDescription ?? '').trim()}
                            </Text>
                            <Ionicons
                              name="chevron-forward"
                              size={18}
                              color={OperationalColors.primary}
                            />
                          </TouchableOpacity>
                        ))
                      ) : (
                        <View style={s.presetListEmptyWrap}>
                          <Text style={s.presetListEmptyText}>
                            No preset remarks available.
                          </Text>
                        </View>
                      )}
                    </ScrollView>
                  </View>
                ) : (
                  <View style={s.voidCardBody}>
                    <ScrollView
                      showsVerticalScrollIndicator
                      contentContainerStyle={s.voidCardContent}
                      style={s.voidCardScroll}
                    >
                      <View style={s.metaSpecificationsStack}>
                        <View style={s.metaRowInline}>
                          <Text style={s.metaLabelStyle}>Void Item:</Text>
                          <Text style={s.metaValueStyle}>
                            {activeVoidItem?.menuItmDes || 'N/A'}
                          </Text>
                        </View>
                        <View
                          style={[
                            s.metaRowInline,
                            { alignItems: 'center' },
                          ]}
                        >
                          <Text style={s.metaLabelStyle}>
                            Remove Quantity:
                          </Text>
                          <View
                            style={{
                              flexDirection: 'row',
                              alignItems: 'center',
                              marginLeft: 8,
                            }}
                          >
                            <TouchableOpacity
                              onPress={() =>
                                setVoidQuantity((q) =>
                                  Math.max(1, (q || 1) - 1),
                                )
                              }
                              style={s.voidQtyBtn}
                              activeOpacity={0.8}
                            >
                              <Ionicons
                                name="remove"
                                size={16}
                                color={OperationalColors.text}
                              />
                            </TouchableOpacity>
                            <Text
                              style={[
                                s.metaValueStyle,
                                { minWidth: 32, textAlign: 'center' },
                              ]}
                            >
                              {String(voidQuantity || 1).padStart(2, '0')}
                            </Text>
                            <TouchableOpacity
                              onPress={() =>
                                setVoidQuantity((q) =>
                                  Math.min(
                                    activeVoidItem?.quantity ?? 9999,
                                    (q || 1) + 1,
                                  ),
                                )
                              }
                              style={s.voidQtyBtn}
                              activeOpacity={0.8}
                            >
                              <Ionicons name="add" size={16} color={OperationalColors.text} />
                            </TouchableOpacity>
                          </View>
                        </View>
                      </View>

                      <Text style={s.inputFieldLabelOutside}>
                        Void Remarks:
                      </Text>
                      <View style={s.textareaWrapperContainer}>
                        <View style={s.textAreaInputBox}>
                          <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                            style={s.textAreaTextInput}
                            placeholder="Add Void Remark..."
                            placeholderTextColor="rgba(0, 0, 0, 0.25)"
                            multiline
                            numberOfLines={4}
                            value={voidRemark}
                            onChangeText={setVoidRemark}
                          />
                        </View>
                        <TouchableOpacity
                          activeOpacity={0.82}
                          style={s.presetToggleButton}
                          onPress={() => setIsPresetListView(true)}
                        >
                          <Text style={s.presetToggleButtonText}>
                            Preset
                          </Text>
                          <Ionicons name="albums" size={14} color={OperationalColors.onPrimary} />
                        </TouchableOpacity>
                      </View>

                      <Text style={s.inputFieldLabelOutside}>
                        Manager Name:
                      </Text>
                      <TouchableOpacity
                        activeOpacity={0.9}
                        onPress={() => setIsManagerAuthView(true)}
                      >
                        <View style={s.singleLineInputBoxWrapper}>
                          <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                            style={s.singleLineInputField}
                            placeholder="Enter Manager Username"
                            placeholderTextColor="rgba(0, 0, 0, 0.25)"
                            value={managerName}
                            onChangeText={(text) => {
                              setManagerName(text);
                              if (managerIdError) setManagerIdError('');
                            }}
                            onFocus={() => setIsManagerAuthView(true)}
                          />
                        </View>
                      </TouchableOpacity>
                    </ScrollView>

                    <View style={s.voidCardFooter}>
                      <View style={s.ctaButtonControlRowGroup}>
                        <TouchableOpacity
                          style={s.confirmActionButtonPrimary}
                          onPress={handleVoidConfirm}
                          activeOpacity={0.85}
                        >
                          <View style={s.confirmIconWrap}>
                            <Ionicons
                              name="checkmark"
                              size={18}
                              color={OperationalColors.onPrimary}
                            />
                          </View>
                          <Text style={s.confirmButtonLabelInlineText}>
                            Confirm
                          </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                          style={s.cancelActionButtonOutlineSecondary}
                          onPress={handleVoidCancel}
                          activeOpacity={0.85}
                        >
                          <Text style={s.cancelButtonLabelInlineText}>
                            Cancel
                          </Text>
                        </TouchableOpacity>
                      </View>
                    </View>
                  </View>
                )}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {/* BILLING REMARK MODAL */}
      <Modal
        visible={billingRemarkVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setBillingRemarkVisible(false)}
      >
        <TouchableWithoutFeedback
          onPress={() => setBillingRemarkVisible(false)}
        >
          <View style={s.remarkModalOverlay}>
            <TouchableWithoutFeedback>
              <View style={s.remarkCard}>
                {!billingIsViewingPresets ? (
                  <>
                    <View style={s.remarkCardHeader}>
                      <Text style={s.remarkCardHeaderTitle}>
                        Order Remark
                      </Text>
                      <TouchableOpacity
                        onPress={() => setBillingRemarkVisible(false)}
                        activeOpacity={0.8}
                      >
                        <Ionicons name="close" size={22} color={OperationalColors.text} />
                      </TouchableOpacity>
                    </View>
                    <View style={s.remarkCardBody}>
                      <ScrollView
                        showsVerticalScrollIndicator
                        contentContainerStyle={s.remarkCardContent}
                        style={s.remarkScrollArea}
                      >
                        <View style={s.tagsWrap}>
                          {billingModalTags.map((t, index) => (
                            <View
                              key={`${t}-${index}`}
                              style={s.tagBadge}
                            >
                              <TouchableOpacity
                                onPress={() => billingEditTag(t, index)}
                                style={s.tagLabelBtn}
                                activeOpacity={0.75}
                              >
                                <Text style={s.tagText}>{t}</Text>
                              </TouchableOpacity>
                              <TouchableOpacity
                                onPress={() => billingRemoveTag(t)}
                                style={s.tagClose}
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
                        <View style={s.remarkInputRow}>
                          <View style={s.remarkInputShell}>
                            <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                              value={billingRemarkDraft}
                              onChangeText={setBillingRemarkDraft}
                              placeholder="Type custom remark"
                              placeholderTextColor="rgba(0,0,0,0.5)"
                              style={s.remarkInput}
                            />
                            <TouchableOpacity
                              onPress={() => {
                                setBillingIsViewingPresets(true);
                                void loadBillingRemarkPresets();
                              }}
                              style={s.remarkDropdownIconBtn}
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
                            style={s.addTagBtn}
                            onPress={() =>
                              billingAddTag(billingRemarkDraft)
                            }
                          >
                            <Text style={s.addTagText}>Add Tag</Text>
                          </TouchableOpacity>
                        </View>
                      </ScrollView>
                      <TouchableOpacity
                        style={s.saveRemarkBtn}
                        onPress={saveBillingRemarks}
                        activeOpacity={0.85}
                      >
                        <Text style={s.saveRemarkText}>Save Remarks</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <>
                    <View style={s.remarkCardHeader}>
                      <TouchableOpacity
                        onPress={() => setBillingIsViewingPresets(false)}
                        activeOpacity={0.8}
                        style={s.remarkHeaderIconBtn}
                      >
                        <Ionicons
                          name="arrow-back"
                          size={22}
                          color={OperationalColors.text}
                        />
                      </TouchableOpacity>
                      <Text style={s.remarkCardHeaderTitle}>
                        Select Preset Remark
                      </Text>
                      <TouchableOpacity
                        onPress={() => setBillingRemarkVisible(false)}
                        activeOpacity={0.8}
                        style={s.remarkHeaderIconBtn}
                      >
                        <Ionicons name="close" size={22} color={OperationalColors.text} />
                      </TouchableOpacity>
                    </View>
                    <View style={s.presetsDivider} />
                    {billingLoadingPresets ? (
                      <View style={s.presetsLoaderWrap}>
                        <ActivityIndicator size="small" color={OperationalColors.primary} />
                      </View>
                    ) : (
                      <ScrollView
                        showsVerticalScrollIndicator
                        contentContainerStyle={s.presetsListContent}
                      >
                        {billingRemarkOptions.length > 0 ? (
                          billingRemarkOptions.map((r) => (
                            <TouchableOpacity
                              key={r}
                              style={s.presetsRow}
                              onPress={() => billingAddTag(r)}
                            >
                              <Text style={s.presetsRowText}>{r}</Text>
                            </TouchableOpacity>
                          ))
                        ) : (
                          <View style={s.presetsLoaderWrap}>
                            <Text
                              style={{
                                color: 'rgba(114,86,60,0.7)',
                                fontSize: 13,
                              }}
                            >
                              No presets available.
                            </Text>
                          </View>
                        )}
                      </ScrollView>
                    )}
                  </>
                )}
              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>

      {/* CUSTOMER DETAILS MODAL — table based, never part of the bill */}
      <Modal
        visible={isCustomerModalVisible}
        animationType="fade"
        transparent
        onRequestClose={finishCustomerPrompt}
      >
        {/* Tapping outside the card does nothing on purpose: losing the bill
            and losing the session must not happen from a stray finger. */}
        <View style={s.voidModalOverlay}>
          <TouchableWithoutFeedback>
            <View style={s.customerCard}>
                <View style={s.managerAuthHeaderRow}>
                  <Text style={s.managerAuthTitle}>Customer Details</Text>
                  <TouchableOpacity onPress={finishCustomerPrompt} activeOpacity={0.8}>
                    <Ionicons name="close" size={22} color={OperationalColors.text} />
                  </TouchableOpacity>
                </View>

                <View style={s.customerTableStrip}>
                  <Ionicons name="restaurant-outline" size={12} color={OperationalColors.primary} />
                  <Text style={s.customerTableStripText}>
                    {activeOrderTypeLabel} {customerTableKey || '—'}
                  </Text>
                </View>

                {/* Phone OR email — filling one locks the other. */}
                <View style={s.managerAuthFieldGroup}>
                  <Text style={s.managerAuthLabel}>Customer Phone Number:</Text>
                  <View style={[
                    s.managerAuthInputBox,
                    Boolean(customerEmail.trim()) && s.customerInputDisabled,
                  ]}>
                    <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                      style={s.managerAuthInput}
                      placeholder={customerEmail.trim() ? 'Using email instead' : 'Enter phone number'}
                      placeholderTextColor="rgba(0, 0, 0, 0.25)"
                      value={customerPhone}
                      onChangeText={changeCustomerPhone}
                      onEndEditing={blurCustomerPhone}
                      onBlur={blurCustomerPhone}
                      keyboardType="phone-pad"
                      maxLength={15}
                      editable={!isSavingCustomer && !customerEmail.trim()}
                    />
                  </View>
                </View>

                <View style={s.customerOrRow}>
                  <View style={s.customerOrLine} />
                  <Text style={s.customerOrText}>OR</Text>
                  <View style={s.customerOrLine} />
                </View>

                <View style={s.managerAuthFieldGroup}>
                  <Text style={s.managerAuthLabel}>Customer Email:</Text>
                  <View style={[
                    s.managerAuthInputBox,
                    Boolean(customerPhone.trim()) && s.customerInputDisabled,
                  ]}>
                    <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                      style={s.managerAuthInput}
                      placeholder={customerPhone.trim() ? 'Using phone instead' : 'Enter email address'}
                      placeholderTextColor="rgba(0, 0, 0, 0.25)"
                      value={customerEmail}
                      onChangeText={changeCustomerEmail}
                      onEndEditing={blurCustomerEmail}
                      onBlur={blurCustomerEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      maxLength={50}
                      editable={!isSavingCustomer && !customerPhone.trim()}
                    />
                  </View>
                  <Text style={s.customerHint}>
                    {customerLookupState === 'checking'
                      ? 'Checking the customer master…'
                      : customerLookupState === 'found'
                        ? `Existing customer · ${customerLookupCusCode || 'found'} — name loaded from the master.`
                        : customerLookupState === 'new'
                          ? 'New customer — the name you enter will be added to the customer master.'
                          : 'Phone or email — one of them is required. Type and leave the field to look it up.'}
                  </Text>
                </View>

                <View style={s.managerAuthFieldGroup}>
                  <View style={s.customerNameRow}>
                    <Text style={s.managerAuthLabel}>Customer Name:</Text>
                    {customerLookupState === 'found' ? (
                      <View style={s.customerBadge}>
                        <Ionicons name="checkmark-circle" size={11} color="#2B9662" />
                        <Text style={s.customerBadgeText}>EXISTING</Text>
                      </View>
                    ) : customerLookupState === 'new' ? (
                      <View style={[s.customerBadge, s.customerBadgeNew]}>
                        <Ionicons name="add-circle" size={11} color={OperationalColors.primary} />
                        <Text style={[s.customerBadgeText, s.customerBadgeTextNew]}>NEW CUSTOMER</Text>
                      </View>
                    ) : null}
                  </View>
                  <View style={s.managerAuthInputBox}>
                    <TextInput keyboardAppearance={isDark ? 'dark' : 'light'}
                      style={s.managerAuthInput}
                      placeholder="Enter customer name"
                      placeholderTextColor="rgba(0, 0, 0, 0.25)"
                      value={customerName}
                      onChangeText={(text) => { setCustomerName(text); if (customerError) setCustomerError(''); }}
                      editable={!isSavingCustomer}
                    />
                  </View>
                </View>

                {!!customerError && <Text style={s.managerAuthErrorText}>{customerError}</Text>}

                <View style={s.customerFooter}>
                  <TouchableOpacity
                    style={s.customerSkipButton}
                    onPress={finishCustomerPrompt}
                    disabled={isSavingCustomer}
                    activeOpacity={0.85}
                  >
                    <Text style={s.customerSkipText}>Skip</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[s.customerSaveButton, isSavingCustomer && { opacity: 0.7 }]}
                    onPress={() => void saveCustomerContact()}
                    disabled={isSavingCustomer}
                    activeOpacity={0.85}
                  >
                    {isSavingCustomer
                      ? <ActivityIndicator size="small" color={OperationalColors.onPrimary} />
                      : <Text style={s.customerSaveText}>Save</Text>}
                  </TouchableOpacity>
                </View>
              </View>
            </TouchableWithoutFeedback>
        </View>
      </Modal>

      {/* LOADING OVERLAY */}
      {isHydratingBill && (
        <View style={s.loadingOverlay} pointerEvents="auto">
          <View style={s.loadingCard}>
            <ActivityIndicator size="large" color={OperationalColors.primary} />
            <Text style={s.loadingText}>Loading active bill...</Text>
          </View>
        </View>
      )}
    </View>
  );
}

// ─── Dynamic Styles Factory ───────────────────────────────────────────────────
function getDynamicStyles(width: number, height: number, bottomInset: number, OperationalColors: AuthColors) {
  const isTablet = width >= 600;
  const isSmall = height < 700;

  const BASE_WIDTH = isTablet ? 768 : 375;
  const scale = (size: number): number => Math.min(1.1, Math.max(0.85, width / BASE_WIDTH)) * size;

  const headerH = isTablet ? 220 : isSmall ? 80 : 150;
  const hPad = isTablet ? 40 : isSmall ? 12 : 16;
  const backBtnSize = isTablet ? 40 : isSmall ? 30 : 44;
  const backIconSize = isTablet ? 64 : isSmall ? 22 : 42;
  const titleFs = isTablet ? 32 : isSmall ? 20 : 24;

  const newOrderBtnH = isTablet ? 42 : isSmall ? 28 : 34;
  const newOrderBtnPadH = isTablet ? 16 : isSmall ? 10 : 12;
  const newOrderBtnR = 999;
  const newOrderFs = isTablet ? 15 : isSmall ? 11 : 12;

  const toastTop = headerH - 10;
  const toastLR = isTablet ? 24 : isSmall ? 12 : 16;
  const toastPadV = isTablet ? 14 : isSmall ? 8 : 10;
  const toastPadH = isTablet ? 22 : isSmall ? 12 : 16;
  const toastRadius = 999;
  const toastFs = isTablet ? 15 : isSmall ? 11 : 13;

  const fixedInfoPadT = isTablet ? 20 : isSmall ? 10 : 14;
  const fixedInfoPadB = isTablet ? 10 : isSmall ? 4 : 6;
  const logoW = isTablet ? 200 : isSmall ? 120 : 159;
  const logoH = isTablet ? 100 : isSmall ? 44 : 60;
  const logoMB = isTablet ? 16 : isSmall ? 8 : 12;
  const tableFs = isTablet ? 24 : isSmall ? 13 : 16;
  const tableMB = isTablet ? 6 : isSmall ? 2 : 4;
  const dateFs = isTablet ? 16 : isSmall ? 11 : 14;
  const dateMB = isTablet ? 20 : isSmall ? 10 : 16;

  const contentPadT = isTablet ? 14 : isSmall ? 6 : 10;
  const contentPadB = isTablet ? 16 : isSmall ? 8 : 12;
  const billItemMB = isTablet ? 12 : isSmall ? 5 : 8;
  const itemFs = isTablet ? 20 : isSmall ? 13 : 14;
  const itemRowMB = isTablet ? 4 : isSmall ? 1 : 2;
  const itemNameMR = isTablet ? 12 : isSmall ? 6 : 8;
  const itemPriceMB = isTablet ? 6 : isSmall ? 2 : 4;
  const itemDivMT = isTablet ? 14 : isSmall ? 7 : 10;
  const qtyBtnSize = isTablet ? 28 : isSmall ? 20 : 24;
  const qtyBtnRadius = isTablet ? 6 : isSmall ? 3 : 4;
  const qtyPillGap = isTablet ? 6 : isSmall ? 3 : 4;
  const qtyFs = isTablet ? 20 : isSmall ? 14 : 16;
  const qtyMinW = isTablet ? 22 : isSmall ? 14 : 16;
  const inlineVoidPadH = isTablet ? 20 : isSmall ? 10 : 14;
  const inlineVoidPadV = isTablet ? 10 : isSmall ? 4 : 6;
  const inlineVoidMT = isTablet ? 10 : isSmall ? 4 : 6;
  const inlineVoidMB = isTablet ? 12 : isSmall ? 5 : 8;
  const inlineVoidRadius = isTablet ? 12 : isSmall ? 6 : 8;
  const inlineVoidFs = isTablet ? 17 : isSmall ? 12 : 14;
  const remarkTextFs = isTablet ? 15 : isSmall ? 10 : 12;
  const remarkMT = isTablet ? 4 : isSmall ? 1 : 2;

  const addMoreMT = isTablet ? 22 : isSmall ? 10 : 16;
  const addMoreMB = isTablet ? 12 : isSmall ? 5 : 8;
  const addMoreH = isTablet ? 64 : isSmall ? 42 : 52;
  const addMoreRadius = isTablet ? 16 : isSmall ? 10 : 12;
  const addMoreBW = isTablet ? 2 : 1.5;
  const addMoreFs = isTablet ? 20 : isSmall ? 13 : 16;

  const footerPadT = isTablet ? 16 : isSmall ? 8 : 12;
  const footerPadB = isTablet ? 28 : isSmall ? 12 : 20;
  const dividerMB = isTablet ? 20 : isSmall ? 10 : 16;
  const totalFs = isTablet ? 22 : isSmall ? 12 : 14;
  const netTotalFs = isTablet ? 24 : isSmall ? 14 : 16;
  const totalMT = isTablet ? 6 : isSmall ? 2 : 4;
  const printBtnH = isTablet ? 60 : isSmall ? 42 : 48;
  const printBtnRadius = isTablet ? 16 : isSmall ? 10 : 12;
  const printBtnGap = isTablet ? 14 : isSmall ? 6 : 10;
  const printFs = isTablet ? 24 : isSmall ? 14 : 16;

  const loadingCardMinW = isTablet ? 280 : isSmall ? 180 : 220;
  const loadingCardPadV = isTablet ? 28 : isSmall ? 16 : 20;
  const loadingCardPadH = isTablet ? 32 : isSmall ? 18 : 24;
  const loadingCardR = isTablet ? 22 : isSmall ? 12 : 16;
  const loadingCardGap = isTablet ? 16 : isSmall ? 8 : 12;
  const loadingTextFs = isTablet ? 20 : isSmall ? 13 : 16;

  const voidOverlayPadH = isTablet ? 28 : isSmall ? 14 : 20;
  const voidCardRadius = isTablet ? 28 : isSmall ? 16 : 20;
  const voidCardPad = isTablet ? 22 : isSmall ? 12 : 16;
  const voidCardH = isTablet ? 680 : isSmall ? 460 : 560;
  const voidCardShadH = isTablet ? 12 : isSmall ? 5 : 8;
  const voidCardShadR = isTablet ? 22 : isSmall ? 12 : 16;

  const managerTitleFs = isTablet ? 30 : isSmall ? 19 : 24;
  const managerLabelFs = isTablet ? 17 : isSmall ? 12 : 14;
  const managerLabelMB = isTablet ? 8 : isSmall ? 4 : 6;
  const managerFieldMB = isTablet ? 18 : isSmall ? 10 : 14;
  const managerInputH = isTablet ? 56 : isSmall ? 38 : 45;
  const managerInputR = isTablet ? 12 : isSmall ? 6 : 8;
  const managerInputPH = isTablet ? 16 : isSmall ? 10 : 12;
  const managerInputBW = 2;
  const managerInputFs = isTablet ? 17 : isSmall ? 12 : 14;
  const managerErrFs = isTablet ? 14 : isSmall ? 10 : 12;
  const managerErrMT = isTablet ? 8 : isSmall ? 4 : 6;
  const managerHdrMB = isTablet ? 24 : isSmall ? 12 : 18;
  const managerFootMT = isTablet ? 12 : isSmall ? 5 : 8;

  const presetTitleFs = isTablet ? 28 : isSmall ? 17 : 22;
  const presetBackBtnSz = isTablet ? 42 : isSmall ? 28 : 34;
  const presetBackR = isTablet ? 21 : isSmall ? 14 : 17;
  const presetHdrMB = isTablet ? 18 : isSmall ? 10 : 14;
  const presetListPB = isTablet ? 10 : isSmall ? 4 : 6;
  const presetRowMinH = isTablet ? 60 : isSmall ? 40 : 48;
  const presetRowRadius = isTablet ? 16 : isSmall ? 10 : 12;
  const presetRowPadH = isTablet ? 18 : isSmall ? 10 : 14;
  const presetRowPadV = isTablet ? 16 : isSmall ? 9 : 12;
  const presetRowMB = isTablet ? 14 : isSmall ? 7 : 10;
  const presetRowFs = isTablet ? 17 : isSmall ? 12 : 14;
  const presetRowGap = isTablet ? 14 : isSmall ? 7 : 10;
  const presetEmptyPadV = isTablet ? 30 : isSmall ? 15 : 22;
  const presetEmptyFs = isTablet ? 15 : isSmall ? 11 : 13;

  const metaStackGap = isTablet ? 16 : isSmall ? 8 : 12;
  const metaStackMB = isTablet ? 22 : isSmall ? 12 : 16;
  const metaLabelW = isTablet ? 140 : isSmall ? 90 : 110;
  const metaLabelFs = isTablet ? 17 : isSmall ? 12 : 14;
  const metaValueFs = isTablet ? 20 : isSmall ? 13 : 16;
  const voidQtyBtnSz = isTablet ? 40 : isSmall ? 28 : 34;
  const voidQtyBtnR = isTablet ? 8 : isSmall ? 5 : 6;
  const voidQtyBtnMR = isTablet ? 12 : isSmall ? 6 : 8;
  const fieldLabelFs = isTablet ? 17 : isSmall ? 12 : 14;
  const fieldLabelMB = isTablet ? 8 : isSmall ? 4 : 6;
  const fieldLabelMT = isTablet ? 6 : isSmall ? 2 : 4;
  const textareaH = isTablet ? 130 : isSmall ? 82 : 104;
  const textareaRadius = isTablet ? 12 : isSmall ? 6 : 8;
  const textareaGap = isTablet ? 16 : isSmall ? 8 : 12;
  const textareaTextFs = isTablet ? 16 : isSmall ? 11 : 13;
  const textareaPad = isTablet ? 16 : isSmall ? 8 : 12;
  const textareaBW = 2;
  const presetToggleW = isTablet ? 140 : isSmall ? 90 : 112;
  const presetToggleH = isTablet ? 46 : isSmall ? 28 : 36;
  const presetToggleR = isTablet ? 12 : isSmall ? 6 : 8;
  const presetTogglePH = isTablet ? 14 : isSmall ? 8 : 10;
  const presetToggleFs = isTablet ? 15 : isSmall ? 10 : 12;
  const singleInputH = isTablet ? 56 : isSmall ? 38 : 45;
  const singleInputR = isTablet ? 12 : isSmall ? 6 : 8;
  const singleInputPH = isTablet ? 16 : isSmall ? 10 : 12;
  const singleInputMB = isTablet ? 30 : isSmall ? 18 : 24;
  const singleInputBW = 2;
  const singleInputFs = isTablet ? 17 : isSmall ? 12 : 14;
  const voidFooterPT = isTablet ? 16 : isSmall ? 8 : 12;
  const confirmBtnW = '47%' as const;
  const confirmBtnH = isTablet ? 66 : isSmall ? 44 : 54;
  const confirmBtnR = isTablet ? 12 : isSmall ? 6 : 8;
  const confirmBtnFs = isTablet ? 20 : isSmall ? 13 : 16;
  const confirmIconSz = isTablet ? 30 : isSmall ? 20 : 24;
  const confirmIconMR = isTablet ? 12 : isSmall ? 5 : 8;
  const cancelBtnBW = 2;

  const remarkModalPadH = isTablet ? 28 : isSmall ? 14 : 20;
  const remarkCardRadius = isTablet ? 28 : isSmall ? 16 : 20;
  const remarkCardPad = isTablet ? 22 : isSmall ? 12 : 16;
  const remarkCardH = isTablet ? 400 : isSmall ? 260 : 320;
  const remarkHdrMB = isTablet ? 12 : isSmall ? 5 : 8;
  const remarkHdrTitleFs = isTablet ? 20 : isSmall ? 13 : 16;
  const remarkHdrIconSz = isTablet ? 42 : isSmall ? 28 : 36;
  const remarkInputH = isTablet ? 60 : isSmall ? 38 : 48;
  const remarkInputPH = isTablet ? 16 : isSmall ? 8 : 12;
  const remarkInputFs = isTablet ? 20 : isSmall ? 13 : 16;
  const saveRemarkBtnH = isTablet ? 60 : isSmall ? 38 : 48;
  const saveRemarkR = isTablet ? 12 : isSmall ? 6 : 8;
  const saveRemarkMT = isTablet ? 18 : isSmall ? 10 : 14;
  const saveRemarkFs = isTablet ? 20 : isSmall ? 13 : 16;
  const tagPadH = isTablet ? 14 : isSmall ? 7 : 10;
  const tagPadV = isTablet ? 9 : isSmall ? 4 : 6;
  const tagRadius = isTablet ? 22 : isSmall ? 12 : 16;
  const tagMR = isTablet ? 12 : isSmall ? 6 : 8;
  const tagMB = isTablet ? 12 : isSmall ? 5 : 8;
  const tagFs = isTablet ? 16 : isSmall ? 10 : 13;
  const tagCloseSz = isTablet ? 24 : isSmall ? 14 : 18;
  const tagCloseR = isTablet ? 12 : isSmall ? 7 : 9;
  const tagsWrapGap = isTablet ? 12 : isSmall ? 5 : 8;
  const tagsWrapMB = isTablet ? 16 : isSmall ? 8 : 12;
  const addTagPH = isTablet ? 16 : isSmall ? 8 : 12;
  const addTagPV = isTablet ? 12 : isSmall ? 5 : 8;
  const addTagRadius = isTablet ? 12 : isSmall ? 6 : 8;
  const addTagFs = isTablet ? 15 : isSmall ? 12 : 14;
  const remarkInputRowGap = isTablet ? 14 : isSmall ? 7 : 10;
  const remarkInputRowMT = isTablet ? 4 : isSmall ? 1 : 2;
  const presetsRowPadV = isTablet ? 16 : isSmall ? 8 : 12;
  const presetsRowFs = isTablet ? 17 : isSmall ? 12 : 14;
  const presetsLoaderPadV = isTablet ? 26 : isSmall ? 12 : 18;

  return StyleSheet.create({
    container: { flex: 1, backgroundColor: OperationalColors.canvas },


    // Shared large warm-taupe circle behind the brown operational header.
    headerCircle: {
      position: 'absolute',
      width: scale(220),
      height: scale(220),
      borderRadius: scale(110),
      top: scale(-60),
      right: scale(-60),
      backgroundColor: 'rgba(255,253,250,0.18)',
    },







    toastBanner: {
      position: 'absolute',
      left: scale(toastLR),
      right: scale(toastLR),
      top: scale(toastTop),
      zIndex: 30,
      alignItems: 'center',
    },
    toastBannerText: {
      backgroundColor: 'rgba(114,86,60, 0.96)',
      color: OperationalColors.onPrimary,
      paddingVertical: scale(toastPadV),
      paddingHorizontal: scale(toastPadH),
      borderRadius: toastRadius,
      overflow: 'hidden',
      fontSize: scale(toastFs),
      fontWeight: '600',
      shadowColor: '#000',
      shadowOpacity: 0.16,
      shadowRadius: scale(8),
      shadowOffset: { width: 0, height: scale(2) },
      elevation: 3,
    },







    content: {
      flexGrow: 1,
      paddingTop: scale(contentPadT),
      paddingBottom: scale(contentPadB),
      paddingHorizontal: scale(hPad),
    },

    itemRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      marginBottom: scale(itemRowMB),
    },

    itemRightBlock: { flexShrink: 0, alignItems: 'flex-end' },






    inlineVoidActionBtn: {
      alignSelf: 'flex-end',
      marginTop: scale(inlineVoidMT),
      marginBottom: scale(inlineVoidMB),
      backgroundColor: OperationalColors.accent,
      borderRadius: scale(inlineVoidRadius),
      paddingHorizontal: scale(inlineVoidPadH),
      paddingVertical: scale(inlineVoidPadV),
    },
    inlineVoidActionText: {
      color: OperationalColors.onPrimary,
      fontSize: scale(inlineVoidFs),
      fontWeight: '600',
    },
    billingRemarkRow: {
      alignSelf: 'flex-start',
      marginTop: scale(remarkMT),
      maxWidth: '100%',
    },
    billingRemarkText: {
      color: OperationalColors.muted,
      lineHeight: scale(18),
      textAlign: 'left',
      fontSize: scale(remarkTextFs),
    },

    addMoreWrap: {
      marginTop: scale(addMoreMT),
      marginBottom: scale(addMoreMB),
    },





    totalRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginTop: scale(totalMT),
    },


    netTotalLabel: { fontWeight: '700', color: OperationalColors.primary, fontSize: scale(netTotalFs) },
    netTotalValue: { fontWeight: '700', color: OperationalColors.primary, fontSize: scale(netTotalFs) },



    loadingOverlay: {
      ...StyleSheet.absoluteFillObject,
      backgroundColor: 'rgba(0, 0, 0, 0.25)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    billSyncCard: {
      borderRadius: scale(12),
      paddingVertical: scale(10),
      paddingHorizontal: scale(12),
      backgroundColor: 'rgba(78,142,196,0.08)',
      borderWidth: 1,
      borderColor: 'rgba(78,142,196,0.28)',
      marginBottom: scale(10),
    },
    billSyncCardOn: {
      backgroundColor: 'rgba(72,142,88,0.08)',
      borderColor: 'rgba(72,142,88,0.28)',
    },
    billSyncCardError: {
      backgroundColor: 'rgba(176,72,56,0.08)',
      borderColor: 'rgba(176,72,56,0.30)',
    },
    billSyncRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: scale(6),
    },
    billSyncTitle: {
      color: OperationalColors.primary,
      fontSize: scale(12),
      fontWeight: '800',
    },
    billSyncTitleError: {
      color: '#B04838',
    },
    billSyncText: {
      color: 'rgba(114,86,60,0.72)',
      fontSize: scale(10.5),
      fontWeight: '500',
      marginTop: scale(3),
      lineHeight: scale(15),
    },
    billSyncRetry: {
      alignSelf: 'flex-start',
      marginTop: scale(8),
      paddingVertical: scale(5),
      paddingHorizontal: scale(14),
      borderRadius: scale(8),
      backgroundColor: OperationalColors.primary,
    },
    billSyncRetryText: {
      color: OperationalColors.canvas,
      fontSize: scale(10.5),
      fontWeight: '800',
      letterSpacing: 0.3,
    },
    loadingCard: {
      minWidth: scale(loadingCardMinW),
      paddingVertical: scale(loadingCardPadV),
      paddingHorizontal: scale(loadingCardPadH),
      borderRadius: scale(loadingCardR),
      backgroundColor: OperationalColors.canvas,
      alignItems: 'center',
      gap: scale(loadingCardGap),
      shadowColor: '#000',
      shadowOpacity: 0.18,
      shadowRadius: scale(12),
      shadowOffset: { width: 0, height: scale(4) },
      elevation: 5,
    },
    loadingText: {
      color: OperationalColors.primary,
      fontSize: scale(loadingTextFs),
      fontWeight: '600',
      textAlign: 'center',
    },

    voidModalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.6)',
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: scale(voidOverlayPadH),
    },
    voidCard: {
      width: '90%',
      maxWidth: scale(560),
      height: scale(voidCardH),
      borderRadius: scale(voidCardRadius),
      backgroundColor: OperationalColors.canvas,
      padding: scale(voidCardPad),
      overflow: 'hidden',
      elevation: 18,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: scale(voidCardShadH) },
      shadowOpacity: 0.22,
      shadowRadius: scale(voidCardShadR),
    },
    voidCardBody: { flex: 1 },
    voidCardScroll: { flex: 1 },
    voidCardContent: { flexGrow: 1, paddingBottom: scale(8) },
    voidCardFooter: { paddingTop: scale(voidFooterPT) },

    managerAuthCardBody: { flex: 1, paddingTop: scale(4) },


    managerAuthFieldGroup: { marginBottom: scale(managerFieldMB) },


    managerAuthInputBoxError: { borderColor: '#FF4D4D' },

    managerAuthErrorText: {
      marginTop: scale(managerErrMT),
      color: '#FF4D4D',
      fontSize: scale(managerErrFs),
      fontWeight: '500',
    },
    managerAuthFooter: {
      marginTop: scale(managerFootMT),
      alignItems: 'center',
    },

    // ── Customer details (header button + popup) ───────────────────────────
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: scale(6) },

    customerButtonDot: {
      position: 'absolute',
      top: -3,
      right: -3,
      width: scale(10),
      height: scale(10),
      borderRadius: scale(5),
      backgroundColor: '#2B9662',
      borderWidth: 2,
      borderColor: OperationalColors.header,
    },



    customerInputDisabled: { opacity: 0.45, borderColor: OperationalColors.border },
    customerOrRow: { flexDirection: 'row', alignItems: 'center', gap: scale(8), marginBottom: scale(10) },
    customerOrLine: { flex: 1, height: 1, backgroundColor: OperationalColors.border },
    customerOrText: {
      color: OperationalColors.muted,
      fontSize: scale(9),
      fontWeight: '900',
      letterSpacing: 1,
    },
    customerNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: scale(8),
    },
    customerBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: scale(3),
      paddingHorizontal: scale(6),
      paddingVertical: scale(2),
      borderRadius: scale(6),
      backgroundColor: '#EDF7F1',
      borderWidth: 1,
      borderColor: '#CBE6D5',
      marginBottom: scale(5),
    },
    customerBadgeNew: { backgroundColor: OperationalColors.surfaceAlt, borderColor: OperationalColors.border },
    customerBadgeText: { color: '#2B9662', fontSize: scale(7.5), fontWeight: '900', letterSpacing: 0.5 },
    customerBadgeTextNew: { color: OperationalColors.primary },
    customerSummaryRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'center',
      gap: scale(3),
      marginTop: scale(3),
      paddingHorizontal: scale(8),
      maxWidth: '94%',
    },
    // Nudged down by 1 so the circle icon centres on the text's optical middle
    // rather than its (font-padded) box centre.
    customerSummaryIcon: { marginTop: scale(1) },
    customerSummaryText: {
      opacity: 0.85,
      fontWeight: '700',
      includeFontPadding: false,
      textAlignVertical: 'center',
      flexShrink: 1,
      marginBottom: 0,       // dateText carries a bottom margin — not here
    },







    presetListCardBody: { flex: 1, paddingTop: scale(4) },
    presetListHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: scale(presetHdrMB),
    },
    presetBackButton: {
      width: scale(presetBackBtnSz),
      height: scale(presetBackBtnSz),
      borderRadius: scale(presetBackR),
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(114,86,60, 0.08)',
    },
    presetBackButtonSpacer: {
      width: scale(presetBackBtnSz),
      height: scale(presetBackBtnSz),
    },
    presetListTitle: {
      flex: 1,
      color: OperationalColors.text,
      fontSize: scale(presetTitleFs),
      fontWeight: '600',
      textAlign: 'center',
    },
    presetListContent: { paddingBottom: scale(presetListPB) },
    presetListRow: {
      minHeight: scale(presetRowMinH),
      borderRadius: scale(presetRowRadius),
      backgroundColor: OperationalColors.canvas,
      borderWidth: 1,
      borderColor: 'rgba(168,139,98, 0.12)',
      paddingHorizontal: scale(presetRowPadH),
      paddingVertical: scale(presetRowPadV),
      marginBottom: scale(presetRowMB),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: scale(presetRowGap),
    },
    presetListRowText: {
      flex: 1,
      color: OperationalColors.primary,
      fontSize: scale(presetRowFs),
      fontWeight: '500',
    },
    presetListEmptyWrap: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: scale(presetEmptyPadV),
    },
    presetListEmptyText: {
      color: 'rgba(114,86,60, 0.7)',
      fontSize: scale(presetEmptyFs),
      fontWeight: '500',
      textAlign: 'center',
    },

    metaSpecificationsStack: {
      gap: scale(metaStackGap),
      marginBottom: scale(metaStackMB),
    },
    metaRowInline: { flexDirection: 'row', alignItems: 'center' },
    metaLabelStyle: {
      opacity: 0.75,
      color: 'rgba(0, 0, 0, 0.80)',
      fontSize: scale(metaLabelFs),
      fontWeight: '500',
      width: scale(metaLabelW),
    },
    metaValueStyle: {
      color: 'black',
      fontSize: scale(metaValueFs),
      fontWeight: '500',
    },
    voidQtyBtn: {
      width: scale(voidQtyBtnSz),
      height: scale(voidQtyBtnSz),
      borderRadius: scale(voidQtyBtnR),
      backgroundColor: 'rgba(0,0,0,0.08)',
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: scale(voidQtyBtnMR),
    },
    inputFieldLabelOutside: {
      opacity: 0.75,
      color: 'rgba(0, 0, 0, 0.80)',
      fontSize: scale(fieldLabelFs),
      fontWeight: '500',
      marginBottom: scale(fieldLabelMB),
      marginTop: scale(fieldLabelMT),
    },
    textareaWrapperContainer: {
      flexDirection: 'row',
      width: '100%',
      gap: scale(textareaGap),
      alignItems: 'flex-start',
      marginBottom: scale(14),
    },
    textAreaInputBox: {
      flex: 1,
      height: scale(textareaH),
      borderRadius: scale(textareaRadius),
      borderWidth: textareaBW,
      borderColor: OperationalColors.primary,
      padding: scale(textareaPad),
      justifyContent: 'flex-start',
    },
    textAreaTextInput: {
      flex: 1,
      color: 'black',
      fontSize: scale(textareaTextFs),
      fontWeight: '500',
      textAlignVertical: 'top',
      padding: 0,
      margin: 0,
    },
    presetToggleButton: {
      alignSelf: 'flex-start',
      minWidth: scale(presetToggleW),
      height: scale(presetToggleH),
      borderRadius: scale(presetToggleR),
      backgroundColor: OperationalColors.accent,
      paddingHorizontal: scale(presetTogglePH),
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    presetToggleButtonText: {
      color: OperationalColors.onPrimary,
      fontSize: scale(presetToggleFs),
      fontWeight: '600',
    },
    singleLineInputBoxWrapper: {
      width: '100%',
      marginBottom: scale(singleInputMB),
    },
    singleLineInputField: {
      width: '100%',
      height: scale(singleInputH),
      borderRadius: scale(singleInputR),
      borderWidth: singleInputBW,
      borderColor: OperationalColors.primary,
      paddingHorizontal: scale(singleInputPH),
      color: 'black',
      fontSize: scale(singleInputFs),
      fontWeight: '500',
    },
    ctaButtonControlRowGroup: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      width: '100%',
      marginBottom: 0,
    },
    confirmActionButtonPrimary: {
      width: confirmBtnW,
      height: scale(confirmBtnH),
      backgroundColor: OperationalColors.accent,
      borderRadius: scale(confirmBtnR),
      justifyContent: 'center',
      alignItems: 'center',
      flexDirection: 'row',
    },
    confirmIconWrap: {
      width: scale(confirmIconSz),
      height: scale(confirmIconSz),
      justifyContent: 'center',
      alignItems: 'center',
      marginRight: scale(confirmIconMR),
    },
    confirmButtonLabelInlineText: {
      color: 'white',
      fontSize: scale(confirmBtnFs),
      fontWeight: '500',
    },
    cancelActionButtonOutlineSecondary: {
      width: confirmBtnW,
      height: scale(confirmBtnH),
      borderRadius: scale(confirmBtnR),
      borderWidth: cancelBtnBW,
      borderColor: OperationalColors.accent,
      justifyContent: 'center',
      alignItems: 'center',
    },
    cancelButtonLabelInlineText: {
      opacity: 0.5,
      color: 'black',
      fontSize: scale(confirmBtnFs),
      fontWeight: '500',
    },

    remarkModalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.6)',
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: scale(remarkModalPadH),
    },
    remarkCard: {
      width: '90%',
      maxWidth: scale(560),
      height: scale(remarkCardH),
      borderRadius: scale(remarkCardRadius),
      backgroundColor: OperationalColors.canvas,
      padding: scale(remarkCardPad),
      overflow: 'hidden',
      elevation: 18,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: scale(8) },
      shadowOpacity: 0.22,
      shadowRadius: scale(16),
    },
    remarkCardHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: scale(remarkHdrMB),
    },
    remarkCardHeaderTitle: {
      fontSize: scale(remarkHdrTitleFs),
      fontWeight: '800',
      color: OperationalColors.text,
      flex: 1,
      textAlign: 'center',
    },
    remarkHeaderIconBtn: {
      width: scale(remarkHdrIconSz),
      height: scale(remarkHdrIconSz),
      alignItems: 'center',
      justifyContent: 'center',
    },
    remarkCardBody: { flex: 1 },
    remarkScrollArea: { flex: 1 },
    remarkCardContent: { paddingBottom: scale(4) },
    presetsDivider: {
      height: 1,
      backgroundColor: OperationalColors.border,
      marginBottom: scale(8),
    },
    presetsLoaderWrap: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: scale(presetsLoaderPadV),
    },
    remarkInput: {
      height: scale(remarkInputH),
      paddingHorizontal: scale(remarkInputPH),
      fontSize: scale(remarkInputFs),
      color: OperationalColors.text,
      textAlignVertical: 'center',
      flex: 1,
    },
    saveRemarkBtn: {
      marginTop: scale(saveRemarkMT),
      height: scale(saveRemarkBtnH),
      borderRadius: scale(saveRemarkR),
      backgroundColor: OperationalColors.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    saveRemarkText: {
      color: OperationalColors.onPrimary,
      fontSize: scale(saveRemarkFs),
      fontWeight: '600',
    },
    tagsWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: scale(tagsWrapGap),
      marginBottom: scale(tagsWrapMB),
    },
    tagBadge: {
      backgroundColor: OperationalColors.primary,
      paddingHorizontal: scale(tagPadH),
      paddingVertical: scale(tagPadV),
      borderRadius: scale(tagRadius),
      flexDirection: 'row',
      alignItems: 'center',
      marginRight: scale(tagMR),
      marginBottom: scale(tagMB),
    },
    tagLabelBtn: { paddingRight: scale(4) },
    tagText: {
      color: OperationalColors.onPrimary,
      fontSize: scale(tagFs),
      marginRight: scale(6),
    },
    tagClose: {
      width: scale(tagCloseSz),
      height: scale(tagCloseSz),
      borderRadius: scale(tagCloseR),
      backgroundColor: 'rgba(0,0,0,0.2)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    remarkInputRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: scale(remarkInputRowGap),
      marginTop: scale(remarkInputRowMT),
    },
    remarkInputShell: { flex: 1, position: 'relative' },
    remarkDropdownIconBtn: {
      position: 'absolute',
      right: scale(8),
      top: 0,
      bottom: 0,
      width: scale(36),
      alignItems: 'center',
      justifyContent: 'center',
    },
    addTagBtn: {
      backgroundColor: OperationalColors.primary,
      paddingHorizontal: scale(addTagPH),
      paddingVertical: scale(addTagPV),
      borderRadius: scale(addTagRadius),
    },
    addTagText: {
      color: OperationalColors.onPrimary,
      fontWeight: '700',
      fontSize: scale(addTagFs),
    },
    presetsListContent: { paddingVertical: scale(2) },
    presetsRow: {
      paddingVertical: scale(presetsRowPadV),
      borderBottomWidth: 1,
      borderBottomColor: OperationalColors.surfaceAlt,
    },
    presetsRowText: {
      color: OperationalColors.primary,
      fontWeight: '600',
      fontSize: scale(presetsRowFs),
    },

    billingSectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: scale(18),
      marginBottom: scale(4),
      paddingHorizontal: scale(4),
    },


    ...{
      header: { backgroundColor:OperationalColors.canvas,paddingHorizontal:width<360?18:25,paddingBottom:20,borderBottomWidth:1,borderColor:OperationalColors.border,justifyContent:'center' as const },
      headerTopRow: { flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'space-between' as const,gap:8 },
      headerTitle: { flex:1,textAlign:'center' as const,fontSize:24,letterSpacing:-0.9,fontWeight:'700' as const,color:OperationalColors.text },
      backButton: { width:40,minHeight:44,borderRadius:12,borderWidth:1,borderColor:OperationalColors.border,backgroundColor:OperationalColors.surface,alignItems:'center' as const,justifyContent:'center' as const },
      backIcon: { width:25,height:25,tintColor:OperationalColors.primary },
      newOrderButton: { minHeight:38,paddingHorizontal:10,borderRadius:10,backgroundColor:OperationalColors.primary,flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'center' as const,gap:4 },
      newOrderButtonText: { fontSize:9,fontWeight:'600' as const,color:OperationalColors.onPrimary },
      customerButton: { width:34,minHeight:38,borderWidth:1,borderColor:OperationalColors.border,borderRadius:10,backgroundColor:OperationalColors.surface,alignItems:'center' as const,justifyContent:'center' as const },
      fixedInfo: { paddingTop:22,paddingBottom:24,paddingHorizontal:25,backgroundColor:OperationalColors.canvas },
      logoContainer: { alignItems:'center' as const,marginBottom:16 },
      logo: { width:48,height:67 },
      tableNumber: { fontSize:23,fontWeight:'700' as const,letterSpacing:-0.7,color:OperationalColors.text,textAlign:'center' as const,marginBottom:9 },
      dateText: { fontSize:10,color:OperationalColors.muted,textAlign:'center' as const,marginTop:12 },
      billItemBlock: { backgroundColor:OperationalColors.surface,borderWidth:1,borderColor:OperationalColors.border,borderRadius:12,padding:15,marginBottom:10 },
      itemName: { flex:1,flexShrink:1,minWidth:0,marginRight:12,fontSize:13,fontWeight:'600' as const,color:OperationalColors.text },
      itemPrice: { fontSize:12,fontWeight:'600' as const,color:OperationalColors.text,marginBottom:9,textAlign:'right' as const },
      qtyPill: { flexDirection:'row' as const,alignItems:'center' as const,gap:7,backgroundColor:OperationalColors.canvas,borderWidth:1,borderColor:OperationalColors.border,borderRadius:8,padding:2 },
      qtyBtn: { width:30,minHeight:32,borderRadius:6,backgroundColor:OperationalColors.surfaceAlt,alignItems:'center' as const,justifyContent:'center' as const },
      qtyText: { color:OperationalColors.text,fontSize:11,fontWeight:'600' as const,minWidth:18,textAlign:'center' as const },
      qtyLockedTag: { color:OperationalColors.muted,fontSize:9,fontWeight:'600' as const },
      qtyPillLocked: { backgroundColor:OperationalColors.surfaceAlt },
      itemDivider: { height:0 },
      addMoreBtn: { minHeight:44,borderRadius:10,borderWidth:1,borderStyle:'dashed' as const,borderColor:OperationalColors.border,backgroundColor:OperationalColors.surfaceAlt,alignItems:'center' as const,justifyContent:'center' as const },
      addMoreText: { color:OperationalColors.primary,fontSize:11,fontWeight:'600' as const },
      footer: { paddingHorizontal:width<360?18:25,paddingTop:15,paddingBottom:14+bottomInset,backgroundColor:OperationalColors.surface,borderTopWidth:1,borderColor:OperationalColors.border },
      topDivider: { height:0,marginBottom:0 },
      totalLabel: { fontSize:11,color:OperationalColors.muted,fontWeight:'500' as const },
      totalValue: { fontSize:22,letterSpacing:-0.7,color:OperationalColors.text,fontWeight:'600' as const },
      printBtn: { minHeight:46,borderRadius:10,marginTop:14,padding:10,alignItems:'center' as const,justifyContent:'center' as const,flexDirection:'row' as const },
      printText: { fontSize:12,fontWeight:'600' as const,color:OperationalColors.onPrimary,textAlign:'center' as const },
      billingSectionHeaderText: { color:OperationalColors.primary,fontSize:9,letterSpacing:1.6,fontWeight:'600' as const,flexShrink:1 },
      billingSectionHeaderLine: { flex:1,height:1,backgroundColor:OperationalColors.border },
      customerCard: { width:'90%' as const,maxWidth:430,maxHeight:'90%' as const,borderRadius:23,padding:25,backgroundColor:OperationalColors.surface,borderWidth:1,borderColor:OperationalColors.border },
      managerAuthTitle: { fontSize:23,letterSpacing:-0.8,color:OperationalColors.text,fontWeight:'700' as const,flexShrink:1 },
      managerAuthHeaderRow: { flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'space-between' as const,gap:15,marginBottom:20 },
      managerAuthLabel: { fontSize:11,fontWeight:'600' as const,color:OperationalColors.text,marginBottom:8 },
      managerAuthInputBox: { minHeight:46,backgroundColor:OperationalColors.canvas,borderWidth:1,borderColor:OperationalColors.border,borderRadius:10,paddingHorizontal:13,justifyContent:'center' as const },
      managerAuthInput: { minHeight:44,fontSize:13,color:OperationalColors.text,paddingVertical:10 },
      customerTableStrip: { backgroundColor:OperationalColors.surfaceAlt,padding:9,borderRadius:8,flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'center' as const,gap:5,marginBottom:18 },
      customerTableStripText: { fontSize:9,color:OperationalColors.primary,fontWeight:'600' as const },
      customerHint: { color:OperationalColors.muted,fontSize:9,lineHeight:16,marginTop:7,marginBottom:12 },
      customerFooter: { flexDirection:'row' as const,gap:10,marginTop:22 },
      customerSkipButton: { flex:1,minHeight:44,borderWidth:1,borderColor:OperationalColors.border,borderRadius:10,alignItems:'center' as const,justifyContent:'center' as const,padding:12 },
      customerSaveButton: { flex:1,minHeight:44,borderRadius:10,backgroundColor:OperationalColors.primary,alignItems:'center' as const,justifyContent:'center' as const,padding:12 },
      customerSkipText: { color:OperationalColors.primary,fontSize:11,fontWeight:'600' as const },
      customerSaveText: { color:OperationalColors.onPrimary,fontSize:11,fontWeight:'600' as const },
    },
  });
}
