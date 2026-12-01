import { ReadableText as Text } from '../../components/ReadableText';
import { AuthTextInput as TextInput } from '../../components/AuthKeyboardForm';
import { useAuthFormShake } from '../../hooks/useAuthFormShake';
import AuthFormLayout from '../../components/AuthFormLayout';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import PasswordUpdatedModal from '@/components/PasswordUpdatedModal';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useRouter } from 'expo-router';
import React, { useMemo, useState } from 'react';
import { Image, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { apiClient } from '../../services/api';

export default function ChangePasswordScreen() {
  const { colors: OperationalColors, isDark, errorColor } = useAuthTheme();
  const { offset: formShake, shake: shakeAuthForm } = useAuthFormShake();
  const styles = useMemo(() => createStyles(OperationalColors, errorColor), [OperationalColors, errorColor]);
  const router = useRouter();
  const { width, height } = useWindowDimensions();

  const [oldPassword,     setOldPassword]     = useState('');
  const [newPassword,     setNewPassword]     = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [showOld,     setShowOld]     = useState(false);
  const [showNew,     setShowNew]     = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);

  const [oldPasswordError, setOldPasswordError] = useState('');
  const [newPasswordError, setNewPasswordError] = useState('');
  const [confirmError,     setConfirmError]     = useState('');

  // ─── Breakpoints ──────────────────────────────────────────────────────────
  const isTablet = width  >= 600;
  const isSmall  = height < 700;

  const logoW = Math.min(340, width * 0.78);
  const logoH = isTablet ? 122 : isSmall ? 82 : 98;
  const logoMT = isSmall ? 16 : 24;
  const titleFs = width < 360 ? 29 : 32;
  const subtitleFs = 13;
  const headerMT = 22;
  const inputH = 54;
  const inputFs = 13;
  const inputMT = 22;
  const inputRadius = 14;
  const eyeSize = 20;
  const btnH = 54;
  const btnFs = 13;
  const btnMT = 26;
  const btnRadius = 13;
  const hPad = width < 360 ? 20 : 26;
  const backIconSize = 32;

  // ─── Pattern ──────────────────────────────────────────────────────────────
  const passwordPattern = /^[A-Za-z0-9!@#]+$/;

  // ─── Validators (real-time) ───────────────────────────────────────────────
  const validateOldPassword = (value: string): boolean => {
    if (!value) {
      setOldPasswordError('');
      return false;
    }
    if (!passwordPattern.test(value)) {
      setOldPasswordError('Password can only contain letters, numbers, and ! @ #');
      return false;
    }
    if (value.length < 4) {
      setOldPasswordError('Password must be at least 4 characters.');
      return false;
    }
    if (value.length > 8) {
      setOldPasswordError('Password must be no more than 8 characters.');
      return false;
    }
    setOldPasswordError('');
    return true;
  };

  const validateNewPassword = (value: string): boolean => {
    if (!value) {
      setNewPasswordError('');
      return false;
    }
    if (!passwordPattern.test(value)) {
      setNewPasswordError('Password can only contain letters, numbers, and ! @ #');
      return false;
    }
    if (value.length < 4) {
      setNewPasswordError('Password must be at least 4 characters.');
      return false;
    }
    if (value.length > 8) {
      setNewPasswordError('Password must be no more than 8 characters.');
      return false;
    }
    setNewPasswordError('');
    return true;
  };

  const validateConfirm = (value: string, pw: string): boolean => {
    if (!value) {
      setConfirmError('');
      return false;
    }
    if (value !== pw) {
      setConfirmError('Passwords do not match.');
      return false;
    }
    setConfirmError('');
    return true;
  };

  // ─── Final check on tap (catches empty fields) ────────────────────────────
  const validateAll = (): boolean => {
    let valid = true;

    if (!oldPassword.trim()) {
      setOldPasswordError('Please enter your current password.');
      valid = false;
    } else if (!validateOldPassword(oldPassword)) {
      valid = false;
    }

    if (!newPassword.trim()) {
      setNewPasswordError('Please enter a new password.');
      valid = false;
    } else if (!validateNewPassword(newPassword)) {
      valid = false;
    }

    if (!confirmPassword.trim()) {
      setConfirmError('Please confirm your new password.');
      valid = false;
    } else if (!validateConfirm(confirmPassword, newPassword)) {
      valid = false;
    }

    return valid;
  };

  // ─── Submit handler ───────────────────────────────────────────────────────
  const handleSetPassword = async () => {
    if (!validateAll()) { shakeAuthForm(); return; }

    try {
      const username = await AsyncStorage.getItem('username');

      if (!username) {
        setOldPasswordError('Session expired. Please sign in again.');
        shakeAuthForm();
        return;
      }

      const result = await apiClient.changePassword(username, oldPassword, newPassword);

      if (!result.ok) {
        const msg: string = result.data?.message ?? '';
        if (
          msg.toLowerCase().includes('current password') ||
          msg.toLowerCase().includes('incorrect')
        ) {
          setOldPasswordError('Current password is incorrect.');
        } else {
          setNewPasswordError(msg || 'Failed to change password. Please try again.');
        }
        shakeAuthForm();
        return;
      }

      setModalVisible(true);
    } catch (e) {
      const err: any = e as any;
      console.error('Change password error:', err);
      setNewPasswordError('Something went wrong. Please try again.');
      shakeAuthForm();
    }
  };

  const EyeIcon = ({ visible }: { visible: boolean }) => (
    <Ionicons
      name={visible ? 'eye' : 'eye-off'}
      size={eyeSize}
      color={OperationalColors.muted}
      accessibilityLabel={visible ? 'Hide password' : 'Show password'}
    />
  );

  // ─── Render ───────────────────────────────────────────────────────────────
  return (
    <AuthFormLayout shakeOffset={formShake} padding={hPad} onBack={() => router.back()}>

      {/* BACK BUTTON */}

      {/* DECORATIVE CIRCLES */}

      {/* LOGO */}

      {/* HEADER */}
      <View>
        <Text style={[styles.title, { fontSize: titleFs }]}>Change Password</Text>
        <Text style={[styles.subtitle, { fontSize: subtitleFs }]}>
          Set a new password for your account.
        </Text>
      </View>

      {/* ── OLD PASSWORD ── */}
      <View style={{ marginTop: inputMT }}>
        <Text style={styles.fieldLabel}>Old Password</Text>
        <View
          style={[
            styles.inputWrapper,
            {
              height:       inputH,
              borderRadius: inputRadius,
              borderColor:  oldPasswordError ? errorColor : OperationalColors.border,
            },
          ]}
        >
          <Ionicons name="lock-closed-outline" size={18} color={OperationalColors.muted} />
          <TextInput
            placeholder="Enter your current password"
            placeholderTextColor={OperationalColors.muted}
          keyboardAppearance={isDark ? "dark" : "light"}
            secureTextEntry={!showOld}
            style={[styles.input, { fontSize: inputFs }]}
            value={oldPassword}
            onChangeText={(text) => {
              setOldPassword(text);
              validateOldPassword(text);
            }}
          />
          <TouchableOpacity style={styles.eyeBtn} accessibilityRole="button" accessibilityLabel={showOld ? "Hide password" : "Show password"} onPress={() => setShowOld(!showOld)}>
            <EyeIcon visible={showOld} />
          </TouchableOpacity>
        </View>
        {oldPasswordError ? (
          <View style={styles.errorRow}>
            <Ionicons name="alert-circle" size={14} color={errorColor} style={{ marginTop: 1 }} />
            <Text style={styles.errorText}>{oldPasswordError}</Text>
          </View>
        ) : null}
      </View>

      {/* ── NEW PASSWORD ── */}
      <View style={{ marginTop: inputMT }}>
        <Text style={styles.fieldLabel}>New Password</Text>
        <View
          style={[
            styles.inputWrapper,
            {
              height:       inputH,
              borderRadius: inputRadius,
              borderColor:  newPasswordError ? errorColor : OperationalColors.border,
            },
          ]}
        >
          <Ionicons name="lock-closed-outline" size={18} color={OperationalColors.muted} />
          <TextInput
            placeholder="Enter your new password"
            placeholderTextColor={OperationalColors.muted}
          keyboardAppearance={isDark ? "dark" : "light"}
            secureTextEntry={!showNew}
            style={[styles.input, { fontSize: inputFs }]}
            value={newPassword}
            onChangeText={(text) => {
              setNewPassword(text);
              validateNewPassword(text);
              if (confirmPassword) validateConfirm(confirmPassword, text);
            }}
          />
          <TouchableOpacity style={styles.eyeBtn} accessibilityRole="button" accessibilityLabel={showNew ? "Hide password" : "Show password"} onPress={() => setShowNew(!showNew)}>
            <EyeIcon visible={showNew} />
          </TouchableOpacity>
        </View>
        {newPasswordError ? (
          <View style={styles.errorRow}>
            <Ionicons name="alert-circle" size={14} color={errorColor} style={{ marginTop: 1 }} />
            <Text style={styles.errorText}>{newPasswordError}</Text>
          </View>
        ) : null}
      </View>

      {/* ── CONFIRM PASSWORD ── */}
      <View style={{ marginTop: inputMT }}>
        <Text style={styles.fieldLabel}>Confirm Password</Text>
        <View
          style={[
            styles.inputWrapper,
            {
              height:       inputH,
              borderRadius: inputRadius,
              borderColor:  confirmError ? errorColor : OperationalColors.border,
            },
          ]}
        >
          <Ionicons name="lock-closed-outline" size={18} color={OperationalColors.muted} />
          <TextInput
            placeholder="Re-enter your password"
            placeholderTextColor={OperationalColors.muted}
          keyboardAppearance={isDark ? "dark" : "light"}
            secureTextEntry={!showConfirm}
            style={[styles.input, { fontSize: inputFs }]}
            value={confirmPassword}
            onChangeText={(text) => {
              setConfirmPassword(text);
              validateConfirm(text, newPassword);
            }}
          />
          <TouchableOpacity style={styles.eyeBtn} accessibilityRole="button" accessibilityLabel={showConfirm ? "Hide password" : "Show password"} onPress={() => setShowConfirm(!showConfirm)}>
            <EyeIcon visible={showConfirm} />
          </TouchableOpacity>
        </View>
        {confirmError ? (
          <View style={styles.errorRow}>
            <Ionicons name="alert-circle" size={14} color={errorColor} style={{ marginTop: 1 }} />
            <Text style={styles.errorText}>{confirmError}</Text>
          </View>
        ) : null}
      </View>

      {/* ── SET PASSWORD BUTTON ── */}
      <TouchableOpacity
        style={[styles.button, { height: btnH, borderRadius: btnRadius, marginTop: btnMT }]}
        onPress={handleSetPassword}
        activeOpacity={0.85}
      >
        <Text style={[styles.buttonText, { fontSize: btnFs }]}>Set Password</Text>
      </TouchableOpacity>

      <PasswordUpdatedModal
        visible={modalVisible}
        onClose={() => setModalVisible(false)}
        onSignIn={() => router.push('/auth/login')}
      />
    </AuthFormLayout>
  );
}

const createStyles = (OperationalColors: AuthColors, errorColor: string) => StyleSheet.create({
  fieldLabel: { color: OperationalColors.text, fontSize: 11, fontWeight: '600', marginBottom: 8 },
  container:          { flex: 1, backgroundColor: OperationalColors.canvas },

  backButtonAbsolute: { position: 'absolute', top: 14, left: 16, zIndex: 10, minWidth: 48, minHeight: 48, justifyContent: 'center', alignItems: 'center' },

  topCircle:    { position: 'absolute', borderRadius: 9999, backgroundColor: 'rgba(168,139,98,0.54)', left: -58 },
  bottomCircle: { position: 'absolute', borderRadius: 9999, backgroundColor: 'rgba(168,139,98,0.54)', bottom: -40, right: -50 },

  logoContainer: { alignItems: 'center' },

  title:    { fontWeight: '700', letterSpacing: -1, color: OperationalColors.text, marginBottom: 8 },
  subtitle: { color: OperationalColors.muted, lineHeight: 21 },

  inputWrapper: {
    width:             '100%',
    borderWidth: 1,
    flexDirection:     'row',
    alignItems:        'center',
    paddingHorizontal: 13,
    gap: 10,
    backgroundColor:   OperationalColors.surface,
  },

  input: {
    flex:   1,
    color:  OperationalColors.text,
    height: '100%',
  },

  eyeBtn: {
    paddingLeft:    8,
    minWidth: 44, minHeight: 44,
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
    color:    errorColor,
    fontSize: 13,
    flex:     1,
    flexWrap: 'wrap',
  },

  button: {
    width:           '100%',
    backgroundColor: 'rgba(168,139,98,0.56)',
    justifyContent:  'center',
    alignItems:      'center',
    flexDirection:   'row',
    gap:             10,
  },

  buttonText: { color: OperationalColors.onPrimary, fontWeight: '700' },
});
