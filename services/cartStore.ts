import { AppAlert } from './appAlert';
import { useOpenItemEditor, validateOpenDraft } from './openItemEditor';
import useItemStore from './itemStore';
import { ComboSelection, isMenuFlag, normalizeCombos } from './setMenu';
import { useSetMenuEditor } from './setMenuEditor';
import { create } from 'zustand';
import { useOrderStore } from './orderStore';
import { storage } from './storage';
import { Alert } from 'react-native';

export type CartItem = {
  openItm?: 'Y' | 'N';
  openItemDes?: string;
  comboRmks?: string;
  setMenu?: boolean;
  comboSelections?: ComboSelection[];
  itemRemarks: string;
  menuItemCode: string;
  menuItmDes: string;
  salesPrice: number;
  quantity: number;
  billSource?: 'pos' | 'app';
  readOnly?: boolean;
  lockedQty?: number;
  posQty?: number;
};

export type CustomerInfo = {
  contactNumber: string;
  customerName: string;
  remark: string;
};

export type HeldOrderSnapshot = {
  source: 'billing';
  savedAt: string;
  tableNo: string;
  tableGrpId: string;
  userId: string;
  lPax: number;
  fPax: number;
  grossTotal: number;
  itemCount: number;
  items: CartItem[];
  itemRemarksByCode: Record<string, string>;
  voidMetadata: Record<string, { remark: string; manager: string; managerId: string }>;
  pendingAdditions: Record<string, number>;
  billingHasChanges: boolean;
};

type CartItemInput = Partial<CartItem> & Record<string, unknown>;
type CartItemUpsertInput = CartItemInput & {
  quantity: number;
};

const toText = (value: unknown, fallback = '') => {
  if (value === null || value === undefined) return fallback;
  return String(value).trim();
};

