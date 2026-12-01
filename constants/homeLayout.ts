/** Responsive Home-only layout math; reacts to rotation and accessibility fonts. */
export function getHomeLayout(width: number, height: number, fontScale = 1) {
  const usableWidth = Math.min(Math.max(width, 0), 1100);
  const padding = width < 360 ? 18 : width < 650 ? 25 : 35;
  const gap = width >= 650 ? 15 : 13;
  const available = Math.max(0, usableWidth - padding * 2);
  const split = width >= 650 && fontScale <= 1.3;
  const featureWidth = split ? Math.floor((available - 17) * 0.388) : available;
  const gridWidth = split ? Math.max(0, available - featureWidth - 17) : available;
  const columns = fontScale > 1.3 || gridWidth < 260 ? 1 : 2;
  return {
    usableWidth, padding, gap, available, split, featureWidth, gridWidth, columns,
    cardWidth: Math.max(0, Math.floor((gridWidth - gap * (columns - 1)) / columns)),
    cardMinHeight: split ? 157 : 142,
    compact: height < 500,
    stackGreeting: width < 650 || fontScale > 1.3,
    nameSize: width >= 650 ? 28 : width < 360 ? 21 : 23,
    iconSize: 22, titleSize: width >= 650 ? 15 : 13,
  };
}
