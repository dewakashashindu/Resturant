import AppAlertHost from '../components/AppAlertHost';
import OpenItemEditor from '../components/OpenItemEditor';
import SetMenuEditor from '../components/SetMenuEditor';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import { Stack, usePathname, useRootNavigationState, useRouter } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useKeepAwake } from 'expo-keep-awake';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useRef } from 'react';
import { ActivityIndicator, AppState, AppStateStatus, StyleSheet, View } from 'react-native';
import 'react-native-reanimated';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useColorScheme } from '@/hooks/use-color-scheme';
import { syncGlobalOrderDescriptions } from '../services/api';
import { useAuthStore } from '../services/authStore';
import { AppProvider } from '../AppContext';
import NotificationPolling from '../components/NotificationPolling';
import { useIsLargeDisplay } from '../services/kdsLayout';
import {
  applyRouteOrientation,
  isRotatableRoute,
  primeOrientation,
} from '../services/screenOrientation';
import NotificationToastBubble from '../components/NotificationToastBubble';

void SplashScreen.preventAutoHideAsync().catch(() => {});

// Portrait for the very first frame — the board screens switch to landscape
// only once they are actually on screen (see OrientationGate below).
primeOrientation();

// Background ගිය timestamp save/read කරන key
const BG_TIMESTAMP_KEY = 'app_background_timestamp';
const AUTO_LOGOUT_DELAY_MS = 1 * 60 * 1000; // 1 minute

export const unstable_settings = {
  anchor: 'auth/login',
};

/**
 * Orientation gate.
 *
 *   free   → KDS, BDS, Settings (and login / sign-up) follow the device: the
 *            phone is upright → portrait, the phone is turned → landscape.
 *   pinned → every other screen is portrait, always.
 *
 * A TV / Android box has no accelerometer, so it is never pinned.
 */
function OrientationGate() {
  const pathname = usePathname();
  const largeDisplay = useIsLargeDisplay();
  const rotatable = isRotatableRoute(pathname);

  useEffect(() => {
    void applyRouteOrientation(rotatable, largeDisplay);
  }, [rotatable, largeDisplay]);

  // A rotation performed while the app was in the background must not survive
  // into a portrait screen, so the rule is re-applied on resume as well.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      if (nextAppState === 'active') {
        void applyRouteOrientation(rotatable, largeDisplay);
      }
    });
    return () => subscription.remove();
  }, [rotatable, largeDisplay]);

  return null;
}

function LoadingScreen() {
  return (
    <View style={styles.loadingContainer}>
      <ActivityIndicator size="large" color="#72563C" />
    </View>
  );
}