const toNumber = (value: unknown, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const normalizeCartItem = (item: CartItemInput): CartItem | null => {
  const menuItemCode = toText(item.menuItemCode ?? item.ItemCode ?? item.itemCode ?? item.id ?? item.code);
  if (!menuItemCode) return null;

  const quantity = Math.max(0, Math.floor(toNumber(item.quantity ?? item.QTY ?? item.qty, 0)));
  if (quantity <= 0) return null;

  return {
    menuItemCode,
    openItm: item.openItm === 'Y' || item.OpenItm === 'Y' ? 'Y' : 'N',
    openItemDes: toText(item.openItemDes ?? item.OpenItemDes),
    comboRmks: toText(item.comboRmks),
    setMenu: isMenuFlag(item.setMenu ?? item.SetMenu),
    comboSelections: normalizeCombos(item.comboSelections, quantity),
    menuItmDes: (item.openItm === 'Y' || item.OpenItm === 'Y') ? toText(item.openItemDes ?? item.OpenItemDes) : toText(item.menuItmDes ?? item.MenuItmDes ?? item.ItemName ?? item.itemName ?? item.name ?? item.label ?? item.description ?? menuItemCode, menuItemCode),
    salesPrice: toNumber(item.salesPrice ?? item.SalesPrice ?? item.price ?? item.unitPrice ?? 0, 0),
    quantity,
    itemRemarks: toText(item.itemRemarks ?? item.ItemRemarks ?? item.remarks ?? ''),
    // Which side owns this line. Dropping these here is what made the same
    // bill show locked lines on one screen and editable lines on another.
    billSource: item.billSource === 'pos' ? 'pos' : item.billSource === 'app' ? 'app' : undefined,
    readOnly: item.readOnly === true,
    lockedQty: Math.max(0, toNumber(item.lockedQty ?? 0, 0)),
    posQty: Math.max(0, toNumber(item.posQty ?? 0, 0)),
  };
};

export const normalizeCartItems = (items: CartItemInput[]) => {
  const merged = new Map<string, CartItem>();

  for (const rawItem of items) {
    const normalized = normalizeCartItem(rawItem);
    if (!normalized) continue;

    const existingItem = merged.get(normalized.menuItemCode);
    if (existingItem) {
      if ((existingItem.openItm === 'Y' || normalized.openItm === 'Y') && (existingItem.openItm !== normalized.openItm || existingItem.openItemDes !== normalized.openItemDes || existingItem.salesPrice !== normalized.salesPrice)) throw new Error('Only one open-item name/price variant per item code is supported.');
      merged.set(normalized.menuItemCode, {
        ...existingItem,
        quantity: existingItem.quantity + normalized.quantity,
        setMenu: existingItem.setMenu || normalized.setMenu,
        comboSelections: [...(existingItem.comboSelections ?? []), ...(normalized.comboSelections ?? []).map(x => ({ ...x, lineId: `${x.lineId}-offset-${existingItem.quantity}`, plateNumber: x.plateNumber + existingItem.quantity }))],
        menuItmDes: normalized.menuItmDes || existingItem.menuItmDes,
        salesPrice: normalized.salesPrice || existingItem.salesPrice,
        itemRemarks: normalized.itemRemarks || existingItem.itemRemarks,
      });
      continue;
    }

    merged.set(normalized.menuItemCode, normalized);
  }

  return [...merged.values()];
};

type CartStore = {
  checkoutRequestId: string;
  cartItems: CartItem[];
  isDirty: boolean;
  customerInfo: CustomerInfo | null; 
  orderType: 'TA' | 'DINING' | null;   
  setCustomerInfo: (info: CustomerInfo) => void; 
  setOrderType: (type: 'TA' | 'DINING') => void; 
  addToCart: (item: Omit<CartItem, 'quantity'>) => void;
  upsertCartItem: (item: CartItemUpsertInput) => void;
  updateQuantity: (menuItemCode: string, delta: number) => void;
  setCartItems: (items: CartItem[]) => void;
  clearCart: () => void;
  saveCurrentOrderToHold: (tableNumber: string, snapshot: Omit<HeldOrderSnapshot, 'source' | 'savedAt' | 'itemCount' | 'tableNo'> & { tableNo?: string; savedAt?: string }) => HeldOrderSnapshot | null;
  getHeldTables: () => string[];
  loadHeldOrderForTable: (tableNumber: string) => HeldOrderSnapshot | null;
  clearHeldOrderForTable: (tableNumber: string) => void;
  clearAllHeldOrders: () => void;
  getHeldOrder: (tableNumber?: string) => HeldOrderSnapshot | null;
  clearHeldOrder: () => void;
};

const HELD_ORDERS_MAP_KEY = 'held_orders_map_v1';
const LEGACY_HELD_ORDER_KEY = 'held_order_v1';

type HeldOrdersMap = Record<string, HeldOrderSnapshot>;

const normalizeTableNumber = (value: unknown) => toText(value, '');

const readHeldOrdersMap = (): HeldOrdersMap => {
  try {
    const raw = storage.getString(HELD_ORDERS_MAP_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as HeldOrdersMap;
      }
    }

    const legacyRaw = storage.getString(LEGACY_HELD_ORDER_KEY);
    if (legacyRaw) {
      const legacyParsed = JSON.parse(legacyRaw);
      const legacyTable = normalizeTableNumber((legacyParsed as any)?.tableNo);
      if (legacyParsed && typeof legacyParsed === 'object' && legacyTable) {
        return { [legacyTable]: legacyParsed as HeldOrderSnapshot };
      }
    }
  } catch (error) {
    console.log('[CartStore] readHeldOrdersMap failed', error);
  }

  return {};
};

const writeHeldOrdersMap = (map: HeldOrdersMap) => {
  storage.set(HELD_ORDERS_MAP_KEY, JSON.stringify(map));
};

