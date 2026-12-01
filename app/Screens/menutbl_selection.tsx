import { AppAlert } from '../../services/appAlert';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { ReadableText as Text } from '../../components/ReadableText';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { apiClient } from '../../services/api';

import {
  ActivityIndicator,
  Alert,
  Dimensions,
  FlatList,
  ScrollView,
  Modal,
  StatusBar,
  StyleSheet,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from 'react-native';

// ══════════════════════════════════════
// TYPES
// ══════════════════════════════════════
interface TableGroup {
  id: string;
  label: string;
}

type TableStatus = 'available' | 'occupied' | 'reserved';

interface TableItem {
  id: string;
  label: string;
  status: TableStatus;
  existingInvoiceNo?: string;
  existingLocalPax?: string;
  existingForeignPax?: string;
}


// ══════════════════════════════════════
// RESPONSIVE SCALE UTILITIES
// ══════════════════════════════════════
const BASE_WIDTH = 390;
const BASE_HEIGHT = 844;

const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = Dimensions.get('window');

const scaleW = (size: number) => Math.min(1.1, Math.max(0.9, SCREEN_WIDTH / BASE_WIDTH)) * size;
const scaleH = (size: number) => Math.min(1.1, Math.max(0.9, SCREEN_HEIGHT / BASE_HEIGHT)) * size;
const scaleFont = (size: number) => {
  const scale = Math.min(1.1, Math.max(0.9, SCREEN_WIDTH / BASE_WIDTH));
  const newSize = size * scale;
  return Math.round(newSize);
};
const clamp = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max);

