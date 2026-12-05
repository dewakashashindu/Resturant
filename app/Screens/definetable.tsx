import { ReadableText as Text } from '../../components/ReadableText';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { OrderSetupForm } from '../../components/OrderSetupForm';
import { AuthTextInput } from '../../components/AuthKeyboardForm';
import { useRouter } from 'expo-router';
import React, { useState } from 'react';
import { StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';

export default function DefineTableScreen() {
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const { colors: C, isDark } = useAuthTheme();
  const styles = makeStyles(C);
  const [tableName, setTableName] = useState('');

  // ── Handle Forward Navigation with data ──────────────────────────────────
  const handleNext = () => {
    // Optional check: Ensure the user typed a name before going forward
    if (!tableName.trim()) return;

    router.push({
      pathname: '/Screens/paxcount',
      params: { tableName: tableName.trim(), customTable: '1' } // Forwarding the variable here
    });
  };

  return <OrderSetupForm onBack={() => router.back()}>
    <Text style={styles.label}>Table name</Text>
    <AuthTextInput accessibilityLabel="Table name" placeholder="e.g. Terrace 01" placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={tableName} onChangeText={setTableName} style={styles.input} returnKeyType="next" onSubmitEditing={handleNext}/>
    <Text style={styles.hint}>Use the name your team recognises.</Text>
    <TouchableOpacity accessibilityRole="button" disabled={!tableName.trim()} accessibilityState={{disabled:!tableName.trim()}} onPress={handleNext} style={[styles.button,!tableName.trim()&&{opacity:0.4}]}><Text style={styles.buttonText}>Continue to guests</Text><Text style={styles.buttonText}>→</Text></TouchableOpacity>
    <Text style={styles.note}>Next: add guest details, then take the order.</Text>
  </OrderSetupForm>;
}

const makeStyles = (C: AuthColors) => StyleSheet.create({
  label: { fontSize:11, fontWeight:'600', color:C.text, marginBottom:9 },
  input: { width:'100%', minHeight:48, borderWidth:1, borderColor:C.border, borderRadius:10, paddingHorizontal:14, paddingVertical:13, backgroundColor:C.canvas, color:C.text, fontSize:13 },
  hint: { fontSize:10, color:C.muted, lineHeight:18, marginTop:8 },
  button: { width:'100%', minHeight:47, padding:14, backgroundColor:C.primary, borderRadius:10, flexDirection:'row', justifyContent:'space-between', alignItems:'center', gap:10, marginTop:23 },
  buttonText: { color:C.onPrimary, fontSize:12, fontWeight:'600', flexShrink:1 },
  note: { fontSize:10, lineHeight:18, color:C.muted, textAlign:'center', marginTop:14 },
  badge: { padding:12, backgroundColor:C.surfaceAlt, borderRadius:10, marginBottom:24 },
  total: { flexDirection:'row', alignItems:'center', justifyContent:'space-between', gap:12, borderTopWidth:1, borderColor:C.border, paddingTop:18, marginTop:22 },
});
