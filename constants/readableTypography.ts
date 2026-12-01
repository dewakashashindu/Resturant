/** Device-independent dp typography. Accessibility scaling remains managed by RN. */
export function readableFontSize(base: number, tablet: boolean): number {
  if (!Number.isFinite(base) || base <= 0) return base;
  if (tablet) {
    if (base <= 10) return 14;
    if (base <= 13) return 16;
    if (base <= 18) return Math.round(Math.max(17, base * 1.16) * 10) / 10;
    return Math.round(base * 1.08 * 10) / 10;
  }
  return base < 11 ? 11 : base;
}
export function readableLineHeight(size: number, previous: number | undefined, base: number): number {
  const ratio = typeof previous === 'number' && previous > 0 ? Math.max(1.2, previous / base) : 1.3;
  return Math.ceil(size * Math.min(1.65, ratio));
}
