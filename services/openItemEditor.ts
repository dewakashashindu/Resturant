import { create } from 'zustand';
export type OpenItemDraft = { menuItemCode: string; menuItmDes: string; salesPrice: number; itemRemarks: string; quantity: number; openItm?: 'Y' | 'N'; openItemDes?: string };
export const validateOpenDraft = (name: string, price: number, quantity: number) => {
  if (!name.trim() || name.trim().length > 100) return 'Enter an item name of 1–100 characters.';
  if (!Number.isFinite(price) || price < 0.01 || price > 999999999999.99 || Math.abs(price * 100 - Math.round(price * 100)) > 0.000001) return 'Enter a unit price greater than 0, with up to 2 decimal places.';
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 500) return 'Quantity must be a whole number from 1 to 500.';
  return '';
};
export const useOpenItemEditor = create<{ draft: OpenItemDraft | null; open: (draft: OpenItemDraft) => void; close: () => void }>(set => ({ draft: null, open: draft => set({ draft }), close: () => set({ draft: null }) }));
