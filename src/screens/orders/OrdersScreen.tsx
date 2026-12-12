import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View } from 'react-native';
import { Banner, Button, Card, Screen } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import { OrderSummary, SupabaseOrderRepository } from '../../infrastructure/repositories/OrderRepository';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

export function OrdersScreen() {
  const { activeContext, activeBranch, hasPermission } = useAuth();
  const db = useMemo(() => getSupabaseClient(), []);
  const repo = useMemo(() => new SupabaseOrderRepository(db), [db]);
  const mgmtRepo = useMemo(() => new SupabaseManagementRepository(db), [db]);
  const canManageOrders = hasPermission('orders.manage');

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    if (!activeBranch) {
      setOrders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const list = await repo.fetchRecentOrders(activeBranch.id);
      setOrders(list);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeBranch, repo]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  const confirmRefund = (order: OrderSummary) => {
    Alert.alert(
      `Refund Receipt #${order.receiptNo}?`,
      'This will mark the order refunded and restore recipe ingredients to branch stock.',
      [
        { text: 'Keep', style: 'cancel' },
        {
          text: 'Refund',
          style: 'destructive',
          onPress: async () => {
            try {
              await mgmtRepo.cancelOrRefundOrder(order.id, 'refund', 'Manager refund');
              await loadOrders();
            } catch (e) {
              setErrorMsg(normalizeError(e).userMessage);
            }
          },
        },
      ]
    );
  };

  const currency = activeContext?.business.currency ?? 'PHP';

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Recent Orders</Text>
        <Button label="Refresh" variant="secondary" onPress={loadOrders} />
      </View>

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

      <FlatList
        data={orders}
        keyExtractor={(o) => o.id}
        refreshing={loading}
        onRefresh={loadOrders}
        contentContainerStyle={{ gap: theme.spacing.md }}
        ListEmptyComponent={
          <Text style={styles.empty}>{loading ? 'Loading orders...' : 'No orders yet.'}</Text>
        }
        renderItem={({ item }) => (
          <Card>
            <View style={styles.row}>
              <Text style={styles.receipt}>Receipt #{item.receiptNo}</Text>
              <Text style={styles.total}>{formatCentavos(item.total, currency)}</Text>
            </View>
            <View style={[styles.row, { marginTop: 6 }]}>
              <Text style={styles.meta}>
                {item.paymentMethod.toUpperCase()}
                {item.verification === 'manual' ? ' (Manual Verified)' : ''} · {item.status}
              </Text>
              <Text style={styles.meta}>{new Date(item.createdAt).toLocaleString()}</Text>
            </View>
            {canManageOrders && item.status === 'completed' ? (
              <View style={{ marginTop: theme.spacing.sm, alignItems: 'flex-end' }}>
                <Button label="Refund Order" variant="secondary" onPress={() => confirmRefund(item)} />
              </View>
            ) : null}
          </Card>
        )}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  title: { fontSize: 22, fontWeight: '700', color: theme.colors.primary },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  receipt: { fontSize: 16, fontWeight: '700', color: theme.colors.primary },
  total: { fontSize: 16, fontWeight: '700', color: theme.colors.accent },
  meta: { fontSize: 12, color: theme.colors.textSecondary },
  empty: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
});
