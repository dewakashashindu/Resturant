import { ReadableText as Text } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import { OperationalColors } from '../../constants/operationalTheme';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, Easing, Alert, FlatList, ScrollView, Modal, StatusBar, StyleSheet, TouchableOpacity, TouchableWithoutFeedback, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiClient } from '../../services/api';

// ─── Open bill row ────────────────────────────────────────────────────────────
// One row per table. `billType` says who opened the bill: 'app' bills carry the
// invoice this app generated, 'pos' bills were opened by the POS / central
// system and have no invoice at all.
type HeldBill = {
  tableNo: string;
  invoiceNo: string;
  billType: 'app' | 'pos';
  items: number;
  qty: number;
  netTotal: number | null;
  itemsTotal: number;
  orderMode: string;
  pax: string;
  lastTime: unknown;
};

const formatAmount = (value: number): string => {
  const amount = Number.isFinite(value) ? value : 0;
  const rounded = Math.round(amount * 100) / 100;
  const [whole, decimals] = String(rounded).split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return decimals ? `${grouped}.${decimals}` : grouped;
};

const formatBillTime = (value: unknown): string => {
  if (!value) return '';
  const stamp = new Date(String(value));
  if (Number.isNaN(stamp.getTime())) return '';
  const hours = String(stamp.getHours()).padStart(2, '0');
  const minutes = String(stamp.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
};

// ─── Static data ──────────────────────────────────────────────────────────────
const MODES: {
  label: string;
  visible: boolean;
  color: string;
  ionIcon: React.ComponentProps<typeof Ionicons>['name'];
  route: string | null;
}[] = [
  {
    label: 'Dining',
    visible: true,
    color: OperationalColors.surfaceAlt,
    ionIcon: 'restaurant-outline',
    route: '/Screens/tableselection',
  },
  {
    label: 'Take Away',
    visible: true,
    color: OperationalColors.surfaceAlt,
    ionIcon: 'bag-handle-outline',
    route: '/Screens/TakeAway',
  },
  {
    label: 'Delivery',
    visible: false,
    color: OperationalColors.surfaceAlt,
    ionIcon: 'bicycle-outline',
    route: null,
  },
  {
    label: 'Pickup',
    visible: false,
    color: OperationalColors.surfaceAlt,
    ionIcon: 'storefront-outline',
    route: null,
  },
];

// ─── Component ────────────────────────────────────────────────────────────────
export default function ModeSelectionScreen() {
  const router = useRouter();
  const { colors: OperationalColors, isDark } = useAuthTheme();
  const modeStyles = useMemo(() => createModeStyles(OperationalColors), [OperationalColors]);
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const s = useMemo(() => createBillStyles(OperationalColors), [OperationalColors]);
  const contentWidth = Math.min(Math.max(0, width - insets.left - insets.right), 1100);
  const padding = contentWidth < 360 ? 18 : contentWidth < 650 ? 25 : 35;
  const gap = contentWidth >= 650 ? 18 : contentWidth < 360 ? 10 : 13;
  const available = Math.max(0, contentWidth - padding * 2);
  const modeColumns = available < 250 || fontScale > 1.3 ? 1 : 2;
  const modeWidth = Math.max(0, Math.floor((available - (modeColumns - 1) * gap) / modeColumns));

  // ── State ──────────────────────────────────────────────────────────────────
  const [billOverlayVisible, setBillOverlayVisible] = useState(false);
  const [heldBills, setHeldBills] = useState<HeldBill[]>([]);
  const [heldBillsLoading, setHeldBillsLoading] = useState(false);
  // 'mine' when the POS profile limits a non-manager to their own bills,
  // 'all' for a manager or when the profile allows every bill.
  const [heldBillsScope, setHeldBillsScope] = useState<'mine' | 'all' | null>(null);
  const [heldBillsError, setHeldBillsError] = useState('');
  // Which row is being checked right now, so a second tap cannot start twice.
  const [checkingBillTableNo, setCheckingBillTableNo] = useState<string | null>(null);

  // ── Handlers & side-effects ────────────────────────────────────────────────
  // Every open bill, straight from the POS bill table (Tbl_HoldUps). A bill that
  // carries an invoice was opened by this app; one without came from the central
  // system, and both are listed here so nothing is hidden from the steward.
  const refreshHeldTables = async () => {
    setHeldBillsLoading(true);
    setHeldBillsError('');
    try {
      const response = await apiClient.fetchOpenBills();

      if (!response.ok) {
        setHeldBills([]);
        setHeldBillsScope(null);
        const data: any = response.data ?? {};
        if (data.code === 'AUTH_REQUIRED') {
          setHeldBillsError('');
          AppAlert.alert('Session Expired', 'Please sign in again.', [
            {
              text: 'OK',
              onPress: () => {
                import('../../services/authStore')
                  .then((mod) => mod.useAuthStore.getState().forceLogout())
                  .catch(() => {});
              },
            },
          ]);
          return;
        }
        setHeldBillsError(String(data.message ?? 'Could not load the open bills.'));
        return;
      }

      setHeldBillsScope(response.data?.scope?.mode === 'mine' ? 'mine' : 'all');
      const rows = Array.isArray(response.data?.bills) ? response.data.bills : [];
      const parsed: HeldBill[] = rows
        .map((bill: any) => ({
          tableNo: String(bill.tableNo ?? '').trim(),
          invoiceNo: String(bill.invoiceNo ?? '').trim(),
          billType: bill.billType === 'app' ? 'app' : 'pos',
          items: Number(bill.items ?? 0) || 0,
          qty: Number(bill.qty ?? 0) || 0,
          netTotal: bill.netTotal === null || bill.netTotal === undefined ? null : Number(bill.netTotal),
          itemsTotal: Number(bill.itemsTotal ?? 0) || 0,
          orderMode: String(bill.orderMode ?? '').trim(),
          pax: String(bill.pax ?? '').trim(),
          lastTime: bill.lastTime ?? null,
        }))
        .filter((bill: HeldBill) => bill.tableNo);
      setHeldBills(
        parsed.sort((a: HeldBill, b: HeldBill) =>
          a.tableNo.localeCompare(b.tableNo, undefined, { numeric: true, sensitivity: 'base' }),
        ),
      );
    } catch {
      setHeldBills([]);
      setHeldBillsScope(null);
      setHeldBillsError('Could not load the open bills.');
    } finally {
      setHeldBillsLoading(false);
    }
  };

  useEffect(() => {
    if (billOverlayVisible) refreshHeldTables();
  }, [billOverlayVisible]);

  const handleBillPress = () => {
    setBillOverlayVisible(true);
  };

  // The list is read once when the modal opens, so a row can be minutes old.
  // Ask the server whether the bill is still there before opening it: a settled
  // bill must never be reopened, or the next steward adds food to nothing.
  const handleHeldTableSelect = async (bill: HeldBill) => {
    if (checkingBillTableNo) return;
    setCheckingBillTableNo(bill.tableNo);
    try {
      const response = await apiClient.fetchBillExists(bill.tableNo);
      const data: any = response.data ?? {};

      if (!response.ok) {
        if (data.code === 'AUTH_REQUIRED') {
          AppAlert.alert('Session Expired', 'Please sign in again.', [
            {
              text: 'OK',
              onPress: () => {
                import('../../services/authStore')
                  .then((mod) => mod.useAuthStore.getState().forceLogout())
                  .catch(() => {});
              },
            },
          ]);
          return;
        }
        AppAlert.alert('Bill not available', String(data.message ?? 'Could not open this bill.'));
        return;
      }

      if (!data.exists) {
        // Taken at the cashier while the list was open: drop the row and say so.
        setHeldBills((current) => current.filter((row) => row.tableNo !== bill.tableNo));
        AppAlert.alert(
          'Bill no longer open',
          'This bill was settled or voided at the cashier, so it cannot be changed here.',
        );
        return;
      }

      setBillOverlayVisible(false);
      router.replace({
        pathname: '/Screens/BillingScreen',
        params: {
          tableName: bill.tableNo,
          tableNo: bill.tableNo,
          // A bill the central system opened has no invoice; the screen works from
          // the table number and the server decides the value when saving.
          invoiceNo: String(data.invoiceNo ?? bill.invoiceNo ?? ''),
          billFingerprint: String(data.fingerprint ?? ''),
        },
      });
    } catch {
      AppAlert.alert('Bill not available', 'Could not reach the server. Please try again.');
    } finally {
      setCheckingBillTableNo(null);
    }
  };

  // ── JSX ────────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={modeStyles.safe} edges={['top', 'left', 'right']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={OperationalColors.canvas} />
      <ScrollView style={modeStyles.scroll} contentContainerStyle={modeStyles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={[modeStyles.header, { paddingHorizontal: padding }]}>
          <ModeEntry index={0}><View style={modeStyles.headerRow}>
            <TouchableOpacity style={modeStyles.backButton} onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="Go back"><Ionicons name="arrow-back" size={21} color={OperationalColors.primary} /></TouchableOpacity>
            <Text style={modeStyles.eyebrow}>ORDER TAKING</Text><Text style={modeStyles.stepTag}>01 / START</Text>
          </View></ModeEntry>
          <ModeEntry index={1}><View style={modeStyles.intro}><Text style={[modeStyles.title, { fontSize: contentWidth >= 650 ? 33 : 28 }]}>Mode Selection</Text><Text style={modeStyles.subtitle}>Choose how you would like to serve.</Text></View></ModeEntry>
        </View>
        <View style={[modeStyles.main, { paddingHorizontal: padding }]}>
          <ModeEntry index={2}><Text style={modeStyles.sectionTitle}>Start an order</Text><Text style={modeStyles.sectionSubtitle}>A table for your guests, or an order to go.</Text></ModeEntry>
          <View style={[modeStyles.grid, { gap }]}>
            {MODES.filter(mode => mode.visible).map((mode, index) => (
              <ModeCard key={mode.label} label={mode.label} icon={mode.ionIcon} index={index + 3} colors={OperationalColors} width={modeWidth} large={contentWidth >= 650} onPress={() => { if (mode.route) router.push(mode.route as any); }} />
            ))}
          </View>
          <ModeEntry index={5}><View style={modeStyles.billSection}><Text style={modeStyles.billKicker}>ALREADY HAVE AN ORDER?</Text>
            <TouchableOpacity style={modeStyles.billButton} onPress={handleBillPress} activeOpacity={0.85} accessibilityRole="button" accessibilityLabel="View listed bills">
              <View style={modeStyles.billIcon}><Ionicons name="receipt-outline" size={22} color={OperationalColors.onPrimary} /></View>
              <View style={{ flex: 1 }}><Text style={modeStyles.billText}>Bill</Text><Text style={modeStyles.billSubtitle}>View listed bills</Text></View>
              <View style={modeStyles.billArrow}><Ionicons name="arrow-forward" size={17} color={OperationalColors.onPrimary} /></View>
            </TouchableOpacity>
          </View></ModeEntry>
          <ModeEntry index={6}><View style={modeStyles.footer}><View style={modeStyles.line} /><Text style={modeStyles.footerText}>MILA MIRISSA · MADE FOR SERVICE</Text><View style={modeStyles.line} /></View></ModeEntry>
        </View>
      </ScrollView>

      {/* BILL OVERLAY MODAL */}
      <Modal
        visible={billOverlayVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setBillOverlayVisible(false)}
      >
        <TouchableWithoutFeedback onPress={() => setBillOverlayVisible(false)}>
          <View style={s.overlayBackdrop}>
            <TouchableWithoutFeedback>
              <View accessibilityViewIsModal style={[s.overlayCard, { maxHeight: Math.max(180, height - insets.top - insets.bottom - 48) }]} >

                <View style={s.overlayHeader}>
                  <Text style={s.overlayTitle}>Listed Bills</Text>
                  <TouchableOpacity
                    onPress={() => setBillOverlayVisible(false)}
                    style={s.overlayCloseBtn}
                    accessibilityRole="button" accessibilityLabel="Close listed bills"
                  >
                    <Text style={s.overlayCloseText}>✕</Text>
                  </TouchableOpacity>
                </View>

                <Text style={s.overlaySubtitle}>
                  {heldBillsScope === 'mine'
                    ? 'Your open bills only'
                    : 'Every open bill, from the POS and from this app'}
                </Text>

                {heldBills.length > 0 ? (
                  <FlatList
                    data={heldBills}
                    keyExtractor={(item) => item.tableNo}
                    contentContainerStyle={s.heldTableList}
                    renderItem={({ item }) => (
                      <TouchableOpacity
                        style={s.heldTableRow}
                        activeOpacity={0.82}
                        onPress={() => handleHeldTableSelect(item)}
                      >
                        <View style={s.heldTableLeft}>
                          <View style={s.heldTableTitleRow}>
                            <Text style={s.heldTableLabel}>Table {item.tableNo}</Text>
                            <View style={[s.billBadge, item.billType === 'app' ? s.billBadgeApp : s.billBadgePos]}>
                              <Text style={[s.billBadgeText, item.billType === 'app' ? s.billBadgeTextApp : s.billBadgeTextPos]}>
                                {item.billType === 'app' ? 'APP' : 'POS'}
                              </Text>
                            </View>
                          </View>
                          <Text style={s.heldTableHint} numberOfLines={1}>
                            {`${item.items} item${item.items === 1 ? '' : 's'}`
                              + (item.pax ? ` · ${item.pax} pax` : '')
                              + (item.orderMode ? ` · ${item.orderMode}` : '')}
                          </Text>
                        </View>

                        <View style={s.heldTableRight}>
                          <Text style={s.billAmount}>
                            {`Rs. ${formatAmount(item.netTotal !== null ? item.netTotal : item.itemsTotal)}`}
                          </Text>
                          <Text style={s.billAmountNote}>
                            {item.netTotal !== null ? 'bill total' : 'not finalised'}
                          </Text>
                          <Text style={s.heldTableTime}>{formatBillTime(item.lastTime)}</Text>
                        </View>

                        {checkingBillTableNo === item.tableNo ? (
                          <ActivityIndicator size="small" color={OperationalColors.primary} />
                        ) : (
                          <Text style={s.heldTableChevron}>›</Text>
                        )}
                      </TouchableOpacity>
                    )}
                  />
                ) : heldBillsLoading ? (
                  <View style={s.emptyStateWrap}>
                    <ActivityIndicator color={OperationalColors.primary} />
                    <Text style={s.emptyStateText}>Loading open bills...</Text>
                  </View>
                ) : heldBillsError ? (
                  <View style={s.emptyStateWrap}>
                    <Text style={s.emptyStateTitle}>Bills not available</Text>
                    <Text style={s.emptyStateText}>{heldBillsError}</Text>
                    <TouchableOpacity
                      style={s.billRetryBtn}
                      activeOpacity={0.85}
                      onPress={() => { void refreshHeldTables(); }}
                    >
                      <Text style={s.billRetryText}>Retry</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={s.emptyStateWrap}>
                    <Text style={s.emptyStateTitle}>
                      {heldBillsScope === 'mine' ? 'No open bills for you' : 'No open bills'}
                    </Text>
                    <Text style={s.emptyStateText}>
                      {heldBillsScope === 'mine'
                        ? 'Bills opened by other users are hidden on this device.'
                        : 'Start an order to open a bill. It appears here once the POS has it.'}
                    </Text>
                  </View>
                )}

              </View>
            </TouchableWithoutFeedback>
          </View>
        </TouchableWithoutFeedback>
      </Modal>
    </SafeAreaView>
  );
}


function ModeEntry({ children, index, style }: { children: React.ReactNode; index: number; style?: React.ComponentProps<typeof Animated.View>['style'] }) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(value, { toValue: 1, duration: 350, delay: index * 45, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start(); return () => animation.stop();
  }, [value, index]);
  return <Animated.View style={[style, { opacity: value, transform: [{ translateY: value.interpolate({ inputRange: [0, 1], outputRange: [9, 0] }) }] }]}>{children}</Animated.View>;
}
function ModeCard({ label, icon, index, colors, width, large, onPress }: { label: string; icon: React.ComponentProps<typeof Ionicons>['name']; index: number; colors: AuthColors; width: number; large: boolean; onPress: () => void }) {
  const s = useMemo(() => createModeStyles(colors), [colors]);
  const scale = useRef(new Animated.Value(1)).current;
  useEffect(() => () => scale.stopAnimation(), [scale]);
  const press = (toValue: number) => Animated.timing(scale, { toValue, duration: 110, useNativeDriver: true }).start();
  const dining = label === 'Dining';
  return <ModeEntry index={index} style={{ width }}><Animated.View style={{ flex: 1, transform: [{ scale }] }}>
    <TouchableOpacity onPress={onPress} onPressIn={() => press(0.98)} onPressOut={() => press(1)} activeOpacity={0.95} accessibilityRole="button" accessibilityLabel={label} style={[s.card, { minHeight: large ? 267 : 245, padding: large ? 26 : width < 150 ? 13 : 20 }, dining && s.primaryCard]}>
      <View style={s.cardTop}><View style={s.iconBox}><Ionicons name={icon} size={large ? 28 : 24} color={colors.primary} /></View><Ionicons name="arrow-forward" size={16} color={colors.muted} /></View>
      <View><Text style={s.cardLabel}>{dining ? 'Table service' : 'Collection orders'}</Text><Text style={[s.cardTitle, { fontSize: large ? 27 : 21 }]}>{label}</Text><Text style={s.cardDescription}>{dining ? 'Seat your guests and start a table order.' : 'Prepare an order for guests on the go.'}</Text></View>
      <View style={s.cardAction}><Text style={s.cardActionText}>{dining ? 'Choose a table' : 'Start take away'}</Text><Ionicons name="arrow-forward" size={15} color={colors.primary} /></View>
    </TouchableOpacity>
  </Animated.View></ModeEntry>;
}
const createModeStyles = (c: AuthColors) => StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.canvas }, scroll: { flex: 1 }, scrollContent: { flexGrow: 1, paddingBottom: 28 },
  header: { width: '100%', maxWidth: 1100, alignSelf: 'center', paddingTop: 17 }, headerRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  backButton: { width: 42, height: 42, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  eyebrow: { color: c.muted, fontSize: 9, letterSpacing: 1.8, fontWeight: '600', flexShrink: 1 }, stepTag: { marginLeft: 'auto', color: c.muted, fontSize: 8, letterSpacing: 1, borderWidth: 1, borderColor: c.border, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 20 },
  intro: { paddingTop: 28, paddingBottom: 24, borderBottomWidth: 1, borderBottomColor: c.border }, title: { color: c.text, fontWeight: '700', letterSpacing: -1 }, subtitle: { color: c.muted, fontSize: 12, lineHeight: 21, marginTop: 9 },
  main: { width: '100%', maxWidth: 1100, alignSelf: 'center', paddingTop: 25 }, sectionTitle: { color: c.text, fontSize: 19, fontWeight: '700' }, sectionSubtitle: { color: c.muted, fontSize: 11, marginTop: 6, marginBottom: 20, lineHeight: 18 },
  grid: { flexDirection: 'row', flexWrap: 'wrap' }, card: { flex: 1, borderWidth: 1, borderColor: c.border, backgroundColor: c.surface, borderRadius: 21, justifyContent: 'space-between' }, primaryCard: { backgroundColor: c.surfaceAlt, borderColor: c.accent },
  cardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 28 }, iconBox: { width: 43, height: 43, backgroundColor: c.canvas, borderWidth: 1, borderColor: c.border, borderRadius: 13, alignItems: 'center', justifyContent: 'center' },
  cardLabel: { color: c.muted, fontSize: 10 }, cardTitle: { color: c.text, fontWeight: '700', letterSpacing: -0.6, marginVertical: 7 }, cardDescription: { color: c.muted, fontSize: 11, lineHeight: 19 }, cardAction: { borderTopWidth: 1, borderTopColor: c.border, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 22, paddingTop: 14 }, cardActionText: { color: c.primary, fontSize: 10, fontWeight: '600', flexShrink: 1 },
  billSection: { marginTop: 27 }, billKicker: { color: c.muted, fontSize: 8, letterSpacing: 1.5, marginBottom: 11 }, billButton: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: c.primary, padding: 18, minHeight: 84, borderRadius: 16 }, billIcon: { width: 39, height: 39, borderRadius: 11, backgroundColor: 'rgba(255,255,255,0.12)', alignItems: 'center', justifyContent: 'center' }, billText: { color: c.onPrimary, fontSize: 16, fontWeight: '700' }, billSubtitle: { color: c.onPrimary, opacity: 0.65, fontSize: 10, marginTop: 4 }, billArrow: { width: 30, height: 30, borderRadius: 15, borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)', alignItems: 'center', justifyContent: 'center' },
  footer: { flexDirection: 'row', gap: 9, alignItems: 'center', marginTop: 25 }, line: { flex: 1, height: 1, backgroundColor: c.border }, footerText: { color: c.muted, fontSize: 8, letterSpacing: 1.4, flexShrink: 1, textAlign: 'center' },
});
const createBillStyles = (c: AuthColors) => StyleSheet.create({
  overlayBackdrop: { flex: 1, padding: 22, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(25,19,13,0.55)' }, overlayCard: { width: '100%', maxWidth: 520, padding: 24, borderRadius: 23, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, flexShrink: 1 },
  overlayHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }, overlayTitle: { color: c.text, fontSize: 23, letterSpacing: -0.7, fontWeight: '700', flex: 1 }, overlayCloseBtn: { width: 44, height: 44, borderRadius: 12, backgroundColor: c.surfaceAlt, alignItems: 'center', justifyContent: 'center' }, overlayCloseText: { color: c.primary, fontSize: 20 }, overlaySubtitle: { color: c.muted, fontSize: 11, lineHeight: 19, marginTop: 10, marginBottom: 16 },
  heldTableList: { paddingBottom: 4 }, heldTableRow: { padding: 15, borderRadius: 12, borderWidth: 1, borderColor: c.border, backgroundColor: c.canvas, flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 }, heldTableLeft: { flex: 1, minWidth: 0 }, heldTableTitleRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }, heldTableLabel: { color: c.text, fontSize: 13, fontWeight: '700', flexShrink: 1 }, heldTableHint: { color: c.muted, fontSize: 10, marginTop: 5 },
  billBadge: { borderRadius: 5, paddingHorizontal: 5, paddingVertical: 2, borderWidth: 1 }, billBadgeApp: { borderColor: '#4E8EC45A', backgroundColor: '#4E8EC41A' }, billBadgePos: { borderColor: c.border, backgroundColor: c.surfaceAlt }, billBadgeText: { fontSize: 8, fontWeight: '700' }, billBadgeTextApp: { color: c.primary }, billBadgeTextPos: { color: c.primary },
  heldTableRight: { alignItems: 'flex-end', flexShrink: 1, maxWidth: '45%' }, billAmount: { color: c.primary, fontSize: 13, fontWeight: '700' }, billAmountNote: { color: c.muted, fontSize: 9, marginTop: 3 }, heldTableTime: { color: c.muted, fontSize: 9, marginTop: 3 }, heldTableChevron: { color: c.primary, fontSize: 24 },
  billRetryBtn: { backgroundColor: c.primary, borderRadius: 10, paddingHorizontal: 18, paddingVertical: 12, marginTop: 12 }, billRetryText: { color: c.onPrimary, fontWeight: '700', fontSize: 12 }, emptyStateWrap: { paddingVertical: 24, alignItems: 'center' }, emptyStateTitle: { color: c.text, fontWeight: '700', fontSize: 17, textAlign: 'center' }, emptyStateText: { color: c.muted, fontSize: 12, lineHeight: 20, marginTop: 8, textAlign: 'center' },
});
