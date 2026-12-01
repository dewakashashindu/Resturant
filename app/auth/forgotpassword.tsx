import { ReadableText as Text } from '../../components/ReadableText';
import { AuthTextInput as TextInput } from '../../components/AuthKeyboardForm';
import { useAuthFormShake } from '../../hooks/useAuthFormShake';
import AuthFormLayout from '../../components/AuthFormLayout';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { Image, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { apiClient } from '../../services/api';

export default function ForgotPasswordScreen() {
  const { colors: OperationalColors, isDark, errorColor } = useAuthTheme();
  const { offset: formShake, shake: shakeAuthForm } = useAuthFormShake();
  const styles = useMemo(() => createStyles(OperationalColors, errorColor), [OperationalColors, errorColor]);
  const router = useRouter();
  const [username, setUsername] = useState('');
  const { width, height } = useWindowDimensions();

  // ── BREAKPOINTS ────────────────────────────────
  const isTablet = width  >= 600;
  const isSmall  = height < 700;

  // ── RESPONSIVE VALUES (matches login/signup) ───
  const logoW = Math.min(340, width * 0.78);
  const logoH = isTablet ? 122 : isSmall ? 82 : 98;
  const logoMT = isSmall ? 16 : 24;

  const titleFs = width < 360 ? 29 : 32;
  const subtitleFs = 13;
  const headerMT = 22;

  const noteFs = 12;
  const noteMT      = isTablet ? 40  : isSmall ? 24  : 36;

  const inputH = 54;
  const inputFs = 13;
  const inputMT = 22;
  const inputRadius = 14;

  const btnH = 54;
  const btnFs = 13;
  const btnMT = 26;
  const btnRadius = 13;

  const signupFs = 12;
  const signupMT = 22;
  const hPad = width < 360 ? 20 : 26;

  const [phoneNumber, setPhoneNumber] = useState('');
const [message, setMessage] = useState('');

  useEffect(() => {
    if (!username.trim()) {
      setMessage('');
      setPhoneNumber('');
      return;
    }

    const validateUsername = async () => {
      try {
        const response = await apiClient.forgotPassword(username);
          if (response.ok) {
            setPhoneNumber(response.data.phoneNumber);
            setMessage(`Please verify your account using the OTP that will be sent to ${response.data.phoneNumber}.`);
          } else {
            setMessage('Please enter valid username');
            shakeAuthForm();
            setPhoneNumber('');
          }
        } catch (e) {
          const error: any = e as any;
          setMessage('Please enter valid username');
            shakeAuthForm();
          setPhoneNumber('');
      }
    };

    validateUsername();
  }, [username, shakeAuthForm]);

  return (
    <AuthFormLayout shakeOffset={formShake} padding={hPad} onBack={() => router.back()}>

      {/*  DECORATIVE CIRCLES  */}

      {/* LOGO */}

      {/* HEADER */}
      <View>
        <Text style={[styles.title, { fontSize: titleFs }]}>
          Forgot Password?
        </Text>
        <Text style={[styles.subtitle, { fontSize: subtitleFs }]}>
          Enter your username to reset password.
        </Text>
      </View>

      {/* USERNAME INPUT */}
      <View style={{ marginTop: inputMT }}>
        <Text style={styles.fieldLabel}>Username</Text>
        <View style={[styles.leadingField, { height: inputH, borderRadius: inputRadius, borderColor: OperationalColors.border }]}><Ionicons name="person-outline" size={18} color={OperationalColors.muted} />
<TextInput
          placeholder="Enter your username"
          placeholderTextColor={OperationalColors.muted}
          keyboardAppearance={isDark ? "dark" : "light"}
          style={[
            styles.iconInput,
            { height: inputH, fontSize: inputFs, borderRadius: inputRadius },
          ]}
          value={username}
          onChangeText={setUsername}
          autoCapitalize="none"
        />
</View>
      </View>

      {/* OTP NOTE */}
     {message !== '' && (
  <View style={[styles.noteContainer, { marginTop: noteMT }]}>
    <Text style={[styles.noteText, { fontSize: noteFs }]}>{message}</Text>
  </View>
)}

      {/* RESET PASSWORD BUTTON - Only show if valid username */}
      {phoneNumber && (
        <TouchableOpacity
          style={[
            styles.button,
            { height: btnH, borderRadius: btnRadius, marginTop: btnMT },
          ]}
          onPress={() => router.push({
            pathname: '/auth/resetpassword',
            params: { username },
          })}
          activeOpacity={0.85}
        >
          <Text style={[styles.buttonText, { fontSize: btnFs }]}>
            Proceed to Reset
          </Text>
        </TouchableOpacity>
      )}

      {/*  SIGN UP LINK */}
      <View style={[styles.signupContainer, { marginTop: signupMT }]}>
        <Text style={[styles.signupText, { fontSize: signupFs }]}>
          Don't have an account?
        </Text>
        <TouchableOpacity onPress={() => router.push('/auth/signup')}>
          <Text style={[styles.signupLink, { fontSize: signupFs }]}>
            {' '}Sign Up
          </Text>
        </TouchableOpacity>
      </View>
    </AuthFormLayout>
  );
}

const createStyles = (OperationalColors: AuthColors, errorColor: string) => StyleSheet.create({
  leadingField: { width: '100%', borderWidth: 1, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, gap: 10, backgroundColor: OperationalColors.surface },
  iconInput: { flex: 1, color: OperationalColors.text, paddingVertical: 0, borderWidth: 0, minWidth: 0 },
  fieldLabel: { color: OperationalColors.text, fontSize: 11, fontWeight: '600', marginBottom: 8 },
  container: {
    flex: 1,
    backgroundColor: OperationalColors.canvas,
  },


  topCircle: {
    position: 'absolute',
    borderRadius: 999,
    backgroundColor: 'rgba(168,139,98,0.54)',
    left: -58,
  },
  bottomCircle: {
    position: 'absolute',
    borderRadius: 999,
    backgroundColor: 'rgba(168,139,98,0.54)',
    bottom: -40,
    right: -50,
  },


  logoContainer: {
    alignItems: 'center',
  },


  title: {
    fontWeight: '700',
    color: OperationalColors.text,
    marginBottom: 8,
  },
  subtitle: {
    color: OperationalColors.muted,
  },


  noteContainer: {
    alignItems: 'center',
  },
  noteText: {
    color: OperationalColors.text,
    textAlign: 'center',
    lineHeight: 24,
  },
  boldText: {
    fontWeight: '700',
  },


  input: {
    width: '100%',
    borderWidth: 1,
    borderColor: OperationalColors.border,
    paddingHorizontal: 16,
    color: OperationalColors.text,
    backgroundColor: OperationalColors.surface,
  },


  button: {
    width: '100%',
    backgroundColor: OperationalColors.primary,
    justifyContent: 'center',
    alignItems: 'center',
  },
  buttonText: {
    color: OperationalColors.onPrimary,
    fontWeight: '700',
  },


  signupContainer: {
    flexDirection: 'row',
    justifyContent: 'center',
  },
  signupText: {
    color: OperationalColors.text,
  },
  signupLink: {
    color: OperationalColors.primary,
    fontWeight: '600',
  },
});
