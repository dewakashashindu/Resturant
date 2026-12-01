import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { kdsColour, kdsStyles, kdsPalette } from '../../constants/kdsAppearance';
import { AppAlert } from '../../services/appAlert';
import { OperationalColors } from '../../constants/operationalTheme';
import { Ionicons } from '@expo/vector-icons';
import { useIsFocused } from '@react-navigation/native';
import { useRouter } from 'expo-router';
import * as Speech from 'expo-speech';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  AppState,
  AppStateStatus,
  FlatList,
  Modal,
  Platform,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Tts from 'react-native-tts';

import { apiClient } from '../../services/api';
import { doneWindowOption, useKdsSettingsStore } from '../../services/kdsSettings';
import { useKdsLayout, type KdsLayout } from '../../services/kdsLayout';
import { useNotificationStore } from '../../services/notificationStore';
import {
  playNewOrderAlert,
  setScreenSoundMuted,
  stopNewOrderAlert,
} from '../../services/notificationSound';

type KdsStatus = 'S' | 'P' | 'D';
type KdsQueueType = 'K' | 'B';
type KdsWaitingConfig = {
  toDoAmberMinutes: number;
  toDoRedMinutes: number;
  /** Percentage of the item's own prep time at which In Progress turns amber. */
  inProgressAmberPercent: number;
};

type KdsItem = {
  id: string;
  orderNo: string;
  orderMode: string;
  type: string;
  tableNo: string;
  invoiceNo: string;
  stewardName: string;
  itemCode: string;
  itemName: string;
  quantity: number;
  remarks: string;
  birthNo: number;
  status: KdsStatus;
  // Arrival: PlacedTime when the POS recorded one, otherwise the KBDate stamp.
  // Null means the row carries no usable timestamp (legacy 1900-01-01).
  placedTime: string | null;
  proStarted: string | null;
  proDone: string | null;
  kbDate: string | null;
  prepDuration: number;
};

type KdsOrderGroup = {
  id: string;
  orderNo: string;
  orderMode: string;
  tableNo: string;
  invoiceNo: string;
  stewardName: string;
  placedTime: string | null;
  items: KdsItem[];
};

const LIGHT_KDS_COLORS = {
  background: OperationalColors.canvas,
  navy: OperationalColors.primary,
  blue: OperationalColors.primary,
  blueSoft: OperationalColors.surfaceAlt,
  text: OperationalColors.primary,
  textMuted: OperationalColors.muted,
  border: OperationalColors.border,
  todo: '#E9963C',
  processing: OperationalColors.primary,
  done: '#2B9662',
  white: OperationalColors.onPrimary,
  danger: '#D85A52',
};
const COLORS = LIGHT_KDS_COLORS;

type KdsUiMetrics = { styles: any; scale: number; layout: KdsLayout | null };
// KDS and BDS share this context so cards, typography and touch targets scale
// together across compact phones, standard phones, landscape phones and the
// kitchen TV that runs on an Android box.
const KdsUiContext = React.createContext<KdsUiMetrics>({ styles: {}, scale: 1, layout: null });

const COLUMNS: { id: KdsStatus; title: string; color: string; icon: keyof typeof Ionicons.glyphMap }[] = [
  { id: 'S', title: 'TO DO', color: COLORS.todo, icon: 'time-outline' },
  { id: 'P', title: 'IN PROGRESS', color: COLORS.processing, icon: 'flame-outline' },
  { id: 'D', title: 'DONE', color: COLORS.done, icon: 'checkmark-circle-outline' },
];

const statusFromValue = (value: unknown): KdsStatus => {
  const normalized = String(value ?? '').trim().toUpperCase();
  if (normalized === 'P' || normalized === 'D') return normalized;
  return 'S';
};

const typeLabel = (value: string) => {
  const type = String(value ?? '').trim().toUpperCase();
  if (type === 'K' || type === 'KT' || type === 'KOT') return 'KITCHEN';
  if (type === 'B' || type === 'BT' || type === 'BOT') return 'BAR';
  return type || 'KITCHEN';
};

const queueTypeFor = (value: string): KdsQueueType | null => {
  const type = String(value ?? '').trim().toUpperCase();
  if (type.startsWith('K')) return 'K';
  if (type.startsWith('B')) return 'B';
  return null;
};

const nextStatus = (status: KdsStatus): KdsStatus | null => {
  if (status === 'S') return 'P';
  if (status === 'P') return 'D';
  return null;
};

const previousStatus = (status: KdsStatus): KdsStatus | null => {
  if (status === 'D') return 'P';
  if (status === 'P') return 'S';
  return null;
};

const orderKeyFor = (item: Pick<KdsItem, 'orderNo' | 'tableNo' | 'invoiceNo'>) =>
  `${item.orderNo}|${item.tableNo}|${item.invoiceNo}`;

// A queue aggregate follows the actual item code when present, with the item
// name only as a safe fallback for legacy rows that have no code.
const todoItemKeyFor = (item: Pick<KdsItem, 'itemCode' | 'itemName'>) => {
  const code = String(item.itemCode ?? '').trim().toUpperCase();
  return code ? `CODE:${code}` : `NAME:${String(item.itemName ?? '').trim().toUpperCase()}`;
};

// The KDS status API addresses a physical line with these five fields. A view
// can surface that same line more than once, so optimistic UI changes must
// update every rendered copy together.
const sameKdsSourceLine = (left: KdsItem, right: KdsItem) => (
  left.orderNo === right.orderNo
  && left.itemCode === right.itemCode
  && left.type === right.type
  && left.tableNo === right.tableNo
  && left.invoiceNo === right.invoiceNo
);

type AlertLevel = 'normal' | 'amber' | 'red';

const ALERT_RANK: Record<AlertLevel, number> = { normal: 0, amber: 1, red: 2 };

// Tbl_KOTBOTHeder stores PlacedTime/ProStarted/ProDone as `datetime NOT NULL`,
// so the POS writes 1900-01-01 when the moment has not happened yet. Such a
// value is not an arrival time: it made every card read as decades old (and it
// only appeared to change when the calendar day rolled over).
const LEGACY_TIMESTAMP_YEAR = 2000;

const isUsableTimestamp = (value: string | null): value is string => {
  if (!value) return false;
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) return false;
  return new Date(time).getFullYear() >= LEGACY_TIMESTAMP_YEAR;
};

const elapsedMinutes = (value: string | null, now: number) => {
  if (!isUsableTimestamp(value)) return 0;
  const time = new Date(value).getTime();
  return Math.max(0, (now - time) / 60000);
};

const relativeTime = (value: string | null, now = Date.now()) => {
  if (!isUsableTimestamp(value)) return '';
  const minutes = Math.floor(elapsedMinutes(value, now));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
};

/** "12 min ago" for a card line; "time unknown" when the row has no stamp. */
const ageLabel = (value: string | null, now: number) => {
  const relative = relativeTime(value, now);
  return relative ? `${relative} ago` : 'time unknown';
};

// In Progress is measured from the moment the line moved to In Progress
// (ProStarted), NOT from when the order arrived. The target is the item's own
// preparation time from Tbl_MenuItems.PrepDuration, and
// Tbl_KduBduPhp.InProAmberWaitingDuration is the PERCENTAGE of that time at
// which the line turns amber; 100 % of the prep time turns it red.
const DEFAULT_IN_PROGRESS_AMBER_PERCENT = 80;

type InProgressTiming = {
  startedAt: string | null;
  elapsedMinutes: number;
  targetMinutes: number;
  amberAtMinutes: number;
  percentOfTarget: number;
  level: AlertLevel;
};

const inProgressTiming = (item: KdsItem, now: number, waitingConfig: KdsWaitingConfig): InProgressTiming => {
  const startedAt = isUsableTimestamp(item.proStarted) ? item.proStarted : null;
  const elapsed = startedAt ? elapsedMinutes(startedAt, now) : 0;
  // The item's own prep time is the red threshold; a kitchen setting can never
  // stand in for it, because every dish has a different preparation window.
  const target = Math.max(0, Number(item.prepDuration) || 0);
  if (target <= 0) {
    return { startedAt, elapsedMinutes: elapsed, targetMinutes: 0, amberAtMinutes: 0, percentOfTarget: 0, level: 'normal' };
  }
  const configuredPercent = Number(waitingConfig.inProgressAmberPercent) || 0;
  const amberPercent = configuredPercent > 0
    ? Math.min(100, configuredPercent)
    : DEFAULT_IN_PROGRESS_AMBER_PERCENT;
  const amberAt = target * (amberPercent / 100);
  const level: AlertLevel = elapsed >= target ? 'red' : elapsed >= amberAt ? 'amber' : 'normal';
  return {
    startedAt,
    elapsedMinutes: elapsed,
    targetMinutes: target,
    amberAtMinutes: amberAt,
    percentOfTarget: Math.min(100, Math.round((elapsed / target) * 100)),
    level,
  };
};

const itemAlertLevel = (item: KdsItem, now: number, waitingConfig: KdsWaitingConfig): AlertLevel => {
  // A line without a usable arrival time cannot be "late" — guessing would make
  // a legacy 1900-01-01 row (or a KBDate-only row) trigger red alert speech.
  if (!isUsableTimestamp(item.placedTime) && !isUsableTimestamp(item.proStarted)) return 'normal';
  if (item.status === 'S') {
    const waiting = elapsedMinutes(item.placedTime, now);
    if (waitingConfig.toDoRedMinutes > 0 && waiting >= waitingConfig.toDoRedMinutes) return 'red';
    if (waitingConfig.toDoAmberMinutes > 0 && waiting >= waitingConfig.toDoAmberMinutes) return 'amber';
    return 'normal';
  }
  if (item.status === 'P') {
    const timing = inProgressTiming(item, now, waitingConfig);
    return timing.level;
  }
  return 'normal';
};

const orderAlertLevel = (order: KdsOrderGroup, now: number, waitingConfig: KdsWaitingConfig): AlertLevel => order.items.reduce<AlertLevel>((highest, item) => {
  const next = itemAlertLevel(item, now, waitingConfig);
  return ALERT_RANK[next] > ALERT_RANK[highest] ? next : highest;
}, 'normal');

const delayAlertKey = (order: KdsOrderGroup) =>
  `${queueTypeFor(order.items[0]?.type ?? '') ?? 'UNKNOWN'}|${order.id}|${order.placedTime ?? ''}`;

let kdsDelayTtsReady = false;
const stopKdsDelayAlert = () => {
  Speech.stop();
  if (Platform.OS === 'android') Tts.stop();
};

const speakKdsDelayAlert = async (order: KdsOrderGroup, isStillAllowed: () => boolean) => {
  if (!isStillAllowed()) return;

  const quantitiesByItem = new Map<string, number>();
  for (const item of order.items) {
    const itemName = item.itemName || item.itemCode;
    const quantity = Number(item.quantity);
    quantitiesByItem.set(itemName, (quantitiesByItem.get(itemName) ?? 0) + (Number.isFinite(quantity) && quantity > 0 ? quantity : 1));
  }
  const itemPhrase = [...quantitiesByItem.entries()]
    .map(([itemName, quantity]) => `${itemName} - ${quantity}`)
    .join(', ');
  const tableNumber = order.tableNo || 'not set';
  const announcement = `Attention! Order Number ${order.orderNo}, Table Number ${tableNumber} is delayed. Items: ${itemPhrase}. Please move this order to In Progress.`;
  if (Platform.OS !== 'android') {
    if (isStillAllowed()) Speech.speak(announcement, { language: 'en-US', rate: 0.88, pitch: 1 });
    return;
  }
  try {
    if (!kdsDelayTtsReady) {
      await Tts.getInitStatus();
      await Tts.setDefaultLanguage('en-US');
      await Tts.setDefaultRate(0.45);
      await Tts.setDefaultPitch(1);
      kdsDelayTtsReady = true;
    }
    // TTS initialization is async. Check focus/app state again immediately
    // before speech so navigating away cannot start a late announcement.
    if (!isStillAllowed()) return;
    Tts.speak(announcement, {
      androidParams: {
        KEY_PARAM_STREAM: 'STREAM_NOTIFICATION',
        KEY_PARAM_VOLUME: 1,
        KEY_PARAM_PAN: 0,
      },
    } as any);
  } catch (error) {
    // Do not fall back to a Media-stream player on Android. The user-facing
    // delay alert must remain controlled by the phone Notification volume.
    console.log('[KDS] delayed-order TTS failed', error);
  }
};

const asTimestamp = (...values: unknown[]): string | null => {
  for (const value of values) {
    const text = String(value ?? '').trim();
    if (!text) continue;
    const time = new Date(text).getTime();
    if (!Number.isFinite(time)) continue;
    if (new Date(time).getFullYear() < LEGACY_TIMESTAMP_YEAR) continue;
    return text;
  }
  return null;
};

const asKdsItem = (row: any): KdsItem | null => {
  const orderNo = String(row?.orderNo ?? row?.OrderNo ?? '').trim();
  const itemCode = String(row?.itemCode ?? row?.ItemCode ?? '').trim();
  const type = String(row?.type ?? row?.KOTBOTType ?? row?.Type ?? '').trim();
  if (!orderNo || !itemCode || !type) return null;
  const tableNo = String(row?.tableNo ?? row?.TableNo ?? '').trim();
  const invoiceNo = String(row?.invoiceNo ?? row?.InvoiceNo ?? '').trim();
  const stewardName = String(row?.stewardName ?? row?.StewardName ?? row?.steward ?? row?.Steward ?? '').trim();
  // BirthNo separates two lines of the same item inside one order. Rows that
  // share every identity field (including BirthNo 0) are made unique later by
  // finalizeKdsItems, which is the only place that guarantees a React key.
  const birthNo = Number(row?.birthNo ?? row?.BirthNo ?? 0) || 0;
  const lineSuffix = birthNo > 0 ? String(birthNo) : 'b0';
  return {
    id: `${orderNo}|${itemCode}|${type}|${tableNo}|${invoiceNo}|${lineSuffix}`,
    orderNo,
    orderMode: String(row?.orderMode ?? row?.OrderMode ?? '').trim(),
    type,
    tableNo,
    invoiceNo,
    stewardName,
    itemCode,
    itemName: String(row?.itemName ?? row?.MenuItmDes ?? itemCode).trim(),
    quantity: Number(row?.quantity ?? row?.ItmQty ?? 0) || 0,
    remarks: String(row?.remarks ?? row?.ItmRmks ?? '').trim(),
    birthNo,
    status: statusFromValue(row?.status ?? row?.ProStatus),
    placedTime: asTimestamp(
      row?.effectivePlacedTime,
      row?.EffectivePlacedTime,
      row?.placedTime,
      row?.PlacedTime,
      row?.kbDate,
      row?.KBDate,
    ),
    proStarted: asTimestamp(row?.proStarted, row?.ProStarted),
    proDone: asTimestamp(row?.proDone, row?.ProDone),
    kbDate: asTimestamp(row?.kbDate, row?.KBDate),
    prepDuration: Math.max(0, Number(row?.prepDuration ?? row?.PrepDuration ?? 0) || 0),
  };
};

const sortKdsItemsOldestFirst = (left: KdsItem, right: KdsItem) => {
  const leftTime = left.placedTime ? new Date(left.placedTime).getTime() : Number.POSITIVE_INFINITY;
  const rightTime = right.placedTime ? new Date(right.placedTime).getTime() : Number.POSITIVE_INFINITY;
  if (leftTime !== rightTime) return leftTime - rightTime;
  return left.orderNo.localeCompare(right.orderNo) || left.itemCode.localeCompare(right.itemCode);
};

const sameKdsItem = (left: KdsItem, right: KdsItem) => (
  left.id === right.id
  && left.orderNo === right.orderNo
  && left.orderMode === right.orderMode
  && left.type === right.type
  && left.tableNo === right.tableNo
  && left.invoiceNo === right.invoiceNo
  && left.stewardName === right.stewardName
  && left.itemCode === right.itemCode
  && left.itemName === right.itemName
  && left.quantity === right.quantity
  && left.remarks === right.remarks
  && left.birthNo === right.birthNo
  && left.status === right.status
  && left.placedTime === right.placedTime
  && left.proStarted === right.proStarted
  && left.proDone === right.proDone
  && left.prepDuration === right.prepDuration
);

// The POS can put the same dish on one docket twice with the same BirthNo, so
// two physical lines can share every identity field. No line is ever dropped —
// losing a dish would be worse than a duplicate — instead each repeat gets a
// stable "#2", "#3" ... suffix so React always has one unique key per row.
// The backend orders rows oldest-first, so the numbering does not move between
// polls and card identity survives background refreshes.
const finalizeKdsItems = (incoming: KdsItem[]): KdsItem[] => {
  // 1) Drop a repeated projection row. Two lookups on the same key (menu master
  //    per location, a repeated steward id) can return the identical physical
  //    KOT/BOT line twice; that is one dish, so it is shown once. A genuinely
  //    separate line for the same dish carries its own BirthNo, which is part of
  //    the id, so real repeats above are never removed here.
  const seenRows = new Set<string>();
  const uniqueRows = incoming.filter((item) => {
    const rowKey = `${item.id}|${item.quantity}|${item.remarks}|${item.status}`;
    if (seenRows.has(rowKey)) return false;
    seenRows.add(rowKey);
    return true;
  });

  // 2) Any remaining id collision (two lines that differ only in quantity or
  //    remarks) still needs a unique React key, so it gets a stable suffix.
  const idUseCount = new Map<string, number>();
  return uniqueRows.map((item) => {
    const useCount = idUseCount.get(item.id) ?? 0;
    idUseCount.set(item.id, useCount + 1);
    return useCount === 0 ? item : { ...item, id: `${item.id}#${useCount + 1}` };
  });
};

// Polls keep existing object identities where SQL data has not changed. React
// therefore retains visible cards and inserts a newly received To-Do row/order
// in chronological position (normally at the bottom) without a screen reload.
const mergeKdsItems = (current: KdsItem[], incoming: KdsItem[]) => {
  const currentById = new Map(current.map((item) => [item.id, item]));
  return incoming
    .sort(sortKdsItemsOldestFirst)
    .map((item) => {
      const previous = currentById.get(item.id);
      return previous && sameKdsItem(previous, item) ? previous : item;
    });
};

