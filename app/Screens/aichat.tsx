import { ReadableText as Text, ReadableTextInput as TextInput } from '../../components/ReadableText';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { OperationalColors } from '../../constants/operationalTheme';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { StatusBar } from 'expo-status-bar';
import { useRef, useState } from 'react';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { apiClient, ChartDataPoint, ReportResponse } from '../../services/api';

// ─── TYPES ────────────────────────────────────────────────────────────────────
type UserMsg    = { id: string; type: 'user';    text: string };
type LoadingMsg = { id: string; type: 'loading'; phase: string; elapsed: number };
type ErrorMsg   = { id: string; type: 'error';   text: string };
type ResultMsg  = { id: string; type: 'result';  data: ReportResponse & { _q: string } };
type Msg = UserMsg | LoadingMsg | ErrorMsg | ResultMsg;

// ─── COLORS ───────────────────────────────────────────────────────────────────
const CHART_COLORS = [OperationalColors.primary, '#16a34a', '#d97706', '#7c3aed', '#dc2626', '#0891b2'];

const PRIORITY_STYLE: Record<string, { bg: string; text: string; label: string }> = {
  HIGH:   { bg: '#fef2f2', text: '#dc2626', label: 'High' },
  MEDIUM: { bg: '#FFFBEB', text: '#d97706', label: 'Medium' },
  LOW:    { bg: '#f0fdf4', text: '#16a34a', label: 'Low' },
};

const TREND_ICON: Record<string, string> = {
  up:      '▲',
  down:    '▼',
  neutral: '─',
};
const TREND_COLOR: Record<string, string> = {
  up:      '#16a34a',
  down:    '#dc2626',
  neutral: OperationalColors.muted,
};

// ─── CURRENCY FORMATTER ───────────────────────────────────────────────────────
const fmtLKR = (v: number) =>
  'Rs. ' + Math.round(v).toLocaleString('en-LK');

// ─── SCORE RING ───────────────────────────────────────────────────────────────
function ScoreRing({ score, label }: { score: number; label: string }) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  const color = score >= 75 ? '#16a34a' : score >= 50 ? '#d97706' : '#dc2626';
  return (
    <View style={s.scoreWrap}>
      <View style={[s.scoreRing, { borderColor: color }]}>
        <Text style={[s.scoreNum, { color }]}>{score}</Text>
        <Text style={s.scoreOutOf}>/100</Text>
      </View>
      <Text style={[s.scoreLabel, { color }]}>{label}</Text>
    </View>
  );
}

// ─── KEY METRICS ROW ──────────────────────────────────────────────────────────
function MetricCard({ label, value, trend, trendNote }: {
  label: string; value: string; trend: string; trendNote: string;
}) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  return (
    <View style={s.metricCard}>
      <Text style={s.metricLabel}>{label}</Text>
      <Text style={s.metricValue}>{value}</Text>
      <Text style={[s.metricTrend, { color: TREND_COLOR[trend] || OperationalColors.muted }]}>
        {TREND_ICON[trend] || '─'} {trendNote}
      </Text>
    </View>
  );
}

