import { ReadableText as Text } from './ReadableText';
import React, { useMemo } from 'react';
import { Image, ScrollView, StyleSheet, useWindowDimensions, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { AuthColors, useAuthTheme } from '../constants/authTheme';

const CIRCUMFERENCE = 2 * Math.PI * 64;
export const clampSyncProgress = (value: number) => Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;

/** Presentation only. All progress/stages come from the existing menu sync store. */
export default function MenuSyncOrbit({ progress, stage }: { progress: number; stage: string }) {
  const { colors, isDark } = useAuthTheme();
  const s = useMemo(() => styles(colors), [colors]);
  const { height } = useWindowDimensions();
  // Every visual uses the same integer reported by the store. No independent
  // animation can lag behind the labels or retain a stale native SVG value.
  const target = Math.floor(clampSyncProgress(progress));
  const phase = target < 18 ? 0 : target < 60 ? 1 : target < 94 ? 2 : 3;
  return (
    <View style={[s.overlay, { backgroundColor: isDark ? 'rgba(8,6,4,0.70)' : 'rgba(63,48,29,0.30)' }]} accessibilityViewIsModal>
      <View style={[s.card, { maxHeight: Math.max(140, height - 48) }]}>
        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={s.content} bounces={false}>
          <Text style={s.eyebrow}>MILA MIRISSA / DAILY MENU UPDATE</Text>
          <View style={s.visual} accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <Svg width={142} height={142} viewBox="0 0 142 142" style={s.ring}>
              <Circle cx={71} cy={71} r={64} fill="none" stroke={colors.surfaceAlt} strokeWidth={4} />
              <Circle cx={71} cy={71} r={64} fill="none" stroke={colors.primary} strokeWidth={4} strokeLinecap="round"
                strokeDasharray={`${CIRCUMFERENCE} ${CIRCUMFERENCE}`}
                strokeDashoffset={CIRCUMFERENCE * (1 - target / 100)}
                rotation={-90} origin="71, 71" />
            </Svg>
            <View style={[s.orbit, { transform: [{ rotate: `${target * 3.6}deg` }] }]}>
              <View style={s.orbitDot} />
            </View>
            <View style={s.logoPlate}><Image source={require('../assets/images/millamirissa.png')} resizeMode="contain" style={s.logo} /></View>
            <View style={s.percentPill}><Text style={s.percentText}>{Math.floor(target)}%</Text></View>
          </View>
          <Text style={s.title}>Preparing your workspace.</Text>
          <Text style={s.subtitle}>Updating your menu for a smooth service.</Text>
          <View style={s.progressRow}>
            <Text style={s.stage}>{stage || 'Starting update...'}</Text>
            <Text style={s.percentText}>{Math.floor(target)}%</Text>
          </View>
          <View style={s.track} accessible accessibilityRole="progressbar" accessibilityLabel="Menu sync progress" accessibilityValue={{ min: 0, max: 100, now: Math.floor(target) }}>
            <View style={[s.fill, { width: `${target}%` }]} />
          </View>
          <View style={s.steps}>{['Connect', 'Items', 'Images', 'Save'].map((label, index) => <Text key={label} style={[s.step, index <= phase && s.activeStep]}>{label}</Text>)}</View>
          <View style={s.statusPill}><View style={s.statusDot} /><Text style={s.statusText}>Menu sync in progress</Text></View>
          <Text style={s.note}>Please keep the app open until the update finishes.</Text>
        </ScrollView>
      </View>
    </View>
  );
}
const styles = (c: AuthColors) => StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFillObject, zIndex: 50, elevation: 50, justifyContent: 'center', alignItems: 'center', padding: 20 },
  card: { width: '100%', maxWidth: 370, borderRadius: 25, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, overflow: 'hidden', elevation: 10, shadowColor: '#20170E', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.18, shadowRadius: 24 },
  content: { paddingHorizontal: 24, paddingTop: 28, paddingBottom: 23, alignItems: 'center' },
  eyebrow: { color: c.muted, fontSize: 9, letterSpacing: 1.5, textAlign: 'center', fontWeight: '600' },
  visual: { width: 160, height: 165, marginTop: 23, alignItems: 'center', justifyContent: 'center' },
  ring: { position: 'absolute' }, orbit: { position: 'absolute', width: 158, height: 158, alignItems: 'center' },
  orbitDot: { width: 11, height: 11, borderRadius: 6, backgroundColor: c.accent, borderWidth: 3, borderColor: c.surface },
  logoPlate: { width: 75, height: 75, borderRadius: 38, backgroundColor: c.surfaceAlt, alignItems: 'center', justifyContent: 'center' },
  logo: { width: 62, height: 62 },
  percentPill: { position: 'absolute', bottom: 0, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, paddingHorizontal: 12, paddingVertical: 5, borderRadius: 16 },
  percentText: { color: c.primary, fontSize: 11, fontWeight: '700' },
  title: { color: c.text, fontSize: 21, fontWeight: '700', letterSpacing: -0.7, textAlign: 'center', marginTop: 20, marginBottom: 8 },
  subtitle: { color: c.muted, fontSize: 11, lineHeight: 19, textAlign: 'center' },
  progressRow: { width: '100%', flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginTop: 26, marginBottom: 10 },
  stage: { flex: 1, color: c.muted, fontSize: 11, lineHeight: 17 },
  track: { width: '100%', height: 6, borderRadius: 6, backgroundColor: c.surfaceAlt, overflow: 'hidden' },
  fill: { height: '100%', backgroundColor: c.primary, borderRadius: 6 },
  steps: { width: '100%', flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginTop: 15 },
  step: { color: c.muted, fontSize: 9 }, activeStep: { color: c.primary, fontWeight: '700' },
  statusPill: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 10, paddingVertical: 7, backgroundColor: c.surfaceAlt, borderRadius: 20, marginTop: 16 },
  statusDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: c.primary }, statusText: { color: c.primary, fontSize: 9 },
  note: { width: '100%', textAlign: 'center', color: c.muted, fontSize: 10, lineHeight: 18, borderTopWidth: 1, borderTopColor: c.border, paddingTop: 16, marginTop: 24 },
});
