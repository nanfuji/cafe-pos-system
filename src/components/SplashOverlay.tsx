import React, { useEffect, useRef } from 'react';
import { Animated, Easing, Image, Platform, StyleSheet } from 'react-native';
import { theme } from '../theme/tokens';

const SPLASH_HOLD_MS = 1450; // 350ms logo fade-in + 1450ms hold = 1.8s before exit transition

export function SplashOverlay({ onFinish }: { onFinish: () => void }) {
  const overlayOpacity = useRef(new Animated.Value(1)).current;
  const logoOpacity = useRef(new Animated.Value(0)).current;
  const scale = useRef(new Animated.Value(0.88)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  const useNative = Platform.OS !== 'web';

  useEffect(() => {
    const enter = Animated.parallel([
      Animated.timing(logoOpacity, {
        toValue: 1,
        duration: 350,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: useNative,
      }),
      Animated.spring(scale, {
        toValue: 1,
        friction: 7,
        tension: 60,
        useNativeDriver: useNative,
      }),
    ]);

    const exit = Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 0,
        duration: 380,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: useNative,
      }),
      Animated.timing(scale, {
        toValue: 1.08,
        duration: 380,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: useNative,
      }),
      Animated.timing(translateY, {
        toValue: -24,
        duration: 380,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: useNative,
      }),
    ]);

    let timer: ReturnType<typeof setTimeout> | undefined;
    enter.start(() => {
      timer = setTimeout(() => {
        exit.start(() => onFinish());
      }, SPLASH_HOLD_MS);
    });

    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [onFinish, overlayOpacity, logoOpacity, scale, translateY, useNative]);

  return (
    <Animated.View
      pointerEvents="auto"
      style={[
        styles.overlay,
        {
          opacity: overlayOpacity,
        },
      ]}
    >
      <Animated.View style={{ opacity: logoOpacity, transform: [{ scale }, { translateY }] }}>
        <Image
          source={require('../../assets/logos/astro-orange-on-white.png')}
          style={styles.logo}
          resizeMode="contain"
        />
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: theme.colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 999,
  },
  logo: {
    width: 220,
    height: 220,
    borderRadius: 28,
  },
});