// ─── CHART ────────────────────────────────────────────────────────────────────
function DynamicChart({ data, type, title }: { data: ChartDataPoint[]; type: string; title: string }) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  if (!data?.length) return null;
  const max   = Math.max(...data.map(d => d.value), 1);
  const total = data.reduce((a, b) => a + b.value, 0) || 1;

  const isPie = type === 'PIE' || (data.length <= 4 && type !== 'LINE' && type !== 'BAR');

  return (
    <View style={s.chartBox}>
      <Text style={s.chartTitle}>📊 {title}</Text>
      {isPie ? (
        <View style={{ gap: 6 }}>
          <View style={s.pieBar}>
            {data.map((d, i) => (
              <View key={i} style={{ flex: d.value / total, backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }} />
            ))}
          </View>
          {data.map((d, i) => (
            <View key={i} style={s.pieLegendRow}>
              <View style={[s.pieDot, { backgroundColor: CHART_COLORS[i % CHART_COLORS.length] }]} />
              <Text style={s.chartLabel} numberOfLines={1}>{d.label}</Text>
              <Text style={s.chartVal}>
                {((d.value / total) * 100).toFixed(1)}%  ·  {fmtLKR(d.value)}
              </Text>
            </View>
          ))}
        </View>
      ) : (
        <View style={{ gap: 7 }}>
          {data.map((d, i) => (
            <View key={i}>
              <View style={s.barLabelRow}>
                <Text style={s.chartLabel} numberOfLines={1}>{d.label}</Text>
                <Text style={s.chartVal}>{fmtLKR(d.value)}</Text>
              </View>
              <View style={s.barTrack}>
                <View style={[s.barFill, {
                  width: `${(d.value / max) * 100}%` as any,
                  backgroundColor: type === 'LINE'
                    ? CHART_COLORS[0]
                    : CHART_COLORS[i % CHART_COLORS.length]
                }]} />
              </View>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

// ─── HIGHLIGHT CARD ───────────────────────────────────────────────────────────
function HighlightCard({ icon, title, detail, type }: {
  icon: string; title: string; detail: string; type: string;
}) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  const borderColor = type === 'positive' ? '#86efac' : type === 'critical' ? '#fca5a5' : '#fde68a';
  const bgColor     = type === 'positive' ? '#f0fdf4' : type === 'critical' ? '#fef2f2' : '#FFFBEB';
  return (
    <View style={[s.highlightCard, { borderLeftColor: borderColor, backgroundColor: bgColor }]}>
      <Text style={s.highlightIcon}>{icon}</Text>
      <View style={{ flex: 1 }}>
        <Text style={s.highlightTitle}>{title}</Text>
        <Text style={s.highlightDetail}>{detail}</Text>
      </View>
    </View>
  );
}

// ─── SUGGESTION CARD ──────────────────────────────────────────────────────────
function SuggestionCard({ priority, action, why, impact }: {
  priority: string; action: string; why: string; impact: string;
}) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  const pStyle = PRIORITY_STYLE[priority] || PRIORITY_STYLE.LOW;
  return (
    <View style={s.suggCard}>
      <View style={s.suggHeader}>
        <View style={[s.priorityBadge, { backgroundColor: pStyle.bg }]}>
          <Text style={[s.priorityText, { color: pStyle.text }]}>{pStyle.label}</Text>
        </View>
        <Text style={s.suggAction}>{action}</Text>
      </View>
      <Text style={s.suggWhy}>{why}</Text>
      <Text style={s.suggImpact}>💡 {impact}</Text>
    </View>
  );
}

// ─── NEXT-BEST-ACTION CHIPS ───────────────────────────────────────────────────
function NBAStrip({ actions, onTap }: { actions: string[]; onTap: (q: string) => void }) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  if (!actions?.length) return null;
  return (
    <View style={s.nbaWrap}>
      <Text style={s.nbaLabel}>ASK NEXT</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -4 }}>
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 4 }}>
          {actions.map((a, i) => (
            <TouchableOpacity key={i} style={s.nbaChip} onPress={() => onTap(a)}>
              <Text style={s.nbaChipTxt}>{a}</Text>
            </TouchableOpacity>
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

// ─── FULL RESULT COMPONENT ────────────────────────────────────────────────────
function DeepResult({ data, onNBA }: { data: ReportResponse & { _q: string }; onNBA: (q: string) => void }) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  const { analysis } = data;
  if (!analysis) return (
    <View style={s.resultBox}>
      <Text style={s.directAnswer}>No analysis available.</Text>
    </View>
  );

  const {
    directAnswer, performanceScore, scoreLabel,
    keyMetrics, chartData, highlights, suggestions,
    nextActions,
  } = analysis;

  const hasChart       = chartData && chartData.type !== 'NONE' && chartData.data?.length > 0;
  const hasMetrics     = keyMetrics?.length > 0;
  const hasHighlights  = highlights?.length > 0;
  const hasSuggestions = suggestions?.length > 0;

  return (
    <View style={s.resultBox}>

      {/* Score + Direct Answer */}
      <View style={s.topRow}>
        {performanceScore != null && scoreLabel ? (
          <>
            <ScoreRing score={performanceScore} label={scoreLabel} />
            <View style={{ flex: 1 }}>
              <Text style={s.directAnswer}>{directAnswer}</Text>
            </View>
          </>
        ) : (
          <Text style={s.directAnswer}>{directAnswer}</Text>
        )}
      </View>

      {/* Fallback date notice */}
      {(data as any).isFallbackDate && (data as any).dataDate && (data as any).dataDate !== 'unknown' && (
        <View style={s.fallbackNotice}>
          <Text style={s.fallbackTxt}>📅 Showing data from {(data as any).dataDate} (no data for today)</Text>
        </View>
      )}

      {/* Key Metrics */}
      {hasMetrics && (
        <View style={s.section}>
          <Text style={s.sectionTitle}>KEY METRICS</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginHorizontal: -4 }}>
            <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 4 }}>
              {keyMetrics.map((m, i) => (
                <MetricCard key={i} label={m.label} value={m.value} trend={m.trend} trendNote={m.trendNote} />
              ))}
            </View>
          </ScrollView>
        </View>
      )}

      {/* Chart */}
      {hasChart && (
        <View style={s.section}>
          <DynamicChart data={chartData.data} type={chartData.type} title={chartData.title} />
        </View>
      )}

      {/* Highlights */}
      {hasHighlights && (
        <View style={s.section}>
          <Text style={s.sectionTitle}>ANALYSIS</Text>
          <View style={{ gap: 8 }}>
            {highlights.map((h, i) => (
              <HighlightCard key={i} icon={h.icon} title={h.title} detail={h.detail} type={h.type} />
            ))}
          </View>
        </View>
      )}

      {/* Suggestions */}
      {hasSuggestions && (
        <View style={s.section}>
          <Text style={s.sectionTitle}>SUGGESTIONS</Text>
          <View style={{ gap: 8 }}>
            {suggestions.map((sg, i) => (
              <SuggestionCard key={i} priority={sg.priority} action={sg.action} why={sg.why} impact={sg.impact} />
            ))}
          </View>
        </View>
      )}

      {/* Next-Best-Action */}
      {nextActions?.length > 0 && (
        <View style={s.section}>
          <NBAStrip actions={nextActions} onTap={onNBA} />
        </View>
      )}

    </View>
  );
}

