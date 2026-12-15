import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Image, ImageSourcePropType, Platform, Pressable, Text, View } from 'react-native';
import * as Updates from 'expo-updates';
import { NavigationContainer } from '@react-navigation/native';
import { BottomTabBarProps, createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { SplashOverlay } from './src/components/SplashOverlay';
import { AuthProvider, useAuth } from './src/modules/authentication/AuthContext';
import { BusinessSetupScreen } from './src/screens/auth/BusinessSetupScreen';
import { LoginScreen } from './src/screens/auth/LoginScreen';
import { DashboardScreen } from './src/screens/dashboard/DashboardScreen';
import { InventoryScreen } from './src/screens/inventory/InventoryScreen';
import { OrdersScreen } from './src/screens/orders/OrdersScreen';
import { PosScreen } from './src/screens/pos/PosScreen';
import { ProductsScreen } from './src/screens/products/ProductsScreen';
import { SettingsScreen } from './src/screens/settings/SettingsScreen';
import { ShiftLogsScreen } from './src/screens/shifts/ShiftLogsScreen';
import { theme } from './src/theme/tokens';

const Tab = createBottomTabNavigator();

const TAB_ICONS: Record<string, { inactive: ImageSourcePropType; active: ImageSourcePropType }> = {
  POS: { inactive: require('./assets/nav/pos.png'), active: require('./assets/nav/pos-active.png') },
  Orders: { inactive: require('./assets/nav/orders.png'), active: require('./assets/nav/orders-active.png') },
  Dashboard: { inactive: require('./assets/nav/dashboard.png'), active: require('./assets/nav/dashboard-active.png') },
  Inventory: { inactive: require('./assets/nav/inventory.png'), active: require('./assets/nav/inventory-active.png') },
  Products: { inactive: require('./assets/nav/products.png'), active: require('./assets/nav/products-active.png') },
  Hours: { inactive: require('./assets/nav/hours.png'), active: require('./assets/nav/hours-active.png') },
  Settings: { inactive: require('./assets/nav/settings.png'), active: require('./assets/nav/settings-active.png') },
};

function AstroTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const insets = useSafeAreaInsets();
  return (
    <View
      style={{
        flexDirection: 'row',
        backgroundColor: theme.colors.surface,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        paddingTop: 6,
        paddingBottom: Math.max(insets.bottom, 6),
        paddingHorizontal: 6,
        gap: 4,
      }}
    >
      {state.routes.map((route, index) => {
        const focused = state.index === index;
        const label = descriptors[route.key]?.options.title ?? route.name;
        const tintColor = focused ? theme.colors.textInverse : theme.colors.textSecondary;
        const icon = TAB_ICONS[route.name];
        return (
          <Pressable
            key={route.key}
            onPress={() => {
              if (!focused) navigation.navigate(route.name);
            }}
            style={{
              flex: 1,
              minHeight: 46,
              borderRadius: theme.radii.md,
              backgroundColor: focused ? theme.colors.primary : 'transparent',
              alignItems: 'center',
              justifyContent: 'center',
              paddingHorizontal: 4,
              paddingVertical: 4,
              gap: 2,
            }}
          >
            {icon ? (
              <Image
                source={focused ? icon.active : icon.inactive}
                style={{ width: 20, height: 20 }}
                resizeMode="contain"
              />
            ) : null}
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
              style={{
                fontSize: 11,
                fontWeight: focused ? '700' : '600',
                color: tintColor,
              }}
            >
              {label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

function RootNavigator() {
  const { loading, session, activeContext, hasPermission } = useAuth();

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: theme.colors.background }}>
        <ActivityIndicator size="large" color={theme.colors.primary} />
      </View>
    );
  }

  if (!session) {
    return <LoginScreen />;
  }

  if (!activeContext) {
    return <BusinessSetupScreen />;
  }

  return (
    <Tab.Navigator
      tabBar={(props) => <AstroTabBar {...props} />}
      screenOptions={{
        headerShown: false,
      }}
    >
      <Tab.Screen name="POS" component={PosScreen} />
      <Tab.Screen name="Orders" component={OrdersScreen} />
      {hasPermission('reports.view') ? (
        <Tab.Screen name="Dashboard" component={DashboardScreen} />
      ) : null}
      <Tab.Screen name="Inventory" component={InventoryScreen} />
      {hasPermission('products.manage') ? (
        <Tab.Screen name="Products" component={ProductsScreen} />
      ) : null}
      <Tab.Screen name="Hours" component={ShiftLogsScreen} />
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  );
}

export default function App() {
  const [splashDone, setSplashDone] = useState(false);

  useEffect(() => {
    if (Platform.OS === 'web' || __DEV__ || !Updates.isEnabled) return;
    (async () => {
      try {
        const res = await Updates.checkForUpdateAsync();
        if (res.isAvailable) {
          await Updates.fetchUpdateAsync();
          Alert.alert(
            'Update Ready',
            'A new version of Astro POS has been downloaded. Restart now to apply?',
            [
              { text: 'Later', style: 'cancel' },
              { text: 'Restart', onPress: () => void Updates.reloadAsync() },
            ]
          );
        }
      } catch {
        // Ignore update check failures when offline
      }
    })();
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar style="dark" />
      <AuthProvider>
        <NavigationContainer>
          <RootNavigator />
        </NavigationContainer>
      </AuthProvider>
      {!splashDone ? <SplashOverlay onFinish={() => setSplashDone(true)} /> : null}
    </SafeAreaProvider>
  );
}
