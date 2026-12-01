import { create } from 'zustand';
import { storage } from './storage';
export type AppearancePreference = 'light' | 'dark' | 'system';
const KEY = 'app_appearance_v1';
export const normalizeAppearance = (value: unknown): AppearancePreference => value === 'light' || value === 'dark' ? value : 'system';
function readPreference(): AppearancePreference {
  try { return normalizeAppearance(storage.getString(KEY)); }
  catch { return 'system'; }
}
export const useAppearanceStore = create<{ preference: AppearancePreference; setPreference: (value: AppearancePreference) => boolean }>((set) => ({
  preference: readPreference(),
  setPreference: (value) => {
    const preference = normalizeAppearance(value);
    try { storage.set(KEY, preference); set({ preference }); return true; }
    catch (error) { console.log('[Appearance] Could not save preference', error); return false; }
  },
}));