// ─── LOADING CARD ─────────────────────────────────────────────────────────────
function LoadingCard({ phase, elapsed }: { phase: string; elapsed: number }) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  return (
    <View style={s.loadingBubble}>
      <ActivityIndicator size="small" color={OperationalColors.primary} />
      <Text style={s.loadingTxt}>{phase}</Text>
      <Text style={s.loadingElapsed}>{elapsed}s</Text>
    </View>
  );
}

// ─── MIC ICON SVG-STYLE (pure RN) ────────────────────────────────────────────
function MicIcon({ active }: { active: boolean }) {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const micS = create_micS(OperationalColors);

  return (
    <View style={[micS.wrapper, active && micS.wrapperActive]}>
      <View style={[micS.body, active && micS.bodyActive]} />
      <View style={[micS.neck, active && micS.neckActive]} />
      <View style={[micS.stand, active && micS.standActive]} />
      <View style={[micS.base, active && micS.baseActive]} />
      {active && (
        <>
          <View style={micS.ring1} />
          <View style={micS.ring2} />
        </>
      )}
    </View>
  );
}

const create_micS = (OperationalColors: AuthColors) => StyleSheet.create({
  wrapper:      { width: 22, height: 22, alignItems: 'center', justifyContent: 'center', position: 'relative' },
  wrapperActive: {},
  body:         { width: 8, height: 11, borderRadius: 4, backgroundColor: OperationalColors.muted, position: 'absolute', top: 0 },
  bodyActive:   { backgroundColor: OperationalColors.canvas },
  neck:         { width: 12, height: 6, borderTopLeftRadius: 6, borderTopRightRadius: 6, borderWidth: 2, borderColor: OperationalColors.muted, borderBottomWidth: 0, position: 'absolute', top: 9, backgroundColor: 'transparent' },
  neckActive:   { borderColor: OperationalColors.onPrimary },
  stand:        { width: 2, height: 4, backgroundColor: OperationalColors.muted, position: 'absolute', top: 15 },
  standActive:  { backgroundColor: OperationalColors.canvas },
  base:         { width: 8, height: 2, borderRadius: 1, backgroundColor: OperationalColors.muted, position: 'absolute', top: 19 },
  baseActive:   { backgroundColor: OperationalColors.canvas },
  ring1:        { position: 'absolute', width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: 'rgba(248,247,245,0.4)', top: 2 },
  ring2:        { position: 'absolute', width: 24, height: 24, borderRadius: 12, borderWidth: 1, borderColor: 'rgba(248,247,245,0.2)', top: -1, left: -1 },
});

