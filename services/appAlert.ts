import type { AlertButton, AlertOptions } from 'react-native';
export type AppAlertRequest = { id: number; title: string; message?: string; buttons: AlertButton[]; options?: AlertOptions };
let sequence = 0;
let active: AppAlertRequest | null = null;
const queue: AppAlertRequest[] = [];
const listeners = new Set<() => void>();
const publish = () => listeners.forEach(listener => listener());
export const getAppAlert = () => active;
export const subscribeAppAlert = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const AppAlert = {
  alert(title: string, message?: string, buttons?: AlertButton[], options?: AlertOptions) {
    const request = { id: ++sequence, title, message, buttons: buttons?.length ? buttons : [{ text: 'OK' }], options };
    if (active) queue.push(request); else active = request;
    publish();
  },
};
export function finishAppAlert(id: number, buttonIndex?: number) {
  if (!active || active.id !== id) return;
  const request = active;
  if (buttonIndex === undefined && request.options?.cancelable !== true) return;
  active = queue.shift() ?? null;
  publish();
  // Native Alert invokes onDismiss only on an outside/back dismissal, not a button press.
  if (buttonIndex === undefined) request.options?.onDismiss?.();
  else request.buttons[buttonIndex]?.onPress?.();
}
