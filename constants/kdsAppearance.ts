import { AuthColors } from './authTheme';

/** Colour-only adapter: light appearance returns every original value unchanged. */
export function kdsColour(value: any, property: string, dark: boolean, C: AuthColors): any {
  if (!dark || typeof value !== 'string') return value;
  const v = value.toLowerCase().replace(/\s/g, '');
  const background = property.toLowerCase().includes('background');
  if (background) {
    if (['white','#fff','#ffffff','#fffdfa','#faf7f2','#fdfbf7','#f8f7f5'].includes(v)) return C.surface;
    if (/^#(?:fbf0e1|fff6e3|fff1d6|f5ece0)$/.test(v)) return '#3D3120';
    if (/^#(?:fff2f1|ffe3e1|fce4e1|f7eae7|fff3f1|ffeded)$/.test(v)) return '#422A28';
    if (/^#(?:e8f3ec|e7efea|edf9f1|e8f5e9)$/.test(v)) return '#25392E';
    if (['#efebe4','#efe9ef','#f3ecdc','#f2ecdc','#f7f3ec'].includes(v)) return C.surfaceAlt;
    if (v.startsWith('rgba(248,247,245,') || v.startsWith('rgba(255,253,250,')) return C.surfaceAlt;
    const hex = /^#([a-f0-9]{6})$/.exec(v);
    if (hex) {
      const r = parseInt(hex[1].slice(0,2),16), g = parseInt(hex[1].slice(2,4),16), b = parseInt(hex[1].slice(4,6),16);
      if (Math.min(r,g,b) > 185) {
        if (r-b > 15 && g-b > 10) return '#3D3120';
        if (r-g > 9 && r-b > 9) return '#422A28';
        if (g-r > 5) return '#25392E';
        return C.surfaceAlt;
      }
    }
    if (v.startsWith('rgba(0,0,0,0.0') || v.startsWith('rgba(114,86,60,0.1')) return C.surfaceAlt;
  } else if (property.toLowerCase().includes('color')) {
    if (property.toLowerCase().includes('border') && ['white','#fff','#ffffff'].includes(v)) return C.border;
    if (['#403629','#6b5038','#1c1a17','#333','#333333','#222','#000','#000000','black'].includes(v)) return C.text;
    if (['#847563','#8e8170','#666','#666666','#777','#999'].includes(v)) return C.muted;
    if (['#b87a16','#b46220'].includes(v)) return '#E6B762';
    if (['#d85a52','#8e443d'].includes(v)) return '#F09885';
    if (['#2b9662','#3c7a4b'].includes(v)) return '#78C79D';
    if (v.startsWith('rgba(0,0,0,') || v.startsWith('rgba(114,86,60,')) return property.toLowerCase().includes('border') ? C.border : C.muted;
  }
  return value;
}
export function kdsStyles<T extends Record<string, any>>(styles: T, dark: boolean, C: AuthColors): T {
  if (!dark) return styles;
  return Object.fromEntries(Object.entries(styles).map(([key, style]) => [key,
    Object.fromEntries(Object.entries(style).map(([property, value]) => [property, kdsColour(value, property, dark, C)])),
  ])) as T;
}
export function kdsPalette<T extends Record<string, string>>(base: T, C: AuthColors, dark: boolean): T {
  if (!dark) return base;
  return { ...base, background: C.canvas, canvas: C.canvas, surface: C.surface,
    surfaceAlt: C.surfaceAlt, navy: '#3D3227', blue: C.primary, blueSoft: C.surfaceAlt,
    text: C.text, heading: C.primary, textMuted: C.muted, muted: C.muted,
    border: C.border, processing: C.primary, accent: C.accent,
  } as T;
}