// ─── SEND ICON ────────────────────────────────────────────────────────────────
function SendIcon() {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const sendS = create_sendS(OperationalColors);

  return (
    <View style={sendS.wrapper}>
      <View style={sendS.arrowHead} />
      <View style={sendS.shaft} />
    </View>
  );
}

const create_sendS = (OperationalColors: AuthColors) => StyleSheet.create({
  wrapper:   { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  arrowHead: {
    width: 0, height: 0,
    borderLeftWidth: 6, borderLeftColor: 'transparent',
    borderRightWidth: 6, borderRightColor: 'transparent',
    borderBottomWidth: 9, borderBottomColor: OperationalColors.onPrimary,
    marginBottom: -1,
  },
  shaft: { width: 3, height: 10, backgroundColor: OperationalColors.canvas, borderRadius: 1.5 },
});

// ─── VOICE HOOK ───────────────────────────────────────────────────────────────
function useVoice(onResult: (t: string) => void) {
  const [listening, setListening] = useState(false);
  useSpeechRecognitionEvent('start',  () => setListening(true));
  useSpeechRecognitionEvent('end',    () => setListening(false));
  useSpeechRecognitionEvent('error',  () => setListening(false));
  useSpeechRecognitionEvent('result', e => {
    if (e.results[0]?.transcript) onResult(e.results[0].transcript);
  });
  const start = async () => {
    const p = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
    if (!p.granted) { alert('Microphone permission needed'); return; }
    ExpoSpeechRecognitionModule.start({ lang: 'en-US', interimResults: false });
  };
  const stop = () => ExpoSpeechRecognitionModule.stop();
  return { listening, start, stop };
}

// ─── QUICK PROMPTS ────────────────────────────────────────────────────────────
const QUICK_PROMPTS = [
  { label: '📊 Status',     q: 'How is my restaurant doing today?' },
  { label: '💰 Revenue',    q: "What is today's total revenue?" },
  { label: '🍽️ Top Items',  q: 'What are the top selling items today?' },
  { label: '⏰ Busy Hours', q: 'Show me the hourly sales trend today' },
];

// ─── LOADING PHASES ───────────────────────────────────────────────────────────
const PHASES = ['Generating query...', 'Fetching data...', 'Analyzing deeply...', 'Building insights...'];

// ─── APP ──────────────────────────────────────────────────────────────────────
export default function AiChat() {
  const { colors: OperationalColors, isDark: appearanceIsDark } = useAuthTheme();
  const s = create_s(OperationalColors);

  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText]  = useState('');
  const [busy, setBusy]  = useState(false);
  const scrollRef        = useRef<ScrollView>(null);

  const uid = () => Date.now().toString() + Math.random();

  const push = (m: Omit<UserMsg, 'id'> | Omit<LoadingMsg, 'id'> | Omit<ErrorMsg, 'id'> | Omit<ResultMsg, 'id'>) => {
    const id = uid();
    setMsgs(p => [...p, { ...m, id } as Msg]);
    return id;
  };

  const patch = (id: string, updates: Record<string, unknown>) =>
    setMsgs(p => p.map(m => m.id === id ? { ...m, ...updates } as Msg : m));

  const handleContentSizeChange = () => {
    scrollRef.current?.scrollToEnd({ animated: true });
  };

  const ask = async (q?: string) => {
    const query = (q ?? text).trim();
    if (!query || busy) return;
    setText('');
    setBusy(true);

    push({ type: 'user', text: query });
    const lid = push({ type: 'loading', phase: PHASES[0], elapsed: 0 });

    let pi = 0;
    const phaseTimer = setInterval(() => {
      if (pi < PHASES.length - 1) patch(lid, { phase: PHASES[++pi] });
      else patch(lid, { phase: PHASES[PHASES.length - 1] });
    }, 1800);

    let secs = 0;
    const elapsedTimer = setInterval(() => {
      patch(lid, { elapsed: ++secs });
    }, 1000);

    try {
      const res = await apiClient.fetchAIReport(query);
      clearInterval(phaseTimer);
      clearInterval(elapsedTimer);
      patch(lid, { type: 'result', data: { ...res, _q: query } });
    } catch (e: unknown) {
      clearInterval(phaseTimer);
      clearInterval(elapsedTimer);
      patch(lid, { type: 'error', text: e instanceof Error ? e.message : 'Something went wrong' });
    } finally {
      setBusy(false);
    }
  };

  const { listening, start: startVoice, stop: stopVoice } = useVoice(t => {
    setText(t);
    ask(t);
  });

  const canSend = !!text.trim() && !busy;

  return (
    <SafeAreaView edges={['top','left','right','bottom']} style={s.container}><KeyboardAvoidingView
      style={s.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
    >
      <StatusBar style={appearanceIsDark ? 'light' : 'dark'} />

      {/* HEADER */}
      <View style={s.header}>
        <View>
          <Text style={s.title}>Mila Mirissa AI</Text>
          <Text style={s.subtitle}>Ask anything about your sales</Text>
        </View>
        {msgs.length > 0 && (
          <TouchableOpacity onPress={() => setMsgs([])} style={s.clearBtn}>
            <Text style={s.clearTxt}>Clear</Text>
          </TouchableOpacity>
        )}
      </View>

      <ScrollView
        ref={scrollRef}
        style={s.scroll}
        contentContainerStyle={{ paddingBottom: 20 }}
        onContentSizeChange={handleContentSizeChange}
        keyboardShouldPersistTaps="handled"
      >
        {/* EMPTY STATE */}
        {msgs.length === 0 && (
          <View style={s.emptyState}>
            <Text style={s.emptyEmoji}>✦</Text>
            <Text style={s.emptyTitle}>Ask your AI analyst</Text>
            <Text style={s.emptyHint}>Type, speak, or tap a quick question below</Text>
            <View style={s.quickGrid}>
              {QUICK_PROMPTS.map((qp, i) => (
                <TouchableOpacity key={i} style={s.quickBtn} onPress={() => ask(qp.q)}>
                  <Text style={s.quickBtnTxt}>{qp.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </View>
        )}

        {/* MESSAGES */}
        {msgs.map(m => {
          if (m.type === 'user') return (
            <View key={m.id} style={s.userBubble}>
              <Text style={s.userTxt}>{m.text}</Text>
            </View>
          );
          if (m.type === 'loading') return (
            <LoadingCard key={m.id} phase={m.phase} elapsed={m.elapsed} />
          );
          if (m.type === 'error') return (
            <View key={m.id} style={s.errorBubble}>
              <Text style={s.errorTxt}>⚠ {m.text}</Text>
            </View>
          );
          if (m.type === 'result') return (
            <View key={m.id} style={s.aiWrap}>
              <DeepResult data={m.data} onNBA={(q) => ask(q)} />
            </View>
          );
          return null;
        })}
      </ScrollView>

      {/* INPUT DOCK */}
      <View style={s.dock}>

        {/* MIC BUTTON */}
        <TouchableOpacity
          activeOpacity={0.85}
          style={[s.micBtn, listening && s.micBtnActive]}
          onPress={listening ? stopVoice : startVoice}
        >
          {listening && <View style={s.micGlowRing} />}
          <View style={s.micIconWrap}>
            <MicIcon active={listening} />
          </View>
          {listening && (
            <View style={s.liveTag}>
              <View style={s.liveDot} />
              <Text style={s.liveTxt}>LIVE</Text>
            </View>
          )}
        </TouchableOpacity>

        {/* TEXT INPUT */}
        <TextInput keyboardAppearance={appearanceIsDark ? 'dark' : 'light'}
          style={[s.input, listening && s.inputListening]}
          placeholder={listening ? 'Listening...' : 'Ask about your restaurant...'}
          placeholderTextColor={listening ? '#dc2626' : OperationalColors.disabled}
          value={text}
          onChangeText={setText}
          onSubmitEditing={() => ask()}
          returnKeyType="send"
          multiline
          editable={!listening}
        />

        {/* SEND BUTTON */}
        <TouchableOpacity
          activeOpacity={0.85}
          style={[s.sendBtn, !canSend && s.sendBtnDisabled]}
          onPress={() => ask()}
          disabled={!canSend}
        >
          <View style={s.sendShine} />
          {busy
            ? <ActivityIndicator color={OperationalColors.onPrimary} size="small" />
            : <SendIcon />
          }
        </TouchableOpacity>

      </View>
    </KeyboardAvoidingView></SafeAreaView>
  );
}

// ─── STYLES ───────────────────────────────────────────────────────────────────
const create_s = (OperationalColors: AuthColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: OperationalColors.canvas },

  // Header
  header: {paddingTop:18,paddingBottom:22,paddingHorizontal:25,backgroundColor:OperationalColors.canvas,borderBottomWidth:1,borderColor:OperationalColors.border,flexDirection:'row',justifyContent:'space-between',alignItems:'center',gap:12},
  title:    {fontSize:27,fontWeight:'700',letterSpacing:-1,color:OperationalColors.text},
  subtitle: {fontSize:11,color:OperationalColors.muted,marginTop:7},
  clearBtn: { paddingHorizontal: 12, paddingVertical: 6, backgroundColor: OperationalColors.surfaceAlt, borderRadius: 8 },
  clearTxt: { fontSize: 12, color: OperationalColors.muted, fontWeight: '500' },

  scroll: {flex:1,paddingHorizontal:25,paddingTop:20},

  // Empty state
  emptyState: {alignItems:'flex-start',marginTop:27,gap:12},
  emptyEmoji: {fontSize:29,marginBottom:8,color:OperationalColors.primary,backgroundColor:OperationalColors.surfaceAlt,padding:13,borderRadius:16},
  emptyTitle: {fontSize:24,fontWeight:'700',letterSpacing:-0.7,color:OperationalColors.text},
  emptyHint:  {fontSize:12,lineHeight:20,color:OperationalColors.muted},
  quickGrid:  { flexDirection: 'row', flexWrap: 'wrap', gap: 10, justifyContent: 'center', marginTop: 16 },
  quickBtn:   {backgroundColor:OperationalColors.surface,borderRadius:10,paddingHorizontal:14,paddingVertical:13,borderWidth:1,borderColor:OperationalColors.border,minHeight:44},
  quickBtnTxt: {fontSize:11,color:OperationalColors.text,fontWeight:'500'},

  // Messages
  userBubble: {alignSelf:'flex-end',backgroundColor:OperationalColors.surfaceAlt,borderWidth:1,borderColor:OperationalColors.border,borderRadius:15,padding:16,marginBottom:15,maxWidth:'88%'},
  userTxt: {fontSize:13,lineHeight:21,color:OperationalColors.text},

  loadingBubble: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    backgroundColor: OperationalColors.surface, borderRadius: 12,
    padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: OperationalColors.border,
  },
  loadingTxt:     { fontSize: 13, color: OperationalColors.muted, flex: 1 },
  loadingElapsed: { fontSize: 12, color: OperationalColors.disabled, fontVariant: ['tabular-nums'] },

  errorBubble: {
    backgroundColor: '#fef2f2', borderRadius: 12,
    padding: 14, marginBottom: 12,
    borderWidth: 1, borderColor: '#fecaca',
  },
  errorTxt: { color: '#dc2626', fontSize: 13 },

  aiWrap: { marginBottom: 12 },

  // Result box
  resultBox: {
    backgroundColor: OperationalColors.canvas, borderRadius: 16,
    padding: 16, borderWidth: 1, borderColor: OperationalColors.border,
    elevation: 0, shadowColor: '#000', shadowOpacity: 0,
    shadowRadius: 6, shadowOffset: { width: 0, height: 2 },
  },
  topRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 14, marginBottom: 4 },

  // Fallback
  fallbackNotice: {
    marginTop: 8, backgroundColor: '#FFFBEB',
    borderRadius: 8, padding: 8,
    borderWidth: 1, borderColor: '#fde68a',
  },
  fallbackTxt: { fontSize: 12, color: '#92400e' },

  // Score ring
  scoreWrap:  { alignItems: 'center', gap: 4 },
  scoreRing:  { width: 64, height: 64, borderRadius: 32, borderWidth: 4, alignItems: 'center', justifyContent: 'center' },
  scoreNum:   { fontSize: 20, fontWeight: '800', lineHeight: 24 },
  scoreOutOf: { fontSize: 9, color: OperationalColors.disabled, marginTop: -2 },
  scoreLabel: { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },

  directAnswer: { fontSize: 14, fontWeight: '500', color: OperationalColors.text, lineHeight: 22, flex: 1 },

  section:      { marginTop: 14, paddingTop: 14, borderTopWidth: 1, borderColor: OperationalColors.surfaceAlt },
  sectionTitle: { fontSize: 10, fontWeight: '700', color: OperationalColors.disabled, letterSpacing: 1, marginBottom: 10 },

  // Metrics
  metricCard:  { backgroundColor: OperationalColors.surface, borderRadius: 16, padding: 12, minWidth: 110, borderWidth: 1, borderColor: OperationalColors.border },
  metricLabel: { fontSize: 11, color: OperationalColors.muted, marginBottom: 4 },
  metricValue: { fontSize: 16, fontWeight: '800', color: OperationalColors.text, marginBottom: 2 },
  metricTrend: { fontSize: 11, fontWeight: '500' },

  // Chart
  chartBox:    { gap: 4 },
  chartTitle:  { fontSize: 11, fontWeight: '700', color: '#1e3a8a', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
  pieBar:      { flexDirection: 'row', borderRadius: 6, overflow: 'hidden', height: 14, marginBottom: 8 },
  pieLegendRow:{ flexDirection: 'row', alignItems: 'center', gap: 8 },
  pieDot:      { width: 10, height: 10, borderRadius: 2 },
  chartLabel:  { fontSize: 12, color: OperationalColors.muted, flex: 1 },
  chartVal:    { fontSize: 12, color: OperationalColors.text, fontWeight: '600' },
  barLabelRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 3 },
  barTrack:    { height: 7, backgroundColor: OperationalColors.surfaceAlt, borderRadius: 4, overflow: 'hidden' },
  barFill:     { height: 7, borderRadius: 4 },

  // Highlights
  highlightCard:   { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderRadius: 16, padding: 10, borderLeftWidth: 3 },
  highlightIcon:   { fontSize: 16, lineHeight: 22 },
  highlightTitle:  { fontSize: 13, fontWeight: '700', color: OperationalColors.text, marginBottom: 2 },
  highlightDetail: { fontSize: 12, color: OperationalColors.muted, lineHeight: 18 },

  // Suggestions
  suggCard:      { backgroundColor: OperationalColors.surface, borderRadius: 16, padding: 12, borderWidth: 1, borderColor: OperationalColors.border },
  suggHeader:    { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  priorityBadge: { borderRadius: 4, paddingHorizontal: 7, paddingVertical: 2 },
  priorityText:  { fontSize: 10, fontWeight: '700', textTransform: 'uppercase', letterSpacing: 0.5 },
  suggAction:    { fontSize: 13, fontWeight: '700', color: OperationalColors.text, flex: 1 },
  suggWhy:       { fontSize: 12, color: OperationalColors.muted, lineHeight: 18, marginBottom: 4 },
  suggImpact:    { fontSize: 12, color: OperationalColors.primary, fontWeight: '500' },

  // NBA
  nbaWrap:    { gap: 8 },
  nbaLabel:   { fontSize: 10, fontWeight: '700', color: OperationalColors.disabled, letterSpacing: 1 },
  nbaChip:    { backgroundColor: OperationalColors.surfaceAlt, borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, borderWidth: 1, borderColor: OperationalColors.border },
  nbaChipTxt: { fontSize: 12, fontWeight: '600', color: OperationalColors.primary },

  // ── INPUT DOCK ──────────────────────────────────────────────────────────────
  dock: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 28 : 12,
    backgroundColor: OperationalColors.canvas,
    borderTopWidth: 1,
    borderColor: OperationalColors.border,
    shadowColor: '#000',
    shadowOpacity: 0,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: -2 },
    elevation: 0,
  },

  // ── MIC BUTTON ──────────────────────────────────────────────────────────────
  micBtn: {
    width: 46, height: 46, borderRadius: 14,
    backgroundColor: OperationalColors.surfaceAlt,
    borderWidth: 1.5, borderColor: OperationalColors.border,
    alignItems: 'center', justifyContent: 'center',
    overflow: 'visible',
    shadowColor: '#000', shadowOpacity: 0, shadowRadius: 4, shadowOffset: { width: 0, height: 2 },
    elevation: 0,
  },
  micBtnActive: {
    backgroundColor: '#ef4444',
    borderColor: '#dc2626',
    shadowColor: '#ef4444', shadowOpacity: 0, shadowRadius: 10, shadowOffset: { width: 0, height: 4 },
    elevation: 0,
  },
  micGlowRing: {
    position: 'absolute',
    width: 58, height: 58, borderRadius: 18,
    borderWidth: 2, borderColor: 'rgba(239,68,68,0.3)',
    top: -6, left: -6,
  },
  micIconWrap: { alignItems: 'center', justifyContent: 'center' },
  liveTag: {
    position: 'absolute', bottom: -9,
    flexDirection: 'row', alignItems: 'center', gap: 2,
    backgroundColor: '#dc2626', borderRadius: 4,
    paddingHorizontal: 4, paddingVertical: 1,
    borderWidth: 1.5, borderColor: OperationalColors.onPrimary,
  },
  liveDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: OperationalColors.canvas },
  liveTxt: { fontSize: 7, fontWeight: '800', color: OperationalColors.onPrimary, letterSpacing: 0.5 },

  // ── TEXT INPUT ──────────────────────────────────────────────────────────────
  input: {
    flex: 1,
    backgroundColor: OperationalColors.surface,
    borderRadius: 14,
    paddingHorizontal: 14, paddingVertical: 11,
    fontSize: 14, color: OperationalColors.text,
    borderWidth: 1.5, borderColor: OperationalColors.border,
    maxHeight: 100, minHeight: 46,
  },
  inputListening: {
    borderColor: '#fca5a5',
    backgroundColor: '#FFF5F5',
  },

  // ── SEND BUTTON ─────────────────────────────────────────────────────────────
  sendBtn: {
    width: 46, height: 46, borderRadius: 14,
    backgroundColor: OperationalColors.primary,
    alignItems: 'center', justifyContent: 'center',
    overflow: 'hidden',
    shadowColor: OperationalColors.primary, shadowOpacity: 0, shadowRadius: 8, shadowOffset: { width: 0, height: 4 },
    elevation: 0,
  },
  sendBtnDisabled: {
    backgroundColor: '#93c5fd',
    shadowOpacity: 0,
    elevation: 0,
  },
  sendShine: {
    position: 'absolute',
    top: 4, left: 5,
    width: 16, height: 8,
    borderRadius: 6,
    backgroundColor: 'rgba(248,247,245,0.22)',
    transform: [{ rotate: '-30deg' }],
  },
});
const micS = create_micS(OperationalColors);
const sendS = create_sendS(OperationalColors);
const s = create_s(OperationalColors);