// The POS working day is the day the kitchen actually serves; the phone's own
// calendar date can differ just after midnight or when the POS clock drifts.
const formatBusinessDate = (value: string | null) => {
  if (!value) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return '';
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  if (Number.isNaN(date.getTime())) return '';
  const months = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
};

const cardStyleForAlertLevel = (level: AlertLevel, styles: any) =>
  level === 'red' ? styles.orderCardRed : level === 'amber' ? styles.orderCardAmber : null;

const itemStyleForAlertLevel = (level: AlertLevel, styles: any) =>
  level === 'red' ? styles.itemRowRed : level === 'amber' ? styles.itemRowAmber : null;

type AlertSummary = Record<AlertLevel, number>;

const summarizeOrderAlerts = (orders: KdsOrderGroup[], now: number, waitingConfig: KdsWaitingConfig): AlertSummary => orders.reduce<AlertSummary>((summary, order) => {
  summary[orderAlertLevel(order, now, waitingConfig)] += 1;
  return summary;
}, { normal: 0, amber: 0, red: 0 });

// ── Severity cards ────────────────────────────────────────────────────────
// Tapping a NORMAL / AMBER / RED pill turns that column into three cards:
// RED, AMBER and NORMAL. Every line of the column is bucketed by its own age
// and grouped by item inside its card, so one card can hold several orders.
type SeverityItemGroup = {
  key: string;
  name: string;
  code: string;
  rows: KdsItem[];
  quantity: number;
};

type SeverityBuckets = Record<AlertLevel, SeverityItemGroup[]>;

const SEVERITY_CARD_KEYS: AlertLevel[] = ['red', 'amber', 'normal'];

const emptySeverityBuckets = (): SeverityBuckets => ({ red: [], amber: [], normal: [] });

const severityBucketsFor = (
  sourceItems: KdsItem[],
  status: KdsStatus,
  now: number,
  waitingConfig: KdsWaitingConfig,
): SeverityBuckets => {
  const byItem: Record<AlertLevel, Map<string, SeverityItemGroup>> = {
    red: new Map(),
    amber: new Map(),
    normal: new Map(),
  };

  sourceItems
    .filter((item) => item.status === status)
    .forEach((item) => {
      const level = itemAlertLevel(item, now, waitingConfig);
      const key = todoItemKeyFor(item);
      const bucket = byItem[level];
      const existing = bucket.get(key);
      if (existing) {
        existing.rows.push(item);
        existing.quantity += item.quantity;
      } else {
        bucket.set(key, {
          key,
          name: item.itemName,
          code: item.itemCode,
          rows: [item],
          quantity: item.quantity,
        });
      }
    });

  const buckets = emptySeverityBuckets();
  // The DONE column keeps its own window view: it never becomes severity cards.
  if (status === 'D') return buckets;
  SEVERITY_CARD_KEYS.forEach((level) => {
    const groups = [...byItem[level].values()];
    groups.forEach((group) => group.rows.sort(sortKdsItemsOldestFirst));
    // The oldest line inside a card stays first, so the queue order survives.
    groups.sort((left, right) => {
      const leftTime = left.rows[0]?.placedTime ?? '';
      const rightTime = right.rows[0]?.placedTime ?? '';
      return leftTime.localeCompare(rightTime) || left.name.localeCompare(right.name);
    });
    buckets[level] = groups;
  });
  return buckets;
};

const severityLevelLabel = (level: AlertLevel) => level.toUpperCase();

const SEVERITY_KEYS: AlertLevel[] = ['normal', 'amber', 'red'];

/**
 * The colour a severity card carries into the Selected Orders sheet.
 *
 * Only the values the severity pills on the board already use, split in four.
 * `accent` is for icons, fills and the sheet's top edge; `strong` is for
 * anything with text in it, because the red on cream is about 3.6:1 - fine at
 * 24 pt, too weak at 10 pt. `tint` and `line` give a ticked row a fill it did
 * not have before: cream on cream left the tick almost invisible.
 */
const SEVERITY_SHEET_THEME: Record<
  AlertLevel,
  { accent: string; strong: string; tint: string; line: string; idleText: string }
> = {
  red: { accent: '#D85A52', strong: '#C24A42', tint: '#FBEDEB', line: '#F0C9C4', idleText: '#9C8E7A' },
  amber: { accent: '#E8A93F', strong: '#B87A16', tint: '#FCF3E2', line: '#F2D9AE', idleText: '#9C8E7A' },
  normal: { accent: '#8A7057', strong: '#6B5038', tint: '#F6F1E9', line: '#DFD3C1', idleText: '#9C8E7A' },
};

// Blink cadence for a pill that actually carries a warning value.
const SEVERITY_BLINK_MS = 620;

type SeverityPillProps = {
  styles: any;
  severity: AlertLevel;
  count: number;
  onPress?: () => void;
};

/**
 * One severity counter.
 *   count = 0  -> outline only: the severity colour on the border and on a
 *                 centred "0", no fill and no animation.
 *   count > 0  -> the filled pill blinks as a whole, so a warning count can
 *                 never sit on screen unnoticed.
 * NORMAL never blinks: it is the calm state and every board always has some.
 */
function SeverityPill({ styles, severity, count, onPress }: SeverityPillProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const hasValue = count > 0;
  const shouldBlink = hasValue && severity !== 'normal';
  const pulse = React.useRef(new Animated.Value(1)).current;

  React.useEffect(() => {
    if (!shouldBlink) {
      pulse.stopAnimation();
      pulse.setValue(1);
      return undefined;
    }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(pulse, { toValue: 0.28, duration: SEVERITY_BLINK_MS, useNativeDriver: true }),
      Animated.timing(pulse, { toValue: 1, duration: SEVERITY_BLINK_MS, useNativeDriver: true }),
    ]));
    loop.start();
    return () => {
      loop.stop();
      pulse.setValue(1);
    };
  }, [pulse, shouldBlink]);

  const filledStyle = severity === 'red'
    ? styles.severityPillRed
    : severity === 'amber' ? styles.severityPillAmber : styles.severityPillNormal;
  const emptyStyle = severity === 'red'
    ? styles.severityPillEmptyRed
    : severity === 'amber' ? styles.severityPillEmptyAmber : styles.severityPillEmptyNormal;
  const emptyTextStyle = severity === 'red'
    ? styles.severityPillTextRed
    : severity === 'amber' ? styles.severityPillTextAmber : styles.severityPillTextNormal;

  return (
    <Animated.View style={[styles.severityPillWrap, { opacity: pulse }]}>
      <TouchableOpacity
        style={[styles.severityPill, hasValue ? filledStyle : emptyStyle]}
        onPress={onPress}
        disabled={!onPress}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityLabel={`${severity.toUpperCase()} ${count} — open these ${severity} items`}
      >
        <Text style={[styles.severityPillLabel, !hasValue && emptyTextStyle]}>{severity.toUpperCase()}</Text>
        <Text style={[styles.severityPillCount, !hasValue && emptyTextStyle]}>{count}</Text>
      </TouchableOpacity>
    </Animated.View>
  );
}

type SeveritySummaryProps = {
  title: string;
  titleColor?: string;
  summary: AlertSummary;
  onPressSeverity?: (level: AlertLevel) => void;
};
function SeveritySummary({ title, titleColor, summary, onPressSeverity }: SeveritySummaryProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles } = React.useContext(KdsUiContext);
  return (
    <View style={styles.severitySummary}>
      <Text style={[styles.severitySummaryTitle, titleColor ? { color: kdsColour(titleColor, 'color', kdsIsDark, OperationalColors) } : null]}>{title}</Text>
      <View style={styles.severityPills}>
        {SEVERITY_KEYS.map((key) => (
          <SeverityPill
            key={key}
            styles={styles}
            severity={key}
            count={summary[key]}
            onPress={onPressSeverity ? () => onPressSeverity(key) : undefined}
          />
        ))}
      </View>
    </View>
  );
}

type KdsOrderItemRowProps = {
  item: KdsItem;
  alertLevel: AlertLevel;
  disabled: boolean;
  queueMoreQuantity: number;
  onPress: (item: KdsItem) => void;
  onTodoItemLongPress?: (item: KdsItem) => void;
};

/** A tap opens individual actions; a To-Do hold opens the same-item bulk move sheet. */
function KdsOrderItemRow({
  item,
  alertLevel,
  disabled,
  queueMoreQuantity,
  onPress,
  onTodoItemLongPress,
}: KdsOrderItemRowProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles, scale } = React.useContext(KdsUiContext);
  const heldLongEnough = useRef(false);
  return (
    <TouchableOpacity
      style={[styles.itemRow, itemStyleForAlertLevel(alertLevel, styles), disabled && styles.itemRowUpdating]}
      onPressIn={() => { heldLongEnough.current = false; }}
      onPress={() => { if (!heldLongEnough.current) onPress(item); }}
      onLongPress={onTodoItemLongPress ? () => {
        heldLongEnough.current = true;
        onTodoItemLongPress(item);
      } : undefined}
      delayLongPress={420}
      disabled={disabled}
      activeOpacity={0.74}
      accessibilityRole="button"
      accessibilityLabel={onTodoItemLongPress
        ? `Hold ${item.itemName} to select matching To Do orders, or tap for item actions`
        : `Select ${item.itemName} for a kitchen status action`}
    >
      <View style={styles.qtyPill}><Text style={styles.qtyText}>{item.quantity}×</Text></View>
      <View style={styles.itemCopy}>
        <Text style={styles.itemName} numberOfLines={2}>{item.itemName}</Text>
        {item.remarks ? <Text style={styles.itemRemark} numberOfLines={2}>{item.remarks}</Text> : null}
        {onTodoItemLongPress && queueMoreQuantity > 0 ? (
          <View style={styles.queueAggregateBadge}>
            <Ionicons name="layers-outline" size={Math.round(11 * scale)} color={COLORS.blue} />
            <Text style={styles.queueAggregateText}>+{queueMoreQuantity} More in Queue</Text>
          </View>
        ) : null}
      </View>
      {disabled ? <ActivityIndicator size="small" color={COLORS.blue} /> : <Ionicons name="chevron-forward-circle-outline" size={Math.round(19 * scale)} color={COLORS.blue} />}
    </TouchableOpacity>
  );
}

type TodoSearchResultProps = {
  item: KdsItem;
  disabled: boolean;
  onPress: (item: KdsItem) => void;
};

/** A compact, complete row shown only for To-Do item-name/item-ID searches. */
function TodoSearchResult({ item, disabled, onPress }: TodoSearchResultProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles, scale } = React.useContext(KdsUiContext);
  return (
    <TouchableOpacity
      style={[styles.searchResultRow, disabled && styles.searchResultDisabled]}
      onPress={() => onPress(item)}
      disabled={disabled}
      activeOpacity={0.76}
      accessibilityRole="button"
      accessibilityLabel={`Move To Do item ${item.itemName}, item ID ${item.itemCode}, order ${item.orderNo}, to In Progress`}
    >
      <View style={styles.searchResultTopLine}>
        <View style={styles.searchResultOrderBlock}>
          <Text style={styles.searchResultLabel}>ORDER NUMBER</Text>
          <Text style={styles.searchResultOrder}>{item.orderNo}</Text>
        </View>
        <View style={styles.searchResultTableBlock}>
          <Text style={styles.searchResultLabel}>TABLE NUMBER</Text>
          <Text style={styles.searchResultTable}>{item.tableNo || '—'}</Text>
        </View>
      </View>
      <View style={styles.searchResultItemLine}>
        <View style={styles.searchResultItemCopy}>
          <Text style={styles.searchResultItemName}>{item.itemName}</Text>
          <Text style={styles.searchResultItemId}>ITEM ID: {item.itemCode}</Text>
        </View>
        <View style={styles.searchResultQuantity}>
          <Text style={styles.searchResultLabel}>QTY</Text>
          <Text style={styles.searchResultQuantityText}>{item.quantity}</Text>
        </View>
      </View>
      <View style={styles.searchResultNote}>
        <Ionicons name="chatbox-ellipses-outline" size={Math.round(13 * scale)} color="#8A541F" />
        <Text style={styles.searchResultNoteText}>NOTE: {item.remarks || 'No remark'}</Text>
      </View>
      <View style={styles.searchQuickAction}>
        {disabled ? <ActivityIndicator size="small" color={COLORS.white} /> : <Ionicons name="arrow-forward-circle-outline" size={Math.round(14 * scale)} color={COLORS.white} />}
        <Text style={styles.searchQuickActionText}>MOVE TO IN PROGRESS</Text>
      </View>
    </TouchableOpacity>
  );
}

type OrderTableBadgeProps = { order: KdsOrderGroup; takeAway: boolean; disabled: boolean };

/** Display-only table marker. Whole-order drag/drop is intentionally removed. */
function OrderTableBadge({ order, takeAway, disabled }: OrderTableBadgeProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles } = React.useContext(KdsUiContext);
  return (
    <View style={[styles.tableBadge, disabled && styles.tableBadgeUpdating]}>
      <Text style={styles.tableLabel}>{takeAway ? 'TAKE AWAY' : 'TABLE'}</Text>
      {disabled ? <ActivityIndicator size="small" color={COLORS.blue} /> : <Text style={styles.tableNumber} numberOfLines={1}>{order.tableNo || '—'}</Text>}
    </View>
  );
}

type OrderGroupProps = {
  order: KdsOrderGroup;
  status: KdsStatus;
  now: number;
  waitingConfig: KdsWaitingConfig;
  updatingItemId: string | null;
  updatingOrderId: string | null;
  onItemPress: (item: KdsItem) => void;
  onTodoItemLongPress: (item: KdsItem) => void;
  queueMoreQuantityForItem: (item: KdsItem) => number;
  onShowDetails: (order: KdsOrderGroup) => void;
};

function OrderGroup({
  order,
  status,
  now,
  waitingConfig,
  updatingItemId,
  updatingOrderId,
  onItemPress,
  onTodoItemLongPress,
  queueMoreQuantityForItem,
  onShowDetails,
}: OrderGroupProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles, scale, layout: chromeLayout } = React.useContext(KdsUiContext);
  const takeAway = order.orderMode.toUpperCase().includes('TAKE') || order.tableNo.toUpperCase().startsWith('TA');
  const cardAlertLevel = orderAlertLevel(order, now, waitingConfig);
  const isTodo = status === 'S';
  const isInProgress = status === 'P';
  // Every In Progress card is timed from the moment work started, so the card
  // reports the longest-running line in that order against its own prep time.
  const inProgressMeta = isInProgress
    ? order.items.reduce<InProgressTiming | null>((slowest, item) => {
      const timing = inProgressTiming(item, now, waitingConfig);
      if (timing.targetMinutes <= 0 && !slowest) return timing;
      if (!slowest) return timing;
      return timing.elapsedMinutes > slowest.elapsedMinutes ? timing : slowest;
    }, null)
    : null;
  return (
    <View style={[styles.orderCard, cardStyleForAlertLevel(cardAlertLevel, styles)]}>
      <View style={styles.orderHeader}>
        <TouchableOpacity
          style={styles.orderCopy}
          onPress={() => onShowDetails(order)}
          activeOpacity={0.78}
          accessibilityRole="button"
          accessibilityLabel={`Show details for order ${order.orderNo}`}
        >
          <Text style={styles.orderNo}>ORDER {order.orderNo}</Text>
          <Text style={styles.stewardName} numberOfLines={1}>STEWARD: {order.stewardName || '—'}</Text>
          {chromeLayout?.showCardHint !== false ? (
            <Text style={styles.tapDetails}>Tap order number for item selection</Text>
          ) : null}
        </TouchableOpacity>
        <OrderTableBadge
          order={order}
          takeAway={takeAway}
          disabled={Boolean(updatingItemId) || Boolean(updatingOrderId)}
        />
      </View>
      <View style={styles.orderMeta}>
        <Ionicons name="time-outline" size={Math.round(12 * scale)} color={COLORS.textMuted} />
        {isInProgress ? (
          <Text style={[styles.orderMetaText, inProgressMeta?.level === 'red' && styles.orderMetaTextRed, inProgressMeta?.level === 'amber' && styles.orderMetaTextAmber]}>
            {inProgressMeta && inProgressMeta.targetMinutes > 0
              ? `IN PROGRESS ${Math.floor(inProgressMeta.elapsedMinutes)} min · TARGET ${Math.round(inProgressMeta.targetMinutes)} min`
              : 'IN PROGRESS · no prep time set'}
          </Text>
        ) : (
          <Text style={styles.orderMetaText}>TIME {ageLabel(order.placedTime, now)}</Text>
        )}
        {order.orderMode ? <><View style={styles.orderDot} /><Text style={styles.orderMetaText}>TYPE {order.orderMode}</Text></> : null}
      </View>
      {/* Elapsed vs the item's own prep time, so the cook can see the window closing. */}
      {isInProgress && inProgressMeta && inProgressMeta.targetMinutes > 0 ? (
        <View style={styles.preparationTrack}>
          <View
            style={[
              styles.preparationFill,
              { width: `${Math.max(3, inProgressMeta.percentOfTarget)}%` },
              inProgressMeta.level === 'red' ? styles.preparationFillRed
                : inProgressMeta.level === 'amber' ? styles.preparationFillAmber : null,
            ]}
          />
        </View>
      ) : null}
      <View style={styles.itemsList}>
        {order.items.map((item) => (
          <KdsOrderItemRow
            key={item.id}
            item={item}
            alertLevel={itemAlertLevel(item, now, waitingConfig)}
            disabled={Boolean(updatingItemId) || Boolean(updatingOrderId)}
            queueMoreQuantity={isTodo ? queueMoreQuantityForItem(item) : 0}
            onPress={onItemPress}
            onTodoItemLongPress={isTodo ? onTodoItemLongPress : undefined}
          />
        ))}
      </View>
    </View>
  );
}

