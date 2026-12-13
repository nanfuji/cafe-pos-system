import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { DatePickerField } from '../../components/DatePickerField';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { parsePesoToCentavos } from '../../domain/money';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import {
  OrderSummary,
  RegisterSummary,
  SupabaseOrderRepository,
} from '../../infrastructure/repositories/OrderRepository';
import { offlineStore, OutboxOrder } from '../../infrastructure/storage/OfflineStore';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

type DateFilter = 'today' | 'yesterday' | 'all' | 'custom';

function getTodayYmd(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function parseYmd(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    return null;
  }
  return d;
}

function getDayWindow(
  filter: DateFilter,
  customDate: string
): {
  startIso?: string;
  endIso?: string;
  shiftDate: string;
} | null {
  const todayStr = getTodayYmd();

  if (filter === 'all') {
    return { shiftDate: todayStr };
  }

  if (filter === 'custom') {
    const start = parseYmd(customDate);
    if (!start) return null;
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return {
      startIso: start.toISOString(),
      endIso: end.toISOString(),
      shiftDate: customDate.trim(),
    };
  }

  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (filter === 'yesterday') start.setDate(start.getDate() - 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);

  const sy = start.getFullYear();
  const sm = String(start.getMonth() + 1).padStart(2, '0');
  const sd = String(start.getDate()).padStart(2, '0');
  return {
    startIso: start.toISOString(),
    endIso: end.toISOString(),
    shiftDate: `${sy}-${sm}-${sd}`,
  };
}