// ══════════════════════════════════════
// COMPONENT
// ══════════════════════════════════════
const TableSelectionScreen = () => {
  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const { colors: OperationalColors, isDark } = useAuthTheme();
  const styles = makeStyles(OperationalColors);
  const isTablet = width >= 600;

  // ── Responsive Metrics ──
  const paddingH = width < 360 ? 18 : 25;
  const circleSize = width * 0.38;
  const modalWidth = Math.min(width - 36, 480);
  const modalMaxHeight = height * 0.65;
  // ── State ──
  // The data comes from the same table APIs used by Dining; only the UI is a dropdown.
  const [groups, setGroups] = useState<TableGroup[]>([]);
  const [tables, setTables] = useState<TableItem[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<TableGroup | null>(null);
  const [selectedTable, setSelectedTable] = useState<TableItem | null>(null);
  const [groupDropdownVisible, setGroupDropdownVisible] = useState(false);
  const [tableDropdownVisible, setTableDropdownVisible] = useState(false);
  const [loadingGroups, setLoadingGroups] = useState(true);
  const [loadingTables, setLoadingTables] = useState(false);
  const [checkingOccupiedTable, setCheckingOccupiedTable] = useState(false);
  const [groupError, setGroupError] = useState('');
  const [tableError, setTableError] = useState('');

  useEffect(() => {
    const loadGroups = async () => {
      setLoadingGroups(true);
      setGroupError('');
      try {
        const result = await apiClient.getFloors();
        const records: any[] = Array.isArray(result.data)
          ? result.data
          : Array.isArray(result.data?.floors)
            ? result.data.floors
            : [];
        if (!result.ok) {
          setGroupError(result.data?.message || 'Unable to load table groups.');
          return;
        }

        setGroups(records
          .map((floor: any) => ({
            id: String(floor.GroupId ?? floor.groupId ?? floor.GroupName ?? floor.groupName ?? '').trim(),
            label: String(floor.GroupName ?? floor.groupName ?? floor).trim(),
          }))
          .filter((floor: TableGroup) => floor.id && floor.label));
      } catch {
        setGroupError('Unable to load table groups.');
      } finally {
        setLoadingGroups(false);
      }
    };
    void loadGroups();
  }, []);

  const loadTables = async (group: TableGroup) => {
    setLoadingTables(true);
    setTableError('');
    setTables([]);
    try {
      const result = await apiClient.getTables(group.label);
      if (!result.ok) {
        setTableError(result.data?.message || 'Unable to load tables.');
        return;
      }
      const records: any[] = Array.isArray(result.data?.tables) ? result.data.tables : [];
      setTables(records
        .map((table: any): TableItem => {
          const isReserved = String(table.ResID ?? '').trim() !== '';
          const isAvailable = String(table.Vaccant ?? '').trim().toUpperCase() === 'Y';

          return {
            id: String(table.TableNo ?? '').trim(),
            label: String(table.TableNo ?? '').trim(),
            // Match the normal Dining table rules so the customer menu can
            // identify an already-open table before starting a new order.
            status: isReserved ? 'reserved' : isAvailable ? 'available' : 'occupied',
          };
        })
        .filter((table) => Boolean(table.id)));
    } catch {
      setTableError('Unable to load tables.');
    } finally {
      setLoadingTables(false);
    }
  };

  // ── Handlers ──
  const handleGroupSelect = (group: TableGroup): void => {
    setSelectedGroup(group);
    setSelectedTable(null);
    setGroupDropdownVisible(false);
    void loadTables(group);
  };

  const handleTableSelect = async (table: TableItem): Promise<void> => {
    // Available and reserved tables can continue through the normal Menu Card
    // setup. Occupied tables must first be linked to their existing bill.
    if (table.status !== 'occupied') {
      setSelectedTable(table);
      setTableDropdownVisible(false);
      return;
    }

    setCheckingOccupiedTable(true);
    try {
      const response = await apiClient.getActiveBillItems(table.id);
      const bill = response.ok ? response.data?.data : null;
      const invoiceNo = String(bill?.invoiceNo ?? '').trim();

      if (!invoiceNo) {
        AppAlert.alert(
          'Table already occupied',
          `Table ${table.label} is marked as occupied. An existing bill could not be loaded, so a new customer order was not started. Please select another table.`,
          [{ text: 'Select another table', style: 'cancel', onPress: () => setSelectedTable(null) }],
        );
        return;
      }

      AppAlert.alert(
        'Existing bill found',
        `Table ${table.label} already has an open bill. Do you want to add this customer's items to that bill?`,
        [
          {
            text: 'Select another table',
            style: 'cancel',
            onPress: () => setSelectedTable(null),
          },
          {
            text: 'Add to this bill',
            onPress: () => {
              setSelectedTable({
                ...table,
                existingInvoiceNo: invoiceNo,
                existingLocalPax: String(bill?.lPax ?? bill?.LPax ?? '0'),
                existingForeignPax: String(bill?.fPax ?? bill?.FPax ?? '0'),
              });
              setTableDropdownVisible(false);
            },
          },
        ],
      );
    } catch {
      AppAlert.alert(
        'Could not check table bill',
        'This table is marked as occupied. Please select another table and try again.',
        [{ text: 'Select another table', style: 'cancel', onPress: () => setSelectedTable(null) }],
      );
    } finally {
      setCheckingOccupiedTable(false);
    }
  };

  const continueToPaxCount = (group: TableGroup, table: TableItem): void => {
    router.push({
      pathname: '/Screens/paxcount',
      params: {
        menuFlow: '1',
        groupId: group.id,
        groupLabel: group.label,
        tableId: table.id,
        tableName: table.id,
        tableNo: table.id,
        floor: group.label,
        existingInvoiceNo: table.existingInvoiceNo ?? '',
        existingLocalPax: table.existingLocalPax ?? '',
        existingForeignPax: table.existingForeignPax ?? '',
      },
    });
  };

  const handleConfirm = (): void => {
    if (!selectedGroup || !selectedTable || checkingOccupiedTable) return;
    continueToPaxCount(selectedGroup, selectedTable);
  };

  // ── Renderers ──
  const renderGroupItem = ({ item }: { item: TableGroup }) => (
    <TouchableOpacity
      style={[
        styles.dropdownItem,
        selectedGroup?.id === item.id && styles.selectedItem,
      ]}
      onPress={() => handleGroupSelect(item)}
      activeOpacity={0.7}
    >
      <Text
        style={[
          styles.dropdownItemText,
          selectedGroup?.id === item.id && styles.selectedItemText,
        ]}
      >
        {item.label}
      </Text>
      {selectedGroup?.id === item.id && (
        <Text style={styles.checkmark}>✓</Text>
      )}
    </TouchableOpacity>
  );

  const renderTableItem = ({ item }: { item: TableItem }) => (
    <TouchableOpacity
      style={[
        styles.tableItem,
        selectedTable?.id === item.id && styles.selectedTableItem,
      ]}
      onPress={() => void handleTableSelect(item)}
      activeOpacity={0.7}
    >
      <View style={styles.tableItemCopy}>
        <Text
          style={[
            styles.tableItemText,
            selectedTable?.id === item.id && styles.selectedTableItemText,
          ]}
        >
          {item.label}
        </Text>
        <View style={[
          styles.tableStatusPill,
          item.status === 'occupied' && styles.tableStatusOccupied,
          item.status === 'reserved' && styles.tableStatusReserved,
          item.status === 'available' && styles.tableStatusAvailable,
        ]}>
          <Text style={[
            styles.tableStatusText,
            item.status === 'occupied' && styles.tableStatusOccupiedText,
            item.status === 'reserved' && styles.tableStatusReservedText,
            item.status === 'available' && styles.tableStatusAvailableText,
          ]}>
            {item.status === 'occupied' ? 'Occupied' : item.status === 'reserved' ? 'Reserved' : 'Available'}
          </Text>
        </View>
      </View>
      {selectedTable?.id === item.id && <Text style={styles.checkmark}>✓</Text>}
    </TouchableOpacity>
  );

  return (
    <SafeAreaView style={styles.container}>
      <StatusBar barStyle={isDark?'light-content':'dark-content'} backgroundColor={OperationalColors.canvas} />
      <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{flexGrow:1,paddingBottom:30}}>
      <View style={[styles.content, { paddingHorizontal: paddingH }]}>
        <View style={{flexDirection:'row',alignItems:'center',gap:12}}><TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" onPress={() => router.back()} style={styles.back}><Text style={{fontSize:21,color:OperationalColors.primary}}>←</Text></TouchableOpacity><Text style={styles.eyebrow}>MENU CARD SETUP</Text></View>
        <Text style={styles.heading}>Choose your table.</Text>
        <Text style={styles.descriptionText}>Select a floor and table before opening the menu.</Text>
        <View style={styles.formCard}>
        <Text style={styles.eyebrow}>FLOOR & TABLE</Text>
        <View style={styles.formSection}>
          <Text style={styles.labelText}>Floor / Table Group</Text>
          <TouchableOpacity
            style={styles.card}
            onPress={() => setGroupDropdownVisible(true)}
            activeOpacity={0.8}
            disabled={loadingGroups}
          >
            <Text
              style={[
                styles.cardText,
                !selectedGroup && styles.placeholderText,
              ]}
            >
              {loadingGroups ? 'Loading table groups…' : selectedGroup ? selectedGroup.label : 'Select Table Group'}
            </Text>
            <Text style={styles.arrowText}>›</Text>
          </TouchableOpacity>

          <Text style={styles.labelText}>Table</Text>
          <TouchableOpacity
            style={[styles.card, !selectedGroup && styles.disabledCard]}
            onPress={() => selectedGroup && setTableDropdownVisible(true)}
            activeOpacity={0.8}
            disabled={!selectedGroup || loadingTables}
          >
            <Text
              style={[
                styles.cardText,
                !selectedTable && styles.placeholderText,
              ]}
            >
              {loadingTables ? 'Loading tables…' : selectedTable ? selectedTable.label : !selectedGroup ? 'Select a floor first' : 'Select Table'}
            </Text>
            <Text style={styles.arrowText}>›</Text>
          </TouchableOpacity>
        </View>

        {selectedGroup && selectedTable && <View style={styles.selection}><Text style={{fontSize:12,color:OperationalColors.primary,fontWeight:'600'}}>{selectedGroup.label} · {selectedTable.label}</Text></View>}
        <TouchableOpacity
          style={[
            styles.confirmButton,
            (!selectedGroup || !selectedTable || checkingOccupiedTable) && styles.confirmButtonDisabled,
          ]}
          onPress={() => void handleConfirm()}
          activeOpacity={0.8}
          disabled={!selectedGroup || !selectedTable || checkingOccupiedTable}
        >
          {checkingOccupiedTable ? (
            <ActivityIndicator color="#FFFFFF" />
          ) : (
            <Text style={styles.confirmText}>Confirm</Text>
          )}
        </TouchableOpacity>
        <Text style={styles.note}>Your selection is carried into the menu order.</Text>
        </View>
      </View>
      </ScrollView>

      {/* ══════════════════════════════════════
          TABLE GROUP DROPDOWN MODAL
      ══════════════════════════════════════ */}
      <Modal
        visible={groupDropdownVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setGroupDropdownVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setGroupDropdownVisible(false)}
        >
          <View
            style={[
              styles.dropdownContainer,
              { width: modalWidth, maxHeight: modalMaxHeight },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Select Table Group</Text>
              <TouchableOpacity onPress={() => setGroupDropdownVisible(false)}>
                <Text style={styles.closeBtn}>✕</Text>
              </TouchableOpacity>
            </View>
            {loadingGroups ? (
              <View style={styles.dropdownState}><ActivityIndicator color={OperationalColors.accent} /></View>
            ) : groupError ? (
              <Text style={styles.dropdownStateText}>{groupError}</Text>
            ) : (
              <FlatList<TableGroup>
                data={groups}
                keyExtractor={(item) => item.id}
                ItemSeparatorComponent={() => <View style={styles.separator} />}
                renderItem={renderGroupItem}
                ListEmptyComponent={<Text style={styles.dropdownStateText}>No table groups are assigned to this user.</Text>}
                contentContainerStyle={{ paddingBottom: scaleH(12) }}
                showsVerticalScrollIndicator={false}
              />
            )}
          </View>
        </TouchableOpacity>
      </Modal>

      {/* ══════════════════════════════════════
          TABLE DROPDOWN MODAL
      ══════════════════════════════════════ */}
      <Modal
        visible={tableDropdownVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setTableDropdownVisible(false)}
      >
        <TouchableOpacity
          style={styles.modalOverlay}
          activeOpacity={1}
          onPress={() => setTableDropdownVisible(false)}
        >
          <View
            style={[
              styles.dropdownContainer,
              { width: modalWidth, maxHeight: modalMaxHeight },
            ]}
          >
            <View style={styles.modalHeader}>
              <View>
                <Text style={styles.modalTitle}>Select Table</Text>
                {selectedGroup && (
                  <Text style={styles.modalSubTitle}>
                    {selectedGroup.label}
                  </Text>
                )}
              </View>
              <TouchableOpacity onPress={() => setTableDropdownVisible(false)}>
                <Text style={styles.closeBtn}>✕</Text>
              </TouchableOpacity>
            </View>
            {loadingTables ? (
              <View style={styles.dropdownState}><ActivityIndicator color={OperationalColors.accent} /></View>
            ) : tableError ? (
              <Text style={styles.dropdownStateText}>{tableError}</Text>
            ) : (
              <FlatList<TableItem>
                data={tables}
                keyExtractor={(item) => item.id}
                ItemSeparatorComponent={() => <View style={styles.separator} />}
                renderItem={renderTableItem}
                ListEmptyComponent={<Text style={styles.dropdownStateText}>No enabled tables found for this table group.</Text>}
                contentContainerStyle={{ paddingBottom: scaleH(12) }}
                showsVerticalScrollIndicator={false}
              />
            )}
          </View>
        </TouchableOpacity>
      </Modal>
    </SafeAreaView>
  );
};

// ══════════════════════════════════════
// STYLES
// ══════════════════════════════════════
const makeStyles = (OperationalColors: AuthColors) => StyleSheet.create({


  // ── Decorative Circles ──
  circle: {
    position: 'absolute',
    backgroundColor: 'rgba(168,139,98, 0.38)',
    borderRadius: 9999,
  },
  circleTopLeft: {},
  circleBottomRight: {},

  // ── Main Content ──



  // ── Form Section ──



  // ── Cards ──






  // ── Confirm Button ──




  // ── Modal ──
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  dropdownContainer: {
    backgroundColor: OperationalColors.surface,
    borderRadius: scaleW(16),
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 10,
    elevation: 10,
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: scaleW(20),
    paddingVertical: scaleH(14),
    backgroundColor: OperationalColors.accent,
  },
  modalTitle: {
    fontSize: scaleFont(16),
    fontWeight: '700',
    color: 'white',
  },
  modalSubTitle: {
    fontSize: scaleFont(12),
    color: 'rgba(255,255,255,0.8)',
    marginTop: scaleH(2),
  },
  closeBtn: {
    fontSize: scaleFont(18),
    color: 'white',
    fontWeight: '600',
  },

  // ── Dropdown Items ──
  dropdownItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: scaleH(14),
    paddingHorizontal: scaleW(20),
    borderRadius: scaleW(8),
    marginHorizontal: scaleW(8),
  },
  dropdownItemText: {
    fontSize: scaleFont(15),
    color: OperationalColors.text,
    fontWeight: '400',
  },
  selectedItem: { backgroundColor: 'rgba(168,139,98, 0.15)' },
  selectedItemText: { color: OperationalColors.accent, fontWeight: '700' },
  checkmark: {
    color: OperationalColors.accent,
    fontSize: scaleFont(16),
    fontWeight: '700',
  },
  separator: {
    height: 1,
    backgroundColor: OperationalColors.surfaceAlt,
    marginHorizontal: scaleW(16),
  },

  // ── Table Dropdown List ──
  tableItem: {
    minHeight: scaleH(52),
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderRadius: scaleW(8),
    marginHorizontal: scaleW(8),
    paddingHorizontal: scaleW(20),
  },
  tableItemCopy: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: scaleW(9),
    flexShrink: 1,
  },
  tableStatusPill: {
    borderRadius: scaleW(10),
    paddingHorizontal: scaleW(8),
    paddingVertical: scaleH(3),
  },
  tableStatusAvailable: { backgroundColor: 'rgba(71, 133, 91, 0.12)' },
  tableStatusOccupied: { backgroundColor: 'rgba(201, 119, 52, 0.14)' },
  tableStatusReserved: { backgroundColor: 'rgba(78, 142, 196, 0.14)' },
  tableStatusText: { fontSize: scaleFont(11), fontWeight: '600' },
  tableStatusAvailableText: { color: '#3C7A4B' },
  tableStatusOccupiedText: { color: '#B46220' },
  tableStatusReservedText: { color: '#3977AD' },
  selectedTableItem: {
    backgroundColor: 'rgba(168,139,98, 0.15)',
  },
  tableItemText: {
    fontSize: scaleFont(15),
    color: OperationalColors.text,
    fontWeight: '500',
  },
  selectedTableItemText: {
    color: OperationalColors.accent,
    fontWeight: '700',
  },
  dropdownState: {
    minHeight: scaleH(120),
    justifyContent: 'center',
    alignItems: 'center',
  },
  dropdownStateText: {
    minHeight: scaleH(96),
    paddingHorizontal: scaleW(20),
    textAlign: 'center',
    textAlignVertical: 'center',
    color: OperationalColors.muted,
    fontSize: scaleFont(14),
  },
  ...{
    container:{flex:1,backgroundColor:OperationalColors.canvas},
    content:{width:'100%' as const,maxWidth:680,alignSelf:'center' as const,paddingTop:17},
    back:{width:40,minHeight:44,borderRadius:12,borderWidth:1,borderColor:OperationalColors.border,backgroundColor:OperationalColors.surface,alignItems:'center' as const,justifyContent:'center' as const},
    eyebrow:{fontSize:9,letterSpacing:1.5,color:OperationalColors.muted,flexShrink:1},
    heading:{fontSize:29,fontWeight:'700' as const,letterSpacing:-1,color:OperationalColors.text,marginTop:24},
    descriptionText:{fontSize:12,lineHeight:21,color:OperationalColors.muted,marginTop:8,marginBottom:26},
    formCard:{backgroundColor:OperationalColors.surface,padding:22,borderRadius:18,borderWidth:1,borderColor:OperationalColors.border},
    formSection:{gap:9,marginTop:20,marginBottom:14},
    labelText:{fontSize:12,color:OperationalColors.text,fontWeight:'600' as const,marginTop:12,marginBottom:2},
    card:{width:'100%' as const,minHeight:54,padding:14,borderWidth:1,borderColor:OperationalColors.border,borderRadius:10,backgroundColor:OperationalColors.canvas,flexDirection:'row' as const,alignItems:'center' as const,justifyContent:'space-between' as const,gap:12},
    cardText:{fontSize:14,color:OperationalColors.text,flex:1,flexShrink:1},
    placeholderText:{color:OperationalColors.muted},
    arrowText:{fontSize:24,color:OperationalColors.primary},
    disabledCard:{opacity:0.5,backgroundColor:OperationalColors.surfaceAlt},
    selection:{backgroundColor:OperationalColors.surfaceAlt,padding:13,borderRadius:9,marginVertical:10},
    confirmButton:{width:'100%' as const,minHeight:48,padding:14,borderRadius:10,backgroundColor:OperationalColors.primary,alignItems:'center' as const,justifyContent:'center' as const,marginTop:14},
    confirmButtonDisabled:{opacity:0.4},
    confirmText:{fontSize:13,color:OperationalColors.onPrimary,fontWeight:'600' as const},
    note:{fontSize:10,lineHeight:18,color:OperationalColors.muted,textAlign:'center' as const,marginTop:15},
  },
});

export default TableSelectionScreen;