type KdsLoadMode = 'initial' | 'manual' | 'background';

// To Do column layout: 'order' (default, unchanged) or 'item' (one card per
// item name; tapping it opens a popup that lists the orders for that item).
type TodoViewMode = 'order' | 'item';

type TodoItemGroupProps = {
  name: string;
  rows: KdsItem[];
  now: number;
  waitingConfig: KdsWaitingConfig;
  disabled: boolean;
  onOpenItem: () => void;
  onOpenLine: (item: KdsItem) => void;
};

/** One item (e.g. Chicken Fried Rice). Display only: no selection on the card. */
function TodoItemGroup({
  name,
  rows,
  now,
  waitingConfig,
  disabled,
  onOpenItem,
  onOpenLine,
}: TodoItemGroupProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles, scale } = React.useContext(KdsUiContext);
  const totalQty = rows.reduce((total, row) => total + row.quantity, 0);
  return (
    <View style={styles.orderCard}>
      <TouchableOpacity
        style={styles.todoGroupHeader}
        onPress={onOpenItem}
        disabled={disabled}
        activeOpacity={0.75}
        accessibilityRole="button"
        accessibilityLabel={`Open ${name} orders`}
      >
        <View style={styles.todoGroupCopy}>
          <Text style={styles.todoGroupName} numberOfLines={2}>{name}</Text>
          <Text style={styles.todoGroupMeta}>{rows.length} {rows.length === 1 ? 'ORDER' : 'ORDERS'}</Text>
        </View>
        <View style={styles.todoGroupTotal}>
          <Text style={styles.todoGroupTotalText}>{totalQty}×</Text>
        </View>
        <Ionicons name="chevron-forward" size={Math.round(16 * scale)} color={COLORS.navy} />
      </TouchableOpacity>
      <View style={styles.itemsList}>
        {rows.map((row) => {
          const alertLevel = itemAlertLevel(row, now, waitingConfig);
          return (
            <TouchableOpacity
              key={row.id}
              style={[
                styles.todoLineRow,
                itemStyleForAlertLevel(alertLevel, styles),
                disabled && styles.itemRowUpdating,
              ]}
              onPress={() => onOpenLine(row)}
              disabled={disabled}
              activeOpacity={0.74}
              accessibilityRole="button"
              accessibilityLabel={`Open ${row.itemName} for order ${row.orderNo}`}
            >
              <View style={styles.itemCopy}>
                <Text style={styles.itemName} numberOfLines={1}>ORDER {row.orderNo}  ·  TABLE {row.tableNo || '—'}</Text>
                <Text style={styles.todoLineMeta} numberOfLines={1}>
                  {row.stewardName || '—'} · {ageLabel(row.placedTime, now)}
                </Text>
                {row.remarks ? <Text style={styles.itemRemark} numberOfLines={2}>{row.remarks}</Text> : null}
              </View>
              <View style={styles.qtyPill}><Text style={styles.qtyText}>{row.quantity}×</Text></View>
            </TouchableOpacity>
          );
        })}
      </View>
    </View>
  );
}

type TodoItemSheetProps = {
  visible: boolean;
  name: string;
  code: string;
  rows: KdsItem[];
  selectedIds: string[];
  now: number;
  busy: boolean;
  isMoving: boolean;
  onClose: () => void;
  onToggleLine: (item: KdsItem) => void;
  onToggleAll: (rows: KdsItem[]) => void;
  onMove: (lines: KdsItem[]) => void;
};