export const useCartStore = create<CartStore>((set, get) => ({
  checkoutRequestId: `combo-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  cartItems: [],
  isDirty: false,
  customerInfo: null,
  orderType: null,

  setCustomerInfo: (info) => set({ customerInfo: info }),
  setOrderType: (type) => set({ orderType: type }),

  addToCart: (item) => {
    if (get().cartItems.find(x => x.menuItemCode === item.menuItemCode)?.readOnly) { AppAlert.alert('Read-only item', 'Choose a new item code. Existing confirmed items cannot be changed.'); return; }
    const catalog = useItemStore.getState().items.find(x => String(x.MenuItemCode ?? x.MenuItmId ?? '').trim() === item.menuItemCode);
    if (item.openItm === 'Y' || isMenuFlag(catalog?.AskForPrice)) {
      const current = get().cartItems.find(x => x.menuItemCode === item.menuItemCode);
      if (current?.readOnly) { AppAlert.alert('Read-only item', 'Existing open items cannot be changed. Choose a different item code.'); return; }
      useOpenItemEditor.getState().open(current ?? { ...item, quantity: 1 });
      return;
    }
    if (item.setMenu || isMenuFlag(catalog?.SetMenu)) {
      const current = get().cartItems.find(x => x.menuItemCode === item.menuItemCode);
      useSetMenuEditor.getState().open({ ...item, quantity: current?.quantity ?? 1 });
      return;
    }
    const normalizedItem = normalizeCartItem({ ...item, quantity: 1 });
    if (!normalizedItem) return;

    const existingItem = get().cartItems.find((cartItem) => cartItem.menuItemCode === normalizedItem.menuItemCode);

    if (existingItem) {
      set({
        cartItems: get().cartItems.map((cartItem) =>
          cartItem.menuItemCode === normalizedItem.menuItemCode
            ? {
                ...cartItem,
                quantity: cartItem.quantity + 1,
                menuItmDes: normalizedItem.menuItmDes || cartItem.menuItmDes,
                salesPrice: normalizedItem.salesPrice || cartItem.salesPrice,
                itemRemarks: normalizedItem.itemRemarks || cartItem.itemRemarks,
              }
            : cartItem
        ),
        isDirty: true,
      });
      return;
    }

    set({
      cartItems: [...get().cartItems, normalizedItem],
      isDirty: true,
    });
  },

  upsertCartItem: (item) => {
    const menuItemCode = toText(item.menuItemCode ?? item.ItemCode ?? item.itemCode ?? item.id ?? item.code);
    if (!menuItemCode) return;

    const quantity = Math.max(0, Math.floor(toNumber(item.quantity ?? item.QTY ?? item.qty, 0)));
    if (quantity <= 0) {
      set({
        cartItems: get().cartItems.filter((cartItem) => cartItem.menuItemCode !== menuItemCode),
        isDirty: true,
      });
      return;
    }

    const previous = get().cartItems.find(x => x.menuItemCode === menuItemCode);
    if (previous?.readOnly) { AppAlert.alert('Read-only item', 'Existing confirmed items cannot be customised.'); return; }
    const normalizedItem = normalizeCartItem({ ...previous, ...item, menuItemCode, quantity });
    if (!normalizedItem) return;
    if (normalizedItem.openItm === 'Y') {
      const error = validateOpenDraft(normalizedItem.openItemDes ?? '', normalizedItem.salesPrice, normalizedItem.quantity);
      if (error) throw new Error(error);
      normalizedItem.menuItmDes = normalizedItem.openItemDes!;
    }

    const nextItems = get().cartItems.some((cartItem) => cartItem.menuItemCode === menuItemCode)
      ? get().cartItems.map((cartItem) => (cartItem.menuItemCode === menuItemCode ? normalizedItem : cartItem))
      : [...get().cartItems, normalizedItem];

    set({
      cartItems: nextItems,
      isDirty: true,
    });
  },

  updateQuantity: (menuItemCode, delta) => {
    const current = get().cartItems.find(x => x.menuItemCode === menuItemCode);
    const catalog = useItemStore.getState().items.find(x => String(x.MenuItemCode ?? x.MenuItmId ?? '').trim() === menuItemCode);
    if (current?.readOnly) { AppAlert.alert('Read-only item', 'Existing confirmed items cannot be changed.'); return; }
    if (current && (current.openItm === 'Y' || isMenuFlag(catalog?.AskForPrice)) && delta > 0) { useOpenItemEditor.getState().open(current); return; }
    if (current && (current.setMenu || isMenuFlag(catalog?.SetMenu)) && (delta > 0 || (delta === -1 && current.quantity > 1 && current.comboSelections?.length))) {
      useSetMenuEditor.getState().open(current);
      return;
    }
    set((state) => {
      const nextItems = state.cartItems
        .map((cartItem) => {
          if (cartItem.menuItemCode !== menuItemCode) return cartItem;

          const nextQuantity = Math.max(0, Math.floor(cartItem.quantity + delta));
          return { ...cartItem, quantity: nextQuantity, comboSelections: normalizeCombos(cartItem.comboSelections, nextQuantity) };
        })
        .filter((cartItem) => cartItem.quantity > 0);

      return {
        cartItems: nextItems,
        isDirty: true,
      };
    });
  },

  setCartItems: (items) => set({ cartItems: normalizeCartItems(items), isDirty: false }),

  clearCart: () => set({ 
    cartItems: [], 
    isDirty: false, 
    customerInfo: null,
    // FIX: Reset orderType on clearCart so a previous TA session does not
    // bleed into the next Dining order.  callers that need to preserve the
    // type (e.g. TakeAway screen) must call setCartItems([]) instead, which
    // leaves orderType/customerInfo untouched.
    orderType: null,
  }),

  saveCurrentOrderToHold: (tableNumber, snapshot) => {
    const normalizedItems = normalizeCartItems(snapshot.items || []);
    const normalizedTableNo = normalizeTableNumber(tableNumber || snapshot.tableNo);
    if (!normalizedTableNo) {
      console.log('[CartStore] saveCurrentOrderToHold skipped: missing table number');
      return null;
    }

    const heldOrder: HeldOrderSnapshot = {
      source: 'billing',
      savedAt: snapshot.savedAt ?? new Date().toISOString(),
      tableNo: normalizedTableNo,
      tableGrpId: String(snapshot.tableGrpId ?? '').trim(),
      userId: String(snapshot.userId ?? 'SYSTEM').trim(),
      lPax: Number(snapshot.lPax ?? 0) || 0,
      fPax: Number(snapshot.fPax ?? 0) || 0,
      grossTotal: Number(snapshot.grossTotal ?? 0) || 0,
      itemCount: normalizedItems.length,
      items: normalizedItems,
      itemRemarksByCode: snapshot.itemRemarksByCode ?? {},
      voidMetadata: snapshot.voidMetadata ?? {},
      pendingAdditions: snapshot.pendingAdditions ?? {},
      billingHasChanges: Boolean(snapshot.billingHasChanges),
    };

    try {
      const heldOrders = readHeldOrdersMap();
      heldOrders[normalizedTableNo] = heldOrder;
      writeHeldOrdersMap(heldOrders);
    } catch (error) {
      console.log('[CartStore] saveCurrentOrderToHold persist failed', error);
      return null;
    }

    set({ cartItems: [], isDirty: false, customerInfo: null, orderType: null });
    useOrderStore.getState().clearLastConfirmedOrder();
    return heldOrder;
  },

  clearHeldOrder: () => {
    const current = readHeldOrdersMap();
    const firstKey = Object.keys(current)[0];
    if (!firstKey) return;
    delete current[firstKey];
    writeHeldOrdersMap(current);
  },

  getHeldTables: () => Object.keys(readHeldOrdersMap()).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })),

  loadHeldOrderForTable: (tableNumber) => {
    const normalizedTableNo = normalizeTableNumber(tableNumber);
    if (!normalizedTableNo) return null;

    const heldOrders = readHeldOrdersMap();
    const heldOrder = heldOrders[normalizedTableNo];
    if (!heldOrder) return null;

    set({ cartItems: normalizeCartItems(heldOrder.items || []), isDirty: false });
    useOrderStore.getState().clearLastConfirmedOrder();
    return heldOrder;
  },

  clearHeldOrderForTable: (tableNumber) => {
    const normalizedTableNo = normalizeTableNumber(tableNumber);
    if (!normalizedTableNo) return;

    const heldOrders = readHeldOrdersMap();
    if (!heldOrders[normalizedTableNo]) return;
    delete heldOrders[normalizedTableNo];
    writeHeldOrdersMap(heldOrders);
  },

  clearAllHeldOrders: () => {
    try {
      storage.set(HELD_ORDERS_MAP_KEY, '{}');
    } catch (error) {
      console.log('[CartStore] clearAllHeldOrders failed', error);
    }
  },

  getHeldOrder: (tableNumber) => {
    const heldOrders = readHeldOrdersMap();
    if (tableNumber) {
      const normalizedTableNo = normalizeTableNumber(tableNumber);
      return heldOrders[normalizedTableNo] ?? null;
    }

    const firstKey = Object.keys(heldOrders)[0];
    return firstKey ? heldOrders[firstKey] : null;
  },
}));
// A retry of the same cart uses the same key; a cart edit starts a new request.
useCartStore.subscribe((state, previous) => {
  if (state.cartItems !== previous.cartItems) useCartStore.setState({ checkoutRequestId: `combo-${Date.now()}-${Math.random().toString(36).slice(2)}` });
});
