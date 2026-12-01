import React, { forwardRef } from 'react';
import { StyleSheet, Text, TextInput, TextInputProps, TextProps, useWindowDimensions } from 'react-native';
import { readableFontSize, readableLineHeight } from '../constants/readableTypography';

/** Scoped to redesigned staff UI. No global Text defaults or device font-scale overrides. */
export const ReadableText = forwardRef<Text, TextProps>(function ReadableText({ style, ...props }, ref) {
  const { width, height } = useWindowDimensions();
  const tablet = Math.min(width, height) >= 600;
  const flat = StyleSheet.flatten(style);
  const base = flat?.fontSize;
  // Nested spans without a fontSize continue to inherit their parent's size.
  const size = typeof base === 'number' ? readableFontSize(base, tablet) : undefined;
  const lineHeight = size === undefined ? undefined : readableLineHeight(size, flat?.lineHeight, base!);
  return <Text {...props} ref={ref} style={[style, size === undefined ? undefined : { fontSize: size, lineHeight }]} />;
});

export const ReadableTextInput = forwardRef<TextInput, TextInputProps>(function ReadableTextInput({ style, ...props }, ref) {
  const { width, height } = useWindowDimensions();
  const tablet = Math.min(width, height) >= 600;
  const flat = StyleSheet.flatten(style);
  const base = typeof flat?.fontSize === 'number' ? flat.fontSize : 14;
  const fontSize = Math.max(tablet ? 16 : 14, readableFontSize(base, tablet));
  return <TextInput {...props} ref={ref} style={[style, { fontSize, minHeight: Math.max(typeof flat?.minHeight === 'number' ? flat.minHeight : 0, 48), lineHeight: Math.ceil(fontSize * 1.35) }]} />;
});
