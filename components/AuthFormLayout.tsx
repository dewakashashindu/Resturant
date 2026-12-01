import { ReadableText as Text } from './ReadableText';
import { AuthKeyboardForm } from './AuthKeyboardForm';
import React, { useEffect, useMemo, useRef } from 'react';
import { AccessibilityInfo, Animated, Image, Platform, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { AuthColors, useAuthTheme } from '../constants/authTheme';

export default function AuthFormLayout({ children, padding = 26, onBack, shakeOffset }: { children: React.ReactNode; padding?: number; onBack?: () => void; shakeOffset?: Animated.Value }) {
  const { width } = useWindowDimensions();
  const split = width >= 650;
  const { colors, isDark } = useAuthTheme();
  const s = useMemo(() => styles(colors), [colors]);
  const fade = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    let active = true;
    let animation: Animated.CompositeAnimation | undefined;
    AccessibilityInfo.isReduceMotionEnabled().then(reduce => {
      if (!active || reduce) return;
      fade.setValue(0);
      animation = Animated.timing(fade, { toValue: 1, duration: 280, useNativeDriver: true });
      animation.start();
    }).catch(() => {});
    return () => { active = false; animation?.stop(); };
  }, [fade]);
  return (
    <SafeAreaView style={s.root} edges={['top', 'bottom', 'left', 'right']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={colors.canvas} />
      <AuthKeyboardForm>
          <View style={[s.page, split && s.split]}>
            {split && <View style={[s.aside, { backgroundColor: isDark ? '#3E3022' : '#E7D9C2' }]}>
              <Text style={s.eyebrow}>MILA MIRISSA / STAFF ACCESS</Text>
              <View><View style={s.accent} /><Text style={s.asideTitle}>A warm welcome.{'\n'}A smooth service.</Text><Text style={s.asideBody}>Your restaurant workspace, ready when you are.</Text></View>
              <Text style={s.asideFooter}>THOUGHTFULLY SIMPLE.{'\n'}From the first order to the last guest.</Text>
            </View>}
            <View style={[s.column, split && { flex: 0.58 }]}>
              <Animated.View style={[s.form, { paddingHorizontal: split ? 40 : padding, opacity: fade, transform: [{ translateY: fade.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>
                {onBack && <TouchableOpacity style={s.back} onPress={onBack} accessibilityRole="button" accessibilityLabel="Go back"><Ionicons name="arrow-back" size={21} color={colors.primary} /></TouchableOpacity>}
                <View style={s.brand}>
                  <View style={isDark ? s.logoPlate : undefined}><Image source={require('../assets/images/millamirissa.png')} style={{ width: width < 360 ? 126 : 141, height: 53 }} resizeMode="contain" accessible accessibilityLabel="Mila Mirissa" /></View>
                  <View style={s.badge}><Text style={s.badgeText}>STAFF ACCESS</Text></View>
                </View>
                <View style={s.accent} />
                <Animated.View style={shakeOffset ? { transform: [{ translateX: shakeOffset }] } : undefined}>{children}</Animated.View>
                <Text style={s.footer}>MILA MIRISSA · RESTAURANT WORKSPACE</Text>
              </Animated.View>
            </View>
          </View>
      </AuthKeyboardForm>
    </SafeAreaView>
  );
}
const styles = (c: AuthColors) => StyleSheet.create({
  root: { flex: 1, backgroundColor: c.canvas }, flex: { flex: 1 }, content: { flexGrow: 1 },
  page: { flex: 1, width: '100%' }, split: { flexDirection: 'row' },
  column: { width: '100%', alignItems: 'center', justifyContent: 'center' },
  form: { width: '100%', maxWidth: 460, paddingTop: 24, paddingBottom: 24 },
  back: { minWidth: 44, minHeight: 44, alignSelf: 'flex-start', justifyContent: 'center', marginBottom: 14 },
  brand: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 35 },
  logoPlate: { backgroundColor: c.surface, paddingHorizontal: 13, paddingVertical: 5, borderRadius: 11 },
  badge: { borderWidth: 1, borderColor: c.border, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 9 },
  badgeText: { fontSize: 9, letterSpacing: 1.4, color: c.muted },
  accent: { width: 36, height: 3, borderRadius: 3, backgroundColor: c.accent, marginBottom: 19 },
  aside: { flex: 0.42, padding: 32, minHeight: 640, justifyContent: 'space-between' },
  eyebrow: { color: c.primary, fontSize: 10, letterSpacing: 1.8 },
  asideTitle: { color: c.text, fontSize: 34, fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', lineHeight: 43, marginBottom: 18 },
  asideBody: { color: c.muted, fontSize: 12, lineHeight: 23 }, asideFooter: { color: c.primary, fontSize: 10, lineHeight: 20 },
  footer: { color: c.muted, fontSize: 9, letterSpacing: 0.4, textAlign: 'center', lineHeight: 17, marginTop: 24 },
});
