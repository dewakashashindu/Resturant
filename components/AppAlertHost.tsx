import { ReadableText as Text } from './ReadableText';
import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { Animated, Modal, Pressable, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAuthTheme } from '../constants/authTheme';
import { finishAppAlert, getAppAlert, subscribeAppAlert } from '../services/appAlert';

export default function AppAlertHost() {
  const request = useSyncExternalStore(subscribeAppAlert, getAppAlert, getAppAlert);
  const { colors: C } = useAuthTheme();
  const insets = useSafeAreaInsets();
  const entry = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    entry.setValue(0);
    const animation = Animated.timing(entry, { toValue: 1, duration: 220, useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [request?.id, entry]);
  if (!request) return null;
  const destructive = request.buttons.some(button => button.style === 'destructive');
  const confirmation = request.buttons.length > 1;
  const success = /complete|success|enabled|saved/i.test(request.title);
  const issue = /fail|error|unable|invalid|unavailable|denied|missing/i.test(request.title);
  const icon = destructive || issue ? '!' : success ? '✓' : confirmation ? '?' : 'i';
  const label = destructive ? 'PLEASE CONFIRM' : success ? 'STATUS UPDATE' : issue ? 'PLEASE CHECK' : confirmation ? 'CONFIRMATION' : 'INFORMATION';
  const dismiss = () => finishAppAlert(request.id);
  return <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={dismiss}>
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24, paddingTop: Math.max(24, insets.top), paddingBottom: Math.max(24, insets.bottom) }}>
      <Pressable accessibilityLabel="Dismiss dialog" accessible={request.options?.cancelable === true} onPress={dismiss} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: 'rgba(22,18,13,0.46)' }} />
      <Animated.View accessibilityViewIsModal style={{ width: '100%', maxWidth: 390, maxHeight: '100%', backgroundColor: C.surface, borderColor: C.border, borderWidth: 1, borderRadius: 24, padding: 25, opacity: entry, transform: [{ translateY: entry.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }}>
        <ScrollView bounces={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1 }}>
          <View style={{ width: 49, height: 49, borderRadius: 16, backgroundColor: C.surfaceAlt, justifyContent: 'center', alignItems: 'center' }}><Text style={{ fontSize: 25, color: C.primary }}>{icon}</Text></View>
          <Text style={{ color: C.muted, fontSize: 9, letterSpacing: 1.7, marginTop: 21 }}>{label}</Text>
          <Text accessibilityRole="header" style={{ color: C.text, fontSize: 22, fontWeight: '700', letterSpacing: -0.6, marginTop: 8 }}>{request.title}</Text>
          {!!request.message && <Text style={{ color: C.muted, fontSize: 13, lineHeight: 22, marginTop: 10 }}>{request.message}</Text>}
          <View style={{ flexDirection: request.buttons.length > 2 ? 'column' : 'row', flexWrap: 'wrap', gap: 10, marginTop: 24 }}>
            {request.buttons.map((button, index) => {
              const primary = button.style !== 'cancel' && (button.isPreferred || index === request.buttons.length - 1);
              const danger = button.style === 'destructive';
              return <Pressable key={index} accessibilityRole="button" onPress={() => finishAppAlert(request.id, index)} style={({ pressed }) => ({ flexGrow: 1, flexBasis: request.buttons.length > 2 ? '100%' : 0, minWidth: 80, minHeight: 46, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: danger ? '#A04435' : primary ? C.primary : C.border, borderRadius: 11, padding: 12, backgroundColor: danger ? '#A04435' : primary ? C.primary : C.surface, opacity: pressed ? 0.75 : 1 })}><Text style={{ color: danger ? '#FFFFFF' : primary ? C.onPrimary : C.text, fontSize: 12, fontWeight: '600', textAlign: 'center' }}>{button.text ?? 'OK'}</Text></Pressable>;
            })}
          </View>
        </ScrollView>
      </Animated.View>
    </View>
  </Modal>;
}
