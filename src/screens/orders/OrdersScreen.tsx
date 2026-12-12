import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, StyleSheet, Text, View } from 'react-native';
import { Banner, Button, Card, Screen } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import { OrderSummary, SupabaseOrderRepository } from '../../infrastructure/repositories/OrderRepository';
import { offlineStore, OutboxOrder } from '../../infrastructure/storage/OfflineStore';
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
  const [pendingOrders, setPendingOrders] = useState<OutboxOrder[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadOrders = useCallback(async () => {
    if (!activeBranch || !activeContext) {
      setOrders([]);
      setPendingOrders([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [list, pending] = await Promise.all([
        repo.fetchRecentOrders(activeBranch.id),
        offlineStore.listPendingOrders(activeContext.business.id),
      ]);
      setOrders(list);
      setPendingOrders(pending.filter((p) => p.branchId === activeBranch.id));
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeBranch, activeContext, repo]);

  const syncPending = async () => {
    if (!activeContext || !activeBranch || syncing) return;
    setSyncing(true);
    setErrorMsg(null);
    let failedCount = 0;
    try {
      const latest = (await offlineStore.listPendingOrders(activeContext.business.id)).filter(
        (p) => p.branchId === activeBranch.id
      );
      for (const item of latest) {
        await offlineStore.setStatus(item.idempotencyKey, 'syncing', null);
        try {
          await repo.createOrder(item.payload);
          await offlineStore.removeConfirmed(item.idempotencyKey);
        } catch (err) {
          const norm = normalizeError(err);
          await offlineStore.setStatus(item.idempotencyKey, 'failed', norm.userMessage);
          failedCount += 1;
          if (norm.retryable) {
            setErrorMsg(`Sync paused: ${norm.userMessage}`);
            break;
          }
        }
      }
      if (failedCount > 0) {
        setErrorMsg(`${failedCount} offline order(s) failed to sync.`);
      }
      await loadOrders();
    } finally {
      setSyncing(false);
    }
  };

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

      {pendingOrders.length > 0 ? (
        <Card style={{ marginBottom: theme.spacing.md, backgroundColor: theme.colors.warningSoft }}>
          <View style={styles.row}>
            <Text style={styles.receipt}>Pending Sync ({pendingOrders.length})</Text>
            <Button label="Sync Now" onPress={syncPending} loading={syncing} />
          </View>
          <Text style={[styles.meta, { marginTop: 4 }]}>
            Saved locally while offline. Not yet confirmed on server.
          </Text>
        </Card>
      ) : null}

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
