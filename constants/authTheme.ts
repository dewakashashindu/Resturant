import { useAppearanceStore } from '../services/appearanceSettings';
import { useColorScheme } from 'react-native';
import { OperationalColors } from './operationalTheme';
export type AuthColors = { [K in keyof typeof OperationalColors]: string };
const dark: AuthColors = {
  ...OperationalColors, canvas: '#211E1A', surface: '#2B2620', surfaceAlt: '#372E23',
  header: '#3D3227', selected: '#493C2C', primary: '#D8B584', text: '#F2E8D9',
  muted: '#B6A48C', border: '#514333', disabled: '#756754', onPrimary: '#211A12',
  accent: '#AA8659', accentSoft: '#493C2C',
};
export function useAuthTheme() {
  const deviceScheme = useColorScheme();
  const preference = useAppearanceStore(state => state.preference);
  const isDark = preference === 'dark' || (preference === 'system' && deviceScheme === 'dark');
  return { isDark, colors: isDark ? dark : OperationalColors, errorColor: isDark ? '#F09885' : '#D32F2F' };
}
