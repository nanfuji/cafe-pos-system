import React, { useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider } from 'react-native-safe-area-context';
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
import { theme } from './src/theme/tokens';

const Tab = createBottomTabNavigator();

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
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.colors.textInverse,
        tabBarInactiveTintColor: theme.colors.textSecondary,
        tabBarActiveBackgroundColor: theme.colors.primary,
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '700',
        },
        tabBarItemStyle: {
          margin: 4,
          borderRadius: theme.radii.md,
          shadowColor: '#000',
          shadowOffset: { width: 0, height: 2 },
          shadowOpacity: 0.12,
          shadowRadius: 4,
          elevation: 3,
        },
        tabBarStyle: {
          height: 64,
          paddingBottom: 6,
          backgroundColor: theme.colors.surface,
          borderTopColor: theme.colors.border,
        },
      }}
    >
      <Tab.Screen name="POS" component={PosScreen} />
      <Tab.Screen name="Orders" component={OrdersScreen} />
      {hasPermission('reports.view') ? (
        <Tab.Screen name="Dashboard" component={DashboardScreen} />
      ) : null}
      {hasPermission('inventory.manage') ? (
        <Tab.Screen name="Inventory" component={InventoryScreen} />
      ) : null}
      {hasPermission('products.manage') ? (
        <Tab.Screen name="Products" component={ProductsScreen} />
      ) : null}
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  );
}

export default function App() {
  const [splashDone, setSplashDone] = useState(false);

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
