import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { AuthColors, useAuthTheme } from '../constants/authTheme';

export type ServerAddressFeedback = { kind: 'saved'; address: string } | { kind: 'invalid' };
export default function ServerAddressDialog({ feedback, onClose }: { feedback: ServerAddressFeedback | null; onClose: () => void }) {
  const { colors, isDark } = useAuthTheme();
  const s = useMemo(() => styles(colors), [colors]);
  const { height } = useWindowDimensions();
  const entrance = useRef(new Animated.Value(0)).current;
  const visible = feedback !== null;
  const invalid = feedback?.kind === 'invalid';
  useEffect(() => {
    if (!visible) { entrance.setValue(0); return; }
    const animation = Animated.timing(entrance, { toValue: 1, duration: 240, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [visible, entrance]);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={[s.overlay, { backgroundColor: isDark ? 'rgba(8,6,4,0.75)' : 'rgba(31,24,17,0.48)' }]}>
        <Animated.View accessibilityViewIsModal style={[s.card, { maxHeight: Math.max(140, height - 64), opacity: entrance, transform: [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [7, 0] }) }, { scale: entrance.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] }) }] }]}>
          <ScrollView bounces={false} showsVerticalScrollIndicator={false} contentContainerStyle={s.content}>
            <TouchableOpacity onPress={onClose} style={s.close} accessibilityRole="button" accessibilityLabel="Close dialog"><Ionicons name="close" size={21} color={colors.muted} /></TouchableOpacity>
            <View style={[s.icon, invalid && { backgroundColor: isDark ? '#493126' : '#F8E9E2' }]}><Ionicons name={invalid ? 'alert-outline' : 'checkmark'} size={27} color={invalid ? (isDark ? '#F09885' : '#B65B45') : colors.primary} /></View>
            <Text style={s.eyebrow}>SERVER CONNECTION</Text>
            <Text style={s.title} accessibilityRole="header">{invalid ? 'Enter a server address.' : 'You’re all set.'}</Text>
            <Text style={s.message}>{invalid ? 'Please enter your backend IP address before confirming.' : 'Your backend address has been saved. You can now continue signing in.'}</Text>
            {feedback?.kind === 'saved' && <View style={s.addressBox}><Text style={s.addressLabel}>BACKEND ADDRESS</Text><Text selectable style={s.address}>{feedback.address}</Text></View>}
            {!invalid && <Text style={s.note}>Address saved only — connection has not been tested.</Text>}
            <TouchableOpacity onPress={onClose} style={s.button} accessibilityRole="button"><Text style={s.buttonText}>{invalid ? 'Back to settings' : 'Continue'}</Text></TouchableOpacity>
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}
const styles = (c: AuthColors) => StyleSheet.create({
  overlay: { flex: 1, paddingHorizontal: 22, paddingVertical: 32, justifyContent: 'center', alignItems: 'center' },
  card: { width: '100%', maxWidth: 340, borderRadius: 23, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, overflow: 'hidden', elevation: 12, shadowColor: '#20170D', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.2, shadowRadius: 24 },
  content: { padding: 26 }, close: { position: 'absolute', right: 8, top: 8, minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  icon: { width: 49, height: 49, borderRadius: 15, backgroundColor: c.surfaceAlt, justifyContent: 'center', alignItems: 'center', marginBottom: 22 },
  eyebrow: { color: c.muted, fontSize: 9, letterSpacing: 1.6, fontWeight: '600' },
  title: { color: c.text, fontSize: 23, letterSpacing: -0.7, fontWeight: '700', marginTop: 8, marginBottom: 10 },
  message: { color: c.muted, fontSize: 12, lineHeight: 21 },
  addressBox: { backgroundColor: c.surfaceAlt, borderWidth: 1, borderColor: c.border, paddingHorizontal: 14, paddingVertical: 13, borderRadius: 11, marginTop: 19 },
  addressLabel: { fontSize: 9, color: c.muted, marginBottom: 6 }, address: { fontSize: 15, color: c.text, fontWeight: '700', letterSpacing: 0.4 },
  note: { color: c.muted, fontSize: 10, lineHeight: 17, marginTop: 13 },
  button: { minHeight: 47, backgroundColor: c.primary, justifyContent: 'center', alignItems: 'center', padding: 12, marginTop: 22, borderRadius: 12 },
  buttonText: { color: c.onPrimary, fontSize: 12, fontWeight: '700', textAlign: 'center' },
});
