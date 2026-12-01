import { ReadableText as Text } from '../../components/ReadableText';
import { AppAlert } from '../../services/appAlert';
import { useAuthTheme } from '../../constants/authTheme';
import ServerAddressDialog, { ServerAddressFeedback } from '../../components/ServerAddressDialog';
import MenuSyncOrbit from '../../components/MenuSyncOrbit';
import { AuthTextInput as TextInput, AuthKeyboardForm } from '../../components/AuthKeyboardForm';
import { useAuthFormShake } from '../../hooks/useAuthFormShake';
import { SafeAreaView } from 'react-native-safe-area-context';
import { OperationalColors as BaseOperationalColors } from '../../constants/operationalTheme';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AccessibilityInfo, Animated, Alert, Image, Keyboard, Platform, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';

import { apiClient, setBackendIP } from '../../services/api';
import {
  enableBiometricLogin,
  getBiometricAvailability,
  isBiometricLoginEnabled,
  isBiometricPromptEnabled,
  unlockBiometricSession,
} from '../../services/biometricAuth';
import { useAuthStore } from '../../services/authStore';
import { getUniqueDeviceId } from '../../services/deviceIdService';
import useItemStore, {
  getMenuSyncLocalDate,
  MENU_ITEM_CACHE_KEY,
  MENU_ITEM_LAST_SYNC_DATE_KEY,
} from '../../services/itemStore';
import { AUTH_SESSION_KEYS, storage } from '../../services/storage';

