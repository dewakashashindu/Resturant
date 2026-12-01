import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Easing, Image, ScrollView, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { ReadableText as Text } from '../../components/ReadableText';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { getHomeLayout } from '../../constants/homeLayout';
import { AppAlert } from '../../services/appAlert';
import { useAuthStore } from '../../services/authStore';
import { useCartStore } from '../../services/cartStore';
import { useMenuSessionStore } from '../../services/menuSessionStore';
import { useOrderStore } from '../../services/orderStore';

export default function HomeScreen() {
  const router = useRouter();
  const { colors: C, isDark } = useAuthTheme();
  const styles = useMemo(() => createStyles(C), [C]);
  const { width, height } = useWindowDimensions();

  const [currentDate, setCurrentDate] = useState(new Date());

  const userName = useAuthStore((state) => state.user?.userName);
  const stationType = useAuthStore((state) => state.user?.stationType);
  const savedMenuSession = useMenuSessionStore((state) => state.diningSession);
  const clearMenuSession = useMenuSessionStore((state) => state.clearDiningSession);
  const clearCart = useCartStore((state) => state.clearCart);
  const clearLastConfirmedOrder = useOrderStore((state) => state.clearLastConfirmedOrder);
  const displayName = userName?.trim() || 'Welcome';
  const initials = userName?.trim().split(/\s+/).filter(Boolean).slice(0, 2).map(part => part[0]).join('').toUpperCase() || 'MM';

  useEffect(() => {
    const id = setInterval(() => setCurrentDate(new Date()), 60 * 1000);
    return () => {
      clearInterval(id);
    };
  }, []);

  const formattedDate = currentDate.toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: '2-digit',
    year: 'numeric',
  });

  const getGreeting = (d: Date) => {
    const h = d.getHours();
    if (h < 12) return 'Good Morning,';
    if (h < 17) return 'Good Afternoon,';
    return 'Good Evening,';
  };

  const greetingText = getGreeting(currentDate);

  const openMenuCard = () => {
    if (!savedMenuSession) {
      router.push('/Screens/menutbl_selection' as any);
      return;
    }

    // Starting a new Menu Card order is an intentional choice, not a protected
    // exit. Therefore this prompt never asks for a staff password.
    AppAlert.alert(
      'Saved Menu Card',
      'A Menu Card order is already in progress. Would you like to continue it or clear it and start a new order?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear & New',
          style: 'destructive',
          onPress: () => {
            clearCart();
            clearMenuSession();
            clearLastConfirmedOrder();
            router.push('/Screens/menutbl_selection' as any);
          },
        },
        {
          text: 'Continue Existing',
          onPress: () => router.push('/menu/menu_welcome' as any),
        },
      ],
    );
  };

  const { fontScale } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const layout = getHomeLayout(width - insets.left - insets.right, height, fontScale);

  const cards: {
    title: string;
    subtitle: string;
    visible: boolean;
    route: string;
    ionIcon: React.ComponentProps<typeof Ionicons>['name'];
  }[] = [
    {
      title: 'Order Taking',
      subtitle: 'Table POS',
      visible: true, // Hide from Home screen, but still accessible via BottomBar
      route: '/Screens/operation',
      ionIcon: 'receipt-outline',
    },
    {
      title: 'Dashboard',
      subtitle: 'Live Overview',
      visible: false,
      route: '/Screens/Dashboard',
      ionIcon: 'grid-outline',
    },
    {
      title: 'Menu Card',
      subtitle: 'Items & Pricing',
      visible: true, // Hide from Home screen, but still accessible via BottomBar
      route: '/Screens/menutbl_selection',
      ionIcon: 'restaurant-outline',
    },
    {
      title: 'Feedback Collector',
      subtitle: 'Guest Feedback',
      visible: false,
      route: '/Screens/white',
      ionIcon: 'chatbubble-ellipses-outline',
    },
    {
      title: 'Sales Report',
      subtitle: 'Revenue Report',
      visible: false,
      route: '/Screens/white',
      ionIcon: 'bar-chart-outline',
    },
    {
      title: 'Settings',
      subtitle: 'System Controls',
      visible: true,
      route: '/Screens/settings',
      ionIcon: 'settings-outline',
    },
    {
      title: 'KDS',
      subtitle: 'Kitchen Display',
      visible: true,
      route: '/Screens/KDSHomeScreen',
      ionIcon: 'flame-outline',
    },
    {
      title: 'BDS',
      subtitle: 'Bar Display',
      visible: true, // Hide from Home screen, but still accessible via BottomBar
      route: '/Screens/BDSHomeScreen',
      ionIcon: 'wine-outline',
    },
  ];

  const visibleCards = cards.filter(item => item.visible)
    .filter(item => item.title !== 'KDS' || stationType !== 'B')
    .filter(item => item.title !== 'BDS' || stationType !== 'K');
  const feature = visibleCards.find(item => item.title === 'Order Taking');
  const modules = visibleCards.filter(item => item.title !== 'Order Taking');
  const openCard = (item: typeof cards[number]) => {
    if (item.title === 'Menu Card') { openMenuCard(); return; }
    router.push(item.route as any);
  };

  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} backgroundColor={C.canvas} />
      <ScrollView style={styles.content} contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <View style={[styles.header, { paddingHorizontal: layout.padding }]}>
          <HomeEntry index={0}>
            <View style={styles.headerTop}><Text style={styles.workspaceLabel}>STAFF WORKSPACE</Text><View style={styles.avatar}><Text style={styles.initials}>{initials}</Text></View></View>
            <View style={styles.logoRow}>
              <Image source={require('../../assets/images/millamirissa.png')} style={[styles.logo, { width: layout.split ? 65 : 57, height: layout.split ? 77 : 66 }]} resizeMode="contain" accessible accessibilityLabel="Mila Mirissa" />
              <Text style={styles.brandName}>MILA MIRISSA</Text>
            </View>
          </HomeEntry>
          <HomeEntry index={1}>
            <View style={[styles.welcomePanel, { flexDirection: layout.stackGreeting ? 'column' : 'row', alignItems: layout.stackGreeting ? 'flex-start' : 'center' }]}>
              <View style={styles.greetingBlock}><Text style={styles.greeting}>{greetingText}</Text><Text style={[styles.name, { fontSize: layout.nameSize }]}>{displayName}</Text></View>
              <View style={styles.dateContainer}><Ionicons name="calendar-outline" size={13} color={C.primary} /><Text style={styles.dateText}>{formattedDate}</Text></View>
            </View>
          </HomeEntry>
        </View>
        <View style={[styles.main, { paddingHorizontal: layout.padding }]}>
          <HomeEntry index={2}><View style={styles.sectionRow}><View style={{ flex: 1 }}><Text style={styles.sectionTitle}>Quick Access</Text><Text style={styles.sectionSubtitle}>Everything you need, in one place.</Text></View>{width >= 360 && <Text style={styles.workspacePill}>YOUR WORKSPACE</Text>}</View></HomeEntry>
          <View style={{ flexDirection: layout.split && feature ? 'row' : 'column', gap: layout.split ? 17 : 14 }}>
            {feature && <HomeTile title={feature.title} subtitle="Table POS · Start an order" icon={feature.ionIcon} index={3} featured horizontalFeature={!layout.split} colors={C} width={layout.featureWidth} minHeight={layout.split ? 330 : 187} onPress={() => openCard(feature)} />}
            <View style={[styles.grid, { width: layout.split && feature ? layout.gridWidth : layout.available, gap: layout.gap }]}>
              {modules.map((item, index) => <HomeTile key={item.title} title={item.title} subtitle={item.subtitle} icon={item.ionIcon} index={Math.min(index + 3, 6)} colors={C} width={layout.cardWidth} minHeight={layout.cardMinHeight} onPress={() => openCard(item)} />)}
            </View>
          </View>
          <HomeEntry index={6}><View style={styles.footerRow}><View style={styles.footerLine} /><Text style={styles.footerText}>MILA MIRISSA · MADE FOR SERVICE</Text><View style={styles.footerLine} /></View></HomeEntry>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function HomeEntry({ children, index, style }: { children: React.ReactNode; index: number; style?: React.ComponentProps<typeof Animated.View>['style'] }) {
  const value = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const animation = Animated.timing(value, { toValue: 1, duration: 350, delay: index * 45, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [value, index]);
  return <Animated.View style={[style, { opacity: value, transform: [{ translateY: value.interpolate({ inputRange: [0, 1], outputRange: [9, 0] }) }] }]}>{children}</Animated.View>;
}
function HomeTile({ title, subtitle, icon, index, featured = false, horizontalFeature = false, colors: C, width, minHeight, onPress }: {
  title: string; subtitle: string; icon: React.ComponentProps<typeof Ionicons>['name']; index: number; featured?: boolean; horizontalFeature?: boolean; colors: AuthColors; width: number; minHeight: number; onPress: () => void;
}) {
  const styles = useMemo(() => createStyles(C), [C]);
  const scale = useRef(new Animated.Value(1)).current;
  useEffect(() => () => scale.stopAnimation(), [scale]);
  const press = (toValue: number) => Animated.timing(scale, { toValue, duration: 110, useNativeDriver: true }).start();
  const foreground = featured ? C.onPrimary : C.primary;
  return <HomeEntry index={index} style={{ width, minHeight }}><Animated.View style={{ flex: 1, transform: [{ scale }] }}>
    <TouchableOpacity style={[styles.card, { minHeight }, featured && styles.feature]} activeOpacity={0.95} onPressIn={() => press(0.98)} onPressOut={() => press(1)} onPress={onPress} accessibilityRole="button" accessibilityLabel={`${title}, ${subtitle}`}>
      {featured && <View pointerEvents="none" style={styles.featureCircle} />}
      <View style={styles.cardTop}><View style={[styles.iconBox, featured && styles.featureIcon]}><Ionicons name={icon} size={featured ? 24 : 22} color={foreground} /></View>{featured ? <Text style={styles.startLabel}>START HERE</Text> : <Ionicons name="arrow-forward" size={15} color={C.muted} />}</View>
      <View style={[styles.cardBody, horizontalFeature && { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between', gap: 10 }]}><View style={{ flexShrink: 1 }}><Text style={[styles.cardTitle, featured && styles.featureTitle]}>{title}</Text><Text style={[styles.cardSubtitle, featured && styles.featureSubtitle]}>{subtitle}</Text></View>{featured && <View style={[styles.featureArrow, horizontalFeature && { marginTop: 0 }]}><Ionicons name="arrow-forward" size={18} color={C.onPrimary} /></View>}</View>
    </TouchableOpacity>
  </Animated.View></HomeEntry>;
}
const createStyles = (C: AuthColors) => StyleSheet.create({
  container: { flex: 1, backgroundColor: C.canvas }, content: { flex: 1 }, scrollContent: { flexGrow: 1, paddingBottom: 24 },
  header: { width: '100%', maxWidth: 1100, alignSelf: 'center', paddingTop: 15 }, headerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  workspaceLabel: { color: C.muted, fontSize: 8, letterSpacing: 1.7, fontWeight: '600' }, avatar: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center' }, initials: { color: C.primary, fontWeight: '700', fontSize: 10 },
  logoRow: { alignItems: 'center', marginTop: -8, marginBottom: 23 }, logo: {}, brandName: { fontSize: 9, letterSpacing: 2.8, fontWeight: '600', color: C.primary, marginTop: 7 },
  welcomePanel: { borderTopWidth: 1, borderBottomWidth: 1, borderColor: C.border, paddingVertical: 21, gap: 16, justifyContent: 'space-between' }, greetingBlock: { flexShrink: 1, minWidth: 0 }, greeting: { color: C.muted, fontSize: 11, marginBottom: 7 }, name: { color: C.text, fontWeight: '700', letterSpacing: -0.7 },
  dateContainer: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.surfaceAlt, borderRadius: 8, paddingVertical: 9, paddingHorizontal: 11, maxWidth: '100%', flexShrink: 1 }, dateText: { color: C.primary, fontSize: 10, flexShrink: 1, lineHeight: 16 },
  main: { width: '100%', maxWidth: 1100, alignSelf: 'center', paddingTop: 27 }, sectionRow: { flexDirection: 'row', gap: 10, alignItems: 'center', marginBottom: 20 }, sectionTitle: { color: C.text, fontSize: 19, letterSpacing: -0.4, fontWeight: '700' }, sectionSubtitle: { color: C.muted, fontSize: 11, marginTop: 6 }, workspacePill: { color: C.muted, fontSize: 8, letterSpacing: 1, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 20, backgroundColor: C.surfaceAlt },
  grid: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch' }, card: { flex: 1, backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, borderRadius: 18, padding: 18, justifyContent: 'space-between', overflow: 'hidden' }, feature: { backgroundColor: C.primary, borderColor: C.primary, borderRadius: 21, padding: 24 },
  featureCircle: { position: 'absolute', width: 175, height: 175, borderRadius: 90, borderWidth: 22, borderColor: 'rgba(255,255,255,0.06)', bottom: -85, right: -42 }, cardTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, alignItems: 'center' }, iconBox: { width: 38, height: 38, borderRadius: 11, backgroundColor: C.surfaceAlt, alignItems: 'center', justifyContent: 'center' }, featureIcon: { width: 42, height: 42, borderRadius: 12, backgroundColor: 'rgba(255,255,255,0.16)' }, startLabel: { fontSize: 8, letterSpacing: 1.2, color: C.onPrimary, opacity: 0.65, flexShrink: 1 },
  cardBody: { marginTop: 22 }, cardTitle: { fontSize: 14, color: C.text, fontWeight: '700' }, cardSubtitle: { fontSize: 11, color: C.muted, marginTop: 6, lineHeight: 17 }, featureTitle: { fontSize: 24, letterSpacing: -0.65, color: C.onPrimary }, featureSubtitle: { color: C.onPrimary, opacity: 0.7 }, featureArrow: { marginTop: 20, width: 35, height: 35, borderRadius: 18, borderWidth: 1, borderColor: 'rgba(255,255,255,0.35)', alignItems: 'center', justifyContent: 'center' },
  footerRow: { flexDirection: 'row', gap: 9, alignItems: 'center', marginTop: 27 }, footerLine: { flex: 1, height: 1, backgroundColor: C.border }, footerText: { color: C.muted, fontSize: 8, letterSpacing: 1.3, flexShrink: 1, textAlign: 'center' },
});
