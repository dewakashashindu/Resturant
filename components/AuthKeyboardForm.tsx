import { ReadableTextInput } from './ReadableText';
import React, { createContext, forwardRef, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, TextInput, TextInputProps, View, useWindowDimensions } from 'react-native';

const FocusContext = createContext<() => void>(() => {});
const GAP = 20;

/** Keeps a focused auth input above both resized and overlay keyboards. No native dependency. */
export function AuthKeyboardForm({ children }: { children: React.ReactNode }) {
  const viewport = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  const scrollY = useRef(0);
  const keyboardTop = useRef<number | null>(null);
  const mounted = useRef(true);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [bottomSpace, setBottomSpace] = useState(0);
  const { width, height } = useWindowDimensions();

  const reveal = useCallback(() => {
    if (!mounted.current) return;
    const input = TextInput.State.currentlyFocusedInput();
    if (!input || typeof input.measureInWindow !== 'function') return;
    viewport.current?.measureInWindow((_x, top, _w, viewportHeight) => {
      if (!mounted.current) return;
      const viewportBottom = top + viewportHeight;
      const visibleBottom = Math.min(viewportBottom, keyboardTop.current ?? viewportBottom);
      // Android adjustResize already shrinks the viewport: reserve only the gap.
      // Overlay keyboards need additional scrollable space equal to their overlap.
      setBottomSpace(keyboardTop.current === null ? 0 : Math.max(0, viewportBottom - keyboardTop.current) + GAP);
      input.measureInWindow((_ix, iy, _iw, ih) => {
        if (!mounted.current || TextInput.State.currentlyFocusedInput() !== input) return;
        const delta = iy + ih + GAP - visibleBottom;
        if (delta > 1) scroll.current?.scrollTo({ y: Math.max(0, scrollY.current + delta), animated: false });
      });
    });
  }, []);

  const schedule = useCallback(() => {
    timers.current.forEach(clearTimeout);
    // Repeat after keyboard/layout animation and content-padding commits.
    timers.current = [0, 100, 280].map(delay => setTimeout(reveal, delay));
  }, [reveal]);

  useEffect(() => {
    mounted.current = true;
    const onShow = (event: { endCoordinates: { screenY: number; height: number } }) => {
      keyboardTop.current = event.endCoordinates.height > 0 ? event.endCoordinates.screenY : null;
      if (keyboardTop.current === null) setBottomSpace(0);
      schedule();
    };
    const onHide = () => {
      keyboardTop.current = null;
      timers.current.forEach(clearTimeout);
      setBottomSpace(0);
    };
    const subscriptions = [Keyboard.addListener('keyboardDidShow', onShow), Keyboard.addListener('keyboardDidHide', onHide)];
    if (Platform.OS === 'ios') subscriptions.push(Keyboard.addListener('keyboardWillChangeFrame', onShow));
    const metrics = Keyboard.metrics();
    if (metrics && Keyboard.isVisible()) { keyboardTop.current = metrics.screenY; schedule(); }
    return () => {
      mounted.current = false;
      timers.current.forEach(clearTimeout);
      subscriptions.forEach(subscription => subscription.remove());
    };
  }, [schedule]);
  useEffect(() => { schedule(); }, [width, height, bottomSpace, schedule]);

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View ref={viewport} collapsable={false} style={{ flex: 1 }} onLayout={schedule}>
        <FocusContext.Provider value={schedule}>
          <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'} showsVerticalScrollIndicator={false}
            automaticallyAdjustKeyboardInsets={false} scrollEventThrottle={16}
            onScroll={event => { scrollY.current = event.nativeEvent.contentOffset.y; }}
            onContentSizeChange={schedule}
            contentContainerStyle={{ flexGrow: 1, paddingBottom: bottomSpace }}>
            {children}
          </ScrollView>
        </FocusContext.Provider>
      </View>
    </KeyboardAvoidingView>
  );
}

/** Drop-in TextInput: preserves value, ref, validation and caller focus handlers. */
export const AuthTextInput = forwardRef<TextInput, TextInputProps>(function AuthTextInput({ onFocus, ...props }, ref) {
  const schedule = useContext(FocusContext);
  return <ReadableTextInput {...props} ref={ref} onFocus={event => { onFocus?.(event); schedule(); }} />;
});
