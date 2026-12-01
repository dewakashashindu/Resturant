import { useCallback, useEffect, useRef } from 'react';
import { Animated } from 'react-native';

/** One short error-feedback sequence; intentionally independent of Reduce Motion. */
export function useAuthFormShake() {
  const offset = useRef(new Animated.Value(0)).current;
  const animation = useRef<Animated.CompositeAnimation | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; animation.current?.stop(); };
  }, []);
  const shake = useCallback(() => {
    if (!mounted.current) return;
    animation.current?.stop();
    offset.setValue(0);
    animation.current = Animated.sequence(
      [[-7, 60], [6, 60], [-4, 70], [3, 70], [-1, 60], [0, 60]].map(([toValue, duration]) =>
        Animated.timing(offset, { toValue, duration, useNativeDriver: true })
      )
    );
    animation.current.start();
  }, [offset]);
  return { offset, shake };
}
