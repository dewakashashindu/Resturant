/** Shared set-menu model. Each occurrence is a separate quantity-one combo row. */
export type ComboSelection = {
  lineId: string;
  menuItemCode: string;
  description: string;
  salesPrice: number;
  quantity: 1;
  plateNumber: number;
};
export const isMenuFlag = (value: unknown) => value === true || value === 1 || ['true', '1', 'y'].includes(String(value ?? '').trim().toLowerCase());
export const comboTotal = (items?: ComboSelection[]) => (items ?? []).reduce((sum, item) => sum + item.salesPrice, 0);
export const normalizeCombos = (value: unknown, quantity: number): ComboSelection[] => {
  if (!Array.isArray(value)) return [];
  return value.filter(x => x && Number.isInteger(Number(x.plateNumber)) && Number(x.plateNumber) >= 1 && Number(x.plateNumber) <= quantity && String(x.menuItemCode ?? '').trim()).map((x, i) => ({
    lineId: String(x.lineId || `restored-${i}`), menuItemCode: String(x.menuItemCode).trim(), description: String(x.description ?? ''),
    salesPrice: Math.max(0, Number(x.salesPrice) || 0), quantity: 1, plateNumber: Number(x.plateNumber),
  }));
};
