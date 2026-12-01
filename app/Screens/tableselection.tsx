import { ReadableText as Text } from '../../components/ReadableText';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, ScrollView, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiClient } from '../../services/api';
import { useAuthStore } from '../../services/authStore';
import { CartItem, useCartStore } from '../../services/cartStore';
import { useOrderStore } from '../../services/orderStore';
import { storage } from '../../services/storage';

type TableStatus = 'occupied' | 'reserved' | 'available';
type TableItem   = { id: string; status: TableStatus };

const getApiBaseUrl = () => {
  const envBaseUrl = String((globalThis as any)?.process?.env?.EXPO_PUBLIC_API_BASE_URL ?? '').trim();
  if (envBaseUrl) return envBaseUrl;

  let ip = (global as any).backendIP;
  if (!ip) {
    try {
      ip = storage.getString('backend-ip');
    } catch (e) {}
  }
  ip = ip || '192.168.8.100';

  return `http://${ip}:3000`;
};

const getApiBase = () => getApiBaseUrl().replace(/\/$/, '');

export default function TableSelectionScreen() {
  const router = useRouter();
  const clearCart = useCartStore((state) => state.clearCart);
  const setCartItems = useCartStore((state) => state.setCartItems);
  const setOrderType = useCartStore((state) => state.setOrderType);
  const { width, height, fontScale } = useWindowDimensions();
  const { colors: OperationalColors, isDark } = useAuthTheme();
  const styles = makeStyles(OperationalColors);
  const insets = useSafeAreaInsets();


  const { user } = useAuthStore();
  const userGroupId = user?.groupId;

  const [selectedFloor,  setSelectedFloor]  = useState('');
  const [floors,         setFloors]         = useState<string[]>([]);
  const [tables,         setTables]         = useState<TableItem[]>([]);
  const [loadingTables,  setLoadingTables]  = useState(false);
  const [tableError,     setTableError]     = useState('');

  // ── Global counts (all floors) ──────────────────────────────────────────
  const [availableCount, setAvailableCount] = useState(0);
  const [occupiedCount,  setOccupiedCount]  = useState(0);
  const [reservedCount,  setReservedCount]  = useState(0);
  const [loadingCounts,  setLoadingCounts]  = useState(true);
  const [openingTableId, setOpeningTableId] = useState<string | null>(null);

  const isTablet = width  >= 600;
  const isSmall  = height < 700;

  const usableWidth = width - insets.left - insets.right;
  const hPad = usableWidth < 360 ? 18 : 25;
  const floorFont = 11, bannerH = 44, bannerFs = 10, statNumFs = 18, statLabelFs = 9, sectionFs = 10, cardFont = 17;
  const cardGap = 12;
  const columns = Math.max(2, Math.floor((usableWidth - hPad * 2 + cardGap) / (fontScale > 1.3 ? 155 : 131)));
  const cardWidth = Math.floor((usableWidth - hPad * 2 - cardGap * (columns - 1)) / columns);

 // ── Fetch floors & Role Filter ───────────────────────────────────────────
  useEffect(() => {
    const loadFloors = async () => {
      try {
        const result = await apiClient.getFloors();
        const data = result.data;

        if (result.ok) {
          const records: any[] = Array.isArray(data)
            ? data
            : Array.isArray(data?.floors)
            ? data.floors
            : [];

          const allNames = records.map(
            (f: any) => f.GroupName || f.groupName || String(f)
          );

          console.log('allNames (from /api/floors):', JSON.stringify(allNames));
          console.log('userGroupId:', userGroupId);

          // Show every floor returned by the database. Floor access assignments
          // are no longer used to hide floors in table selection.
          setFloors(allNames);

          //  Default Floor Setup & Table Load
          if (allNames.length > 0 && !selectedFloor) {
            const defaultFloor = allNames[0];
            setSelectedFloor(defaultFloor);
            fetchTables(defaultFloor);
          }
        } else {
          console.error('Failed to load floors:', data);
        }
      } catch (error) {
        console.error('Failed to load floors:', error);
      }
    };

    loadFloors();
  }, [userGroupId]);

  // ── Fetch counts for the currently selected floor and on focus
  const isFocused = useIsFocused();

  const loadCounts = async (floor?: string) => {
    setLoadingCounts(true);
    try {
      const result = await apiClient.getTableCounts(floor);
      const data = result.data;

      if (result.ok) {
        setAvailableCount(data.VaccantCount ?? 0);
        setOccupiedCount(data.OccupiedCount ?? 0);
        setReservedCount(data.ReservedCount ?? 0);
      } else {
        console.error('Counts API error:', data);
      }
    } catch (e) {
      const err: any = e as any;
      console.error('Failed to load counts:', err);
    } finally {
      setLoadingCounts(false);
    }
  };

  // call when selectedFloor changes
  useEffect(() => { loadCounts(selectedFloor || undefined); }, [selectedFloor]);

  // call when screen becomes focused (e.g., after returning from child screens)
  useEffect(() => {
    if (isFocused) loadCounts(selectedFloor || undefined);
  }, [isFocused, selectedFloor]);

  // ── Fetch tables for selected floor ──────────────────────────────────────
  const fetchTables = async (floor: string) => {
    setLoadingTables(true);
    setTableError('');
    setTables([]);

    try {
      const result = await apiClient.getTables(floor);

      if (!result.ok) {
        setTableError(result.data?.message || 'Failed to load tables.');
        return;
      }

      const tableRows: any[] = Array.isArray(result.data?.tables) ? result.data.tables : [];

      const orderedRows = floor.trim().toUpperCase() === 'AREA A'
        ? [...tableRows].sort((a: any, b: any) => {
            const aNo = parseInt(String(a.TableNo || '').replace(/\D/g, ''), 10);
            const bNo = parseInt(String(b.TableNo || '').replace(/\D/g, ''), 10);
            if (!Number.isNaN(aNo) && !Number.isNaN(bNo)) return aNo - bNo;
            return String(a.TableNo || '').localeCompare(String(b.TableNo || ''));
          })
        : tableRows;

      const mapped: TableItem[] = orderedRows.map((t: any) => ({
        id: t.TableNo,
        status: (
          t.ResID && String(t.ResID).trim() !== ''
        ) ? 'reserved' : (t.Vaccant === 'Y' ? 'available' : 'occupied') as TableStatus,
      }));

      setTables(mapped);
    } catch {
      setTableError('Something went wrong loading tables.');
    } finally {
      setLoadingTables(false);
    }
  };

  // Visual tokens only; API status mapping and table actions are unchanged.
  const tableStatusStyle = {
    available: { background: isDark ? '#20382C' : '#EAF5ED', accent: isDark ? '#83DBA2' : '#246B3D', border: isDark ? '#4B9466' : '#8AB99A', label: 'Available', icon: 'checkmark-circle-outline' as const },
    occupied: { background: isDark ? '#492E1C' : '#FFF0DF', accent: isDark ? '#FFC17B' : '#93450E', border: isDark ? '#B3783D' : '#D5A16D', label: 'Occupied', icon: 'people-outline' as const },
    reserved: { background: isDark ? '#20364D' : '#EAF2FF', accent: isDark ? '#98CAFF' : '#225C9E', border: isDark ? '#568BC1' : '#8EB2D9', label: 'Reserved', icon: 'calendar-outline' as const },
  };
  const getTableColor = (status: TableStatus) => tableStatusStyle[status].background;

  // ── Render ────────────────────────────────────────────────────────────────
  return (
    <View style={[styles.container, { paddingLeft:insets.left, paddingRight:insets.right }]}>
      <StatusBar backgroundColor={OperationalColors.canvas} barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={{paddingHorizontal:hPad, paddingTop:insets.top+17, paddingBottom:10}}>
        <View style={{flexDirection:'row',alignItems:'center',gap:12}}><TouchableOpacity accessibilityLabel="Back" onPress={() => router.back()} style={styles.backButton}><Text style={{fontSize:21,color:OperationalColors.primary}}>←</Text></TouchableOpacity><Text style={{fontSize:9,letterSpacing:1.7,color:OperationalColors.muted}}>ORDER TAKING</Text></View>
        <Text style={{fontSize:29,letterSpacing:-1,fontWeight:'700',color:OperationalColors.text,marginTop:22}}>Select a table.</Text>
        <Text style={{fontSize:12,lineHeight:20,color:OperationalColors.muted,marginTop:8}}>Choose a floor, then select a table to continue.</Text>
      </View>

      {/* FIXED TOP CONTROLS CONTAINER */}
      <View style={styles.fixedTopContainer}>
        {/* FLOOR TABS */}
        <View>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={[
              styles.floorContainer,
              { paddingHorizontal: hPad, paddingTop: isSmall ? 10 : 16 },
            ]}
          >
            {floors.map((floor) => (
              <TouchableOpacity
                key={floor}
                style={[
                  styles.floorButton,
                  selectedFloor === floor && styles.activeFloorButton,
                  { paddingVertical: isTablet ? 10 : isSmall ? 7 : 9 },
                ]}
                onPress={() => {
                  setSelectedFloor(floor);
                  fetchTables(floor);
                }}
              >
                <Text
                  style={[
                    styles.floorText,
                    selectedFloor === floor && styles.activeFloorText,
                    { fontSize: floorFont },
                  ]}
                >
                  {floor}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>

        {/* BANNER */}
        <TouchableOpacity
          style={[styles.banner, { height: bannerH, marginHorizontal: hPad }]}
          onPress={() => router.push('/Screens/definetable')}
          activeOpacity={0.8}
        >
          <Image
            source={require('../../assets/images/Table.png')}
            style={{ width: isTablet ? 28 : 22, height: isTablet ? 28 : 22 }}
            resizeMode="contain"
          />
          <Text style={[styles.bannerText, { fontSize: bannerFs }]}>
            DEFINED TABLE
          </Text>
        </TouchableOpacity>

        {/* STATUS BOXES */}
        <View style={[styles.statusContainer, { paddingHorizontal: hPad }]}>
          <View style={[styles.statusBox, {backgroundColor:tableStatusStyle.available.background,borderWidth:1,borderColor:tableStatusStyle.available.border}]}>
            {loadingCounts ? (
              <ActivityIndicator size="small" color={OperationalColors.primary} />
            ) : (
              <Text style={[styles.statusNumber, { fontSize: statNumFs, color:tableStatusStyle.available.accent }]}>
                {availableCount}
              </Text>
            )}
            <Text style={[styles.statusLabel, { fontSize: statLabelFs, color:tableStatusStyle.available.accent }]}>
              AVAILABLE
            </Text>
          </View>

          <View style={[styles.statusBox, { backgroundColor: tableStatusStyle.occupied.background, borderWidth:1, borderColor:tableStatusStyle.occupied.border }]}>
            {loadingCounts ? (
              <ActivityIndicator size="small" color={OperationalColors.primary} />
            ) : (
              <Text style={[styles.statusNumber, { fontSize: statNumFs, color:tableStatusStyle.occupied.accent }]}>
                {occupiedCount}
              </Text>
            )}
            <Text style={[styles.statusLabel, { fontSize: statLabelFs, color:tableStatusStyle.occupied.accent }]}>
              OCCUPIED
            </Text>
          </View>

          <View style={[styles.statusBox, { backgroundColor: tableStatusStyle.reserved.background, borderWidth:1, borderColor:tableStatusStyle.reserved.border }]}>
            {loadingCounts ? (
              <ActivityIndicator size="small" color={OperationalColors.primary} />
            ) : (
              <Text style={[styles.statusNumber, { fontSize: statNumFs, color:tableStatusStyle.reserved.accent }]}>
                {reservedCount}
              </Text>
            )}
            <Text style={[styles.statusLabel, { fontSize: statLabelFs, color:tableStatusStyle.reserved.accent }]}>
              RESERVED
            </Text>
          </View>
        </View>

        {/* SECTION TITLE */}
        <Text style={[styles.sectionTitle, { fontSize: sectionFs, paddingHorizontal: hPad }]}>
          {selectedFloor
            ? `${selectedFloor.toUpperCase()} — ${tables.length} TABLES`
            : 'SELECT A FLOOR'}
        </Text>
      </View>

      {/* ISOLATED SCROLLABLE TABLE GRID */}
      <ScrollView
        style={styles.gridScrollContainer}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 30 + insets.bottom }}
      >
        {loadingTables ? (
          <ActivityIndicator size="small" color={OperationalColors.primary} style={{ marginTop: 30 }} />
        ) : tableError ? (
          <View style={{ alignItems: 'center', marginTop: 30, gap: 10 }}>
            <Text style={{ color: '#D32F2F', fontSize: 14 }}>{tableError}</Text>
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={() => fetchTables(selectedFloor)}
            >
              <Text style={styles.retryText}>Tap to Retry</Text>
            </TouchableOpacity>
          </View>
        ) : !selectedFloor ? (
          <View style={{ alignItems: 'center', marginTop: 30 }}>
            <Text style={{ color: OperationalColors.muted, fontSize: 14 }}>
              Select a floor to view tables.
            </Text>
          </View>
        ) : tables.length === 0 ? (
          <View style={{ alignItems: 'center', marginTop: 30 }}>
            <Text style={{ color: OperationalColors.muted, fontSize: 14 }}>
              No tables found for this floor.
            </Text>
          </View>
        ) : (
          <View style={[styles.grid, { paddingHorizontal: hPad, gap: cardGap }]}>
              {tables.map((table) => (
              <TouchableOpacity
                key={table.id}
                style={[
                  styles.tableCard,
                  {
                    backgroundColor: getTableColor(table.status),
                    width:           cardWidth,
                    minHeight:       Math.max(126, cardWidth),
                    marginBottom:    isTablet ? 18 : 10,
                  },
                  { borderColor: tableStatusStyle[table.status].border, borderTopWidth: 4 },
                ]}
                onPress={() => {
                    const openTable = async () => {
                      if (table.status === 'occupied') {
                        try {
                          setOpeningTableId(table.id);
                          const activeBill = await apiClient.getActiveBillItems(table.id);
                          const data = activeBill.ok ? activeBill.data?.data : null;
                          // A bill opened at the POS has no invoice at all; it is
                          // still this table's bill, so it opens like any other.
                          const invoiceNo = String(data?.invoiceNo ?? '').trim();

                          const normalizeUserValue = (value: unknown) =>
                            String(value ?? '').trim().toLowerCase();
                          const billUserId = normalizeUserValue(data?.userId);
                          const currentUserValues = [
                            (user as any)?.userId,
                            (user as any)?.UserId,
                            (user as any)?.id,
                            (user as any)?.username,
                            (user as any)?.userName,
                            (user as any)?.LoginName,
                          ]
                            .map(normalizeUserValue)
                            .filter(Boolean);
                          const isCurrentUsersBill =
                            !!invoiceNo && !!billUserId && currentUserValues.includes(billUserId);

                          if (isCurrentUsersBill) {
                            const existingItems: CartItem[] = Array.isArray(data?.items)
                              ? data.items.map((item: any) => ({
                                  menuItemCode: String(
                                    item.menuItemCode ?? item.ItemCode ?? item.itemCode ?? '',
                                  ).trim(),
                                  menuItmDes: String(
                                    item.menuItmDes ?? item.MenuItmDes ?? item.ItemDescription ?? '',
                                  ),
                                  salesPrice: Number(item.salesPrice ?? item.SalesPrice ?? 0) || 0,
                                  quantity: Number(item.quantity ?? item.QTY ?? 0) || 0,
                                  itemRemarks: String(item.itemRemarks ?? item.ItemRemarks ?? ''),
                                  billSource: item.billSource === 'pos' ? 'pos' as const : item.billSource === 'app' ? 'app' as const : undefined,
                                  readOnly: item.readOnly === true,
                                  lockedQty: Number(item.lockedQty ?? 0) || 0,
                                  posQty: Number(item.posQty ?? 0) || 0,
                                })).filter((item: CartItem) => item.menuItemCode && item.quantity > 0)
                              : [];

                            const resolvedTableNo = String(data?.tableNo ?? table.id).trim();
                            const resolvedOrderType = String(data?.orderType ?? 'DI').trim() || 'DI';

                            useOrderStore.getState().setLastConfirmedOrder({
                              orderType: resolvedOrderType,
                              tableNo: resolvedTableNo,
                              userId: String(data?.userId ?? (user as any)?.userId ?? 'SYSTEM'),
                              tableGrpId: String(data?.tableGrpId ?? ''),
                              lPax: Number(data?.lPax ?? data?.LPax ?? 0) || 0,
                              fPax: Number(data?.fPax ?? data?.FPax ?? 0) || 0,
                              invoiceNo,
                              createdAt: String(data?.createdAt ?? new Date().toISOString()),
                              items: existingItems.map((item) => ({
                                menuItemCode: item.menuItemCode,
                                menuItmDes: item.menuItmDes,
                                salesPrice: item.salesPrice,
                                quantity: item.quantity,
                                itemRemarks: item.itemRemarks,
                                billSource: item.billSource,
                                readOnly: item.readOnly,
                                lockedQty: item.lockedQty,
                              })),
                            });

                            setCartItems(existingItems);
                            setOrderType(resolvedOrderType === 'TA' ? 'TA' : 'DINING');

                            router.push({
                              pathname: '/Screens/selectitems',
                              params: {
                                tableName: table.id,
                                tableNo: resolvedTableNo,
                                floor: selectedFloor,
                                invoiceNo,
                                localPax: String(data?.lPax ?? data?.LPax ?? '0'),
                                foreignPax: String(data?.fPax ?? data?.FPax ?? '0'),
                                status: table.status,
                                fromBilling: '1',
                                orderType: resolvedOrderType,
                              },
                            });
                            return;
                          }

                          router.push({
                            pathname: '/Screens/BillingScreen',
                            params: {
                              tableName: table.id,
                              tableNo: table.id,
                              floor: selectedFloor,
                              invoiceNo,
                              localPax: String(data?.lPax ?? data?.LPax ?? '0'),
                              foreignPax: String(data?.fPax ?? data?.FPax ?? '0'),
                            },
                          });
                          return;
                        } finally {
                          setOpeningTableId(null);
                        }
                      }

                      clearCart();
                      router.push({ pathname: '/Screens/paxcount', params: { tableName: table.id, floor: selectedFloor, status: table.status } });
                    };

                    void openTable();
                }}
                  disabled={openingTableId === table.id}
              >
                {openingTableId === table.id ? <ActivityIndicator size="small" color={OperationalColors.primary} /> : <Ionicons name={tableStatusStyle[table.status].icon} size={23} color={tableStatusStyle[table.status].accent} style={{marginBottom:14}} />}
                <Text style={[styles.tableText, { fontSize: cardFont }]}>
                  {table.id}
                </Text>
                <View style={{alignSelf:'flex-start',borderRadius:6,borderWidth:1,borderColor:tableStatusStyle[table.status].border,paddingHorizontal:5,paddingVertical:4,marginTop:8}}><Text style={{fontSize:11,fontWeight:'700',color:tableStatusStyle[table.status].accent}}>{tableStatusStyle[table.status].label}</Text></View>
              </TouchableOpacity>
            ))}
          </View>
        )}
      </ScrollView>
    </View>
  );
}

const makeStyles = (OperationalColors: AuthColors) => StyleSheet.create({
  container:    { flex: 1, backgroundColor: OperationalColors.canvas },

  header:       { backgroundColor: OperationalColors.header, flexDirection: 'row', alignItems: 'center', paddingVertical: 16, height: 200, overflow: 'hidden' },
  // Same visible decorative circle used on the Home header, in a warm brown tone.
  headerCircle: { position: 'absolute', width: 220, height: 220, borderRadius: 110, top: -60, right: -60, backgroundColor: 'rgba(255,253,250,0.18)' },

  headerTitle: { fontWeight: '700', color: OperationalColors.text },

  fixedTopContainer: { backgroundColor: OperationalColors.canvas },
  gridScrollContainer: { flex: 1 },

  floorContainer:    { paddingBottom: 8, gap: 10 },

  floorText:         { fontWeight: '700', color: OperationalColors.muted },





  statusContainer: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 12, gap: 8 },
  statusBox:       { flex: 1, borderRadius: 12, paddingVertical: 8, justifyContent: 'center', alignItems: 'center' },
  availableBox:    { backgroundColor: OperationalColors.canvas, borderWidth: 1, borderColor: OperationalColors.border },
  statusNumber:    { fontWeight: '800', color: OperationalColors.text },






  tableCardAvailable: { borderWidth: 1.5, borderColor: OperationalColors.border },
  plusIcon:           { fontWeight: '300', color: OperationalColors.text, marginBottom: 2 },

  retryBtn:           { backgroundColor: OperationalColors.primary, paddingHorizontal: 24, paddingVertical: 10, borderRadius: 10 },
  retryText:          { color: OperationalColors.onPrimary, fontWeight: '700', fontSize: 14 },
  ...{
    backButton: { width:40, minHeight:44, borderRadius:12, borderWidth:1, borderColor:OperationalColors.border, backgroundColor:OperationalColors.surface, alignItems:'center' as const, justifyContent:'center' as const },
    floorButton: { minHeight:44, paddingHorizontal:16, borderRadius:10, borderWidth:1, borderColor:OperationalColors.border, backgroundColor:OperationalColors.surface, justifyContent:'center' as const, alignItems:'center' as const },
    activeFloorButton: { backgroundColor:OperationalColors.primary, borderColor:OperationalColors.primary },
    activeFloorText: { color:OperationalColors.onPrimary },
    banner: { marginTop:5, borderWidth:1, borderColor:OperationalColors.border, backgroundColor:OperationalColors.surfaceAlt, borderRadius:10, flexDirection:'row' as const, alignItems:'center' as const, justifyContent:'center' as const, gap:8 },
    bannerText: { color:OperationalColors.primary, fontWeight:'600' as const, letterSpacing:1 },
    statusLabel: { color:OperationalColors.muted, fontSize:9, marginTop:4 },
    sectionTitle: { marginTop:20, marginBottom:15, color:OperationalColors.muted, letterSpacing:1, fontSize:10 },
    grid: { flexDirection:'row' as const, flexWrap:'wrap' as const, justifyContent:'flex-start' as const },
    tableCard: { borderRadius:15, padding:16, minHeight:126, alignItems:'flex-start' as const, justifyContent:'center' as const, borderWidth:1, borderColor:OperationalColors.border },
    tableText: { fontWeight:'700' as const, color:OperationalColors.text },
  },
});
