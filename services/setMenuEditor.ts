import { create } from 'zustand';
export type SetMenuDraft = { menuItemCode: string; menuItmDes: string; salesPrice: number; quantity: number; itemRemarks: string };
export const useSetMenuEditor = create<{ draft: SetMenuDraft | null; open: (draft: SetMenuDraft) => void; close: () => void }>((set) => ({
  draft: null, open: (draft) => set({ draft }), close: () => set({ draft: null }),
}));
