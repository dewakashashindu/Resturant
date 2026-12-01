import { ReadableText as Text } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Image, Modal, ScrollView, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { apiClient } from '../../services/api';
import { useAuthStore } from '../../services/authStore';

// ─── Types ────────────────────────────────────────────────────────────────────
interface WorkerRecord {
  UserId: number | string;
  UserName: string;
  LoginName: string;
  ContNo: string;
  GroupId: string | number;
  Enable: number | boolean;
  assignedFloors?: string[] | string;
}

interface TableGroupOption {
  GroupId: number | string;
  GroupName: string;
}

// ─── Component ────────────────────────────────────────────────────────────────
export default function ManageAccessScreen() {
  const router      = useRouter();
  const managerUser = useAuthStore((state) => state.user);
  const setUser     = useAuthStore((state) => state.setUser);

  const { width, height, fontScale } = useWindowDimensions();
  const { colors: OperationalColors, isDark } = useAuthTheme();
  const insets = useSafeAreaInsets();
  const s = getDynamicStyles(width, height, insets.bottom, OperationalColors);

  // ── State ──────────────────────────────────────────────────────────────────
  const [waiterName, setWaiterName] = useState('');

  const [userGroups,        setUserGroups]        = useState<{ GroupId: string; GroupDes: string }[]>([]);
  const [userGroupsLoading, setUserGroupsLoading] = useState<boolean>(true);
  const [userGroupsError,   setUserGroupsError]   = useState<string | null>(null);
  const [selectedGroupId,   setSelectedGroupId]   = useState<string>('');

  const [workers, setWorkers] = useState<WorkerRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [error,   setError]   = useState<string | null>(null);

  const [tableGroups,        setTableGroups]        = useState<TableGroupOption[]>([]);
  const [tableGroupsLoading, setTableGroupsLoading] = useState<boolean>(false);
  const [tableGroupsError,   setTableGroupsError]   = useState<string | null>(null);

  const [manageModalVisible, setManageModalVisible] = useState(false);
  const [activeWaiter,       setActiveWaiter]       = useState<WorkerRecord | null>(null);
  const [floorAccessMap,     setFloorAccessMap]     = useState<Record<string, (number | string)[]>>({});
  const [loadingAccess,      setLoadingAccess]      = useState(false);

  // ── Derived ────────────────────────────────────────────────────────────────
  const selectedGroupDes = useMemo(
    () => userGroups.find((g) => g.GroupId === selectedGroupId)?.GroupDes ?? '',
    [userGroups, selectedGroupId],
  );

  const normalizeGroupId = (value: unknown): string => {
    const str = String(value ?? '').trim();
    if (!str) return '';
    const num = Number(str);
    return Number.isFinite(num) ? String(num) : str;
  };

  const filteredWorkers = useMemo(
    () => workers.filter(
      (worker) => normalizeGroupId(worker.GroupId) === normalizeGroupId(selectedGroupId),
    ),
    [workers, selectedGroupId],
  );

  // ── Effects ────────────────────────────────────────────────────────────────
  useEffect(() => {
    let isMounted = true;
    const fetchWorkers = async () => {
      setLoading(true);
      setError(null);
      try {
        const response = await apiClient.getWorkers();
        if (!isMounted) return;
        if (response.ok && Array.isArray(response.data)) {
          setWorkers(response.data as WorkerRecord[]);
        } else {
          setError(response.error || 'Failed to load workers.');
        }
      } catch {
        if (isMounted) setError('Failed to load workers.');
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    fetchWorkers();
    return () => { isMounted = false; };
  }, []);

  useEffect(() => {
    let isMounted = true;
    const fetchUserGroups = async () => {
      setUserGroupsLoading(true);
      setUserGroupsError(null);
      try {
        const response = await apiClient.getUserGroups();
        if (!isMounted) return;
        if (response.ok && Array.isArray(response.data)) {
          const groups = response.data as { GroupId: string; GroupDes: string }[];
          setUserGroups(groups);
          if (groups.length > 0) setSelectedGroupId(groups[0].GroupId);
        } else {
          setUserGroupsError('Failed to load user groups.');
        }
      } catch {
        if (isMounted) setUserGroupsError('Failed to load user groups.');
      } finally {
        if (isMounted) setUserGroupsLoading(false);
      }
    };
    fetchUserGroups();
    return () => { isMounted = false; };
  }, []);

  useEffect(() => {
    let isMounted = true;
    const fetchTableGroups = async () => {
      setTableGroupsLoading(true);
      setTableGroupsError(null);
      try {
        const response = await apiClient.getTableGroups();
        if (!isMounted) return;
        if (response.ok && Array.isArray(response.data)) {
          setTableGroups(response.data as TableGroupOption[]);
        } else {
          setTableGroupsError('Failed to load floor groups.');
        }
      } catch {
        if (isMounted) setTableGroupsError('Failed to load floor groups.');
      } finally {
        if (isMounted) setTableGroupsLoading(false);
      }
    };
    fetchTableGroups();
    return () => { isMounted = false; };
  }, []);

  useEffect(() => {
    if (workers.length === 0 || tableGroups.length === 0) return;
    const nameToId = new Map<string, number | string>();
    tableGroups.forEach((g) => nameToId.set(g.GroupName, g.GroupId));
    const initialMap: Record<string, (number | string)[]> = {};
    workers.forEach((w) => {
      if (!w.assignedFloors) return;
      let names: string[] = [];
      try {
        names = Array.isArray(w.assignedFloors)
          ? w.assignedFloors
          : JSON.parse(w.assignedFloors);
      } catch { names = []; }
      const ids = names
        .map((name) => nameToId.get(name))
        .filter((id): id is number | string => id !== undefined);
      initialMap[String(w.UserId)] = ids;
    });
    setFloorAccessMap(initialMap);
  }, [workers, tableGroups]);

  // ── Handlers ───────────────────────────────────────────────────────────────
  const handleAddWaiter = () => {
    if (!waiterName.trim()) return;
    setWaiterName('');
  };

  const handleManage = async (waiter: WorkerRecord) => {
    setActiveWaiter(waiter);
    setManageModalVisible(true);
    // Fetch fresh floor access from DB so checkboxes always reflect
    // what is currently saved — not stale local state.
    setLoadingAccess(true);
    try {
      const res = await apiClient.getUserFloorAccess(String(waiter.UserId));
      if (res.ok && Array.isArray(res.data?.assignedFloors)) {
        const assignedNames: string[] = res.data.assignedFloors;
        // Convert floor names → GroupIds using the already-loaded tableGroups list
        const nameToId = new Map<string, number | string>();
        tableGroups.forEach((g) => nameToId.set(g.GroupName.trim(), g.GroupId));
        const ids = assignedNames
          .map((name) => nameToId.get(name.trim()))
          .filter((id): id is number | string => id !== undefined);
        setFloorAccessMap((prev) => ({ ...prev, [String(waiter.UserId)]: ids }));
      }
    } catch {
      // fall back to whatever is already in floorAccessMap
    } finally {
      setLoadingAccess(false);
    }
  };

  const closeManageModal = () => setManageModalVisible(false);

  const toggleFloorAccess = (groupId: number | string) => {
    if (!activeWaiter) return;
    const waiterId = String(activeWaiter.UserId);
    setFloorAccessMap((prev) => {
      const current         = prev[waiterId] ?? [];
      const alreadySelected = current.some((id) => String(id) === String(groupId));
      const updated         = alreadySelected
        ? current.filter((id) => String(id) !== String(groupId))
        : [...current, groupId];
      return { ...prev, [waiterId]: updated };
    });
  };

  const handleSaveFloorAccess = async () => {
    if (!activeWaiter) return;
    const waiterId         = String(activeWaiter.UserId);
    const selectedGroupIds = floorAccessMap[waiterId] ?? [];
    try {
      const response = await apiClient.saveUserFloorAccess({
        UserId:        activeWaiter.UserId,
        TableGroupIds: selectedGroupIds,
        AssignedBy:    managerUser?.userId ?? '',
      });
      if (response.ok) {
        const selectedGroupNames = tableGroups
          .filter((g) => selectedGroupIds.some((id) => String(id) === String(g.GroupId)))
          .map((g) => g.GroupName);
        AppAlert.alert('Success', `Floor access updated for ${activeWaiter.UserName}.`);
        setWorkers((prev) =>
          prev.map((w) =>
            w.UserId === activeWaiter.UserId
              ? { ...w, assignedFloors: selectedGroupNames }
              : w,
          ),
        );
        // If we just updated the currently logged-in user,
        // refresh authStore so Settings + TableSelection see new floors immediately.
        if (managerUser && String(managerUser.userId).trim() === String(activeWaiter.UserId).trim()) {
          setUser({ ...managerUser, assignedFloors: selectedGroupNames });
        }
      } else {
        AppAlert.alert('Error', response.error || 'Could not update floor access.');
      }
    } catch (err) {
      console.log('Failed to save floor access:', err);
      AppAlert.alert('Error', 'An unexpected error occurred.');
    } finally {
      setManageModalVisible(false);
    }
  };

  // ── JSX ────────────────────────────────────────────────────────────────────
  return (
    <View style={[s.container, { paddingLeft: insets.left, paddingRight: insets.right }]}>
      <StatusBar backgroundColor={OperationalColors.canvas} barStyle={isDark ? 'light-content' : 'dark-content'} />

      <View style={[s.header, { paddingTop: insets.top + 17 }]}>
        <View style={s.headerTopRow}>
          <TouchableOpacity accessibilityLabel="Back" style={s.backButton} onPress={() => router.back()}><Text style={{color:OperationalColors.primary,fontSize:21}}>←</Text></TouchableOpacity>
          <Text style={s.eyebrow}>TEAM & PERMISSIONS</Text>
        </View>
        <Text style={s.headerTitle}>Floor access.</Text>
        <Text style={s.subtitle}>Keep the right floors within reach of your team.</Text>
      </View>

      {/* USER GROUP CHIPS */}
      <View style={s.groupSectionContainer}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={s.horizontalScroll}
        >
          {userGroups.map((group) => {
            const isSelected = selectedGroupId === group.GroupId;
            return (
              <TouchableOpacity
                key={group.GroupId}
                style={[s.groupChip, isSelected && s.groupChipActive]}
                onPress={() => setSelectedGroupId(group.GroupId)}
                activeOpacity={0.8}
              >
                <Text style={[s.groupChipText, isSelected && s.groupChipTextActive]}>
                  {group.GroupDes}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>
      </View>

      {/* LIST HEADER */}
      <View style={s.listHeaderContainer}>
        <Text style={s.listHeaderLabel}>MANAGE ACCESS · {filteredWorkers.length} USERS</Text>
        <View style={s.divider} />
      </View>

      {/* WORKERS LIST */}
      {loading ? (
        <View style={s.centeredFill}>
          <ActivityIndicator size="small" color={OperationalColors.primary} />
        </View>
      ) : error ? (
        <View style={s.errorWrap}>
          <Text style={s.errorBodyText}>{error}</Text>
        </View>
      ) : (
        <FlatList
          key={width - insets.left - insets.right >= 700 && fontScale <= 1.3 ? 'two-column' : 'one-column'}
          numColumns={width - insets.left - insets.right >= 700 && fontScale <= 1.3 ? 2 : 1}
          columnWrapperStyle={width - insets.left - insets.right >= 700 && fontScale <= 1.3 ? { gap: 13 } : undefined}
          data={filteredWorkers}
          keyExtractor={(item) => String(item.UserId)}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={s.listContent}
          ListEmptyComponent={<Text style={s.emptyText}>No workers found in this group.</Text>}
          renderItem={({ item }) => (
            <View style={[s.waiterRow, width - insets.left - insets.right >= 700 && fontScale <= 1.3 ? { width: '48.5%' } : undefined]}>
              <View style={s.identity}><View style={s.avatar}><Text style={{color:OperationalColors.primary,fontWeight:'700'}}>{String(item.UserName || '?').slice(0,2).toUpperCase()}</Text></View><View style={s.waiterInfo}>
                <Text style={s.waiterName}>{item.UserName}</Text>
                <Text style={s.waiterGroupTag}>{selectedGroupDes}</Text>
              </View></View>

              <View style={s.actionGroup}>
                <TouchableOpacity
                  style={s.iconBtn}
                  activeOpacity={0.6}
                  onPress={() => AppAlert.alert('Remove from list?', 'Remove this user from the current list? This does not delete their account or revoke saved floor access.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Remove', style: 'destructive', onPress: () => setWorkers(workers.filter((w) => w.UserId !== item.UserId)) }])}
                >
                  <Image
                    source={require('../../assets/icons/trash.png')}
                    style={s.trashIcon}
                    resizeMode="contain"
                  />
                </TouchableOpacity>

                <TouchableOpacity
                  style={s.manageBtn}
                  onPress={() => handleManage(item)}
                  activeOpacity={0.8}
                >
                  <Text style={s.manageBtnText}>Manage access</Text>
                  <Image
                    source={require('../../assets/icons/arrow-right.png')}
                    style={s.arrowIcon}
                    resizeMode="contain"
                  />
                </TouchableOpacity>
              </View>
            </View>
          )}
        />
      )}

      {/* FLOOR ACCESS MODAL */}
      <Modal
        visible={manageModalVisible}
        transparent
        animationType="fade"
        onRequestClose={closeManageModal}
      >
        <View style={s.modalOverlay}>
          <View style={s.modalSheet}>
            <Text style={s.modalTitle}>
              Floor Access{activeWaiter ? ` — ${activeWaiter.UserName}` : ''}
            </Text>

            <ScrollView style={s.modalOptionsList}>
              {(tableGroupsLoading || loadingAccess) && (
                <ActivityIndicator size="small" color={OperationalColors.primary} style={s.modalLoader} />
              )}

              {!tableGroupsLoading && !loadingAccess && tableGroupsError && (
                <Text style={s.modalErrorText}>{tableGroupsError}</Text>
              )}

              {!tableGroupsLoading && !loadingAccess && !tableGroupsError && tableGroups.length === 0 && (
                <Text style={s.modalEmptyText}>No floor groups found.</Text>
              )}

              {!tableGroupsLoading && !loadingAccess && !tableGroupsError && tableGroups.map((group) => {
                const waiterId  = activeWaiter ? String(activeWaiter.UserId) : '';
                const isChecked = (floorAccessMap[waiterId] ?? []).some(
                  (id) => String(id) === String(group.GroupId),
                );
                return (
                  <TouchableOpacity
                    key={String(group.GroupId)}
                    style={s.modalOptionRow}
                    onPress={() => toggleFloorAccess(group.GroupId)}
                    activeOpacity={0.7}
                  >
                    <View style={[s.checkbox, isChecked && s.checkboxChecked]}>
                      {isChecked && <Text style={s.checkmark}>✓</Text>}
                    </View>
                    <Text style={s.modalOptionText}>{group.GroupName}</Text>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={s.modalActionsRow}>
              <TouchableOpacity style={s.cancelBtn} onPress={closeManageModal} activeOpacity={0.8}>
                <Text style={s.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity style={s.saveBtn} onPress={handleSaveFloorAccess} activeOpacity={0.8}>
                <Text style={s.saveBtnText}>Save</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

// ─── Dynamic Styles Factory ───────────────────────────────────────────────────
function getDynamicStyles(width: number, height: number, bottomInset: number, OperationalColors: AuthColors) {
  const isTablet = width >= 600;
  const isSmall  = height < 700;

  const BASE_WIDTH = isTablet ? 768 : 375;
  const scale = (size: number): number => Math.min(1.1, Math.max(0.9, width / BASE_WIDTH)) * size;

  // ── 3-Tier Conditional Benchmarks ─────────────────────────────────────────

  // Header
  const headerH        = isTablet ? 220  : isSmall ? 90   : 200;
  const headerTopMT    = isTablet ? 14   : isSmall ?  6   : 10;
  const hPad           = isTablet ? 24   : isSmall ? 12   : 16;
  const titleFs        = isTablet ? 32   : isSmall ? 20   : 24;
  const backIconSize   = isTablet ? 56   : isSmall ? 36   : 44;
  const backBtnSize    = isTablet ? 60   : isSmall ? 36   : 44;

  // Group chips row
  const groupSectionMT = isTablet ? 22   : isSmall ? 10   : 16;
  const groupSectionH  = isTablet ? 56   : isSmall ? 34   : 40;
  const chipScrollGap  = isTablet ? 12   : isSmall ?  5   :  8;
  const chipPadH       = isTablet ? 22   : isSmall ? 12   : 16;
  const chipPadV       = isTablet ? 12   : isSmall ?  6   :  8;
  const chipRadius     = isTablet ? 28   : isSmall ? 16   : 20;
  const chipFs         = isTablet ? 17   : isSmall ? 11   : 13;

  // List header
  const listHdrMT      = isTablet ? 32   : isSmall ? 14   : 24;
  const listHdrMB      = isTablet ? 22   : isSmall ? 10   : 16;
  const listLabelMB    = isTablet ? 12   : isSmall ?  5   :  8;
  const listLabelFs    = isTablet ? 20   : isSmall ? 13   : 16;

  // FlatList content
  const listPadB       = isTablet ? 160  : isSmall ? 80   : 120;

  // Worker row
  const rowPadV        = isTablet ? 20   : isSmall ? 10   : 14;
  const rowPadH        = isTablet ? 22   : isSmall ? 12   : 16;
  const rowRadius      = isTablet ? 16   : isSmall ?  9   : 12;
  const rowMB          = isTablet ? 14   : isSmall ?  6   : 10;
  const rowShadH       = isTablet ?  2   : isSmall ?  1   :  1;
  const rowShadR       = isTablet ?  4   : isSmall ?  1   :  2;
  const rowInfoGap     = isTablet ?  6   : isSmall ?  2   :  4;
  const nameFs         = isTablet ? 20   : isSmall ? 13   : 16;
  const tagFs          = isTablet ? 14   : isSmall ?  9   : 11;
  const tagPadH        = isTablet ? 10   : isSmall ?  4   :  6;
  const tagPadV        = isTablet ?  4   : isSmall ?  1   :  2;
  const tagRadius      = isTablet ?  6   : isSmall ?  3   :  4;
  const actionGroupGap = isTablet ? 20   : isSmall ? 10   : 14;
  const iconBtnPad     = isTablet ?  8   : isSmall ?  2   :  4;
  const trashSz        = isTablet ? 28   : isSmall ? 16   : 20;
  const managePadH     = isTablet ? 18   : isSmall ?  9   : 12;
  const managePadV     = isTablet ? 10   : isSmall ?  4   :  6;
  const manageRadius   = isTablet ? 12   : isSmall ?  6   :  8;
  const manageGap      = isTablet ? 10   : isSmall ?  4   :  6;
  const manageBtnFs    = isTablet ? 16   : isSmall ? 10   : 12;
  const arrowSz        = isTablet ? 14   : isSmall ?  8   : 10;

  // Error / empty / loading states
  const errorWrapPT    = isTablet ? 36   : isSmall ? 16   : 24;
  const emptyMT        = isTablet ? 36   : isSmall ? 14   : 24;
  const stateTextFs    = isTablet ? 16   : isSmall ? 12   : 14;

  // Modal overlay
  const overlayPadH    = isTablet ? 48   : isSmall ? 16   : 24;

  // Modal sheet
  const modalMaxW      = isTablet ? 560  : 420;
  const modalPadT      = isTablet ? 28   : isSmall ? 14   : 20;
  const modalPadH      = isTablet ? 28   : isSmall ? 14   : 20;
  const modalPadB      = isTablet ? 22   : isSmall ? 10   : 16;
  const modalRadius    = isTablet ? 22   : isSmall ? 12   : 16;
  const modalShadH     = isTablet ?  4   : isSmall ?  1   :  2;
  const modalShadR     = isTablet ? 10   : isSmall ?  4   :  6;

  // Modal title
  const modalTitleFs   = isTablet ? 22   : isSmall ? 13   : 16;
  const modalTitleMB   = isTablet ? 18   : isSmall ?  8   : 12;

  // Modal options list
  const optionsMaxH    = isTablet ? 440  : isSmall ? 220  : 320;
  const optionsMB      = isTablet ? 18   : isSmall ?  8   : 12;
  const loaderMV       = isTablet ? 24   : isSmall ?  8   : 16;
  const msgPadV        = isTablet ? 18   : isSmall ?  8   : 12;
  const optionRowPadV  = isTablet ? 14   : isSmall ?  7   : 10;
  const optionRowGap   = isTablet ? 16   : isSmall ?  8   : 12;
  const optionTextFs   = isTablet ? 18   : isSmall ? 12   : 14;
  const checkboxSz     = isTablet ? 28   : isSmall ? 16   : 20;
  const checkboxRadius = isTablet ?  6   : isSmall ?  3   :  4;
  const checkmarkFs    = isTablet ? 18   : isSmall ? 10   : 13;

  // Modal actions row
  const actionsGap     = isTablet ? 18   : isSmall ?  8   : 12;
  const actionsPadT    = isTablet ? 12   : isSmall ?  6   :  8;
  const cancelPadH     = isTablet ? 24   : isSmall ? 12   : 16;
  const cancelPadV     = isTablet ? 14   : isSmall ?  7   : 10;
  const cancelRadius   = isTablet ? 12   : isSmall ?  6   :  8;
  const cancelFs       = isTablet ? 17   : isSmall ? 11   : 13;
  const savePadH       = isTablet ? 26   : isSmall ? 14   : 18;
  const savePadV       = isTablet ? 14   : isSmall ?  7   : 10;
  const saveRadius     = isTablet ? 12   : isSmall ?  6   :  8;
  const saveFs         = isTablet ? 17   : isSmall ? 11   : 13;

  // ── StyleSheet ─────────────────────────────────────────────────────────────
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: OperationalColors.canvas,
    },

    // ── Header ──────────────────────────────────────────────────────────────



    backIcon: {
      width: scale(backIconSize),
      height: scale(backIconSize),
      tintColor: OperationalColors.onPrimary,
    },

    headerSpacer: {
      width: scale(backBtnSize),
    },

    // ── Group chips ──────────────────────────────────────────────────────────



    groupChipActive: {
      backgroundColor: OperationalColors.primary,
      borderColor: OperationalColors.primary,
    },

    groupChipTextActive: {
      color: OperationalColors.onPrimary,
    },

    // ── List header ──────────────────────────────────────────────────────────




    // ── FlatList content ─────────────────────────────────────────────────────


    // ── Worker row ───────────────────────────────────────────────────────────









    arrowIcon: {
      width: scale(arrowSz),
      height: scale(arrowSz),
      tintColor: OperationalColors.text,
    },

    // ── Loading / error / empty ──────────────────────────────────────────────
    centeredFill: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    errorWrap: {
      flex: 1,
      alignItems: 'center',
      paddingHorizontal: scale(hPad),
      paddingTop: scale(errorWrapPT),
    },
    errorBodyText: {
      color: '#B00020',
      textAlign: 'center',
      fontFamily: 'Roboto',
      fontSize: scale(stateTextFs),
    },
    emptyText: {
      color: OperationalColors.muted,
      textAlign: 'center',
      marginTop: scale(emptyMT),
      fontFamily: 'Roboto',
      fontSize: scale(stateTextFs),
    },

    // ── Modal overlay ────────────────────────────────────────────────────────
    modalOverlay: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.45)',
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: scale(overlayPadH),
    },

    // ── Modal sheet ──────────────────────────────────────────────────────────



    // ── Modal options ────────────────────────────────────────────────────────
    modalOptionsList: {
      maxHeight: scale(optionsMaxH),
      marginBottom: scale(optionsMB),
    },
    modalLoader: {
      marginVertical: scale(loaderMV),
    },
    modalErrorText: {
      color: '#B00020',
      fontFamily: 'Roboto',
      paddingVertical: scale(msgPadV),
      textAlign: 'center',
      fontSize: scale(optionTextFs),
    },
    modalEmptyText: {
      color: OperationalColors.muted,
      fontFamily: 'Roboto',
      paddingVertical: scale(msgPadV),
      textAlign: 'center',
      fontSize: scale(optionTextFs),
    },

    checkbox: {
      width: scale(checkboxSz),
      height: scale(checkboxSz),
      borderRadius: scale(checkboxRadius),
      borderWidth: 1.5,
      borderColor: 'rgba(114,86,60,0.4)',
      justifyContent: 'center',
      alignItems: 'center',
    },
    checkboxChecked: {
      backgroundColor: OperationalColors.primary,
      borderColor: OperationalColors.primary,
    },
    checkmark: {
      color: OperationalColors.onPrimary,
      fontSize: scale(checkmarkFs),
      fontWeight: '700',
    },


    // ── Modal actions ────────────────────────────────────────────────────────
    modalActionsRow: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: scale(actionsGap),
      paddingTop: scale(actionsPadT),
      borderTopWidth: 1,
      borderTopColor: 'rgba(0,0,0,0.08)',
    },

    cancelBtnText: {
      color: OperationalColors.primary,
      fontSize: scale(cancelFs),
      fontWeight: '500',
      fontFamily: 'Roboto',
    },

    saveBtnText: {
      color: OperationalColors.onPrimary,
      fontSize: scale(saveFs),
      fontWeight: '500',
      fontFamily: 'Roboto',
    },
    ...{
      header: { backgroundColor:OperationalColors.canvas, paddingHorizontal:25, paddingBottom:10 },
      headerTopRow: { flexDirection:'row' as const, alignItems:'center' as const, gap:12 },
      backButton: { width:40, minHeight:44, borderWidth:1, borderColor:OperationalColors.border, backgroundColor:OperationalColors.surface, borderRadius:12, alignItems:'center' as const, justifyContent:'center' as const },
      eyebrow: { fontSize:9, letterSpacing:1.6, color:OperationalColors.muted, flex:1 },
      subtitle: { fontSize:12, lineHeight:20, color:OperationalColors.muted, marginTop:8 },
      headerTitle: { fontSize:29, letterSpacing:-1, fontWeight:'700' as const, color:OperationalColors.text, marginTop:22 },
      groupSectionContainer: { marginTop:10, maxHeight:66, minHeight:60 },
      horizontalScroll: { paddingHorizontal:25, gap:8, alignItems:'center' as const },
      groupChip: { minHeight:44, paddingHorizontal:16, paddingVertical:12, borderRadius:10, backgroundColor:OperationalColors.surface, borderWidth:1, borderColor:OperationalColors.border, justifyContent:'center' as const },
      groupChipText: { fontSize:11, color:OperationalColors.muted },
      listHeaderContainer: { paddingHorizontal:25, marginTop:12, marginBottom:15 },
      listHeaderLabel: { fontSize:9, letterSpacing:1.5, color:OperationalColors.muted },
      divider: { height:0 },
      listContent: { paddingHorizontal:25, paddingBottom:30+bottomInset },
      waiterRow: { backgroundColor:OperationalColors.surface, borderWidth:1, borderColor:OperationalColors.border, borderRadius:17, padding:18, marginBottom:13 },
      identity: { flexDirection:'row' as const, alignItems:'center' as const, gap:12 },
      avatar: { width:42, height:42, borderRadius:13, backgroundColor:OperationalColors.surfaceAlt, alignItems:'center' as const, justifyContent:'center' as const },
      waiterInfo: { flex:1, gap:5 },
      waiterName: { color:OperationalColors.text, fontSize:13, fontWeight:'700' as const },
      waiterGroupTag: { color:OperationalColors.muted, fontSize:10 },
      actionGroup: { flexDirection:'row-reverse' as const, gap:10, marginTop:20, alignItems:'center' as const },
      manageBtn: { flex:1, minHeight:44, backgroundColor:OperationalColors.surfaceAlt, padding:12, borderRadius:9, flexDirection:'row' as const, justifyContent:'space-between' as const, alignItems:'center' as const },
      manageBtnText: { color:OperationalColors.primary, fontSize:11 },
      iconBtn: { width:44, minHeight:44, borderWidth:1, borderColor:OperationalColors.border, borderRadius:9, alignItems:'center' as const, justifyContent:'center' as const },
      trashIcon: { width:18, height:18, tintColor:'#A85C49' },
      modalSheet: { width:'100%' as const, maxWidth:440, maxHeight:'80%' as const, backgroundColor:OperationalColors.surface, borderWidth:1, borderColor:OperationalColors.border, borderRadius:22, padding:24 },
      modalTitle: { fontSize:20, color:OperationalColors.text, fontWeight:'700' as const, marginBottom:15 },
      modalOptionRow: { flexDirection:'row' as const, alignItems:'center' as const, gap:12, minHeight:52, paddingVertical:15, borderBottomWidth:1, borderColor:OperationalColors.border },
      modalOptionText: { color:OperationalColors.text, fontSize:12, flex:1 },
      cancelBtn: { minHeight:44, padding:13, borderWidth:1, borderColor:OperationalColors.border, borderRadius:10 },
      saveBtn: { minHeight:44, padding:13, backgroundColor:OperationalColors.primary, borderRadius:10 },
    },
  });
}