function AuthGate() {
  const router = useRouter();
  const rootNavigationState = useRootNavigationState();
  const token = useAuthStore((state) => state.token);
  const isHydrated = useAuthStore((state) => state.isHydrated);
  const hydrateAuth = useAuthStore((state) => state.hydrateAuth);
  const lockSession = useAuthStore((state) => state.lockSession);
  const appStateRef = useRef<AppStateStatus>(AppState.currentState);
  // Second safety net for the "only these three screens rotate" rule: the
  // native stack can pin the orientation of a screen itself, independently of
  // expo-screen-orientation. A TV panel is never pinned.
  const largeDisplayDevice = useIsLargeDisplay();
  const stackOrientation = largeDisplayDevice ? {} : { orientation: 'portrait' };

  const isAuthenticated = Boolean(token);

  // App start වෙද්දී — background ගිය time check කරලා logout වෙන්නද බලනවා
  useEffect(() => {
    void syncGlobalOrderDescriptions();
    // Menu data is intentionally hydrated only after a successful password
    // login (or by explicit Settings sync), never before credentials confirm.
    void hydrateAuth()
      .catch((error) => {
        console.log('[AuthGate] hydrateAuth failed', error);
      })
      .finally(async () => {
        // App open වෙද්දී — background timestamp check
        try {
          const { storage } = await import('../services/storage');
          const savedTs = storage.getString(BG_TIMESTAMP_KEY);
          if (savedTs) {
            const elapsed = Date.now() - Number(savedTs);
            console.log('[AuthGate] Time since background:', Math.round(elapsed / 1000), 's');
            if (elapsed >= AUTO_LOGOUT_DELAY_MS) {
              console.log('[AuthGate] Auto-logout triggered on app open');
              await lockSession();
            }
            storage.set(BG_TIMESTAMP_KEY, '');
          }
        } catch (err) {
          console.log('[AuthGate] background timestamp check failed', err);
        }
        void SplashScreen.hideAsync().catch(() => {});
      });
  }, [hydrateAuth, lockSession]);

  // Redirect — isAuthenticated change වෙද්දී
  useEffect(() => {
    if (!isHydrated || !rootNavigationState?.key) return;

    const target = isAuthenticated ? '/(tabs)' : '/auth/login';
    const timer = setTimeout(() => {
      router.replace(target);
    }, 0);

    return () => {
      clearTimeout(timer);
    };
  }, [isAuthenticated, isHydrated, router, rootNavigationState?.key]);

  // AppState listener — background ගිය time MMKV ගේ save කරනවා
  // App kill කළාත් timestamp persist වෙනවා → next open ගේ check කරනවා
  useEffect(() => {
    const subscription = AppState.addEventListener('change', async (nextAppState) => {
      const previousAppState = appStateRef.current;
      appStateRef.current = nextAppState;

      const wentBackground =
        (nextAppState === 'background' || nextAppState === 'inactive') &&
        previousAppState === 'active';

      const resumed =
        (previousAppState === 'background' || previousAppState === 'inactive') &&
        nextAppState === 'active';

      if (wentBackground) {
        // Background ගිය exact time save කරනවා
        try {
          const { storage } = await import('../services/storage');
          storage.set(BG_TIMESTAMP_KEY, String(Date.now()));
          console.log('[AuthGate] Background timestamp saved');
        } catch (err) {
          console.log('[AuthGate] Failed to save background timestamp', err);
        }
      }

      if (resumed) {
        // Foreground ආවම — background timestamp check කරලා logout කරන්නද බලනවා
        try {
          const { storage } = await import('../services/storage');
          const savedTs = storage.getString(BG_TIMESTAMP_KEY);
          if (savedTs) {
            const elapsed = Date.now() - Number(savedTs);
            console.log('[AuthGate] Resumed after', Math.round(elapsed / 1000), 's');
            if (elapsed >= AUTO_LOGOUT_DELAY_MS) {
              console.log('[AuthGate] Auto-logout triggered on resume');
              storage.set(BG_TIMESTAMP_KEY, '');
              await lockSession();
            } else {
              storage.set(BG_TIMESTAMP_KEY, '');
            }
          }
        } catch (err) {
          console.log('[AuthGate] Failed to check background timestamp on resume', err);
        }
      }
    });

    return () => {
      subscription.remove();
    };
  }, [lockSession]);

  if (!isHydrated) {
    return <LoadingScreen />;
  }

  return (
    <View style={styles.navigationRoot}>
      <Stack screenOptions={{ headerShown: false, ...(stackOrientation as any) }}>
        <Stack.Screen
          name="auth/login"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen
          name="auth/signup"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen
          name="auth/forgotpassword"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen
          name="auth/resetpassword"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen name="Screens/operation" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/tableselection" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/definetable" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/paxcount" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/selectitems" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/cart" options={{ headerShown: false }} />
        <Stack.Screen
          name="Screens/settings"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen name="Screens/notifications" options={{ headerShown: false }} />
        <Stack.Screen name="auth/changepassword" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/BillingScreen" options={{ headerShown: false }} />
        <Stack.Screen name="Screens/manageaccess" options={{ headerShown: false }} />
        <Stack.Screen
          name="Screens/KDSHomeScreen"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen
          name="Screens/BDSHomeScreen"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen
          name="Screens/kds-unavailable"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen
          name="Screens/kds-day-report"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
        <Stack.Screen
          name="Screens/kds-dashboard"
          options={{ headerShown: false, ...((largeDisplayDevice ? {} : { orientation: 'default' }) as any) }}
        />
      </Stack>
      <SetMenuEditor />
      <OpenItemEditor />
      <OrientationGate />
      <NotificationPolling />
      <NotificationToastBubble />
      <AppAlertHost />
    </View>
  );
}

export default function RootLayout() {
  // KDS and order-terminal devices must remain visible while the app is open.
  useKeepAwake();
  const colorScheme = useColorScheme();

  return (
    <SafeAreaProvider>
      <AppProvider>
        <ThemeProvider value={colorScheme === 'dark' ? DarkTheme : DefaultTheme}>
          <AuthGate />
          <StatusBar style="auto" />
        </ThemeProvider>
      </AppProvider>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  navigationRoot: { flex: 1 },
  loadingContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F8F7F500',
  },
});