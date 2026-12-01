import { ReadableText as Text } from '../../components/ReadableText';
import React, { useState } from 'react';
import { ActivityIndicator, StatusBar, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSharedValue } from 'react-native-reanimated';
import { useRouter } from 'expo-router';
import { AuthColors, useAuthTheme } from '../../constants/authTheme';
import { AuthKeyboardForm, AuthTextInput as TextInput } from '../../components/AuthKeyboardForm';
import { apiClient } from '../../services/api';
import { useCartStore } from '../../services/cartStore';

const FACES = ['😡', '😠', '😑', '🫤', '😐', '🙂', '😊', '😃'] as const;

export default function TakeAwayScreen() {
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const { colors: C, isDark } = useAuthTheme();
  const s = makeStyles(C);
  const wide = width >= 700 && fontScale <= 1.3;
  const [serialLoading, setSerialLoading] = useState(false);
  const [contactNumber, setContactNumber] = useState('');
  const [name, setName] = useState('');
  const [remark, setRemark] = useState('');
  // The old zero-rotation dial resolves to index 6. Preserve that default and
  // write the existing 0–7 value synchronously before Confirm can read it.
  const [selectedFace, setSelectedFace] = useState(6);
  const activeIndex = useSharedValue(6);
  const handleFacePress = (index: number) => {
    activeIndex.value = index;
    setSelectedFace(index);
  };
  const handlePhoneChange = async (phone: string) => {
    setContactNumber(phone);
    if (phone.length >= 9) {
      const res = await apiClient.getCustomerByPhone(phone);
      if (res.ok && res.data?.exists) {
        setName(res.data.customerName);
      }
    }
  };

  const handleConfirm = async () => {
    if (serialLoading) return;
    setSerialLoading(true);

    const phoneVal  = contactNumber.trim() || 'N/A';
    const nameVal   = name.trim()          || 'TakeAway Guest';
    const remarkVal = remark.trim()        || '';

    try {
      const res = await apiClient.saveCustomer({
        RegTel:       phoneVal,
        CusName:      nameVal,
        Rmks:         remarkVal,
        CusBehaviour: activeIndex.value,
      });
      if (!res || !res.ok) {
        console.log('Database Save Warning:', res?.data?.message || 'Insert failed');
      }
    } catch {
      console.log('Network Connection Warning: Backend might be unreachable.');
    } finally {
      setSerialLoading(false);

      // Set customerInfo & orderType BEFORE clearing cart items.
      // clearCart() wipes customerInfo to null, so we use setCartItems([]) instead
      // which only resets the item list and leaves customerInfo/orderType intact.
      useCartStore.getState().setCustomerInfo({
        contactNumber: phoneVal,
        customerName:  nameVal,
        remark:        remarkVal,
      });
      useCartStore.getState().setOrderType('TA');
      useCartStore.getState().setCartItems([]);

      router.push({
        pathname: '/Screens/selectitems',
        params: {
          contactNumber: phoneVal,
          customerName:  nameVal,
          remark:        remarkVal,
          orderType:     'TA',
        },
      });
    }
  };


  return <SafeAreaView edges={['top','left','right']} style={s.root}>
    <StatusBar backgroundColor={C.canvas} barStyle={isDark?'light-content':'dark-content'} />
    <AuthKeyboardForm><View style={[s.content,{paddingHorizontal:width<360?18:wide?35:25}]}>
      <View style={s.top}><TouchableOpacity accessibilityRole="button" accessibilityLabel="Back" style={s.back} onPress={() => router.back()}><Text style={{fontSize:21,color:C.primary}}>←</Text></TouchableOpacity><Text style={s.eyebrow}>ORDER TAKING · TAKE AWAY</Text></View>
      <Text style={s.heading}>Good food, to go.</Text>
      <Text style={s.subtitle}>Add customer details, then continue to the menu.</Text>
      <View style={s.steps}><Text style={[s.step,{color:C.primary,fontWeight:'700'}]}>01 / Customer</Text><Text style={s.step}>—</Text><Text style={s.step}>02 / Menu</Text><Text style={s.step}>—</Text><Text style={s.step}>03 / Review</Text></View>
      <View style={{flexDirection:wide?'row':'column',gap:wide?23:18,alignItems:'stretch'}}>
        <View style={[s.card,{flex:wide?1:undefined}]}>
          <Text style={s.eyebrow}>CUSTOMER DETAILS</Text>
          <Text style={s.label}>Contact number</Text>
          <TextInput accessibilityLabel="Contact number" placeholder="Enter phone number" placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={contactNumber} onChangeText={handlePhoneChange} keyboardType="phone-pad" style={s.input}/>
          <Text style={s.hint}>Existing customer details are looked up using the phone number.</Text>
          <Text style={s.label}>Customer name</Text>
          <TextInput accessibilityLabel="Customer name" placeholder="e.g. TakeAway Guest" placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={name} onChangeText={setName} style={s.input}/>
          <Text style={s.label}>Remark</Text>
          <TextInput accessibilityLabel="Customer remark" placeholder="Add a customer note…" placeholderTextColor={C.muted} keyboardAppearance={isDark?'dark':'light'} value={remark} onChangeText={setRemark} multiline numberOfLines={3} style={[s.input,{minHeight:90,textAlignVertical:'top'}]}/>
          <Text style={s.hint}>No contact details? You can continue as a take away guest.</Text>
        </View>
        <View style={[s.card,{flex:wide?1:undefined}]}>
          <Text style={s.eyebrow}>CUSTOMER BEHAVIOUR</Text>
          <Text style={s.cardTitle}>A quick impression.</Text><Text style={s.subtitle}>Select the appropriate level for this customer.</Text>
          <View style={s.strip}>
            {FACES.map((face,index)=><View key={index} style={{width:'25%',padding:3}}><TouchableOpacity accessibilityRole="button" accessibilityLabel={`Behaviour level ${index+1} of 8`} accessibilityState={{selected:selectedFace===index}} style={[s.face,selectedFace===index&&s.selectedFace]} onPress={()=>handleFacePress(index)}><Text style={{fontSize:30,opacity:selectedFace===index?1:0.65}}>{face}</Text>{selectedFace===index&&<Text style={s.check}>✓</Text>}</TouchableOpacity></View>)}
          </View>
          <View style={s.endpoints}><Text style={s.hint}>Level 1</Text><Text style={s.hint}>Level 8</Text></View>
          <View style={s.selectedRow}><Text style={s.subtitle}>Selected level</Text><Text style={{color:C.primary,fontSize:14,fontWeight:'600'}}>{FACES[selectedFace]} · {selectedFace+1} / 8</Text></View>
          <Text style={s.hint}>Tap a face to select.</Text>
        </View>
      </View>
      <View style={s.bottom}><View style={{flex:1}}><Text style={s.eyebrow}>TAKE AWAY ORDER</Text><Text style={s.hint}>Next: choose items from the menu</Text></View><TouchableOpacity accessibilityRole="button" accessibilityState={{disabled:serialLoading,busy:serialLoading}} style={[s.confirm,{opacity:serialLoading?0.6:1}]} disabled={serialLoading} onPress={handleConfirm}>{serialLoading?<ActivityIndicator color={C.onPrimary}/>:<Text style={s.confirmText}>Continue to menu →</Text>}</TouchableOpacity></View>
    </View></AuthKeyboardForm>
  </SafeAreaView>;
}
const makeStyles=(C:AuthColors)=>StyleSheet.create({
 root:{flex:1,backgroundColor:C.canvas},content:{width:'100%',maxWidth:1080,alignSelf:'center',paddingTop:17,paddingBottom:32},top:{flexDirection:'row',alignItems:'center',gap:12},back:{width:40,minHeight:44,borderWidth:1,borderColor:C.border,borderRadius:12,backgroundColor:C.surface,alignItems:'center',justifyContent:'center'},eyebrow:{fontSize:9,letterSpacing:1.5,color:C.muted,flexShrink:1},heading:{fontSize:29,fontWeight:'700',letterSpacing:-1,color:C.text,marginTop:24},subtitle:{fontSize:12,lineHeight:20,color:C.muted,marginTop:8},steps:{flexDirection:'row',flexWrap:'wrap',gap:13,marginVertical:26},step:{fontSize:9,color:C.muted},card:{minWidth:0,padding:22,borderWidth:1,borderColor:C.border,borderRadius:18,backgroundColor:C.surface},label:{fontSize:11,fontWeight:'600',color:C.text,marginTop:20,marginBottom:9},input:{minHeight:48,borderWidth:1,borderColor:C.border,borderRadius:10,padding:14,backgroundColor:C.canvas,color:C.text,fontSize:13},hint:{fontSize:10,lineHeight:18,color:C.muted,marginTop:9},cardTitle:{fontSize:21,fontWeight:'700',letterSpacing:-0.6,color:C.text,marginTop:22},strip:{flexDirection:'row',flexWrap:'wrap',padding:4,borderWidth:1,borderColor:C.border,borderRadius:12,backgroundColor:C.canvas,marginTop:27},face:{minHeight:61,alignItems:'center',justifyContent:'center',backgroundColor:C.surface,borderWidth:1,borderColor:C.border,borderRadius:10},selectedFace:{borderColor:C.primary,borderWidth:2,backgroundColor:C.surfaceAlt},check:{position:'absolute',top:2,right:3,fontSize:8,color:C.primary},endpoints:{flexDirection:'row',justifyContent:'space-between'},selectedRow:{flexDirection:'row',flexWrap:'wrap',gap:12,justifyContent:'space-between',alignItems:'center',borderTopWidth:1,borderColor:C.border,marginTop:25,paddingTop:18},bottom:{flexDirection:'row',flexWrap:'wrap',gap:16,alignItems:'center',justifyContent:'space-between',borderTopWidth:1,borderColor:C.border,paddingTop:20,marginTop:23},confirm:{minHeight:46,borderRadius:11,padding:14,backgroundColor:C.primary,justifyContent:'center',alignItems:'center'},confirmText:{fontSize:11,fontWeight:'600',color:C.onPrimary}
});