export default function LoginScreen() {
  const { isDark, colors: OperationalColors } = useAuthTheme();
  const styles = useMemo(() => createStyles(OperationalColors), [OperationalColors]);
  const errorColor = isDark ? '#F09885' : '#D32F2F';
  const { offset: formShake, shake: shakeLoginForm } = useAuthFormShake();

  const entrance = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    let active = true;
    let animation: Animated.CompositeAnimation | undefined;
    AccessibilityInfo.isReduceMotionEnabled().then(reduce => {
      if (!active || reduce) return;
      entrance.setValue(0);
      animation = Animated.timing(entrance, { toValue: 1, duration: 280, useNativeDriver: true });
      animation.start();
    }).catch(() => {});
    return () => { active = false; animation?.stop(); };
  }, [entrance]);
  const [username, setUsername]           = useState('');
  const [password, setPassword]           = useState('');
  const [showPassword, setShowPassword]   = useState(false);
  const [usernameError, setUsernameError] = useState('');
  const [passwordError, setPasswordError] = useState('');
  const [usernameChecking, setUsernameChecking] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [isDailyFirstSync, setIsDailyFirstSync] = useState(false);
  const [biometricEnabled, setBiometricEnabled] = useState(false);
  const [biometricLabel, setBiometricLabel] = useState<'Use Fingerprint' | 'Use Face Unlock' | 'Use Biometrics'>('Use Biometrics');
  const [isBiometricChecking, setIsBiometricChecking] = useState(false);

  const [serverExpanded, setServerExpanded] = useState(false);
  const [serverAddressFeedback, setServerAddressFeedback] = useState<ServerAddressFeedback | null>(null);
  const [devIP, setDevIP] = useState((global as any).backendIP || '192.168.8.100');

  const router = useRouter();
  const { width, height } = useWindowDimensions();
  const setSession = useAuthStore((state) => state.setSession);
  const hydrateItems = useItemStore((state) => state.hydrateItems);
  const syncMenuData = useItemStore((state) => state.syncMenuData);
  const syncProgress = useItemStore((state) => state.syncProgress);
  const syncStage = useItemStore((state) => state.syncStage);

  // This screen follows the device orientation (upright → portrait, turned →
  // landscape), so it needs a compact tier for the short landscape viewport.
  const isLandscape = width > height;
  const isTablet = !isLandscape && width >= 600;
  const isSmall  = isLandscape || height < 700;

  const splitLayout = width >= 650;
  const logoW = width < 360 ? 126 : 141;
  const logoH = 53;
  const logoMT = 0;
  const titleFs = width < 360 ? 29 : 32;
  const subtitleFs = 13;
  const headerMT = isLandscape ? 26 : 38;
  const inputH = isLandscape ? 48 : 54;
  const inputFs = 13;
  const inputMT = isLandscape ? 20 : 28;
  const inputRadius = 14;
  const btnH = 54;
  const btnFs = 13;
  const btnMT = 22;
  const btnRadius = 13;
  const forgotFs = 12;
  const forgotMT = 14;
  const signupFs = 12;
  const signupMT = isLandscape ? 12 : 22;
  const hPad = width < 360 ? 20 : 26;
  const eyeSize = 20;

  const usernamePattern = /^[A-Za-z0-9]+$/;
  const passwordPattern = /^[A-Za-z0-9!@#]+$/;

  useEffect(() => {
    let mounted = true;
    void (async () => {
      const availability = await getBiometricAvailability();
      if (!mounted) return;
      setBiometricLabel(availability.label);
      setBiometricEnabled(availability.available && isBiometricLoginEnabled());
    })();
    return () => { mounted = false; };
  }, []);

  const prepareMenuForAuthenticatedLogin = async (): Promise<boolean> => {
    const todayDate = getMenuSyncLocalDate();
    const lastSyncDate = String(storage.getString(MENU_ITEM_LAST_SYNC_DATE_KEY) ?? '').slice(0, 10);
    const hasMenuCache = Boolean(storage.getString(MENU_ITEM_CACHE_KEY)?.trim());
    const needsDailySync = lastSyncDate !== todayDate || !hasMenuCache;

    setIsDailyFirstSync(needsDailySync);
    setIsSyncing(true);
    try {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      });
      if (needsDailySync) {
        const synced = await syncMenuData();
        if (!synced) {
          setPasswordError('Menu sync failed. Check the server connection and try again.');
          return false;
        }
      } else {
        await hydrateItems();
      }
      return true;
    } catch (syncError) {
      console.log('[Login] menu sync failed', syncError);
      setPasswordError('Unable to prepare the menu. Please try again.');
      return false;
    } finally {
      setIsSyncing(false);
      setIsDailyFirstSync(false);
    }
  };

  const offerBiometricEnrollment = async (session: { token: string; user: any }) => {
    const availability = await getBiometricAvailability();
    if (!availability.available || isBiometricLoginEnabled() || !isBiometricPromptEnabled()) return;

    const shouldEnable = await new Promise<boolean>((resolve) => {
      AppAlert.alert(
        'Enable biometric sign in?',
        `${availability.label} can be used instead of typing your password on this approved device.`,
        [
          { text: 'Not now', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Enable', onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    });
    if (!shouldEnable) return;

    const result = await enableBiometricLogin(session);
    if (result.ok) {
      setBiometricEnabled(true);
      AppAlert.alert('Biometric sign in enabled', 'You can use your fingerprint or face unlock on your next sign in.');
    } else {
      AppAlert.alert('Biometric setup', result.message);
    }
  };

  // ─── VALIDATION ──────────────────────────────────────────────────────────────
  const validateUsername = (value: string): boolean => {
    if (!value.trim()) {
      setUsernameError('Please enter your username.');
      return false;
    }
    if (value.length < 4) {
      setUsernameError('Username must be at least 4 characters.');
      return false;
    }
    if (value.length > 8) {
      setUsernameError('Username must be no more than 8 characters.');
      return false;
    }
    if (!usernamePattern.test(value)) {
      setUsernameError('Username can only contain letters and numbers. Symbols are not allowed.');
      return false;
    }
    setUsernameError('');
    return true;
  };

  const validatePassword = (value: string): boolean => {
    if (!value.trim()) {
      setPasswordError('Please enter your password.');
      return false;
    }
    if (!passwordPattern.test(value)) {
      setPasswordError('Password can only contain letters, numbers, and ! @ #');
      return false;
    }
    if (value.length < 4) {
      setPasswordError('Password must be at least 4 characters.');
      return false;
    }
    if (value.length > 8) {
      setPasswordError('Password must be no more than 8 characters.');
      return false;
    }
    setPasswordError('');
    return true;
  };

  const checkInDevice = async (
    deviceId: string,
    userId: string | number,
    locCode: unknown,
    token: string,
    forceSwitch = false,
  ) => {
    const baseIP = (global as any).backendIP || devIP.trim() || '192.168.8.100';
    const response = await fetch(`http://${baseIP}:3000/api/devices/check-in`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ deviceId, userId: String(userId), locCode: locCode ?? null, forceSwitch }),
    });
    const data = await response.json().catch(() => null);
    return { response, data };
  };

  // Both prompts are deliberately generic: no account names, user IDs, device
  // IDs or station names are shown anywhere on this screen.
  const confirmDeviceSwitch = (): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      AppAlert.alert(
        'Already signed in elsewhere',
        'This account is already signed in on another device. Sign out there and continue here?',
        [
          { text: 'CANCEL', style: 'cancel', onPress: () => resolve(false) },
          { text: 'SIGN OUT THERE & CONTINUE', onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    });

  const confirmWorkstationTakeover = (): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      AppAlert.alert(
        'Workstation in use',
        'This workstation is already signed in with another account. Remove that sign-in and assign this workstation to you?',
        [
          { text: 'CANCEL', style: 'cancel', onPress: () => resolve(false) },
          { text: 'SWITCH TO ME', onPress: () => resolve(true) },
        ],
        { cancelable: true, onDismiss: () => resolve(false) },
      );
    });

  // ─── MAIN LOGIN HANDLER ───────────────────────────────────────────────────────
  const handleLogin = async () => {
    if (!(global as any).backendIP) {
      const fallbackIP = devIP.trim() || '192.168.8.100';
      setBackendIP(fallbackIP);
      console.log('[Login] Auto-configured backendIP on login:', fallbackIP);
    }

    console.log('[Login] submit pressed', {
      username,
      passwordLength: password.length,
      hasStoredToken: Boolean(storage.getString(AUTH_SESSION_KEYS.token)),
      hasStoredUsername: Boolean(storage.getString(AUTH_SESSION_KEYS.username)),
    });

    const isUsernameValid = validateUsername(username);
    const isPasswordValid = validatePassword(password);

    console.log('[Login] validation result', {
      isUsernameValid,
      isPasswordValid,
      usernameError,
      passwordError,
    });

    if (!isUsernameValid || !isPasswordValid) {
      shakeLoginForm();
      console.log('[Login] stopped before API call because validation failed');
      return;
    }

    // ─── STEP 1: USER AUTHENTICATION (credentials verified FIRST) ───────────────
    try {
      console.log('[Login] calling apiClient.login');
      const result = await apiClient.login(username, password);

      console.log('[Login] apiClient.login response', {
        ok:                 result.ok,
        hasData:            Boolean(result.data),
        tokenPresent:       Boolean(result.data?.token),
        username:           result.data?.user?.user ?? username,
        error:              result.error,
        message:            result.data?.message,
        menuBootstrapCount: result.data?.user?.menuBootstrapData
          ? result.data.user.menuBootstrapData.length
          : 0,
      });

      if (!result.ok) {
        const msg: string = result.data?.message ?? result.error ?? '';

        console.log('[Login] API returned non-ok response', {
          message:  msg,
          rawData:  result.data,
          rawError: result.error,
        });

        if (
          msg.toLowerCase().includes('user not found') ||
          msg.toLowerCase().includes('invalid credentials')
        ) {
          setPasswordError('Incorrect username or password. Please try again.');
        } else if (msg.toLowerCase().includes('network request failed')) {
          setPasswordError('Cannot connect to server. Check backend is running.');
        } else {
          setPasswordError(msg || 'Login failed. Please try again.');
        }
        shakeLoginForm();
        return;
      }

      if (result.data?.token) {
        // Resolve the authenticated user before device check-in. The backend
        // writes this ID to the approved workstation row for KDS routing.
        const loggedInUserName = String(
          result.data?.user?.username ?? username
        ).trim();
        const loggedInUserId =
          result.data?.user?.userId   ??
          result.data?.user?.UserId   ??
          result.data?.user?.UserCode ??
          result.data?.user?.userCode ??
          result.data?.user?.LogId    ??
          result.data?.user?.StaffId  ??
          result.data?.user?.EmpId    ??
          '999';
        const loggedInGroupId =
          result.data?.user?.GroupId ??
          result.data?.user?.groupId ??
          result.data?.groupId       ??
          '1';
        let stationType: 'K' | 'B' | null = null;

        // ─── STEP 2: DEVICE CHECK (only runs after credentials are confirmed valid) ──
        try {
          console.log('[Login] Credentials OK. Now checking device authorization...');
          const deviceId = await getUniqueDeviceId();

          if (!deviceId) {
            AppAlert.alert(
              'Device Error',
              'Could not identify this device. Please check app permissions and try again.'
            );
            return;
          }

          const baseIP = (global as any).backendIP || devIP.trim() || '192.168.8.100';
          let deviceData: any  = null;
          let deviceCheckOk    = false;

          try {
            const deviceCheckResponse = await fetch(
              `http://${baseIP}:3000/api/devices/check-in`,
              {
                method:  'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${result.data.token}`,
                },
                // A successful login maps this approved workstation/device to
                // the authenticated UserID for steward-targeted KDS messages.
                body:    JSON.stringify({
                  deviceId,
                  userId: String(loggedInUserId),
                  forceSwitch: false,
                  locCode: (
                    result.data?.user?.locCode ??
                    result.data?.user?.LocCode ??
                    result.data?.locCode       ??
                    null
                  ),
                }),
              }
            );
            deviceData    = await deviceCheckResponse.json();
            deviceCheckOk = deviceCheckResponse.ok;

            // Two separate rules, asked in this order:
            //   1. this workstation still belongs to another account
            //   2. this account is still signed in on another workstation
            // Saying no to either leaves everything untouched.
            if (deviceData?.status === 'device-in-use') {
              const shouldTakeOver = await confirmWorkstationTakeover();
              if (!shouldTakeOver) return;
              const taken = await checkInDevice(
                deviceId,
                loggedInUserId,
                result.data?.user?.locCode ?? result.data?.user?.LocCode ?? result.data?.locCode ?? null,
                result.data.token,
                true,
              );
              deviceData = taken.data;
              deviceCheckOk = taken.response.ok;
            }

            if (deviceData?.status === 'session-conflict') {
              const shouldSwitch = await confirmDeviceSwitch();
              if (!shouldSwitch) return;
              const switched = await checkInDevice(
                deviceId,
                loggedInUserId,
                result.data?.user?.locCode ?? result.data?.user?.LocCode ?? result.data?.locCode ?? null,
                result.data.token,
                true,
              );
              deviceData = switched.data;
              deviceCheckOk = switched.response.ok;
            }

            console.log('[Login] Device check-in response:', {
              httpStatus: deviceCheckResponse.status,
              deviceData,
            });
          } catch (fetchError) {
            console.log('[Login] Device check-in fetch failed:', fetchError);
            AppAlert.alert(
              'Connection Error',
              'Unable to reach the server. Please check your network connection and try again.'
            );
            return;
          }

          if (!deviceCheckOk || deviceData?.status === 'pending') {
            AppAlert.alert(
              'Approval Pending',
              `Your credentials are correct, but this device is not yet approved.\n\nDevice ID:\n${deviceId}\n\nPlease ask your manager to approve this device.`
            );
            return;
          }

          console.log('[Login] Device authorized! Saving session...');
          stationType = deviceData?.stationType === 'K' || deviceData?.stationType === 'B'
            ? deviceData.stationType
            : null;
        } catch (deviceError) {
          console.log('[Login] Device Check Error:', deviceError);
          AppAlert.alert(
            'Connection Error',
            'Unable to verify device identity. Please ensure the backend server is running.'
          );
          return;
        }
        // ─── END DEVICE CHECK ────────────────────────────────────────────────────

        console.log('[Login Success Check] Extracted Group ID:', loggedInGroupId);

        // ── STEP 3: DAILY MENU CACHE CHECK (after password confirmation) ───────
        if (!(await prepareMenuForAuthenticatedLogin())) return;

        const sessionPayload = {
          token: result.data.token,
          user: {
            userName:       result.data.user?.userName || loggedInUserName,
            userId:         loggedInUserId,
            groupId:        loggedInGroupId,
            assignedFloors:
              result.data.assignedFloors      ||
              result.data.user?.assignedFloors ||
              [],
            picture:  result.data.user?.picture  || null,
            locCode:  result.data.user?.locCode  || null,
            stationType,
          },
        };

        // First normal password sign-in is the only time we offer enrollment.
        // The password itself is never saved for biometric login.
        await offerBiometricEnrollment(sessionPayload);

        // Session/navigation happens only after the menu is prepared. This
        // prevents AuthGate from opening the operational screens too early.
        setSession(sessionPayload);

        router.replace('/(tabs)');
        return;

      } else {
        setPasswordError('Login succeeded but no token was returned.');
        shakeLoginForm();
        return;
      }

    } catch (e) {
      console.log('[Login] caught error during login flow', e);
      setPasswordError(
        'Cannot connect to server. Check backend URL and server status.'
      );
      shakeLoginForm();
    }
    // ─── END USER AUTHENTICATION ─────────────────────────────────────────────────
  };

  const handleBiometricLogin = async () => {
    if (isBiometricChecking || isSyncing) return;
    if (!(global as any).backendIP) setBackendIP(devIP.trim() || '192.168.8.100');

    setPasswordError('');
    setUsernameError('');
    setIsBiometricChecking(true);
    try {
      const unlocked = await unlockBiometricSession();
      if (!unlocked.session) {
        setPasswordError(unlocked.message);
        setBiometricEnabled(isBiometricLoginEnabled());
        return;
      }

      const deviceId = await getUniqueDeviceId();
      if (!deviceId) {
        setPasswordError('Could not identify this device. Please sign in with your password.');
        return;
      }

      const baseIP = (global as any).backendIP || devIP.trim() || '192.168.8.100';
      const response = await fetch(`http://${baseIP}:3000/api/devices/check-in`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${unlocked.session.token}`,
        },
        body: JSON.stringify({
          deviceId,
          userId: String(unlocked.session.user.userId ?? '').trim(),
          locCode: unlocked.session.user.locCode ?? null,
          forceSwitch: false,
        }),
      });
      const deviceData = await response.json().catch(() => null);
      let approvedResponse = response;
      let approvedData = deviceData;
      if (deviceData?.status === 'device-in-use') {
        const shouldTakeOver = await confirmWorkstationTakeover();
        if (!shouldTakeOver) return;
        const taken = await checkInDevice(
          deviceId,
          String(unlocked.session.user.userId ?? '').trim(),
          unlocked.session.user.locCode,
          unlocked.session.token,
          true,
        );
        approvedResponse = taken.response;
        approvedData = taken.data;
      }
      if (approvedData?.status === 'session-conflict') {
        const shouldSwitch = await confirmDeviceSwitch();
        if (!shouldSwitch) return;
        const switched = await checkInDevice(
          deviceId,
          String(unlocked.session.user.userId ?? '').trim(),
          unlocked.session.user.locCode,
          unlocked.session.token,
          true,
        );
        approvedResponse = switched.response;
        approvedData = switched.data;
      }
      if (!approvedResponse.ok || approvedData?.allowed !== true || String(approvedData?.status ?? '').toLowerCase() !== 'approved') {
        setPasswordError('This device is no longer approved. Please sign in with your password.');
        return;
      }

      if (!(await prepareMenuForAuthenticatedLogin())) return;
      setSession({
        ...unlocked.session,
        user: {
          ...unlocked.session.user,
          stationType: approvedData?.stationType === 'K' || approvedData?.stationType === 'B'
            ? approvedData.stationType
            : unlocked.session.user.stationType ?? null,
        },
      });
      router.replace('/(tabs)');
    } catch (error) {
      console.log('[Login] biometric sign in failed', error);
      setPasswordError('Biometric sign in failed. Please use your password.');
    } finally {
      setIsBiometricChecking(false);
    }
  };

  // ─── DEV IP CONFIRM ──────────────────────────────────────────────────────────
  const handleConfirmIP = () => {
    Keyboard.dismiss();
    const formattedIP = devIP.trim();
    if (!formattedIP) {
      setServerAddressFeedback({ kind: 'invalid' });
      return;
    }
    setBackendIP(formattedIP);
    setServerAddressFeedback({ kind: 'saved', address: formattedIP });
  };

  const EyeIcon = ({ visible }: { visible: boolean }) => (
    <Ionicons
      name={visible ? 'eye' : 'eye-off'}
      size={eyeSize}
      color={OperationalColors.muted}
    />
  );

  // ─── RENDER ───────────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.container} edges={['top', 'left', 'right', 'bottom']}>
      <AuthKeyboardForm>
      <View style={[styles.page, splitLayout && styles.pageSplit]}>
      {splitLayout && <View style={[styles.brandAside, { backgroundColor: isDark ? '#3E3022' : '#E7D9C2' }]}>
        <Text style={styles.asideEyebrow}>MILA MIRISSA / STAFF ACCESS</Text>
        <View><View style={styles.welcomeAccent} /><Text style={styles.asideTitle}>A warm welcome.{'\n'}A smooth service.</Text>
        <Text style={styles.asideBody}>Your restaurant workspace, ready when you are.</Text></View>
        <Text style={styles.asideFooter}>THOUGHTFULLY SIMPLE.{'\n'}From the first order to the last guest.</Text>
      </View>}
      <View style={[styles.formColumn, splitLayout && { flex: 0.58 }]}>
      <Animated.View style={[styles.form, { paddingHorizontal: splitLayout ? 40 : hPad, paddingTop: splitLayout ? 40 : 30, opacity: entrance, transform: [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }] }]}>

      <StatusBar barStyle={isDark ? "light-content" : "dark-content"} backgroundColor={OperationalColors.canvas} />

      {/* Same approved preview layout in both modes. */}
      <View style={[styles.darkBrandRow, { marginTop: logoMT }]}>
        <View style={isDark ? styles.darkLogoPlate : undefined}>
          <Image
            source={require('../../assets/images/millamirissa.png')}
            style={{ width: logoW, height: logoH }}
            resizeMode="contain"
            accessible accessibilityLabel="Mila Mirissa"
          />
        </View>
        <View style={styles.staffBadge}><Text style={styles.staffBadgeText}>STAFF ACCESS</Text></View>
      </View>

      <View style={{ marginTop: headerMT }}>
        <View style={styles.welcomeAccent} />
        <Text style={[styles.title, { fontSize: titleFs, letterSpacing: -1.1, fontWeight: '700' }]}>
          Welcome back.
        </Text>
        <Text style={[styles.subtitle, { fontSize: subtitleFs, lineHeight: 21, marginTop: 5 }]}>
          Sign in to continue to your workspace.
        </Text>
      </View>

      <Animated.View style={{ transform: [{ translateX: formShake }] }}>
      {/* USERNAME */}
      <View style={{ marginTop: inputMT }}>
        <Text style={styles.fieldLabel}>Username</Text>
        <View style={[styles.inputWrapper, { height: inputH, borderRadius: inputRadius, borderColor: usernameError ? errorColor : OperationalColors.border }]}>
        <Ionicons name="person-outline" size={18} color={OperationalColors.muted} />
        <TextInput
          placeholder="Enter your username"
          placeholderTextColor={isDark ? OperationalColors.muted : "rgba(0,0,0,0.4)"}
          keyboardAppearance={isDark ? "dark" : "light"}
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.inputInner,
            {
              height:       inputH,
              fontSize:     inputFs,
              borderRadius: inputRadius,
              borderColor:  usernameError ? errorColor : OperationalColors.border,
            },
          ]}
          value={username}
          onChangeText={(text) => {
            setUsername(text);
            if (usernameError) validateUsername(text);
          }}
          onBlur={async () => {
            const localOk = validateUsername(username);
            if (!localOk) return;

            setUsernameChecking(true);
            try {
              const result = await apiClient.checkUsername(username);
              if (result.status === 'found') {
                setUsernameError('');
              } else if (result.status === 'not_found') {
                setUsernameError('Username not found. Please check and try again.');
              } else if (result.status === 'server_unreachable') {
                setUsernameError('Cannot reach server. Check your network or backend IP.');
              } else if (result.status === 'db_error') {
                setUsernameError('The sign-in service is temporarily unavailable. Please try again shortly.');
              }
            } catch (_) {
              setUsernameError('Cannot reach server. Check your network or backend IP.');
            } finally {
              setUsernameChecking(false);
            }
          }}
        />
        </View>
        {usernameChecking ? (
          <View style={styles.errorRow}>
            <Text style={[styles.errorText, { color: OperationalColors.primary }]}>
              Checking username…
            </Text>
          </View>
        ) : usernameError ? (
          <View style={styles.errorRow}>
            <Ionicons name="alert-circle" size={14} color={errorColor} style={{ marginTop: 1 }} />
            <Text style={[styles.errorText, { color: errorColor }]}>{usernameError}</Text>
          </View>
        ) : null}
      </View>

      {/* PASSWORD */}
      <View style={{ marginTop: inputMT }}>
        <Text style={styles.fieldLabel}>Password</Text>
        <View
          style={[
            styles.inputWrapper,
            {
              height:       inputH,
              borderRadius: inputRadius,
              borderColor:  passwordError ? errorColor : OperationalColors.border,
            },
          ]}
        >
          <Ionicons name="lock-closed-outline" size={18} color={OperationalColors.muted} />
          <TextInput
            placeholder="Enter your password"
            placeholderTextColor={isDark ? OperationalColors.muted : "rgba(0,0,0,0.4)"}
            keyboardAppearance={isDark ? "dark" : "light"}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry={!showPassword}
            style={[styles.inputInner, { fontSize: inputFs }]}
            value={password}
            onChangeText={(text) => {
              setPassword(text);
              if (passwordError) validatePassword(text);
            }}
            onBlur={() => validatePassword(password)}
          />
          <TouchableOpacity
            style={styles.eyeBtn}
            accessibilityRole="button"
            accessibilityLabel={showPassword ? "Hide password" : "Show password"}
            onPress={() => setShowPassword((v) => !v)}
          >
            <EyeIcon visible={showPassword} />
          </TouchableOpacity>
        </View>
        {passwordError ? (
          <View style={styles.errorRow}>
            <Ionicons name="alert-circle" size={14} color={errorColor} style={{ marginTop: 1 }} />
            <Text style={[styles.errorText, { color: errorColor }]}>{passwordError}</Text>
          </View>
        ) : null}
      </View>

      {/* FORGOT PASSWORD */}
      <TouchableOpacity
        style={{ marginTop: forgotMT, alignSelf: 'flex-end' }}
        onPress={() => router.push('/auth/forgotpassword')}
      >
        <Text style={[styles.forgotText, { fontSize: forgotFs }]}>
          Forgot password?
        </Text>
      </TouchableOpacity>

      {/* LOGIN BUTTON */}
      <TouchableOpacity
        style={[
          styles.loginButton,
          { height: btnH, borderRadius: btnRadius, marginTop: btnMT },
          isSyncing && { opacity: 0.7 },
        ]}
        onPress={handleLogin}
        disabled={isSyncing}
      >
        <Text style={[styles.loginText, { fontSize: btnFs }]}>
          {isSyncing ? 'Syncing menu...' : 'Sign in →'}
        </Text>
      </TouchableOpacity>

      {biometricEnabled ? (
        <>
        <View style={styles.orRow}><View style={styles.orLine} /><Text style={styles.orText}>or use biometrics</Text><View style={styles.orLine} /></View>
        <TouchableOpacity
          style={[styles.biometricButton, { minHeight: 49, borderRadius: btnRadius }]}
          onPress={handleBiometricLogin}
          disabled={isBiometricChecking || isSyncing}
          activeOpacity={0.85}
        >
          {isBiometricChecking ? (
            <ActivityIndicator size="small" color={OperationalColors.primary} />
          ) : (
            <>
              <Ionicons
                name={biometricLabel === 'Use Face Unlock' ? 'scan-outline' : 'finger-print-outline'}
                size={isTablet ? 27 : 22}
                color={OperationalColors.primary}
              />
              <Text style={[styles.biometricText, { fontSize: btnFs - 2 }]}>{biometricLabel}</Text>
            </>
          )}
        </TouchableOpacity>
        </>
      ) : null}

      {/* SIGN UP */}
      <View style={[styles.signupContainer, { marginTop: signupMT }]}>
        <Text style={[styles.signupText, { fontSize: signupFs }]}>
          Don&apos;t have an account?
        </Text>
        <TouchableOpacity onPress={() => router.push('/auth/signup')}>
          <Text style={[styles.signupLink, { fontSize: signupFs }]}>{' '}Sign Up</Text>
        </TouchableOpacity>
      </View>

      {/* Expandable server configuration; existing confirm handler preserved. */}
      <TouchableOpacity style={[styles.serverRow, { marginTop: signupMT }]} onPress={() => setServerExpanded((v) => !v)} accessibilityRole="button" accessibilityLabel="Configure server connection" accessibilityState={{ expanded: serverExpanded }}>
        <Ionicons name="settings-outline" size={14} color={OperationalColors.primary} />
        <Text style={styles.serverLabel}>Server connection</Text>
        <Text style={styles.serverAction}>{serverExpanded ? 'Close ⌃' : 'Configure ›'}</Text>
      </TouchableOpacity>
      {serverExpanded && <View style={styles.devContainer}>
        <TextInput
          placeholder="Dev IP (e.g. 192.168.1.50)"
          placeholderTextColor={isDark ? OperationalColors.muted : "rgba(0,0,0,0.3)"}
          style={[
            styles.devInput,
            {
              height:       Math.max(42, inputH * 0.8),
              borderRadius: inputRadius,
            },
          ]}
          value={devIP}
          onChangeText={setDevIP}
          keyboardType="numeric"
          autoCapitalize="none"
          autoCorrect={false}
        />
        <TouchableOpacity
          style={[
            styles.devConfirmBtn,
            {
              height:       Math.max(42, inputH * 0.8),
              borderRadius: inputRadius,
            },
          ]}
          onPress={handleConfirmIP}
        >
          <Text style={styles.devBtnText}>Confirm</Text>
        </TouchableOpacity>
      </View>}

      <Text style={styles.loginFooter}>MILA MIRISSA · RESTAURANT WORKSPACE</Text>
      </Animated.View>
      </Animated.View>
      </View>
      </View>
      </AuthKeyboardForm>
      {isSyncing && isDailyFirstSync ? (
        <MenuSyncOrbit progress={syncProgress} stage={syncStage} />
      ) : null}

      <ServerAddressDialog feedback={serverAddressFeedback} onClose={() => setServerAddressFeedback(null)} />
    </SafeAreaView>
  );
}

// ─── STYLES ───────────────────────────────────────────────────────────────────
const createStyles = (OperationalColors: { [K in keyof typeof BaseOperationalColors]: string }) => StyleSheet.create({
  page: { flex: 1, width: '100%' },
  pageSplit: { flexDirection: 'row' },
  formColumn: { width: '100%', justifyContent: 'center', alignItems: 'center' },
  form: { width: '100%', maxWidth: 460, alignSelf: 'center', paddingBottom: 24 },
  brandAside: { flex: 0.42, padding: 32, justifyContent: 'space-between', minHeight: 640 },
  asideEyebrow: { color: OperationalColors.primary, fontSize: 10, letterSpacing: 1.8 },
  asideTitle: { color: OperationalColors.text, fontSize: 34, fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif', lineHeight: 43, marginBottom: 18 },
  asideBody: { color: OperationalColors.muted, fontSize: 12, lineHeight: 23 },
  asideFooter: { color: OperationalColors.primary, fontSize: 10, lineHeight: 20 },
  orRow: { flexDirection: 'row', alignItems: 'center', gap: 14, marginVertical: 18 },
  orLine: { flex: 1, height: 1, backgroundColor: OperationalColors.border },
  orText: { color: OperationalColors.muted, fontSize: 10 },
  loginFooter: { color: OperationalColors.muted, fontSize: 9, letterSpacing: 0.4, textAlign: 'center', lineHeight: 17, marginTop: 18 },
  fieldLabel: { color: OperationalColors.text, fontSize: 11, fontWeight: '600', marginBottom: 8 },
  serverRow: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 9, paddingHorizontal: 13, paddingVertical: 11, borderWidth: 1, borderColor: OperationalColors.border, borderRadius: 13, backgroundColor: OperationalColors.surfaceAlt },
  serverLabel: { flex: 1, color: OperationalColors.primary, fontSize: 12 },
  serverAction: { color: OperationalColors.primary, fontSize: 12 },
  container: {
    flex:            1,
    backgroundColor: OperationalColors.canvas,
  },

  topCircle: {
    position:        'absolute',
    borderRadius:    110,
    backgroundColor: 'rgba(168,139,98,0.35)',
    left:            -70,
  },

  bottomCircle: {
    position:        'absolute',
    borderRadius:    110,
    backgroundColor: 'rgba(168,139,98,0.35)',
    bottom:          -60,
    right:           -70,
  },

  dailySyncOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 50,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 28,
    backgroundColor: 'rgba(114,86,60,0.60)',
  },
  dailySyncCard: {
    width: '100%',
    maxWidth: 390,
    paddingHorizontal: 24,
    paddingVertical: 28,
    alignItems: 'center',
    borderRadius: 24,
    backgroundColor: OperationalColors.canvas,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.22,
    shadowRadius: 18,
    elevation: 12,
  },
  dailySyncIcon: {
    width: 58,
    height: 58,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: OperationalColors.primary,
  },
  dailySyncTitle: { color: OperationalColors.primary, fontSize: 21, fontWeight: '800', marginTop: 16 },
  dailySyncSubtitle: { color: OperationalColors.muted, fontSize: 13, marginTop: 6 },
  dailySyncProgressHeader: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    marginTop: 25,
  },
  dailySyncStage: { flex: 1, color: OperationalColors.muted, fontSize: 12, fontWeight: '600' },
  dailySyncPercent: { color: OperationalColors.primary, fontSize: 13, fontWeight: '800' },
  dailySyncTrack: {
    width: '100%',
    height: 10,
    marginTop: 9,
    overflow: 'hidden',
    borderRadius: 8,
    backgroundColor: OperationalColors.canvas,
  },
  dailySyncFill: { height: '100%', borderRadius: 8, backgroundColor: OperationalColors.primary },
  dailySyncNote: { color: OperationalColors.muted, fontSize: 11, textAlign: 'center', lineHeight: 17, marginTop: 13 },

  darkBrandRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16 },
  darkLogoPlate: { backgroundColor: OperationalColors.surface, borderRadius: 11, paddingHorizontal: 13, paddingVertical: 5 },
  staffBadge: { borderWidth: 1, borderColor: OperationalColors.border, borderRadius: 20, paddingHorizontal: 11, paddingVertical: 9 },
  staffBadgeText: { fontSize: 9, letterSpacing: 1.4, color: OperationalColors.muted },
  welcomeAccent: { width: 36, height: 3, borderRadius: 3, backgroundColor: OperationalColors.accent, marginBottom: 19 },
  logoContainer: {
    alignItems: 'center',
  },

  title: {
    fontWeight:   '600',
    color:        OperationalColors.text,
    marginBottom: 6,
  },

  subtitle: {
    color: OperationalColors.muted,
  },

  input: {
    width:             '100%',
    borderWidth:       1,
    paddingHorizontal: 16,
    color:             OperationalColors.text,
    backgroundColor:   OperationalColors.surface,
  },

  inputWrapper: {
    width:             '100%',
    borderWidth:       1,
    flexDirection:     'row',
    alignItems:        'center',
    paddingHorizontal: 13,
    gap: 10,
    backgroundColor:   OperationalColors.surface,
  },

  inputInner: {
    flex:   1,
    color:  OperationalColors.text,
    height: '100%',
  },

  eyeBtn: {
    paddingLeft:    8,
    minWidth:       44,
    minHeight:      44,
    justifyContent: 'center',
    alignItems:     'center',
  },

  errorRow: {
    flexDirection: 'row',
    alignItems:    'flex-start',
    gap:           4,
    marginTop:     6,
    paddingLeft:   2,
  },

  errorText: {
    color:    '#D32F2F',
    fontSize: 13,
    flex:     1,
    flexWrap: 'wrap',
  },

  forgotText: {
    color:      OperationalColors.primary,
    fontWeight: '500',
  },

  loginButton: {
    width:           '100%',
    backgroundColor: OperationalColors.primary,
    justifyContent:  'center',
    alignItems:      'center',
  },

  loginText: {
    color:      OperationalColors.onPrimary,
    fontWeight: '700',
  },

  biometricButton: {
    width: '100%',
    flexDirection: 'row',
    gap: 10,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: OperationalColors.primary,
    backgroundColor: OperationalColors.canvas,
  },
  biometricText: { color: OperationalColors.primary, fontWeight: '700' },

  signupContainer: {
    flexDirection:  'row',
    justifyContent: 'center',
    flexWrap: 'wrap',
  },

  signupText: {
    color: OperationalColors.text,
  },

  signupLink: {
    color:      OperationalColors.primary,
    fontWeight: '600',
  },

  devContainer: {
    flexDirection:  'row',
    width:          '100%',
    gap:            10,
    alignItems:     'center',
    borderTopWidth: 0,
    borderTopColor: OperationalColors.surfaceAlt,
    paddingTop:     12,
  },

  devInput: {
    flex:              2.2,
    borderWidth:       1.5,
    borderColor:       OperationalColors.border,
    paddingHorizontal: 14,
    color:             OperationalColors.text,
    backgroundColor:   OperationalColors.canvas,
    fontSize:          14,
  },

  devConfirmBtn: {
    flex:            1,
    backgroundColor: OperationalColors.primary,
    justifyContent:  'center',
    alignItems:      'center',
  },

  devBtnText: {
    color:      OperationalColors.onPrimary,
    fontWeight: '600',
    fontSize:   14,
  },
});