export function OrdersScreen() {
  const { activeContext, activeBranch, hasPermission } = useAuth();
  const db = useMemo(() => getSupabaseClient(), []);
  const repo = useMemo(() => new SupabaseOrderRepository(db), [db]);
  const mgmtRepo = useMemo(() => new SupabaseManagementRepository(db), [db]);
  const canManageOrders = hasPermission('orders.manage');
  const canProcessPayments = hasPermission('payments.process');

  const [dateFilter, setDateFilter] = useState<DateFilter>('today');
  const [customDate, setCustomDate] = useState(getTodayYmd);
  const [sortAsc, setSortAsc] = useState(false);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [register, setRegister] = useState<RegisterSummary | null>(null);
  const [pendingOrders, setPendingOrders] = useState<OutboxOrder[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Petty cash modal
  const [pettyOpen, setPettyOpen] = useState(false);
  const [pettyInput, setPettyInput] = useState('');
  const [pettyNote, setPettyNote] = useState('');
  const [pettyError, setPettyError] = useState<string | null>(null);
  const [savingPetty, setSavingPetty] = useState(false);

  const loadOrders = useCallback(async () => {
    if (!activeBranch || !activeContext) {
      setOrders([]);
      setPendingOrders([]);
      setRegister(null);
      setLoading(false);
      return;
    }
    const win = getDayWindow(dateFilter, customDate);
    if (!win) {
      setErrorMsg('Select a valid date.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    const regStart = win.startIso ?? new Date(Date.now() - 30 * 86_400_000).toISOString();
    const regEnd = win.endIso ?? new Date(Date.now() + 60_000).toISOString();

    try {
      const [list, regSummary, pending] = await Promise.all([
        repo.fetchRecentOrders(activeBranch.id, {
          startIso: win.startIso,
          endIso: win.endIso,
          ascending: sortAsc,
        }),
        repo.fetchRegisterSummary(activeBranch.id, regStart, regEnd, win.shiftDate),
        offlineStore.listPendingOrders(activeContext.business.id),
      ]);
      setOrders(list);
      setRegister(regSummary);
      setPendingOrders(pending.filter((p) => p.branchId === activeBranch.id));
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeBranch, activeContext, dateFilter, customDate, sortAsc, repo]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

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

  const openPettyModal = () => {
    setPettyInput(register ? (register.pettyCash / 100).toFixed(2) : '0.00');
    setPettyNote('');
    setPettyError(null);
    setPettyOpen(true);
  };

  const savePettyCash = async () => {
    if (!activeBranch) return;
    const centavos = parsePesoToCentavos(pettyInput);
    if (centavos === null) {
      setPettyError('Enter a valid non-negative amount.');
      return;
    }
    setSavingPetty(true);
    setPettyError(null);
    try {
      const win = getDayWindow(dateFilter, customDate);
      if (!win) {
        setPettyError('Select a valid date.');
        setSavingPetty(false);
        return;
      }
      await repo.setPettyCash(activeBranch.id, win.shiftDate, centavos, pettyNote);
      setPettyOpen(false);
      await loadOrders();
    } catch (e) {
      setPettyError(normalizeError(e).userMessage);
    } finally {
      setSavingPetty(false);
    }
  };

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
        <Text style={styles.title}>Orders & Register</Text>
        <Button label="Refresh" variant="secondary" onPress={loadOrders} />
      </View>

      {/* Date filter & sort controls */}
      <View style={styles.controlsRow}>
        <View style={styles.chips}>
          {(
            [
              ['today', 'Today'],
              ['yesterday', 'Yesterday'],
              ['all', 'All'],
              ['custom', 'Custom'],
            ] as const
          ).map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => setDateFilter(k)}
              style={[styles.chip, dateFilter === k && styles.chipActive]}
            >
              <Text style={[styles.chipText, dateFilter === k && styles.chipTextActive]}>
                {label}
              </Text>
            </Pressable>
          ))}
        </View>
        <Pressable onPress={() => setSortAsc((s) => !s)} style={styles.chip}>
          <Text style={styles.chipText}>{sortAsc ? 'Oldest ↑' : 'Newest ↓'}</Text>
        </Pressable>
      </View>

      {dateFilter === 'custom' ? (
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end' }}>
          <View style={{ flex: 1 }}>
            <DatePickerField label="Date" value={customDate} onChange={setCustomDate} />
          </View>
          <Button label="Apply" onPress={loadOrders} style={{ marginBottom: theme.spacing.md }} />
        </View>
      ) : null}

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

      {/* Register & Sales Tally */}
      {register ? (
        <Card style={{ marginBottom: theme.spacing.md }}>
          <View style={styles.row}>
            <Text style={styles.tallyTitle}>
              {dateFilter === 'yesterday'
                ? "Yesterday's"
                : dateFilter === 'custom'
                ? `${customDate}`
                : dateFilter === 'all'
                ? '30-Day'
                : "Today's"}{' '}
              Register Tally
            </Text>
            {canProcessPayments && dateFilter !== 'all' ? (
              <Pressable onPress={openPettyModal}>
                <Text style={styles.link}>Edit Petty Cash</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.tallyGrid}>
            <View style={styles.tallyCell}>
              <Text style={styles.meta}>Total Sales ({register.orderCount})</Text>
              <Text style={styles.tallyVal}>{formatCentavos(register.totalSales, currency)}</Text>
            </View>
            <View style={styles.tallyCell}>
              <Text style={styles.meta}>Cash Sales</Text>
              <Text style={styles.tallyVal}>{formatCentavos(register.cashSales, currency)}</Text>
            </View>
            <View style={styles.tallyCell}>
              <Text style={styles.meta}>Petty Cash (Float)</Text>
              <Text style={styles.tallyVal}>{formatCentavos(register.pettyCash, currency)}</Text>
            </View>
            <View style={styles.tallyCell}>
              <Text style={styles.meta}>Expected Cash in Drawer</Text>
              <Text style={[styles.tallyVal, { color: theme.colors.success }]}>
                {formatCentavos(register.expectedCashInRegister, currency)}
              </Text>
            </View>
          </View>
        </Card>
      ) : null}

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
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={5}
        removeClippedSubviews
        contentContainerStyle={{ gap: theme.spacing.md }}
        ListEmptyComponent={
          <Text style={styles.empty}>{loading ? 'Loading orders...' : 'No orders for this period.'}</Text>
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
            {item.paymentReference ? (
              <Text style={[styles.meta, { marginTop: 4, fontWeight: '600', color: theme.colors.primary }]}>
                Ref: {item.paymentReference}
              </Text>
            ) : null}
            {canManageOrders && item.status === 'completed' ? (
              <View style={{ marginTop: theme.spacing.sm, alignItems: 'flex-end' }}>
                <Button label="Refund Order" variant="secondary" onPress={() => confirmRefund(item)} />
              </View>
            ) : null}
          </Card>
        )}
      />

      <Modal visible={pettyOpen} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Set Petty Cash (Drawer Float)</Text>
              {pettyError ? <Banner message={pettyError} tone="danger" /> : null}
              <TextField
                label={`Amount (${currency})`}
                value={pettyInput}
                onChangeText={setPettyInput}
                keyboardType="decimal-pad"
                placeholder="e.g. 2000.00"
              />
              <TextField
                label="Note (optional)"
                value={pettyNote}
                onChangeText={setPettyNote}
                maxLength={200}
                placeholder="Opening shift float"
              />
              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setPettyOpen(false)}
                  style={{ flex: 1 }}
                />
                <Button
                  label="Save"
                  onPress={savePettyCash}
                  loading={savingPetty}
                  style={{ flex: 1 }}
                />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.sm,
  },
  title: { fontSize: 22, fontWeight: '700', color: theme.colors.primary },
  controlsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  chips: { flexDirection: 'row', gap: 6 },
  chip: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs + 2,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipActive: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipText: { fontSize: 12, fontWeight: '600', color: theme.colors.textPrimary },
  chipTextActive: { color: theme.colors.textInverse },
  tallyTitle: { fontSize: 15, fontWeight: '700', color: theme.colors.primary },
  link: { fontSize: 13, fontWeight: '700', color: theme.colors.accent },
  tallyGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 10 },
  tallyCell: { width: '47%', flexGrow: 1 },
  tallyVal: { fontSize: 16, fontWeight: '700', color: theme.colors.primary, marginTop: 2 },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  receipt: { fontSize: 16, fontWeight: '700', color: theme.colors.primary },
  total: { fontSize: 16, fontWeight: '700', color: theme.colors.accent },
  meta: { fontSize: 12, color: theme.colors.textSecondary },
  empty: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  modalCard: { width: '100%', maxWidth: 420 },
  modalTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: theme.colors.primary,
    marginBottom: theme.spacing.md,
  },
  actions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.md },
});