/** Popup for one item: its orders are ticked here and moved to In Progress. */
function TodoItemSheet({
  visible,
  name,
  code,
  rows,
  selectedIds,
  now,
  busy,
  isMoving,
  onClose,
  onToggleLine,
  onToggleAll,
  onMove,
}: TodoItemSheetProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles, scale, layout: sheetLayout } = React.useContext(KdsUiContext);
  const iconSize = (size: number) => Math.round(size * scale);
  const selectedLines = rows.filter((row) => selectedIds.includes(row.id));
  const selectedQty = selectedLines.reduce((total, row) => total + row.quantity, 0);
  const totalQty = rows.reduce((total, row) => total + row.quantity, 0);
  const allSelected = rows.length > 0 && rows.every((row) => selectedIds.includes(row.id));
  const canMove = selectedLines.length > 0 && !busy;
  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.detailsOverlay}>
        <View
          style={[
            styles.detailsSheet,
            sheetLayout && {
              maxHeight: sheetLayout.sheetMaxHeight,
              ...(sheetLayout.sheetMaxWidth ? { maxWidth: sheetLayout.sheetMaxWidth } : null),
            },
          ]}
        >
          <View style={styles.detailsHeader}>
            <View style={styles.detailsHeaderCopy}>
              <Text style={styles.detailsEyebrow}>TO DO ITEM</Text>
              <Text style={styles.detailsTitle} numberOfLines={2}>{name || '—'}</Text>
              <Text style={styles.detailsSubtitle}>Item ID: {code || '—'}  ·  {rows.length} {rows.length === 1 ? 'ORDER' : 'ORDERS'}</Text>
            </View>
            <TouchableOpacity
              style={styles.closeDetails}
              onPress={onClose}
              disabled={isMoving}
              accessibilityRole="button"
              accessibilityLabel="Close item orders"
            >
              <Ionicons name="close" size={iconSize(21)} color={COLORS.navy} />
            </TouchableOpacity>
          </View>

          <View style={styles.detailsOrderFacts}>
            <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>ORDERS</Text><Text style={styles.detailsFactValue}>{rows.length}</Text></View>
            <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>TOTAL QTY</Text><Text style={styles.detailsFactValue}>{totalQty}×</Text></View>
            <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>SELECTED</Text><Text style={styles.detailsFactValue}>{selectedLines.length} · {selectedQty}×</Text></View>
          </View>

          <TouchableOpacity
            style={styles.selectAllButton}
            onPress={() => onToggleAll(rows)}
            disabled={busy || rows.length === 0}
            accessibilityRole="button"
            accessibilityLabel={allSelected ? 'Clear all orders' : 'Select all orders'}
          >
            <Ionicons name={allSelected ? 'checkbox' : 'square-outline'} size={iconSize(16)} color={COLORS.blue} />
            <Text style={styles.selectAllText}>{allSelected ? 'Clear all' : 'Select all'}</Text>
          </TouchableOpacity>
          <Text style={styles.detailsHint}>Tap an order to select it. Only the ticked orders move to In Progress.</Text>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.detailsList}>
            {rows.map((row) => {
              const checked = selectedIds.includes(row.id);
              return (
                <TouchableOpacity
                  key={row.id}
                  style={[styles.detailsItem, checked && styles.detailsItemSelected]}
                  onPress={() => onToggleLine(row)}
                  disabled={busy}
                  activeOpacity={0.75}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked }}
                  accessibilityLabel={`Select ${row.itemName} for order ${row.orderNo}`}
                >
                  <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={iconSize(22)} color={checked ? COLORS.blue : OperationalColors.muted} />
                  <View style={styles.detailsQty}><Text style={styles.detailsQtyText}>{row.quantity}×</Text></View>
                  <View style={styles.detailsItemCopy}>
                    <Text style={styles.detailsItemName}>ORDER {row.orderNo}  ·  TABLE {row.tableNo || '—'}</Text>
                    <Text style={styles.detailsItemCode}>{row.stewardName || '—'}  ·  {ageLabel(row.placedTime, now)}</Text>
                    {row.remarks ? (
                      <View style={styles.detailsRemarkBanner}>
                        <Ionicons name="chatbox-ellipses-outline" size={iconSize(14)} color="#8A541F" />
                        <Text style={styles.detailsRemarkText}>NOTE: {row.remarks}</Text>
                      </View>
                    ) : <Text style={styles.detailsNoRemark}>No remark</Text>}
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <View style={styles.modalActions}>
            <TouchableOpacity
              style={[styles.modalActionButton, styles.nextButton, !canMove && styles.modalActionDisabled]}
              onPress={() => onMove(selectedLines)}
              disabled={!canMove}
              accessibilityRole="button"
              accessibilityLabel={`Move ${selectedLines.length} selected orders to In Progress`}
            >
              {isMoving ? <ActivityIndicator size="small" color={COLORS.white} /> : <Ionicons name="arrow-forward-outline" size={iconSize(17)} color={COLORS.white} />}
              <Text style={styles.nextButtonText}>
                {selectedLines.length > 0 ? `Move ${selectedLines.length} to In Progress` : 'Move to In Progress'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

type SeverityCardSheetProps = {
  visible: boolean;
  status: KdsStatus;
  level: AlertLevel;
  groups: SeverityItemGroup[];
  selectedIds: string[];
  now: number;
  busy: boolean;
  isMoving: boolean;
  onClose: () => void;
  onToggleLine: (item: KdsItem) => void;
  onToggleGroup: (rows: KdsItem[]) => void;
  onToggleAll: (rows: KdsItem[]) => void;
  onMove: (lines: KdsItem[]) => void;
};

/**
 * The same popup that already moves To-Do lines, opened for a whole severity
 * card. Every item of the card is listed with its orders; ticked orders move on.
 */
function SeverityCardSheet({
  visible,
  status,
  level,
  groups,
  selectedIds,
  now,
  busy,
  isMoving,
  onClose,
  onToggleLine,
  onToggleGroup,
  onToggleAll,
  onMove,
}: SeverityCardSheetProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const { styles, scale, layout: sheetLayout } = React.useContext(KdsUiContext);
  const iconSize = (size: number) => Math.round(size * scale);
  const rows = groups.reduce<KdsItem[]>((all, group) => all.concat(group.rows), []);
  const selectedLines = rows.filter((row) => selectedIds.includes(row.id));
  const selectedQty = selectedLines.reduce((total, row) => total + row.quantity, 0);
  const totalQty = rows.reduce((total, row) => total + row.quantity, 0);
  const orderNumbers = new Set(rows.map((row) => row.orderNo));
  const allSelected = rows.length > 0 && rows.every((row) => selectedIds.includes(row.id));
  const canMove = selectedLines.length > 0 && !busy;
  const goingToProgress = status === 'S';
  // Severity is the only thing that tells this sheet apart from the item sheet,
  // so the card that was opened lends it its colour. Applied here at the call
  // site - the styles it borrows are shared with the other two sheets and must
  // keep the look they have there.
  const theme = SEVERITY_SHEET_THEME[level] ?? SEVERITY_SHEET_THEME.normal;

  return (
    <Modal transparent animationType="slide" visible={visible} onRequestClose={onClose}>
      <View style={styles.detailsOverlay}>
        <View
          style={[
            styles.detailsSheet,
            { borderTopWidth: 4, borderTopColor: theme.accent },
            sheetLayout && {
              maxHeight: sheetLayout.sheetMaxHeight,
              ...(sheetLayout.sheetMaxWidth ? { maxWidth: sheetLayout.sheetMaxWidth } : null),
            },
          ]}
        >
          <View style={styles.detailsHeader}>
            <View style={styles.detailsHeaderCopy}>
              <Text style={styles.detailsEyebrow}>{goingToProgress ? 'TO DO · SELECTED ORDERS' : 'IN PROGRESS · SELECTED ORDERS'}</Text>
              <View style={styles.severityTitleRow}>
                <View style={[styles.severityDot, { backgroundColor: kdsColour(theme.accent, 'backgroundColor', kdsIsDark, OperationalColors) }]} />
                <View style={[styles.severityTitlePill, { backgroundColor: kdsColour(theme.tint, 'backgroundColor', kdsIsDark, OperationalColors), borderColor: kdsColour(theme.line, 'borderColor', kdsIsDark, OperationalColors) }]}>
                  <Text style={[styles.detailsTitle, styles.severityTitleText, { color: kdsColour(theme.strong, 'color', kdsIsDark, OperationalColors) }]} numberOfLines={1}>
                    {severityLevelLabel(level)}
                  </Text>
                </View>
              </View>
              <Text style={styles.detailsSubtitle}>
                {groups.length} {groups.length === 1 ? 'ITEM' : 'ITEMS'}  ·  {orderNumbers.size} {orderNumbers.size === 1 ? 'ORDER' : 'ORDERS'}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.closeDetails}
              onPress={onClose}
              disabled={isMoving}
              accessibilityRole="button"
              accessibilityLabel="Close selected orders"
            >
              <Ionicons name="close" size={iconSize(21)} color={COLORS.navy} />
            </TouchableOpacity>
          </View>

          <View style={styles.detailsOrderFacts}>
            <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>ORDERS</Text><Text style={styles.detailsFactValue}>{orderNumbers.size}</Text></View>
            <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>TOTAL QTY</Text><Text style={styles.detailsFactValue}>{totalQty}×</Text></View>
            <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>SELECTED</Text><Text style={styles.detailsFactValue}>{selectedLines.length} · {selectedQty}×</Text></View>
          </View>

          <TouchableOpacity
            style={[styles.selectAllButton, { backgroundColor: kdsColour(theme.tint, 'backgroundColor', kdsIsDark, OperationalColors), borderWidth: 1, borderColor: kdsColour(theme.line, 'borderColor', kdsIsDark, OperationalColors) }]}
            onPress={() => onToggleAll(rows)}
            disabled={busy || rows.length === 0}
            accessibilityRole="button"
            accessibilityLabel={allSelected ? 'Clear all orders' : 'Select all orders'}
          >
            <Ionicons name={allSelected ? 'checkbox' : 'square-outline'} size={iconSize(16)} color={theme.accent} />
            <Text style={[styles.selectAllText, { color: kdsColour(theme.strong, 'color', kdsIsDark, OperationalColors) }]}>{allSelected ? 'Clear all' : 'Select all'}</Text>
          </TouchableOpacity>
          <Text style={styles.detailsHint}>
            Tap an item to select all of its orders, or tap a single order. Only the ticked orders move to {goingToProgress ? 'In Progress' : 'Done'}.
          </Text>

          <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.detailsList}>
            {groups.map((group) => {
              const groupIds = group.rows.map((row) => row.id);
              const groupChecked = groupIds.every((id) => selectedIds.includes(id));
              const groupPartial = !groupChecked && groupIds.some((id) => selectedIds.includes(id));
              return (
                <View key={`card-${group.key}`} style={styles.severityGroupBlock}>
                  <TouchableOpacity
                    style={[
                      styles.severityGroupHead,
                      groupChecked && styles.severityGroupHeadOn,
                      groupChecked && { backgroundColor: kdsColour(theme.tint, 'backgroundColor', kdsIsDark, OperationalColors), borderColor: kdsColour(theme.line, 'borderColor', kdsIsDark, OperationalColors) },
                    ]}
                    onPress={() => onToggleGroup(group.rows)}
                    disabled={busy}
                    activeOpacity={0.78}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: groupChecked }}
                    accessibilityLabel={`Select every order of ${group.name}`}
                  >
                    <Ionicons
                      name={groupChecked ? 'checkbox' : groupPartial ? 'remove-circle-outline' : 'square-outline'}
                      size={iconSize(20)}
                      color={groupChecked || groupPartial ? theme.accent : OperationalColors.muted}
                    />
                    <View style={[styles.detailsQty, groupChecked && { backgroundColor: kdsColour(theme.tint, 'backgroundColor', kdsIsDark, OperationalColors) }]}>
                      <Text style={[styles.detailsQtyText, groupChecked && { color: kdsColour(theme.accent, 'color', kdsIsDark, OperationalColors) }]}>{group.quantity}×</Text>
                    </View>
                    <View style={styles.detailsItemCopy}>
                      <Text style={styles.severityGroupName} numberOfLines={1}>{group.code} · {group.name}</Text>
                      <Text style={styles.severityGroupMeta}>
                        {group.rows.length} {group.rows.length === 1 ? 'ORDER' : 'ORDERS'}
                      </Text>
                    </View>
                  </TouchableOpacity>
                  <View style={styles.severityGroupLines}>
                    {group.rows.map((row) => {
                      const checked = selectedIds.includes(row.id);
                      return (
                        <TouchableOpacity
                          key={row.id}
                          style={[
                            styles.detailsItem,
                            checked && styles.detailsItemSelected,
                            checked && { backgroundColor: kdsColour(theme.tint, 'backgroundColor', kdsIsDark, OperationalColors), borderColor: kdsColour(theme.line, 'borderColor', kdsIsDark, OperationalColors) },
                          ]}
                          onPress={() => onToggleLine(row)}
                          disabled={busy}
                          activeOpacity={0.75}
                          accessibilityRole="checkbox"
                          accessibilityState={{ checked }}
                          accessibilityLabel={`Select ${row.itemName} for order ${row.orderNo}`}
                        >
                          <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={iconSize(22)} color={checked ? theme.accent : OperationalColors.muted} />
                          <View style={[styles.detailsQty, checked && { backgroundColor: kdsColour(theme.tint, 'backgroundColor', kdsIsDark, OperationalColors) }]}>
                            <Text style={[styles.detailsQtyText, checked && { color: kdsColour(theme.accent, 'color', kdsIsDark, OperationalColors) }]}>{row.quantity}×</Text>
                          </View>
                          <View style={styles.detailsItemCopy}>
                            <Text style={styles.detailsItemName}>ORDER {row.orderNo}  ·  TABLE {row.tableNo || '—'}</Text>
                            <Text style={styles.detailsItemCode}>{row.stewardName || '—'}  ·  {ageLabel(row.placedTime, now)}</Text>
                            {row.remarks ? (
                              <View style={styles.detailsRemarkBanner}>
                                <Ionicons name="chatbox-ellipses-outline" size={iconSize(14)} color="#8A541F" />
                                <Text style={styles.detailsRemarkText}>NOTE: {row.remarks}</Text>
                              </View>
                            ) : <Text style={styles.detailsNoRemark}>No remark</Text>}
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>
              );
            })}
          </ScrollView>

          <View style={styles.modalActions}>
            <TouchableOpacity
              style={[
                styles.modalActionButton,
                styles.nextButton,
                {
                  backgroundColor: kdsColour(canMove ? theme.strong : theme.tint, 'backgroundColor', kdsIsDark, OperationalColors),
                  borderWidth: canMove ? 0 : 1,
                  borderColor: kdsColour(theme.line, 'borderColor', kdsIsDark, OperationalColors),
                },
              ]}
              onPress={() => onMove(selectedLines)}
              disabled={!canMove}
              accessibilityRole="button"
              accessibilityLabel={`Move ${selectedLines.length} selected orders`}
            >
              {isMoving ? (
                <ActivityIndicator size="small" color={COLORS.white} />
              ) : (
                <Ionicons
                  name="arrow-forward-outline"
                  size={iconSize(17)}
                  color={canMove ? COLORS.white : theme.idleText}
                />
              )}
              <Text style={[styles.nextButtonText, !canMove && { color: kdsColour(theme.idleText, 'color', kdsIsDark, OperationalColors) }]}>
                {selectedLines.length > 0
                  ? `Move ${selectedLines.length} to ${goingToProgress ? 'In Progress' : 'Done'}`
                  : `Move to ${goingToProgress ? 'In Progress' : 'Done'}`}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

type KdsDisplayScreenProps = { stationType: KdsQueueType };

/**
 * A station-locked board. KDS mounts this with Kitchen and BDS mounts it with
 * Bar, so neither display can switch to or fetch the other station's queue.
 */
export function KdsDisplayScreen({ stationType }: KdsDisplayScreenProps) {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  const router = useRouter();
  const insets = useSafeAreaInsets();
  // One shared layout decision (services/kdsLayout.ts) covers four tiers:
  // compact phone, regular phone, landscape phone and the TV / Android box.
  // The old Math.min(width, height) test treated a landscape phone as a small
  // portrait phone and a 1080p TV as a huge tablet, which is what made the
  // board collapse behind its own header on both.
  const layout = useKdsLayout();
  const uiScale = layout.scale;
  const kdsUi = useMemo(
    () => ({ styles: createResponsiveKdsStyles(uiScale, OperationalColors, kdsIsDark), scale: uiScale, layout }),
    [uiScale, layout, OperationalColors, kdsIsDark],
  );
  const styles = kdsUi.styles;
  const iconSize = (size: number) => Math.round(size * uiScale);
  const isKdsScreenFocused = useIsFocused();
  const [appState, setAppState] = useState<AppStateStatus>(() => AppState.currentState);
  const [items, setItems] = useState<KdsItem[]>([]);
  const [waitingConfig, setWaitingConfig] = useState<KdsWaitingConfig>({
    toDoAmberMinutes: 0,
    toDoRedMinutes: 0,
    inProgressAmberPercent: 0,
  });
  const kdsQueueType = stationType;
  const [searchQuery, setSearchQuery] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const delayAlertedRef = useRef<Set<string>>(new Set());
  const voiceAllowedRef = useRef(false);
  // To Do order keys seen so far. The bell only rings for keys that are new,
  // so a refresh that returns the same board stays silent.
  const todoOrderKeysRef = useRef<Set<string> | null>(null);
  // Screen-scoped mute: cleared automatically when this board leaves the screen.
  const [isSoundMutedHere, setIsSoundMutedHere] = useState(false);
  const loadRequestRef = useRef(0);
  const soundEnabled = useNotificationStore((state) => state.preferences.soundEnabled);
  // DONE column window, shared with Settings > System Setting.
  const doneWindowMinutes = useKdsSettingsStore((state) => state.doneWindowMinutes);
  const doneWindow = doneWindowOption(doneWindowMinutes);
  // Business date (Tbl_InvProfile.CurDate) reported by the queue API.
  const [businessDate, setBusinessDate] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [updatingItemId, setUpdatingItemId] = useState<string | null>(null);
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);
  const [selectedOrderKey, setSelectedOrderKey] = useState<string | null>(null);
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>([]);
  const [isSelectionUpdating, setIsSelectionUpdating] = useState(false);
  const [bulkTodoItemKey, setBulkTodoItemKey] = useState<string | null>(null);
  const [bulkTodoItemName, setBulkTodoItemName] = useState('');
  const [bulkSelectedTodoIds, setBulkSelectedTodoIds] = useState<string[]>([]);
  const [isBulkTodoMoving, setIsBulkTodoMoving] = useState(false);
  // To Do item view: layout toggle plus the line ids ticked for bulk sending.
  const [todoViewMode, setTodoViewMode] = useState<TodoViewMode>('order');
  const [selectedTodoLineIds, setSelectedTodoLineIds] = useState<string[]>([]);
  const [todoItemKey, setTodoItemKey] = useState<string | null>(null);
  // Severity popup: a pressed pill opens its own list; the board keeps its
  // normal order-wise layout all the time.
  const [severitySheet, setSeveritySheet] = useState<{ status: 'S' | 'P'; level: AlertLevel } | null>(null);
  const [severitySelectedIds, setSeveritySelectedIds] = useState<string[]>([]);
  const isKitchenDisplay = kdsQueueType === 'K';
  const displayName = isKitchenDisplay ? 'KDS' : 'BDS';
  const stationName = isKitchenDisplay ? 'Kitchen' : 'Bar';
  const isKdsAppActive = appState === 'active';
  // Speech is allowed only while this board is visible, the app is active AND
  // the board is not muted. Every announcement checks this through a ref.
  const isVoiceAllowed = isKdsScreenFocused && isKdsAppActive && !isSoundMutedHere;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', setAppState);
    return () => subscription.remove();
  }, []);

  // A KDS delay alert is permitted only while this exact screen is visible and
  // the app is foregrounded. Leaving either state immediately stops speech.
  useEffect(() => {
    voiceAllowedRef.current = isVoiceAllowed;
    if (!isVoiceAllowed) stopKdsDelayAlert();
    return () => {
      voiceAllowedRef.current = false;
      stopKdsDelayAlert();
    };
  }, [isVoiceAllowed]);

  // ① The button press owns the switch. The shared flag is applied in its own
  //    effect, so a tap can NEVER be undone by a focus re-render — the earlier
  //    version reset the flag inside the focus effect, which made the button
  //    look dead whenever the focus value was false (e.g. inside a tab host).
  useEffect(() => {
    setScreenSoundMuted(isSoundMutedHere);
    if (!isSoundMutedHere) return;
    // Mute silences everything that can make a noise: the bell, the delayed
    // order announcement and any notification speech already in flight.
    stopNewOrderAlert();
    stopKdsDelayAlert();
    // Stop the notification-queue speech too (the "order is ready" announcement
    // is spoken by the same native engines), so muting cuts a sentence that is
    // halfway through instead of letting it finish.
    try { void Tts.stop().catch(() => {}); } catch (_) { /* not initialised */ }
    try { Speech.stop(); } catch (_) { /* not initialised */ }
  }, [isSoundMutedHere]);

  // ② Silence is temporary: leaving the board (or unmounting it) restores the
  //    sound, so an order can never be missed because somebody muted it earlier.
  useEffect(() => {
    if (!isKdsScreenFocused) {
      setIsSoundMutedHere(false);
      setScreenSoundMuted(false);
      stopNewOrderAlert();
    }
    return () => {
      setScreenSoundMuted(false);
    };
  }, [isKdsScreenFocused]);

  const toggleSoundMute = useCallback(() => {
    setIsSoundMutedHere((previous) => !previous);
  }, []);

  // Alarm Bell ×3 for a genuinely NEW To Do order. The first load only fills the
  // baseline — opening the board must not ring — and a burst of orders inside
  // the same poll rings once (the service throttles repeats).
  useEffect(() => {
    const todoKeys = new Set(
      items
        .filter((item) => item.status === 'S' && queueTypeFor(item.type) === kdsQueueType)
        .map((item) => orderKeyFor(item)),
    );
    // Wait for the first load to finish: the empty board before it would look
    // like "everything is new" and ring the bell on open.
    if (!todoOrderKeysRef.current && isLoading) return;
    const seen = todoOrderKeysRef.current;
    todoOrderKeysRef.current = todoKeys;
    if (!seen) return;
    let hasNewOrder = false;
    todoKeys.forEach((key) => {
      if (!seen.has(key)) hasNewOrder = true;
    });
    if (!hasNewOrder) return;
    if (!soundEnabled) return;
    if (isSoundMutedHere) return;
    if (appState !== 'active') return;
    void playNewOrderAlert();
  }, [appState, isLoading, isSoundMutedHere, items, kdsQueueType, soundEnabled]);

  const loadOrders = useCallback(async (mode: KdsLoadMode = 'manual') => {
    const requestId = ++loadRequestRef.current;
    if (mode === 'initial') setIsLoading(true);
    if (mode === 'manual') setIsRefreshing(true);
    try {
      // This is a direct API/database request. It does not reload or remount
      // the screen, so manual refresh leaves the active board in place.
      const response = await apiClient.getKdsOrders(kdsQueueType, { doneMinutes: doneWindowMinutes });
      if (!response.ok || !response.data?.ok) {
        throw new Error(response.data?.message || `Unable to load the ${stationName.toLowerCase()} queue.`);
      }
      if (requestId !== loadRequestRef.current) return;
      const mappedItems = (Array.isArray(response.data.items) ? response.data.items : [])
        .map((row: any) => asKdsItem(row))
        .filter((item: KdsItem | null): item is KdsItem => Boolean(item))
        // The API receives the immutable KDS/BDS station type. Retain this
        // client guard too, so a mixed/cached proxy response cannot put Bar
        // lines on KDS or Kitchen lines on BDS during a poll.
        .filter((item: KdsItem) => queueTypeFor(item.type) === kdsQueueType);
      // Every rendered line needs a unique key, whatever the database returns.
      const nextItems = finalizeKdsItems(mappedItems);
      const reportedBusinessDate = String(response.data?.businessDate ?? '').trim();
      if (reportedBusinessDate) setBusinessDate(reportedBusinessDate);
      const nextConfig = response.data.waitingConfig;
      if (nextConfig) {
        setWaitingConfig({
          toDoAmberMinutes: Math.max(0, Number(nextConfig.toDoAmberMinutes) || 0),
          toDoRedMinutes: Math.max(0, Number(nextConfig.toDoRedMinutes) || 0),
          inProgressAmberPercent: Math.max(0, Number(
            nextConfig.inProgressAmberPercent ?? nextConfig.inProgressAmberMinutes,
          ) || 0),
        });
      }
      setItems((current) => mergeKdsItems(current, nextItems));
    } catch (error) {
      if (requestId !== loadRequestRef.current) return;
      console.log('[KDS] load failed', error);
      if (mode !== 'background') {
        AppAlert.alert(`${stationName} queue unavailable`, error instanceof Error ? error.message : 'Please check the connection and try again.');
      }
    } finally {
      if (requestId === loadRequestRef.current) {
        if (mode === 'initial') setIsLoading(false);
        if (mode === 'manual') setIsRefreshing(false);
      }
    }
  }, [doneWindowMinutes, kdsQueueType, stationName]);

  useEffect(() => {
    // No background database work is needed when this screen is hidden. On
    // return, the immediate direct read catches up before the 30-second poll.
    if (!isKdsScreenFocused || !isKdsAppActive) return;
    void loadOrders('initial');
    const timer = setInterval(() => void loadOrders('background'), 30_000);
    return () => clearInterval(timer);
  }, [isKdsAppActive, isKdsScreenFocused, loadOrders]);

  // Timers repaint independently of queue polling so database-configured
  // waiting thresholds turn colour at the correct time.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  // A red To-Do line is a station-delay event. Announce once per delayed
  // ORDER (not once per line) so the spoken alert lists the complete order.
  useEffect(() => {
    const delayedOrders = new Map<string, KdsOrderGroup>();
    items
      // The direct API is already station-filtered. Keep this explicit guard so
      // a Kitchen KDS can never announce Bar lines (or vice versa) if a mixed
      // response is ever returned by a proxy/view.
      .filter((item) => item.status === 'S'
        && queueTypeFor(item.type) === kdsQueueType
        && itemAlertLevel(item, now, waitingConfig) === 'red')
      .forEach((delayedItem) => {
        const id = orderKeyFor(delayedItem);
        if (delayedOrders.has(id)) return;
        const orderItems = items.filter((item) => orderKeyFor(item) === id);
        const first = orderItems[0];
        if (!first) return;
        delayedOrders.set(id, {
          id,
          orderNo: first.orderNo,
          orderMode: first.orderMode,
          tableNo: first.tableNo,
          invoiceNo: first.invoiceNo,
          stewardName: first.stewardName,
          placedTime: first.placedTime,
          items: orderItems,
        });
      });

    const pendingDelayKeys = new Set([...delayedOrders.values()].map(delayAlertKey));
    const activeStationPrefix = `${kdsQueueType}|`;
    for (const key of delayAlertedRef.current) {
      // Leave the other station's history intact. A Kitchen alert must not
      // suppress its matching Bar alert, and changing tabs must not replay an
      // already-announced pending delay for the previously selected station.
      if (key.startsWith(activeStationPrefix) && !pendingDelayKeys.has(key)) {
        delayAlertedRef.current.delete(key);
      }
    }
    // Voice follows the same switch as the bell: muted here means no speech.
    if (!soundEnabled || !isVoiceAllowed || isSoundMutedHere) return;

    [...delayedOrders.values()]
      .sort((left, right) => elapsedMinutes(right.placedTime, now) - elapsedMinutes(left.placedTime, now))
      .forEach((order) => {
        const key = delayAlertKey(order);
        if (delayAlertedRef.current.has(key)) return;
        delayAlertedRef.current.add(key);
        void speakKdsDelayAlert(order, () => voiceAllowedRef.current);
      });
  }, [isSoundMutedHere, isVoiceAllowed, items, kdsQueueType, now, soundEnabled, waitingConfig]);

  const moveItemToStatus = async (item: KdsItem, target: KdsStatus) => {
    if (target === item.status || updatingItemId || updatingOrderId) return;
    const before = items;
    const startedAt = target === 'P' ? new Date().toISOString() : null;
    setUpdatingItemId(item.id);
    setItems((current) => current.map((value) => (
      sameKdsSourceLine(value, item)
        ? { ...value, status: target, proStarted: startedAt ?? value.proStarted }
        : value
    )));
    try {
      const response = await apiClient.updateKdsOrderItemStatus({
        orderNo: item.orderNo,
        itemCode: item.itemCode,
        type: item.type,
        tableNo: item.tableNo,
        invoiceNo: item.invoiceNo,
        status: target,
      });
      if (!response.ok || !response.data?.ok) {
        throw new Error(response.data?.message || 'The kitchen status was not saved.');
      }
    } catch (error) {
      console.log('[KDS] status update failed', error);
      setItems(before);
      AppAlert.alert('Status not saved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setUpdatingItemId(null);
    }
  };

  const groupsFor = (status: KdsStatus, sourceItems = items): KdsOrderGroup[] => {
    const groups = new Map<string, KdsOrderGroup>();
    sourceItems.filter((item) => item.status === status).forEach((item) => {
      const key = orderKeyFor(item);
      const group = groups.get(key);
      if (group) {
        group.items.push(item);
      } else {
        groups.set(key, {
          id: key,
          orderNo: item.orderNo,
          orderMode: item.orderMode,
          tableNo: item.tableNo,
          invoiceNo: item.invoiceNo,
          stewardName: item.stewardName,
          placedTime: item.placedTime,
          items: [item],
        });
      }
    });

    const movedAt = (item: KdsItem) => {
      // In Progress keeps the moment the item started; Done shows when it was
      // finished; To Do keeps the arrival time.
      const source = status === 'P'
        ? (item.proStarted || item.placedTime)
        : status === 'D' ? (item.proDone || item.placedTime) : item.placedTime;
      const value = source ? new Date(source).getTime() : Number.POSITIVE_INFINITY;
      return Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
    };
    // Done spans the whole POS business day, so the freshest finish belongs at
    // the top. To Do and In Progress stay oldest-first (the queue order).
    const ascending = status !== 'D';

    return [...groups.values()]
      .map((group) => ({
        ...group,
        // Within an In Progress order, items retain the moment each item moved.
        items: [...group.items].sort((left, right) => {
          const diff = movedAt(left) - movedAt(right);
          if (diff !== 0) return ascending ? diff : -diff;
          return left.itemName.localeCompare(right.itemName);
        }),
      }))
      .sort((left, right) => {
        const leftTime = Math.min(...left.items.map(movedAt));
        const rightTime = Math.min(...right.items.map(movedAt));
        if (leftTime !== rightTime) {
          const diff = leftTime - rightTime;
          return ascending ? diff : -diff;
        }
        return left.orderNo.localeCompare(right.orderNo);
      });
  };

  const selectedOrder = useMemo(() => {
    if (!selectedOrderKey) return null;
    const selectedItems = items.filter((item) => orderKeyFor(item) === selectedOrderKey);
    if (selectedItems.length === 0) return null;
    const first = selectedItems[0];
    return {
      id: selectedOrderKey,
      orderNo: first.orderNo,
      orderMode: first.orderMode,
      tableNo: first.tableNo,
      invoiceNo: first.invoiceNo,
      stewardName: first.stewardName,
      placedTime: first.placedTime,
      items: selectedItems,
    } as KdsOrderGroup;
  }, [items, selectedOrderKey]);

  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase();
  const hasTodoSearch = normalizedSearchQuery.length > 0;
  // The dropdown has an explicit, device-height-aware viewport. Its result
  // list can receive a vertical gesture rather than extending behind the board.
  const searchDropdownMaxHeight = layout.searchDropdownMaxHeight;
  const todoSearchResults = useMemo(() => {
    if (!hasTodoSearch) return [];
    return items
      .filter((item) => item.status === 'S')
      .filter((item) => item.itemName.toLocaleLowerCase().includes(normalizedSearchQuery)
        || item.itemCode.toLocaleLowerCase().includes(normalizedSearchQuery))
      .sort(sortKdsItemsOldestFirst);
  }, [hasTodoSearch, items, normalizedSearchQuery]);
  // A real height (not only maxHeight) gives FlatList a bounded viewport on
  // Android, which is required for it to take the vertical scroll gesture.
  const searchDropdownHeaderHeight = 47 * uiScale;
  const searchDropdownHeight = Math.min(
    searchDropdownMaxHeight,
    searchDropdownHeaderHeight + Math.max(152 * uiScale, todoSearchResults.length * 152 * uiScale),
  );
  const searchListHeight = Math.max(105 * uiScale, searchDropdownHeight - searchDropdownHeaderHeight);

  // These summary counters always describe the full queue, not the temporary
  // To-Do search result subset.
  const todoSummary = summarizeOrderAlerts(groupsFor('S'), now, waitingConfig);
  const inProgressSummary = summarizeOrderAlerts(groupsFor('P'), now, waitingConfig);

  const todoQueueQuantityByItem = useMemo(() => {
    const totals = new Map<string, number>();
    items.filter((item) => item.status === 'S').forEach((item) => {
      const key = todoItemKeyFor(item);
      totals.set(key, (totals.get(key) ?? 0) + item.quantity);
    });
    return totals;
  }, [items]);

  const queueMoreQuantityForItem = useCallback((item: KdsItem) => (
    Math.max(0, (todoQueueQuantityByItem.get(todoItemKeyFor(item)) ?? 0) - item.quantity)
  ), [todoQueueQuantityByItem]);

  const bulkTodoItems = useMemo(() => {
    if (!bulkTodoItemKey) return [];
    return items
      .filter((item) => item.status === 'S' && todoItemKeyFor(item) === bulkTodoItemKey)
      .sort(sortKdsItemsOldestFirst);
  }, [bulkTodoItemKey, items]);

  const bulkTodoAllSelected = bulkTodoItems.length > 0
    && bulkTodoItems.every((item) => bulkSelectedTodoIds.includes(item.id));

  // What the supervisor is about to send: how many orders and how many dishes.
  const bulkSelectedItems = bulkTodoItems.filter((item) => bulkSelectedTodoIds.includes(item.id));
  const bulkSelectedQuantity = bulkSelectedItems.reduce((total, item) => total + (Number(item.quantity) || 0), 0);
  const bulkTotalQuantity = bulkTodoItems.reduce((total, item) => total + (Number(item.quantity) || 0), 0);

  // Item view: every To Do line, grouped by item (oldest line first). In
  // Progress and Done keep the order layout.
  const todoItemGroups = useMemo(() => {
    const groups = new Map<string, { key: string; name: string; rows: KdsItem[] }>();
    items
      .filter((item) => item.status === 'S')
      .sort(sortKdsItemsOldestFirst)
      .forEach((item) => {
        const key = todoItemKeyFor(item);
        const group = groups.get(key);
        if (group) group.rows.push(item);
        else groups.set(key, { key, name: item.itemName, rows: [item] });
      });
    return [...groups.values()];
  }, [items]);

  // The popup follows its item. When every To Do line of that item has moved,
  // the item no longer exists here and the popup closes by itself.
  const activeTodoItem = useMemo(
    () => (todoItemKey ? todoItemGroups.find((group) => group.key === todoItemKey) ?? null : null),
    [todoItemGroups, todoItemKey],
  );

  // Lines that leave To Do (polling, another device, or a send) drop out of the
  // selection so the popup never counts stale rows.
  useEffect(() => {
    const todoIds = new Set(items.filter((item) => item.status === 'S').map((item) => item.id));
    setSelectedTodoLineIds((current) => {
      const next = current.filter((id) => todoIds.has(id));
      return next.length === current.length ? current : next;
    });
  }, [items]);

  // Tapping an item name opens its order list. Tapping one order line opens the
  // same list with that order already ticked.
  const openTodoItem = (key: string, lineId?: string) => {
    setTodoItemKey(key);
    setSelectedTodoLineIds(lineId ? [lineId] : []);
  };

  const closeTodoItem = () => {
    if (isBulkTodoMoving) return;
    setTodoItemKey(null);
    setSelectedTodoLineIds([]);
  };

  // ── Severity popup ──────────────────────────────────────────────────────
  // A pill is only a shortcut into its own list: pressing RED / AMBER / NORMAL
  // opens that column's items of exactly that level. The board behind it never
  // re-sorts — it stays order-wise, exactly as it was.
  const severityBuckets = severityBucketsFor(items, 'S', now, waitingConfig);
  const severityBucketsProgress = severityBucketsFor(items, 'P', now, waitingConfig);

  const openSeverityCard = (status: 'S' | 'P', level: AlertLevel) => {
    const groups = (status === 'S' ? severityBuckets : severityBucketsProgress)[level];
    if (!groups.length) {
      AppAlert.alert(`No ${level.toUpperCase()} items`, `This ${status === 'S' ? 'To Do' : 'In Progress'} column has no ${level} items right now.`);
      return;
    }
    setSeveritySheet({ status, level });
    setSeveritySelectedIds([]);
  };

  const closeSeveritySheet = (force = false) => {
    if (isBulkTodoMoving && !force) return;
    setSeveritySheet(null);
    setSeveritySelectedIds([]);
  };

  const toggleSeverityLine = (item: KdsItem) => {
    setSeveritySelectedIds((current) => (current.includes(item.id)
      ? current.filter((id) => id !== item.id)
      : [...current, item.id]));
  };

  const toggleSeverityGroup = (rows: KdsItem[]) => {
    const ids = rows.map((row) => row.id);
    setSeveritySelectedIds((current) => {
      const allSelected = ids.every((id) => current.includes(id));
      return allSelected ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])];
    });
  };

  // In Progress card: the selected lines are finished in one request each.
  const sendSeverityLinesToDone = async (lines: KdsItem[]) => {
    if (lines.length === 0 || isBulkTodoMoving || updatingItemId || updatingOrderId) return;
    const before = items;
    const sentIds = new Set(lines.map((item) => item.id));
    const finishedAt = new Date().toISOString();
    const uniqueSelections = [...new Map(lines.map((item) => [
      `${item.orderNo}|${item.itemCode}|${item.type}|${item.tableNo}|${item.invoiceNo}`,
      item,
    ])).values()];

    setIsBulkTodoMoving(true);
    setUpdatingItemId('severity-card-done');
    setItems((current) => current.map((item) => (
      sentIds.has(item.id) ? { ...item, status: 'D', proDone: finishedAt } : item
    )));
    try {
      const results = await Promise.all(uniqueSelections.map((item) => apiClient.updateKdsOrderItemStatus({
        orderNo: item.orderNo,
        itemCode: item.itemCode,
        type: item.type,
        tableNo: item.tableNo,
        invoiceNo: item.invoiceNo,
        status: 'D',
      })));
      const failed = results.find((response) => !response.ok || !response.data?.ok);
      if (failed) throw new Error(failed.data?.message || 'One or more items could not be moved.');
      closeSeveritySheet(true);
      await loadOrders('background');
    } catch (error) {
      console.log('[KDS] Severity card move to done failed', error);
      setItems(before);
      await loadOrders('background');
      AppAlert.alert('Items not moved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setUpdatingItemId(null);
      setIsBulkTodoMoving(false);
    }
  };

  // Exactly the same move the item popup performs; the card popup then closes
  // itself the way the item popup does.
  const moveSeverityLines = (lines: KdsItem[]) => {
    if (severitySheet?.status === 'P') {
      void sendSeverityLinesToDone(lines);
      return;
    }
    void sendTodoLinesToInProgress(lines).then(() => closeSeveritySheet(true));
  };

  const toggleTodoLine = (item: KdsItem) => {
    setSelectedTodoLineIds((current) => (current.includes(item.id)
      ? current.filter((id) => id !== item.id)
      : [...current, item.id]));
  };

  const toggleTodoGroupAll = (rows: KdsItem[]) => {
    const ids = rows.map((row) => row.id);
    setSelectedTodoLineIds((current) => {
      const allSelected = ids.every((id) => current.includes(id));
      return allSelected
        ? current.filter((id) => !ids.includes(id))
        : [...new Set([...current, ...ids])];
    });
  };

  // Same request shape as the existing bulk To-Do move: one call per physical
  // KOT/BOT line, optimistic UI, full revert on failure.
  const sendTodoLinesToInProgress = async (lines: KdsItem[]) => {
    if (lines.length === 0 || isBulkTodoMoving || updatingItemId || updatingOrderId) return;
    const before = items;
    const sentIds = new Set(lines.map((item) => item.id));
    const startedAt = new Date().toISOString();
    const uniqueSelections = [...new Map(lines.map((item) => [
      `${item.orderNo}|${item.itemCode}|${item.type}|${item.tableNo}|${item.invoiceNo}`,
      item,
    ])).values()];

    setIsBulkTodoMoving(true);
    setUpdatingItemId('todo-line-send');
    setItems((current) => current.map((item) => (
      sentIds.has(item.id) ? { ...item, status: 'P', proStarted: startedAt } : item
    )));
    try {
      const results = await Promise.all(uniqueSelections.map((item) => apiClient.updateKdsOrderItemStatus({
        orderNo: item.orderNo,
        itemCode: item.itemCode,
        type: item.type,
        tableNo: item.tableNo,
        invoiceNo: item.invoiceNo,
        status: 'P',
      })));
      const failed = results.find((response) => !response.ok || !response.data?.ok);
      if (failed) throw new Error(failed.data?.message || 'One or more items could not be moved.');
      setSelectedTodoLineIds([]);
      setTodoItemKey(null);
      await loadOrders('background');
    } catch (error) {
      console.log('[KDS] To-Do line send failed', error);
      setItems(before);
      await loadOrders('background');
      AppAlert.alert('Items not moved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setUpdatingItemId(null);
      setIsBulkTodoMoving(false);
    }
  };

  const openTodoBulkMove = (item: KdsItem) => {
    setBulkTodoItemKey(todoItemKeyFor(item));
    setBulkTodoItemName(item.itemName);
    // The held row is selected by default; staff can tick any additional orders.
    setBulkSelectedTodoIds([item.id]);
  };

  const closeTodoBulkMove = (force = false) => {
    if (isBulkTodoMoving && !force) return;
    setBulkTodoItemKey(null);
    setBulkTodoItemName('');
    setBulkSelectedTodoIds([]);
  };

  const toggleBulkTodoItem = (itemId: string) => {
    if (isBulkTodoMoving) return;
    setBulkSelectedTodoIds((current) => current.includes(itemId)
      ? current.filter((id) => id !== itemId)
      : [...current, itemId]);
  };

  const toggleBulkTodoAll = () => {
    if (isBulkTodoMoving) return;
    setBulkSelectedTodoIds(bulkTodoAllSelected ? [] : bulkTodoItems.map((item) => item.id));
  };

  const moveBulkTodoItemsToInProgress = async () => {
    if (isBulkTodoMoving || updatingItemId || updatingOrderId) return;
    const selected = bulkTodoItems.filter((item) => bulkSelectedTodoIds.includes(item.id));
    if (selected.length === 0) {
      AppAlert.alert('Select orders', 'Select at least one To-Do order to move into In Progress.');
      return;
    }

    const before = items;
    const selectedIds = new Set(selected.map((item) => item.id));
    const startedAt = new Date().toISOString();
    // One request per physical KOT/BOT line, even if a source view repeated it.
    const uniqueSelections = [...new Map(selected.map((item) => [
      `${item.orderNo}|${item.itemCode}|${item.type}|${item.tableNo}|${item.invoiceNo}`,
      item,
    ])).values()];

    setIsBulkTodoMoving(true);
    setUpdatingItemId('bulk-todo-move');
    setItems((current) => current.map((item) => (
      selectedIds.has(item.id) ? { ...item, status: 'P', proStarted: startedAt } : item
    )));
    try {
      const results = await Promise.all(uniqueSelections.map((item) => apiClient.updateKdsOrderItemStatus({
        orderNo: item.orderNo,
        itemCode: item.itemCode,
        type: item.type,
        tableNo: item.tableNo,
        invoiceNo: item.invoiceNo,
        status: 'P',
      })));
      const failed = results.find((response) => !response.ok || !response.data?.ok);
      if (failed) throw new Error(failed.data?.message || 'One or more items could not be moved.');
      closeTodoBulkMove(true);
      await loadOrders('background');
    } catch (error) {
      console.log('[KDS] bulk To-Do item move failed', error);
      setItems(before);
      AppAlert.alert('Items not moved', error instanceof Error ? error.message : 'Please try again.');
    } finally {
      setUpdatingItemId(null);
      setIsBulkTodoMoving(false);
    }
  };

  const closeDetails = () => {
    setSelectedOrderKey(null);
    setSelectedItemIds([]);
  };

  const openOrderDetails = (order: KdsOrderGroup) => {
    setSelectedOrderKey(order.id);
    setSelectedItemIds([]);
  };

  const openItemAction = (item: KdsItem) => {
    setSelectedOrderKey(orderKeyFor(item));
    setSelectedItemIds([item.id]);
  };

  // Search is a rapid To-Do → In Progress workflow. Keep the query intact so
  // the remaining matching rows stay visible and staff can tap the next one.
  const moveSearchItemToInProgress = (item: KdsItem) => {
    void moveItemToStatus(item, 'P');
  };

  const modalItems = selectedOrder?.items ?? [];
  const selectedModalItems = modalItems.filter((item) => selectedItemIds.includes(item.id));
  const allModalItemsSelected = modalItems.length > 0 && modalItems.every((item) => selectedItemIds.includes(item.id));
  const canMoveNext = selectedModalItems.some((item) => nextStatus(item.status));
  const canRevert = selectedModalItems.some((item) => previousStatus(item.status));
  const selectedStatusSet = [...new Set(selectedModalItems.map((item) => item.status))];
  const nextButtonText = selectedStatusSet.length === 1
    ? (selectedStatusSet[0] === 'S' ? 'Move to In Progress' : selectedStatusSet[0] === 'P' ? 'Move to Ready' : 'Already Ready')
    : 'Move Next';
  const revertButtonText = selectedStatusSet.length === 1
    ? (selectedStatusSet[0] === 'D' ? 'Revert to In Progress' : selectedStatusSet[0] === 'P' ? 'Revert to New' : 'Already New')
    : 'Revert Selected';

  const toggleSelectedItem = (itemId: string) => {
    setSelectedItemIds((current) => current.includes(itemId)
      ? current.filter((id) => id !== itemId)
      : [...current, itemId]);
  };

  const toggleSelectAll = () => {
    setSelectedItemIds(allModalItemsSelected ? [] : modalItems.map((item) => item.id));
  };

  const moveSelectedItems = async (direction: 'next' | 'previous') => {
    if (!selectedOrder || isSelectionUpdating || updatingItemId || updatingOrderId) return;
    const statusFor = direction === 'next' ? nextStatus : previousStatus;
    const targets = selectedModalItems
      .map((item) => ({ item, target: statusFor(item.status) }))
      .filter((value): value is { item: KdsItem; target: KdsStatus } => Boolean(value.target));
    if (targets.length === 0) {
      AppAlert.alert(
        direction === 'next' ? 'Already at final stage' : 'Already at first stage',
        direction === 'next'
          ? 'Done / Ready items cannot move to another next stage.'
          : 'New items cannot be reverted further.',
      );
      return;
    }

    // Duplicate view rows can point to one physical KOT/BOT line. Send each
    // database identity only once, while retaining an optimistic update for
    // every matching rendered row.
    const uniqueTargets = [...new Map(targets.map(({ item, target }) => [
      `${item.orderNo}|${item.itemCode}|${item.type}|${item.tableNo}|${item.invoiceNo}|${target}`,
      { item, target },
    ])).values()];
    const before = items;
    const optimisticStatusById = new Map(targets.map(({ item, target }) => [item.id, target]));
    setIsSelectionUpdating(true);
    setUpdatingOrderId(selectedOrder.id);
    setItems((current) => current.map((item) => ({
      ...item,
      status: optimisticStatusById.get(item.id) ?? item.status,
    })));

    try {
      const results = await Promise.all(uniqueTargets.map(({ item, target }) => (
        apiClient.updateKdsOrderItemStatus({
          orderNo: item.orderNo,
          itemCode: item.itemCode,
          type: item.type,
          tableNo: item.tableNo,
          invoiceNo: item.invoiceNo,
          status: target,
        })
      )));
      const failed = results.find((response) => !response.ok || !response.data?.ok);
      if (failed) throw new Error(failed.data?.message || 'One or more selected item statuses could not be saved.');
      setSelectedItemIds([]);
      // The move is what the supervisor opened the popup for, so close it as
      // soon as the server confirms — no extra tap. The board behind it has
      // already been updated optimistically and is refreshed just below.
      setSelectedOrderKey(null);
      await loadOrders('background');
    } catch (error) {
      console.log('[KDS] selected status update failed', error);
      // At least one request may have reached SQL before another failed. A
      // refresh restores the authoritative state instead of showing stale UI.
      setItems(before);
      await loadOrders('background');
      AppAlert.alert('Selected items not fully saved', error instanceof Error ? error.message : 'Please refresh and try again.');
    } finally {
      setUpdatingOrderId(null);
      setIsSelectionUpdating(false);
    }
  };

  return (
    <KdsUiContext.Provider value={kdsUi}>
      <SafeAreaView style={styles.screen}>
        <StatusBar barStyle={kdsIsDark ? 'light-content' : 'dark-content'} backgroundColor={OperationalColors.canvas} />
      <View
        style={[
          styles.header,
          {
            minHeight: layout.headerMinHeight,
            paddingTop: layout.headerPaddingTop,
            paddingBottom: layout.headerPaddingBottom,
            paddingLeft: Math.max(layout.paddingLeft, Math.round(14 * uiScale)),
            paddingRight: Math.max(layout.paddingRight, Math.round(14 * uiScale)),
          },
        ]}
      >
        <View style={styles.headerCopy}>
          {layout.showEyebrow ? (
            <Text style={styles.headerEyebrow}>LIVE {displayName} QUEUE</Text>
          ) : null}
          <Text style={styles.headerTitle}>{stationName} Display</Text>
          <View style={styles.headerDateRow}>
            <Ionicons name="calendar-outline" size={iconSize(12)} color={OperationalColors.muted} />
            <Text style={styles.headerDateText}>
              {businessDate ? `BUSINESS DATE ${formatBusinessDate(businessDate)}` : 'BUSINESS DATE —'}
            </Text>
          </View>
        </View>
        {/* Statistics dashboard: a separate read-only screen, so the live board
            itself keeps polling untouched. The older day-end report button was
            removed — the dashboard covers it with its date presets. */}
        <TouchableOpacity
          style={styles.dashboardButton}
          onPress={() => router.push({ pathname: '/Screens/kds-dashboard', params: { type: kdsQueueType } })}
          accessibilityRole="button"
          accessibilityLabel={`Open the ${stationName.toLowerCase()} performance dashboard`}
        >
          <Ionicons name="stats-chart-outline" size={iconSize(20)} color={OperationalColors.primary} />
        </TouchableOpacity>
        {/* Screen-scoped mute. Tapping it silences new-order bells for as long
            as this board is on screen; leaving the screen turns the sound back
            on by itself, so an order can never be missed. */}
        <TouchableOpacity
          style={[
            styles.refreshButton,
            styles.soundButton,
            layout.compactChrome && styles.soundButtonCompact,
            isSoundMutedHere && styles.soundButtonMuted,
          ]}
          onPress={toggleSoundMute}
          onLongPress={() => void playNewOrderAlert({ force: true })}
          delayLongPress={600}
          accessibilityRole="button"
          accessibilityState={{ selected: isSoundMutedHere }}
          accessibilityLabel={isSoundMutedHere
            ? 'Sound is muted on this screen. Turn the new order alert back on'
            : 'Mute the new order alert on this screen only'}
        >
          <Ionicons
            name={isSoundMutedHere ? 'volume-mute' : 'volume-high'}
            size={iconSize(20)}
            color={isSoundMutedHere ? OperationalColors.primary : OperationalColors.primary}
          />
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.refreshButton}
          onPress={() => void loadOrders('manual')}
          disabled={isRefreshing || isLoading}
          accessibilityRole="button"
          accessibilityLabel={`Refresh the latest ${stationName.toLowerCase()} orders from the database`}
        >
          {isRefreshing ? <ActivityIndicator size="small" color={OperationalColors.primary} /> : <Ionicons name="refresh" size={iconSize(20)} color={OperationalColors.primary} />}
        </TouchableOpacity>
        {isKitchenDisplay ? (
          <TouchableOpacity
            style={styles.unavailableButton}
            onPress={() => router.push('/Screens/kds-unavailable')}
            accessibilityRole="button"
            accessibilityLabel="Open unavailable items"
          >
            <Ionicons name="close-circle-outline" size={iconSize(18)} color={OperationalColors.primary} />
            <Text style={styles.unavailableButtonText}>Unavailable</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {/* Unmistakable feedback: the board shows, in words, that the alarm is
          silenced here — a steward should never have to guess. */}
      {isSoundMutedHere ? (
        <View style={styles.mutedBanner}>
          <Ionicons name="volume-mute" size={iconSize(14)} color={COLORS.white} />
          <Text style={styles.mutedBannerText}>SOUND OFF ON THIS SCREEN — leaving this screen turns it back on</Text>
          <TouchableOpacity
            onPress={toggleSoundMute}
            style={styles.mutedBannerAction}
            accessibilityRole="button"
            accessibilityLabel="Turn the new order alarm back on"
          >
            <Text style={styles.mutedBannerActionText}>TURN ON</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <View
        style={[
          styles.queueFilter,
          {
            paddingVertical: layout.filterPaddingVertical,
            paddingLeft: Math.max(layout.paddingLeft, Math.round(11 * uiScale)),
            paddingRight: Math.max(layout.paddingRight, Math.round(11 * uiScale)),
          },
        ]}
      >
        <View style={styles.searchRow}>
          <View style={styles.searchControls}>
          <View style={[styles.searchBox, styles.searchBoxFlex]}>
            <Ionicons name="search-outline" size={iconSize(18)} color={COLORS.textMuted} />
            <TextInput
              style={styles.searchInput}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="Search To-Do by item name or item ID"
              placeholderTextColor={OperationalColors.muted}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              accessibilityLabel="Search To Do items by item name or item ID"
            />
            {searchQuery ? (
              <TouchableOpacity
                onPress={() => setSearchQuery('')}
                style={styles.clearSearchButton}
                accessibilityRole="button"
                accessibilityLabel="Clear To Do item search"
              >
                <Ionicons name="close-circle" size={iconSize(18)} color={COLORS.textMuted} />
              </TouchableOpacity>
            ) : null}
          </View>

          <TouchableOpacity
            style={[styles.todoViewToggle, todoViewMode === 'item' && styles.todoViewToggleActive]}
            onPress={() => {
              setTodoViewMode((current) => (current === 'order' ? 'item' : 'order'));
              setSelectedTodoLineIds([]);
            }}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityState={{ selected: todoViewMode === 'item' }}
            accessibilityLabel={todoViewMode === 'item' ? 'Switch To Do to order view' : 'Switch To Do to item view'}
          >
            <Ionicons
              name={todoViewMode === 'item' ? 'list-outline' : 'apps-outline'}
              size={iconSize(15)}
              color={todoViewMode === 'item' ? COLORS.white : COLORS.navy}
            />
            <Text style={[styles.todoViewToggleText, todoViewMode === 'item' && styles.todoViewToggleTextActive]}>
              {todoViewMode === 'item' ? 'ORDER VIEW' : 'ITEM VIEW'}
            </Text>
          </TouchableOpacity>
          </View>

          {hasTodoSearch ? (
            <View style={[styles.searchDropdown, { height: searchDropdownHeight }]}>
              <View style={styles.searchDropdownHeader}>
                <View>
                  <Text style={styles.searchDropdownTitle}>TO-DO SEARCH RESULTS</Text>
                  <Text style={styles.searchDropdownHint}>Tap an item to move it directly to In Progress</Text>
                </View>
                <View style={styles.searchResultCount}><Text style={styles.searchResultCountText}>{todoSearchResults.length}</Text></View>
              </View>
              <FlatList
                data={todoSearchResults}
                keyExtractor={(item) => `todo-search-${item.id}`}
                renderItem={({ item }) => (
                  <TodoSearchResult
                    item={item}
                    disabled={Boolean(updatingItemId) || Boolean(updatingOrderId)}
                    onPress={moveSearchItemToInProgress}
                  />
                )}
                style={[styles.searchDropdownList, { height: searchListHeight }]}
                contentContainerStyle={styles.searchDropdownContent}
                keyboardShouldPersistTaps="always"
                nestedScrollEnabled
                scrollEnabled
                scrollEventThrottle={16}
                removeClippedSubviews={false}
                showsVerticalScrollIndicator
                ListEmptyComponent={(
                  <View style={styles.searchNoResults}>
                    <Ionicons name="search-outline" size={iconSize(22)} color={OperationalColors.muted} />
                    <Text style={styles.searchNoResultsText}>No To-Do item matches “{searchQuery.trim()}”</Text>
                  </View>
                )}
              />
            </View>
          ) : null}
        </View>

      </View>

      <View
        style={[
          styles.summaryHeader,
          layout.compactChrome && {
            marginTop: Math.round(5 * uiScale),
            marginBottom: Math.round(5 * uiScale),
            paddingVertical: layout.summaryPaddingVertical,
          },
        ]}
        pointerEvents={hasTodoSearch ? 'none' : 'auto'}
      >
        <SeveritySummary
          title="TO DO"
          titleColor={COLORS.todo}
          summary={todoSummary}
          onPressSeverity={(level) => openSeverityCard('S', level)}
        />
        <View style={styles.summaryDivider} />
        <SeveritySummary
          title="IN PROGRESS"
          summary={inProgressSummary}
          onPressSeverity={(level) => openSeverityCard('P', level)}
        />
      </View>

      {/* While the search dropdown is open, underlying card ScrollViews must
          not capture a vertical swipe intended for the result list. */}
      <View
        style={[
          styles.board,
          {
            paddingHorizontal: Math.max(layout.paddingLeft, layout.boardPadding),
            paddingRight: Math.max(layout.paddingRight, layout.boardPadding),
            paddingBottom: layout.boardPadding,
          },
        ]}
        pointerEvents={hasTodoSearch ? 'none' : 'auto'}
      >
        {COLUMNS.map((column) => {
          // Search is rendered in its own overlay and never changes the board
          // below it: all To-Do, In Progress, and Done cards stay in place.
          const groups = groupsFor(column.id);
          const itemCount = groups.reduce((total, group) => total + group.items.length, 0);
          // Item view applies to the To Do column only.
          const useItemLayout = column.id === 'S' && todoViewMode === 'item';
          return (
            <View key={column.id} style={styles.column}>
              <View
                style={[
                  styles.columnHeader,
                  { borderBottomColor: `${column.color}45`, minHeight: layout.columnHeaderMinHeight },
                ]}
              >
                <View style={[styles.columnIcon, { backgroundColor: kdsColour(`${column.color}20`, 'backgroundColor', kdsIsDark, OperationalColors) }]}><Ionicons name={column.icon} size={iconSize(16)} color={column.color} /></View>
                <View style={styles.columnTitleBlock}>
                  <Text style={[styles.columnTitle, { color: kdsColour(column.color, 'color', kdsIsDark, OperationalColors) }]}>{column.title}</Text>
                  {/* The DONE column states the window it is showing, so nobody
                      has to guess how far back the finished list goes. */}
                  {column.id === 'D' ? (
                    <Text style={styles.columnSubtitle}>LAST {doneWindow.short}</Text>
                  ) : null}
                </View>
                <View style={[styles.columnCount, { backgroundColor: kdsColour(column.color, 'backgroundColor', kdsIsDark, OperationalColors) }]}><Text style={styles.columnCountText}>{itemCount}</Text></View>
              </View>
              {isLoading && items.length === 0 ? (
                <View style={styles.loadingColumn}><ActivityIndicator color={column.color} /><Text style={styles.emptyColumnText}>Loading…</Text></View>
              ) : (
                <ScrollView style={styles.columnScroll} contentContainerStyle={styles.columnContent} showsVerticalScrollIndicator={false} nestedScrollEnabled>
                  {(useItemLayout ? todoItemGroups.length === 0 : groups.length === 0) ? (
                    <View style={styles.emptyColumn}><Ionicons name={isKitchenDisplay ? 'restaurant-outline' : 'wine-outline'} size={iconSize(22)} color={OperationalColors.border} /><Text style={styles.emptyColumnText}>No {stationName} items</Text></View>
                  ) : useItemLayout ? todoItemGroups.map((group) => (
                    <TodoItemGroup
                      key={`todo-item-${group.key}`}
                      name={group.name}
                      rows={group.rows}
                      now={now}
                      waitingConfig={waitingConfig}
                      disabled={Boolean(updatingItemId) || Boolean(updatingOrderId)}
                      onOpenItem={() => openTodoItem(group.key)}
                      onOpenLine={(item) => openTodoItem(group.key, item.id)}
                    />
                  )) : groups.map((order) => (
                    <OrderGroup
                      key={`${column.id}-${order.id}`}
                      order={order}
                      status={column.id}
                      now={now}
                      waitingConfig={waitingConfig}
                      updatingItemId={updatingItemId}
                      updatingOrderId={updatingOrderId}
                      onItemPress={(item) => openItemAction(item)}
                      onTodoItemLongPress={openTodoBulkMove}
                      queueMoreQuantityForItem={queueMoreQuantityForItem}
                      onShowDetails={(order) => openOrderDetails(order)}
                    />
                  ))}
                </ScrollView>
              )}
            </View>
          );
        })}
      </View>

      {/* Item view popup: lists the orders of one item. Ticked orders move to In Progress. */}
      <TodoItemSheet
        visible={Boolean(activeTodoItem)}
        name={activeTodoItem?.name ?? ''}
        code={activeTodoItem?.rows[0]?.itemCode ?? ''}
        rows={activeTodoItem?.rows ?? []}
        selectedIds={selectedTodoLineIds}
        now={now}
        busy={isBulkTodoMoving || Boolean(updatingItemId) || Boolean(updatingOrderId)}
        isMoving={isBulkTodoMoving}
        onClose={closeTodoItem}
        onToggleLine={toggleTodoLine}
        onToggleAll={toggleTodoGroupAll}
        onMove={(lines) => void sendTodoLinesToInProgress(lines)}
      />

      {/* Pill popup: the RED / AMBER / NORMAL items of that column. Its lines
          move exactly like the To-Do item popup moves them. */}
      <SeverityCardSheet
        visible={Boolean(severitySheet)}
        status={severitySheet?.status ?? 'S'}
        level={severitySheet?.level ?? 'red'}
        groups={severitySheet
          ? (severitySheet.status === 'S' ? severityBuckets : severityBucketsProgress)[severitySheet.level]
          : []}
        selectedIds={severitySelectedIds}
        now={now}
        busy={isBulkTodoMoving || Boolean(updatingItemId) || Boolean(updatingOrderId)}
        isMoving={isBulkTodoMoving}
        onClose={() => closeSeveritySheet()}
        onToggleLine={toggleSeverityLine}
        onToggleGroup={toggleSeverityGroup}
        onToggleAll={() => toggleSeverityGroup(severitySheet
          ? (severitySheet.status === 'S' ? severityBuckets : severityBucketsProgress)[severitySheet.level]
            .reduce<KdsItem[]>((all, group) => all.concat(group.rows), [])
          : [])}
        onMove={moveSeverityLines}
      />

      {/* Hold a To-Do item to select matching items across all To-Do orders. */}
      <Modal
        transparent
        animationType="slide"
        visible={Boolean(bulkTodoItemKey)}
        onRequestClose={() => closeTodoBulkMove()}
      >
        <View style={styles.bulkTodoOverlay}>
          <View
            style={[
              styles.bulkTodoSheet,
              {
                maxHeight: layout.sheetMaxHeight,
                ...(layout.sheetMaxWidth ? { maxWidth: layout.sheetMaxWidth } : null),
              },
            ]}
          >
            <View style={styles.bulkTodoHeader}>
              <View style={styles.bulkTodoHeaderCopy}>
                <Text style={styles.bulkTodoEyebrow}>TO-DO BULK MOVE</Text>
                <Text style={styles.bulkTodoTitle} numberOfLines={2}>{bulkTodoItemName}</Text>
                <Text style={styles.bulkTodoHint}>Select matching orders, then move them directly to In Progress.</Text>
              </View>
              <TouchableOpacity
                style={styles.closeDetails}
                onPress={() => closeTodoBulkMove()}
                disabled={isBulkTodoMoving}
                accessibilityLabel="Close matching To Do orders"
              >
                <Ionicons name="close" size={iconSize(21)} color={COLORS.navy} />
              </TouchableOpacity>
            </View>

            <TouchableOpacity
              style={styles.bulkSelectAllButton}
              onPress={toggleBulkTodoAll}
              disabled={isBulkTodoMoving || bulkTodoItems.length === 0}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: bulkTodoAllSelected }}
              accessibilityLabel={bulkTodoAllSelected ? 'Clear all matching To Do orders' : 'Select all matching To Do orders'}
            >
              <Ionicons name={bulkTodoAllSelected ? 'checkbox' : 'square-outline'} size={iconSize(19)} color={COLORS.blue} />
              <Text style={styles.bulkSelectAllText}>{bulkTodoAllSelected ? 'Clear all' : 'Select all'} ({bulkTodoItems.length})</Text>
              <View style={styles.bulkTotalChip}>
                <Text style={styles.bulkTotalChipText}>ALL QTY {bulkTotalQuantity}</Text>
              </View>
            </TouchableOpacity>

            {/* Live total of the ticked orders, so the quantity is known before sending. */}
            <View style={[styles.bulkSelectionBar, bulkSelectedItems.length > 0 && styles.bulkSelectionBarActive]}>
              <Ionicons name="layers-outline" size={iconSize(14)} color={COLORS.blue} />
              <Text style={styles.bulkSelectionText}>
                {bulkSelectedItems.length === 0
                  ? 'Nothing selected yet'
                  : `${bulkSelectedItems.length} order${bulkSelectedItems.length === 1 ? '' : 's'} selected`}
              </Text>
              <View style={styles.bulkSelectionQty}>
                <Text style={styles.bulkSelectionQtyLabel}>TOTAL QTY</Text>
                <Text style={styles.bulkSelectionQtyValue}>{bulkSelectedQuantity}</Text>
              </View>
            </View>

            <ScrollView style={styles.bulkTodoList} contentContainerStyle={styles.bulkTodoListContent} showsVerticalScrollIndicator={false}>
              {bulkTodoItems.map((item) => {
                const checked = bulkSelectedTodoIds.includes(item.id);
                return (
                  <TouchableOpacity
                    key={item.id}
                    style={[styles.bulkTodoRow, checked && styles.bulkTodoRowSelected]}
                    onPress={() => toggleBulkTodoItem(item.id)}
                    disabled={isBulkTodoMoving}
                    activeOpacity={0.76}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    accessibilityLabel={`Order ${item.orderNo}, table ${item.tableNo || 'not assigned'}, quantity ${item.quantity}`}
                  >
                    <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={iconSize(23)} color={checked ? COLORS.blue : COLORS.textMuted} />
                    <View style={styles.bulkTodoOrderCopy}>
                      <View style={styles.bulkTodoOrderTopLine}>
                        <Text style={styles.bulkTodoOrderNo}>ORDER {item.orderNo}</Text>
                        <Text style={styles.bulkTodoTable}>TABLE {item.tableNo || '—'}</Text>
                      </View>
                      <Text style={styles.bulkTodoQuantity}>Quantity: {item.quantity}</Text>
                      <Text style={styles.bulkTodoRemark} numberOfLines={2}>Note: {item.remarks || 'No remark'}</Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <TouchableOpacity
              style={[styles.bulkMoveButton, (bulkSelectedTodoIds.length === 0 || isBulkTodoMoving) && styles.modalActionDisabled]}
              onPress={() => void moveBulkTodoItemsToInProgress()}
              disabled={bulkSelectedTodoIds.length === 0 || isBulkTodoMoving}
              accessibilityRole="button"
              accessibilityLabel="Move selected matching To Do items to In Progress"
            >
              {isBulkTodoMoving ? <ActivityIndicator size="small" color={COLORS.white} /> : <Ionicons name="play-forward" size={iconSize(18)} color={COLORS.white} />}
              <Text style={styles.bulkMoveButtonText}>
                Move {bulkSelectedTodoIds.length}{bulkSelectedQuantity > 0 ? ` (${bulkSelectedQuantity} qty)` : ''} to In Progress
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      <Modal
        transparent
        animationType="slide"
        visible={Boolean(selectedOrder)}
        onRequestClose={closeDetails}
      >
        <View style={styles.detailsOverlay}>
          <View
            style={[
              styles.detailsSheet,
              {
                maxHeight: layout.sheetMaxHeight,
                ...(layout.sheetMaxWidth ? { maxWidth: layout.sheetMaxWidth } : null),
              },
            ]}
          >
            <View style={styles.detailsHeader}>
              <View style={styles.detailsHeaderCopy}>
                <Text style={styles.detailsEyebrow}>{selectedItemIds.length === 1 ? 'ITEM ACTION' : `${stationName.toUpperCase()} ORDER DETAILS`}</Text>
                <View style={styles.detailsIdentityRow}>
                  <View style={styles.detailsIdentityBlock}>
                    <Text style={styles.detailsIdentityLabel}>ORDER NUMBER</Text>
                    <Text style={styles.detailsTitle}>{selectedOrder?.orderNo || '—'}</Text>
                  </View>
                  <View style={styles.detailsTableHero}>
                    <Text style={styles.detailsIdentityLabel}>TABLE NUMBER</Text>
                    <Text style={styles.detailsTableNumber}>{selectedOrder?.tableNo || '—'}</Text>
                  </View>
                </View>
                {selectedOrder?.stewardName ? <Text style={styles.detailsSubtitle}>Steward: {selectedOrder.stewardName}</Text> : null}
              </View>
              <TouchableOpacity style={styles.closeDetails} onPress={closeDetails} accessibilityLabel="Close order details">
                <Ionicons name="close" size={iconSize(21)} color={COLORS.navy} />
              </TouchableOpacity>
            </View>

            <View style={styles.detailsOrderFacts}>
              <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>ORDER TYPE</Text><Text style={styles.detailsFactValue}>{selectedOrder?.orderMode || '—'}</Text></View>
              <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>ORDER AGE</Text><Text style={styles.detailsFactValue}>{relativeTime(selectedOrder?.placedTime ?? null, now) || '—'}</Text></View>
              <View style={styles.detailsFact}><Text style={styles.detailsFactLabel}>ITEMS</Text><Text style={styles.detailsFactValue}>{modalItems.length}</Text></View>
            </View>

            <View style={styles.selectionToolbar}>
              <Text style={styles.selectionCount}>{selectedModalItems.length} of {modalItems.length} selected</Text>
              <TouchableOpacity
                style={styles.selectAllButton}
                onPress={toggleSelectAll}
                disabled={isSelectionUpdating}
                accessibilityRole="button"
                accessibilityLabel={allModalItemsSelected ? 'Clear all selected items' : 'Select all items'}
              >
                <Ionicons name={allModalItemsSelected ? 'checkbox' : 'square-outline'} size={iconSize(16)} color={COLORS.blue} />
                <Text style={styles.selectAllText}>{allModalItemsSelected ? 'Clear all' : 'Select all'}</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.detailsHint}>Tap a row to select it. Move Next follows New → In Progress → Ready; Revert moves it back one step.</Text>

            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.detailsList}>
              {modalItems.map((item) => {
                const column = COLUMNS.find((value) => value.id === item.status);
                const checked = selectedItemIds.includes(item.id);
                return (
                  <TouchableOpacity
                    key={item.id}
                    style={[styles.detailsItem, checked && styles.detailsItemSelected]}
                    onPress={() => toggleSelectedItem(item.id)}
                    disabled={isSelectionUpdating}
                    activeOpacity={0.75}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked }}
                    accessibilityLabel={`Select ${item.itemName}`}
                  >
                    <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={iconSize(22)} color={checked ? COLORS.blue : OperationalColors.muted} />
                    <View style={styles.detailsQty}><Text style={styles.detailsQtyText}>{item.quantity}×</Text></View>
                    <View style={styles.detailsItemCopy}>
                      <Text style={styles.detailsItemName}>{item.itemName}</Text>
                      <Text style={styles.detailsItemCode}>{item.itemCode}  ·  {typeLabel(item.type)}  ·  Prep {item.prepDuration || 0} min</Text>
                      {item.remarks ? (
                        <View style={styles.detailsRemarkBanner}>
                          <Ionicons name="chatbox-ellipses-outline" size={iconSize(14)} color="#8A541F" />
                          <Text style={styles.detailsRemarkText}>NOTE: {item.remarks}</Text>
                        </View>
                      ) : <Text style={styles.detailsNoRemark}>No remark</Text>}
                    </View>
                    <View style={[styles.detailsStatus, { backgroundColor: kdsColour(`${column?.color ?? COLORS.todo}20`, 'backgroundColor', kdsIsDark, OperationalColors) }]}>
                      <Text style={[styles.detailsStatusText, { color: kdsColour(column?.color ?? COLORS.todo, 'color', kdsIsDark, OperationalColors) }]}>{column?.title ?? 'TO DO'}</Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <View style={styles.modalActions}>
              <TouchableOpacity
                style={[styles.modalActionButton, styles.revertButton, (!canRevert || isSelectionUpdating) && styles.modalActionDisabled]}
                onPress={() => void moveSelectedItems('previous')}
                disabled={!canRevert || isSelectionUpdating}
                accessibilityRole="button"
                accessibilityLabel="Revert selected items by one kitchen stage"
              >
                {isSelectionUpdating ? <ActivityIndicator size="small" color={COLORS.navy} /> : <Ionicons name="arrow-undo-outline" size={iconSize(17)} color={COLORS.navy} />}
                <Text style={styles.revertButtonText}>{revertButtonText}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalActionButton, styles.nextButton, (!canMoveNext || isSelectionUpdating) && styles.modalActionDisabled]}
                onPress={() => void moveSelectedItems('next')}
                disabled={!canMoveNext || isSelectionUpdating}
                accessibilityRole="button"
                accessibilityLabel="Move selected items to their next kitchen stage"
              >
                {isSelectionUpdating ? <ActivityIndicator size="small" color={COLORS.white} /> : <Ionicons name="arrow-forward-outline" size={iconSize(17)} color={COLORS.white} />}
                <Text style={styles.nextButtonText}>{nextButtonText}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
      </SafeAreaView>
    </KdsUiContext.Provider>
  );
}

/** Kitchen Display System: permanently bound to Kitchen/KOT data. */
export default function KDSHomeScreen() {
  const { colors: OperationalColors, isDark: kdsIsDark } = useAuthTheme();
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, OperationalColors, kdsIsDark);

  return <KdsDisplayScreen stationType="K" />;
}

const create_baseStyles = (COLORS: typeof LIGHT_KDS_COLORS, OperationalColors: AuthColors, dark: boolean) => StyleSheet.create(kdsStyles({
  screen: { flex: 1, backgroundColor: COLORS.background },
  header: { minHeight: 112, paddingHorizontal: 14, paddingBottom: 17, flexDirection: 'row', alignItems: 'center', backgroundColor: OperationalColors.canvas },
  headerCopy: { flex: 1, minWidth: 0, paddingRight: 7 },
  headerEyebrow: { color: OperationalColors.muted, fontSize: 9, fontWeight: '900', letterSpacing: 0.9 },
  headerTitle: { color: OperationalColors.text, fontSize: 22, fontWeight: '900', marginTop: 3 },
  headerSub: { color: OperationalColors.muted, fontSize: 10, lineHeight: 15, marginTop: 3 },
  headerDateRow: { marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 5 },
  headerDateText: { color: OperationalColors.muted, fontSize: 10, fontWeight: '900', letterSpacing: 0.7 },
  dashboardButton: { width: 40, height: 40, marginRight: 7, justifyContent: 'center', alignItems: 'center', borderRadius: 13, backgroundColor: OperationalColors.surfaceAlt, borderWidth: 1, borderColor: OperationalColors.border },
  refreshButton: { width: 40, height: 40, marginRight: 7, justifyContent: 'center', alignItems: 'center', borderRadius: 13, backgroundColor: OperationalColors.surfaceAlt, borderWidth: 1, borderColor: OperationalColors.border },
  // Mute toggle sits beside refresh and is the same target size on every device.
  soundButton: { width: 40, height: 40, marginRight: 7, justifyContent: 'center', alignItems: 'center', borderRadius: 13, backgroundColor: OperationalColors.surfaceAlt, borderWidth: 1, borderColor: OperationalColors.border },
  // Compact phones keep the fourth header action without squeezing the title.
  soundButtonCompact: { width: 34, height: 34, borderRadius: 11, marginRight: 6 },
  soundButtonMuted: { backgroundColor: OperationalColors.accentSoft, borderColor: OperationalColors.accent },
  mutedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    paddingVertical: 7,
    paddingHorizontal: 12,
    backgroundColor: COLORS.danger,
  },
  mutedBannerText: { flex: 1, color: COLORS.white, fontSize: 10, fontWeight: '900', letterSpacing: 0.5 },
  mutedBannerAction: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 7,
    backgroundColor: 'rgba(255,255,255,0.22)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.35)',
  },
  mutedBannerActionText: { color: COLORS.white, fontSize: 9, fontWeight: '900', letterSpacing: 0.6 },
  unavailableButton: { minHeight: 40, paddingHorizontal: 9, gap: 4, borderRadius: 13, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', backgroundColor: OperationalColors.surfaceAlt, borderWidth: 1, borderColor: OperationalColors.border },
  unavailableButtonText: { color: OperationalColors.text, fontSize: 9, fontWeight: '900' },
  queueFilter: { paddingHorizontal: 11, paddingVertical: 8, gap: 8, zIndex: 20, elevation: 20, backgroundColor: COLORS.white, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  searchRow: { width: '100%', position: 'relative', zIndex: 30 },
  searchControls: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  searchBoxFlex: { flex: 1, minWidth: 0 },
  todoViewToggle: { minHeight: 40, paddingHorizontal: 9, gap: 4, borderRadius: 11, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', backgroundColor: OperationalColors.surfaceAlt, borderWidth: 1.5, borderColor: OperationalColors.primary },
  todoViewToggleActive: { backgroundColor: OperationalColors.primary },
  todoViewToggleText: { color: OperationalColors.primary, fontSize: 9, fontWeight: '900', letterSpacing: 0.3 },
  todoViewToggleTextActive: { color: OperationalColors.onPrimary },
  todoGroupHeader: { minHeight: 44, paddingHorizontal: 8, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: OperationalColors.surface, borderBottomWidth: 1, borderBottomColor: OperationalColors.border },
  todoGroupCopy: { flex: 1, minWidth: 0 },
  todoGroupName: { color: OperationalColors.primary, fontSize: 11, lineHeight: 14, fontWeight: '900' },
  todoGroupMeta: { color: OperationalColors.muted, fontSize: 8, fontWeight: '800', marginTop: 2, letterSpacing: 0.3 },
  todoGroupTotal: { minWidth: 36, height: 26, paddingHorizontal: 6, borderRadius: 8, backgroundColor: '#E9963C', justifyContent: 'center', alignItems: 'center' },
  todoGroupTotalText: { color: OperationalColors.onPrimary, fontSize: 11, fontWeight: '900' },
  todoLineRow: { minHeight: 52, paddingHorizontal: 7, paddingVertical: 6, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: OperationalColors.canvas, borderBottomWidth: 1, borderBottomColor: OperationalColors.onPrimary },
  todoLineMeta: { color: OperationalColors.muted, fontSize: 8, fontWeight: '700', marginTop: 2 },
  searchBox: { minHeight: 40, paddingLeft: 10, paddingRight: 5, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 11, backgroundColor: OperationalColors.surface, borderWidth: 1, borderColor: OperationalColors.border },
  // Typed search text is a touch darker than the rest of the board so it reads
  // clearly, but stays regular weight — bold on a tablet looked heavy.
  searchInput: { flex: 1, minWidth: 0, paddingVertical: 0, color: '#1C1A17', fontSize: 12, fontWeight: '400' },
  clearSearchButton: { width: 30, height: 30, justifyContent: 'center', alignItems: 'center', borderRadius: 15 },
  // A tall, scrollable list deliberately has no result-count cap. Every
  // matching To-Do line remains available by scrolling down this dropdown.
  searchDropdown: { position: 'absolute', top: 46, left: 0, right: 0, zIndex: 40, overflow: 'hidden', borderRadius: 13, backgroundColor: COLORS.white, borderWidth: 1, borderColor: OperationalColors.border, shadowColor: OperationalColors.primary, shadowOffset: { width: 0, height: 6 }, shadowOpacity: 0.22, shadowRadius: 12, elevation: 24 },
  searchDropdownHeader: { minHeight: 47, paddingHorizontal: 10, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderBottomWidth: 1, borderBottomColor: OperationalColors.border, backgroundColor: OperationalColors.surface },
  searchDropdownTitle: { color: COLORS.navy, fontSize: 9, fontWeight: '900', letterSpacing: 0.45 },
  searchDropdownHint: { color: COLORS.textMuted, fontSize: 8, fontWeight: '700', marginTop: 2 },
  searchResultCount: { minWidth: 25, height: 25, paddingHorizontal: 5, justifyContent: 'center', alignItems: 'center', borderRadius: 13, backgroundColor: COLORS.blue },
  searchResultCountText: { color: COLORS.white, fontSize: 10, fontWeight: '900' },
  searchDropdownList: { flex: 1, minHeight: 0 },
  searchDropdownContent: { padding: 7, gap: 6 },
  searchNoResults: { minHeight: 94, padding: 12, alignItems: 'center', justifyContent: 'center' },
  searchNoResultsText: { color: COLORS.textMuted, fontSize: 10, fontWeight: '800', textAlign: 'center', marginTop: 6 },
  // The removed station-lock strip gives this summary room for legible counts.
  // flexShrink: 0 — this strip keeps its own height, so a busy board underneath
  // can never squash it and clip the NORMAL / AMBER / RED pills.
  summaryHeader: { flexShrink: 0, marginHorizontal: 8, marginTop: 8, marginBottom: 7, paddingVertical: 9, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 9, borderRadius: 12, backgroundColor: COLORS.white, borderWidth: 1, borderColor: COLORS.border },
  summaryDivider: { width: 1, height: 52, backgroundColor: COLORS.border },
  severitySummary: { flex: 1, minWidth: 0 },
  severitySummaryTitle: { color: COLORS.navy, fontSize: 10, fontWeight: '900', letterSpacing: 0.45 },
  severityPills: { marginTop: 5, flexDirection: 'row', gap: 4 },
  // The border is always reserved so filled and outlined pills keep exactly the
  // same size; only its colour changes between the two states.
  severityPill: { flex: 1, flexShrink: 0, minWidth: 0, minHeight: 42, paddingHorizontal: 3, paddingVertical: 4, alignItems: 'center', justifyContent: 'center', borderRadius: 7, borderWidth: 1.5, borderColor: 'transparent' },
  severityPillNormal: { backgroundColor: OperationalColors.muted },
  severityPillAmber: { backgroundColor: '#E8A93F' },
  severityPillRed: { backgroundColor: COLORS.danger },
  // count = 0: outline only, the number sits centred in the severity colour.
  severityPillEmptyNormal: { backgroundColor: 'transparent', borderColor: '#C9BEB0' },
  severityPillEmptyAmber: { backgroundColor: 'transparent', borderColor: '#E8A93F' },
  severityPillEmptyRed: { backgroundColor: 'transparent', borderColor: COLORS.danger },
  severityPillTextNormal: { color: '#9C8E7A' },
  severityPillTextAmber: { color: '#B87A16' },
  severityPillTextRed: { color: COLORS.danger },
  severityPillLabel: { color: COLORS.white, fontSize: 6, fontWeight: '900', letterSpacing: 0.2 },
  severityPillCount: { color: COLORS.white, fontSize: 17, lineHeight: 20, fontWeight: '900', marginTop: 1 },
  // Pressing a pill is now a button: the wrapper keeps the blinking row layout,
  // the ring shows which severity card is open.
  severityPillWrap: { flex: 1, minWidth: 0, flexShrink: 0, minHeight: 42, justifyContent: 'center' },
  severityGroupBlock: { marginBottom: 10 },
  severityGroupHead: { minHeight: 46, paddingHorizontal: 8, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 11, borderWidth: 1, borderColor: OperationalColors.accentSoft, backgroundColor: '#FBF5EA', marginBottom: 5 },
  severityGroupHeadOn: { borderColor: COLORS.blue, backgroundColor: '#F6EEDF' },
  severityGroupName: { color: COLORS.navy, fontSize: 11, fontWeight: '900' },
  severityGroupMeta: { color: COLORS.textMuted, fontSize: 8, fontWeight: '900', letterSpacing: 0.3, marginTop: 2 },
  severityGroupLines: { marginLeft: 8, gap: 5 },
  board: { flex: 1, flexDirection: 'row', gap: 7, paddingHorizontal: 7, paddingBottom: 7 },
  column: { flex: 1, minWidth: 0, borderWidth: 1, borderColor: COLORS.border, borderRadius: 14, backgroundColor: OperationalColors.canvas },
  columnHeader: { minHeight: 49, paddingHorizontal: 7, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1 },
  columnIcon: { width: 27, height: 27, justifyContent: 'center', alignItems: 'center', borderRadius: 9, marginRight: 5 },
  columnTitleBlock: { flex: 1, minWidth: 0 },
  columnTitle: { fontSize: 10, fontWeight: '900', letterSpacing: 0.15 },
  columnSubtitle: { color: COLORS.textMuted, fontSize: 7, fontWeight: '900', letterSpacing: 0.4, marginTop: 1 },
  columnCount: { minWidth: 21, height: 21, paddingHorizontal: 4, justifyContent: 'center', alignItems: 'center', borderRadius: 11 },
  columnCountText: { color: COLORS.white, fontSize: 10, fontWeight: '900' },
  columnScroll: { flex: 1 },
  columnContent: { padding: 5, gap: 7, paddingBottom: 20 },
  loadingColumn: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 7 },
  emptyColumn: { alignItems: 'center', paddingTop: 28, paddingHorizontal: 4 },
  emptyColumnText: { color: OperationalColors.muted, fontSize: 10, fontWeight: '700', marginTop: 5, textAlign: 'center' },
  searchResultRow: { padding: 9, gap: 7, borderRadius: 11, backgroundColor: COLORS.white, borderWidth: 1, borderColor: OperationalColors.border, shadowColor: OperationalColors.primary, shadowOffset: { width: 0, height: 1 }, shadowOpacity: 0.06, shadowRadius: 3, elevation: 1 },
  searchResultDisabled: { opacity: 0.6 },
  searchResultTopLine: { flexDirection: 'row', gap: 6 },
  searchResultOrderBlock: { flex: 1, minWidth: 0 },
  searchResultTableBlock: { minWidth: 66, paddingHorizontal: 6, paddingVertical: 4, alignItems: 'center', borderRadius: 7, backgroundColor: COLORS.blueSoft },
  searchResultLabel: { color: COLORS.textMuted, fontSize: 7, fontWeight: '900', letterSpacing: 0.25 },
  searchResultOrder: { color: COLORS.navy, fontSize: 13, fontWeight: '900', marginTop: 2 },
  searchResultTable: { color: COLORS.navy, fontSize: 13, fontWeight: '900', marginTop: 2 },
  searchResultItemLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchResultItemCopy: { flex: 1, minWidth: 0 },
  searchResultItemName: { color: COLORS.text, fontSize: 12, fontWeight: '900' },
  searchResultItemId: { color: COLORS.textMuted, fontSize: 8, fontWeight: '800', marginTop: 2 },
  searchResultQuantity: { minWidth: 38, paddingVertical: 4, alignItems: 'center', borderRadius: 7, backgroundColor: OperationalColors.surfaceAlt },
  searchResultQuantityText: { color: COLORS.blue, fontSize: 14, fontWeight: '900', marginTop: 1 },
  searchResultNote: { minHeight: 26, paddingHorizontal: 6, paddingVertical: 5, flexDirection: 'row', alignItems: 'flex-start', gap: 4, borderRadius: 6, backgroundColor: '#FFF0CF', borderLeftWidth: 3, borderLeftColor: '#E39A2D' },
  searchResultNoteText: { flex: 1, color: '#7A4615', fontSize: 9, lineHeight: 12, fontWeight: '800' },
  searchQuickAction: { minHeight: 28, paddingHorizontal: 8, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 4, borderRadius: 7, backgroundColor: COLORS.blue },
  searchQuickActionText: { color: COLORS.white, fontSize: 9, fontWeight: '900', letterSpacing: 0.2 },
  orderCard: { borderRadius: 11, backgroundColor: COLORS.white, borderWidth: 1, borderColor: OperationalColors.border, shadowColor: OperationalColors.primary, shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.07, shadowRadius: 4, elevation: 2 },
  orderCardAmber: { borderColor: '#E4A13A', backgroundColor: '#FFF8E7' },
  orderCardRed: { borderColor: '#D85A52', backgroundColor: '#FFF2F1' },
  orderHeader: { minHeight: 51, paddingVertical: 7, paddingLeft: 8, paddingRight: 5, flexDirection: 'row', alignItems: 'center', borderBottomWidth: 1, borderBottomColor: OperationalColors.surfaceAlt },
  orderCopy: { flex: 1, minWidth: 0 },
  orderNo: { color: COLORS.navy, fontSize: 11, fontWeight: '900' },
  stewardName: { color: COLORS.textMuted, fontSize: 8, fontWeight: '800', marginTop: 2 },
  tapDetails: { color: COLORS.blue, fontSize: 7, fontWeight: '800', marginTop: 2 },
  tableBadge: { minWidth: 44, minHeight: 42, marginLeft: 5, paddingHorizontal: 4, justifyContent: 'center', alignItems: 'center', borderRadius: 9, backgroundColor: COLORS.blueSoft },
  tableBadgeUpdating: { opacity: 0.62 },
  tableLabel: { color: COLORS.textMuted, fontSize: 6, fontWeight: '900', letterSpacing: 0.25 },
  tableNumber: { maxWidth: 55, color: COLORS.navy, fontSize: 15, fontWeight: '900', marginTop: 1 },
  orderMeta: { paddingHorizontal: 8, paddingVertical: 6, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  orderMetaTextRed: { color: COLORS.danger, fontWeight: '900' },
  orderMetaTextAmber: { color: '#A86B12', fontWeight: '900' },
  preparationTrack: { height: 5, marginHorizontal: 8, marginBottom: 7, borderRadius: 3, overflow: 'hidden', backgroundColor: OperationalColors.surfaceAlt },
  preparationFill: { height: 5, borderRadius: 3, backgroundColor: COLORS.done },
  preparationFillAmber: { backgroundColor: '#E8A93F' },
  preparationFillRed: { backgroundColor: COLORS.danger },
  orderMetaText: { color: COLORS.textMuted, fontSize: 8, fontWeight: '600' },
  orderDot: { width: 3, height: 3, borderRadius: 2, backgroundColor: OperationalColors.muted, marginHorizontal: 2 },
  itemsList: { borderTopWidth: 1, borderTopColor: OperationalColors.surfaceAlt },
  itemRow: { minHeight: 55, paddingHorizontal: 7, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: COLORS.white, borderBottomWidth: 1, borderBottomColor: OperationalColors.onPrimary },
  itemRowAmber: { backgroundColor: '#FFF4D9' },
  itemRowRed: { backgroundColor: '#FFE8E6' },
  itemRowUpdating: { opacity: 0.58 },
  qtyPill: { minWidth: 27, height: 27, paddingHorizontal: 3, justifyContent: 'center', alignItems: 'center', borderRadius: 8, backgroundColor: OperationalColors.surfaceAlt },
  qtyText: { color: COLORS.blue, fontSize: 11, fontWeight: '900' },
  itemCopy: { flex: 1, minWidth: 0 },
  itemName: { color: COLORS.text, fontSize: 10, lineHeight: 13, fontWeight: '800' },
  itemRemark: { color: '#A26B32', fontSize: 8, lineHeight: 11, fontWeight: '600', marginTop: 2 },
  queueAggregateBadge: { alignSelf: 'flex-start', marginTop: 5, paddingHorizontal: 6, paddingVertical: 3, flexDirection: 'row', alignItems: 'center', gap: 3, borderRadius: 6, backgroundColor: OperationalColors.surfaceAlt, borderWidth: 1, borderColor: OperationalColors.border },
  queueAggregateText: { color: COLORS.blue, fontSize: 8, fontWeight: '900' },
  bulkTodoOverlay: { flex: 1, padding: 16, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.5)' },
  bulkTodoSheet: { width: '100%', maxWidth: 650, maxHeight: '86%', padding: 16, borderRadius: 22, backgroundColor: COLORS.white, shadowColor: OperationalColors.primary, shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.24, shadowRadius: 18, elevation: 10 },
  bulkTodoHeader: { flexDirection: 'row', alignItems: 'flex-start' },
  bulkTodoHeaderCopy: { flex: 1, minWidth: 0 },
  bulkTodoEyebrow: { color: COLORS.blue, fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  bulkTodoTitle: { color: COLORS.navy, fontSize: 21, fontWeight: '900', marginTop: 2 },
  bulkTodoHint: { color: COLORS.textMuted, fontSize: 10, lineHeight: 14, marginTop: 4, paddingRight: 8 },
  bulkSelectAllButton: { alignSelf: 'flex-start', minHeight: 33, marginTop: 11, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: 9, backgroundColor: COLORS.blueSoft },
  bulkTotalChip: { marginLeft: 'auto', paddingHorizontal: 7, paddingVertical: 3, borderRadius: 6, backgroundColor: OperationalColors.surfaceAlt },
  bulkTotalChipText: { color: COLORS.textMuted, fontSize: 8.5, fontWeight: '900', letterSpacing: 0.3 },
  bulkSelectionBar: { marginTop: 8, paddingHorizontal: 10, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', gap: 7, borderRadius: 10, backgroundColor: OperationalColors.canvas, borderWidth: 1, borderColor: OperationalColors.border },
  bulkSelectionBarActive: { backgroundColor: OperationalColors.surfaceAlt, borderColor: COLORS.blue },
  bulkSelectionText: { flex: 1, minWidth: 0, color: COLORS.navy, fontSize: 11, fontWeight: '900' },
  bulkSelectionQty: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  bulkSelectionQtyLabel: { color: COLORS.textMuted, fontSize: 8, fontWeight: '900', letterSpacing: 0.3 },
  bulkSelectionQtyValue: { color: COLORS.blue, fontSize: 17, fontWeight: '900' },
  bulkSelectAllText: { color: COLORS.blue, fontSize: 10, fontWeight: '900' },
  bulkTodoList: { marginTop: 10, flexGrow: 0 },
  bulkTodoListContent: { gap: 7, paddingBottom: 8 },
  bulkTodoRow: { minHeight: 70, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 9, borderWidth: 1, borderColor: OperationalColors.border, borderRadius: 12, backgroundColor: OperationalColors.canvas },
  bulkTodoRowSelected: { borderColor: COLORS.blue, backgroundColor: OperationalColors.surfaceAlt },
  bulkTodoOrderCopy: { flex: 1, minWidth: 0 },
  bulkTodoOrderTopLine: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  bulkTodoOrderNo: { flex: 1, color: COLORS.navy, fontSize: 12, fontWeight: '900' },
  bulkTodoTable: { color: COLORS.blue, fontSize: 11, fontWeight: '900' },
  bulkTodoQuantity: { color: COLORS.text, fontSize: 10, fontWeight: '800', marginTop: 3 },
  bulkTodoRemark: { color: COLORS.textMuted, fontSize: 9, lineHeight: 13, marginTop: 2 },
  bulkMoveButton: { minHeight: 44, marginTop: 7, paddingHorizontal: 12, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 6, borderRadius: 12, backgroundColor: COLORS.blue },
  bulkMoveButtonText: { color: COLORS.white, fontSize: 12, fontWeight: '900' },
  detailsOverlay: { flex: 1, padding: 18, justifyContent: 'center', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.5)' },
  detailsSheet: { width: '100%', maxWidth: 680, maxHeight: '88%', padding: 18, borderRadius: 24, backgroundColor: COLORS.white, shadowColor: OperationalColors.primary, shadowOffset: { width: 0, height: 10 }, shadowOpacity: 0.24, shadowRadius: 18, elevation: 10 },
  detailsHeader: { flexDirection: 'row', alignItems: 'flex-start' },
  detailsHeaderCopy: { flex: 1, minWidth: 0 },
  detailsEyebrow: { color: COLORS.blue, fontSize: 10, fontWeight: '900', letterSpacing: 0.8 },
  detailsIdentityRow: { marginTop: 5, flexDirection: 'row', alignItems: 'stretch', gap: 8 },
  detailsIdentityBlock: { flex: 1, minWidth: 0, paddingVertical: 6 },
  detailsIdentityLabel: { color: COLORS.textMuted, fontSize: 8, fontWeight: '900', letterSpacing: 0.4 },
  detailsTitle: { color: COLORS.navy, fontSize: 24, fontWeight: '900', marginTop: 2 },
  // Severity pill around the sheet title. Only the severity sheet uses these;
  // the number that fills them comes from SEVERITY_SHEET_THEME.
  severityTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 3 },
  severityDot: { width: 8, height: 8, borderRadius: 4 },
  severityTitlePill: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 1, borderRadius: 8, borderWidth: 1 },
  severityTitleText: { marginTop: 0 },
  detailsTableHero: { minWidth: 98, paddingHorizontal: 9, paddingVertical: 6, alignItems: 'center', borderRadius: 11, backgroundColor: COLORS.blueSoft, borderWidth: 1, borderColor: OperationalColors.header },
  detailsTableNumber: { color: COLORS.navy, fontSize: 24, fontWeight: '900', marginTop: 2 },
  detailsSubtitle: { color: COLORS.textMuted, fontSize: 11, fontWeight: '700', marginTop: 3 },
  closeDetails: { width: 36, height: 36, marginLeft: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 12, backgroundColor: OperationalColors.canvas },
  detailsOrderFacts: { marginTop: 13, padding: 10, flexDirection: 'row', gap: 7, borderRadius: 12, backgroundColor: OperationalColors.surface },
  detailsFact: { flex: 1, minWidth: 0 },
  detailsFactLabel: { color: COLORS.textMuted, fontSize: 7, fontWeight: '900', letterSpacing: 0.3 },
  detailsFactValue: { color: COLORS.navy, fontSize: 10, fontWeight: '900', marginTop: 3 },
  selectionToolbar: { marginTop: 12, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  selectionCount: { color: COLORS.text, fontSize: 11, fontWeight: '800' },
  selectAllButton: { minHeight: 30, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 8, backgroundColor: COLORS.blueSoft },
  selectAllText: { color: COLORS.blue, fontSize: 10, fontWeight: '900' },
  detailsHint: { color: COLORS.textMuted, fontSize: 10, lineHeight: 14, marginTop: 8, marginBottom: 8 },
  detailsList: { gap: 8, paddingBottom: 12 },
  detailsItem: { minHeight: 72, padding: 10, flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderColor: OperationalColors.border, borderRadius: 13, backgroundColor: OperationalColors.canvas },
  detailsItemSelected: { borderColor: OperationalColors.border, backgroundColor: OperationalColors.surfaceAlt },
  detailsQty: { width: 38, height: 38, marginLeft: 8, marginRight: 10, justifyContent: 'center', alignItems: 'center', borderRadius: 11, backgroundColor: OperationalColors.surfaceAlt },
  detailsQtyText: { color: COLORS.blue, fontSize: 13, fontWeight: '900' },
  detailsItemCopy: { flex: 1, minWidth: 0, paddingRight: 5 },
  detailsItemName: { color: COLORS.text, fontSize: 13, fontWeight: '900' },
  detailsItemCode: { color: COLORS.textMuted, fontSize: 10, fontWeight: '700', marginTop: 2 },
  detailsRemarkBanner: { marginTop: 6, paddingHorizontal: 6, paddingVertical: 5, flexDirection: 'row', alignItems: 'flex-start', gap: 4, borderRadius: 6, backgroundColor: '#FFF0CF', borderLeftWidth: 3, borderLeftColor: '#E39A2D' },
  detailsRemarkText: { flex: 1, color: '#7A4615', fontSize: 10, lineHeight: 13, fontWeight: '900' },
  detailsNoRemark: { color: OperationalColors.muted, fontSize: 10, marginTop: 4 },
  detailsStatus: { maxWidth: 70, paddingHorizontal: 6, paddingVertical: 5, borderRadius: 7 },
  detailsStatusText: { fontSize: 8, fontWeight: '900', textAlign: 'center' },
  modalActions: { paddingTop: 11, flexDirection: 'row', gap: 8, borderTopWidth: 1, borderTopColor: OperationalColors.onPrimary },
  modalActionButton: { minHeight: 42, flex: 1, paddingHorizontal: 7, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 5, borderRadius: 11 },
  revertButton: { backgroundColor: '#FCECCF', borderWidth: 1, borderColor: '#F1CE93' },
  nextButton: { backgroundColor: COLORS.blue },
  modalActionDisabled: { opacity: 0.45 },
  revertButtonText: { color: COLORS.navy, fontSize: 10, fontWeight: '900', textAlign: 'center' },
  nextButtonText: { color: COLORS.white, fontSize: 10, fontWeight: '900', textAlign: 'center' },
}, dark, OperationalColors));

const responsiveMetricKeys = new Set([
  'fontSize', 'lineHeight', 'letterSpacing',
  'padding', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'paddingHorizontal', 'paddingVertical',
  'margin', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight', 'marginHorizontal', 'marginVertical',
  'gap', 'width', 'height', 'minWidth', 'minHeight', 'maxWidth', 'maxHeight',
  'top', 'bottom', 'left', 'right', 'borderRadius', 'shadowRadius',
]);

const responsiveStyleCache = new Map<string, any>();

/** Builds scaled KDS/BDS styles without changing board behaviour or data flow. */
function createResponsiveKdsStyles(scale: number, appearance: AuthColors, dark: boolean) {
  const COLORS = kdsPalette(LIGHT_KDS_COLORS, appearance, dark);
  const baseStyles = create_baseStyles(COLORS, appearance, dark);
  const cacheKey = Number(scale.toFixed(2));
  const themeKey = `${cacheKey}:${dark ? 'dark' : 'light'}`;
  const cached = responsiveStyleCache.get(themeKey);
  if (cached) return cached;
  if (cacheKey === 1) {
    responsiveStyleCache.set(themeKey, baseStyles);
    return baseStyles;
  }

  const scaled: Record<string, Record<string, unknown>> = {};
  Object.entries(baseStyles).forEach(([styleName, registeredStyle]) => {
    const source = StyleSheet.flatten(registeredStyle) as Record<string, unknown>;
    const next: Record<string, unknown> = {};
    Object.entries(source).forEach(([property, value]) => {
      next[property] = responsiveMetricKeys.has(property) && typeof value === 'number'
        ? Math.round(value * cacheKey * 100) / 100
        : value;
    });
    scaled[styleName] = next;
  });

  const responsive = StyleSheet.create(scaled);
  responsiveStyleCache.set(cacheKey, responsive);
  return responsive;
}

const baseStyles = create_baseStyles(LIGHT_KDS_COLORS, OperationalColors, false);
