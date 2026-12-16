import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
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
import { confirmDestructive } from '../../core/utils/confirmAlert';
import { parsePesoToCentavos } from '../../domain/money';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import {
  OrderDetails,
  OrderSummary,
  RegisterExpenseItem,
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
  shiftDate?: string;
} | null {
  if (filter === 'all') {
    return { shiftDate: undefined };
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
  const canEditPettyCash = hasPermission('employees.manage');
  const canProcessPayments = hasPermission('payments.process');

  const [dateFilter, setDateFilter] = useState<DateFilter>('today');
  const [customDate, setCustomDate] = useState(getTodayYmd);
  const [sortAsc, setSortAsc] = useState(false);

  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [register, setRegister] = useState<RegisterSummary | null>(null);
  const [expenses, setExpenses] = useState<RegisterExpenseItem[]>([]);
  const [pendingOrders, setPendingOrders] = useState<OutboxOrder[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Petty cash modal (Owner/Admin only)
  const [pettyOpen, setPettyOpen] = useState(false);
  const [pettyInput, setPettyInput] = useState('');
  const [pettyNote, setPettyNote] = useState('');
  const [pettyError, setPettyError] = useState<string | null>(null);
  const [savingPetty, setSavingPetty] = useState(false);

  // Expense modal (Add or Edit)
  const [expenseOpen, setExpenseOpen] = useState(false);
  const [editingExpense, setEditingExpense] = useState<RegisterExpenseItem | null>(null);
  const [expenseAmt, setExpenseAmt] = useState('');
  const [expenseDesc, setExpenseDesc] = useState('');
  const [expenseError, setExpenseError] = useState<string | null>(null);
  const [savingExpense, setSavingExpense] = useState(false);

  // Order details & partial refund modal
  const [selectedOrder, setSelectedOrder] = useState<OrderDetails | null>(null);
  const [refundSelectedIds, setRefundSelectedIds] = useState<Set<string>>(new Set());
  const [loadingDetail, setLoadingDetail] = useState(false);

  const loadOrders = useCallback(async () => {
    if (!activeBranch || !activeContext) {
      setOrders([]);
      setPendingOrders([]);
      setExpenses([]);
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
      const [list, regSummary, expList, pending] = await Promise.all([
        repo.fetchRecentOrders(activeBranch.id, {
          startIso: win.startIso,
          endIso: win.endIso,
          ascending: sortAsc,
        }),
        repo.fetchRegisterSummary(activeBranch.id, regStart, regEnd, win.shiftDate),
        repo.fetchExpenses(activeBranch.id, win.shiftDate),
        offlineStore.listPendingOrders(activeContext.business.id),
      ]);
      setOrders(list);
      setRegister(regSummary);
      setExpenses(expList);
      setPendingOrders(pending.filter((p) => p.branchId === activeBranch.id));
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeBranch, activeContext, dateFilter, customDate, sortAsc, repo]);

  useFocusEffect(
    useCallback(() => {
      void loadOrders();
    }, [loadOrders])
  );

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
          await repo.createOrder({
            ...item.payload,
            createdAt: item.payload.createdAt ?? item.createdAt,
          });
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
      if (!win?.shiftDate) {
        setPettyError('Select a specific date.');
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

  const saveExpense = async () => {
    if (!activeBranch) return;
    const centavos = parsePesoToCentavos(expenseAmt);
    if (centavos === null || centavos <= 0) {
      setExpenseError('Enter a positive expense amount.');
      return;
    }
    if (!expenseDesc.trim()) {
      setExpenseError('Enter an expense description (e.g. ice, cups, daily rent).');
      return;
    }
    setSavingExpense(true);
    setExpenseError(null);
    try {
      const win = getDayWindow(dateFilter, customDate);
      if (!win?.shiftDate) {
        setExpenseError('Select a specific date.');
        setSavingExpense(false);
        return;
      }
      if (editingExpense) {
        await repo.updateExpense(editingExpense.id, centavos, expenseDesc.trim());
      } else {
        await repo.addExpense(activeBranch.id, win.shiftDate, centavos, expenseDesc.trim());
      }
      setExpenseOpen(false);
      setEditingExpense(null);
      setExpenseAmt('');
      setExpenseDesc('');
      await loadOrders();
    } catch (e) {
      setExpenseError(normalizeError(e).userMessage);
    } finally {
      setSavingExpense(false);
    }
  };

  const confirmDeleteExpense = () => {
    if (!editingExpense) return;
    confirmDestructive(
      'Delete Expense?',
      `Remove "${editingExpense.description}" from register expenses?`,
      'Delete',
      async () => {
        setSavingExpense(true);
        setExpenseError(null);
        try {
          await repo.deleteExpense(editingExpense.id);
          setExpenseOpen(false);
          setEditingExpense(null);
          setExpenseAmt('');
          setExpenseDesc('');
          await loadOrders();
        } catch (e) {
          setExpenseError(normalizeError(e).userMessage);
        } finally {
          setSavingExpense(false);
        }
      }
    );
  };

  const openOrderDetail = async (orderId: string) => {
    setLoadingDetail(true);
    try {
      const details = await repo.fetchOrderDetails(orderId);
      setSelectedOrder(details);
      setRefundSelectedIds(new Set());
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoadingDetail(false);
    }
  };

  const toggleRefundItem = (itemId: string) => {
    setRefundSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const confirmRefund = (order: OrderSummary, itemIds?: string[]) => {
    const isPartial = Boolean(itemIds && itemIds.length > 0);
    confirmDestructive(
      isPartial
        ? `Refund ${itemIds!.length} item(s) from Receipt #${order.receiptNo}?`
        : `Refund entire Receipt #${order.receiptNo}?`,
      'This will restore the refunded item ingredients to branch stock.',
      'Refund',
      async () => {
        try {
          await mgmtRepo.cancelOrRefundOrder(order.id, 'refund', 'Admin refund', itemIds);
          setSelectedOrder(null);
          setRefundSelectedIds(new Set());
          await loadOrders();
        } catch (e) {
          setErrorMsg(normalizeError(e).userMessage);
        }
      }
    );
  };

  const currency = activeContext?.business.currency ?? 'PHP';

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Orders & Register</Text>
      </View>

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
        refreshing={loading || loadingDetail}
        onRefresh={loadOrders}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={5}
        removeClippedSubviews
        contentContainerStyle={{ gap: theme.spacing.md, paddingBottom: 24 }}
        ListHeaderComponent={
          register ? (
            <Card style={{ marginBottom: theme.spacing.xs }}>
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
                <View style={{ flexDirection: 'row', gap: 12 }}>
                  {canProcessPayments && dateFilter !== 'all' && (dateFilter === 'today' || canManageOrders) ? (
                    <Pressable
                      onPress={() => {
                        setEditingExpense(null);
                        setExpenseAmt('');
                        setExpenseDesc('');
                        setExpenseError(null);
                        setExpenseOpen(true);
                      }}
                    >
                      <Text style={styles.link}>+ Expense</Text>
                    </Pressable>
                  ) : null}
                  {canEditPettyCash && dateFilter !== 'all' ? (
                    <Pressable onPress={openPettyModal}>
                      <Text style={styles.link}>Edit Petty Cash</Text>
                    </Pressable>
                  ) : null}
                </View>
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
                  <Text style={styles.meta}>QR Sales (GCash/Maya)</Text>
                  <Text style={styles.tallyVal}>{formatCentavos(register.qrSales, currency)}</Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Petty Cash (Float)</Text>
                  <Text style={styles.tallyVal}>{formatCentavos(register.pettyCash, currency)}</Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Shop Expenses</Text>
                  <Text style={[styles.tallyVal, { color: theme.colors.danger }]}>
                    -{formatCentavos(register.totalExpenses, currency)}
                  </Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Expected Cash in Drawer</Text>
                  <Text style={[styles.tallyVal, { color: theme.colors.success }]}>
                    {formatCentavos(register.expectedCashInRegister, currency)}
                  </Text>
                </View>
              </View>

              {expenses.length > 0 ? (
                <View style={styles.expenseList}>
                  <Text style={[styles.meta, { fontWeight: '700', marginBottom: 4 }]}>
                    Expenses ({expenses.length})
                  </Text>
                  {expenses.map((ex) => (
                    <Pressable
                      key={ex.id}
                      style={styles.expenseRow}
                      onPress={() => {
                        if (!canProcessPayments) return;
                        setEditingExpense(ex);
                        setExpenseAmt((ex.amount / 100).toFixed(2));
                        setExpenseDesc(ex.description);
                        setExpenseError(null);
                        setExpenseOpen(true);
                      }}
                    >
                      <View style={{ flex: 1, paddingRight: 8 }}>
                        <Text style={styles.meta}>
                          {ex.description} {canProcessPayments ? '(Edit)' : ''}
                        </Text>
                        <Text style={[styles.meta, { fontSize: 11 }]}>
                          {new Date(ex.createdAt).toLocaleString()}
                        </Text>
                      </View>
                      <Text style={[styles.meta, { color: theme.colors.danger, fontWeight: '700' }]}>
                        -{formatCentavos(ex.amount, currency)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </Card>
          ) : undefined
        }
        ListEmptyComponent={
          <Text style={styles.empty}>{loading ? 'Loading orders...' : 'No orders for this period.'}</Text>
        }
        renderItem={({ item }) => (
          <Pressable onPress={() => void openOrderDetail(item.id)}>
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
              <Text style={[styles.meta, { marginTop: 4, color: theme.colors.accent }]}>
                Tap for full order details
              </Text>
            </Card>
          </Pressable>
        )}
      />

      {/* Order Details Modal */}
      <Modal visible={Boolean(selectedOrder)} animationType="slide" transparent onRequestClose={() => setSelectedOrder(null)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setSelectedOrder(null)} />
          <Card style={styles.modalCard}>
            <ScrollView>
              {selectedOrder ? (
                <>
                  <View style={styles.row}>
                    <Text style={styles.modalTitle}>Receipt #{selectedOrder.receiptNo}</Text>
                    <Text style={styles.meta}>{selectedOrder.status.toUpperCase()}</Text>
                  </View>
                  <Text style={[styles.meta, { marginBottom: theme.spacing.md }]}>
                    {new Date(selectedOrder.createdAt).toLocaleString()}
                  </Text>

                  {selectedOrder.items.map((it) => {
                    const checked = refundSelectedIds.has(it.id);
                    const canSelect = canManageOrders && selectedOrder.status === 'completed' && !it.isRefunded;
                    return (
                      <Pressable
                        key={it.id}
                        disabled={!canSelect}
                        onPress={() => toggleRefundItem(it.id)}
                        style={[styles.detailItem, checked && { backgroundColor: theme.colors.accentSoft }]}
                      >
                        <View style={styles.row}>
                          <Text style={styles.detailItemName}>
                            {canSelect ? (checked ? '☑ ' : '☐ ') : ''}
                            {it.quantity}× {it.productName}
                            {it.isRefunded ? ' (REFUNDED)' : ''}
                          </Text>
                          <Text style={styles.detailItemName}>
                            {formatCentavos(it.lineTotal, currency)}
                          </Text>
                        </View>
                        {it.options.length > 0 ? (
                          <Text style={styles.meta}>
                            {it.options
                              .map((o) => {
                                const cleanName = o.name.replace(/(\d+(?:\.\d+)?)\s*%\s*Off/i, (_, n) => `${Number(n)}% Off`);
                                return o.price_delta && o.price_delta !== 0
                                  ? `${cleanName} (${o.price_delta > 0 ? '+' : ''}${formatCentavos(o.price_delta, currency)})`
                                  : cleanName;
                              })
                              .join(', ')}
                          </Text>
                        ) : null}
                        {it.note ? <Text style={styles.meta}>Note: {it.note}</Text> : null}
                      </Pressable>
                    );
                  })}

                  {selectedOrder.notes ? (
                    <Text style={[styles.meta, { marginTop: 8, fontWeight: '600' }]}>
                      Order Note: {selectedOrder.notes}
                    </Text>
                  ) : null}

                  <View style={styles.detailTotals}>
                    <DetailRow label="Subtotal" value={formatCentavos(selectedOrder.subtotal, currency)} />
                    {selectedOrder.discount > 0 ? (
                      <DetailRow
                        label="Discount"
                        value={`-${formatCentavos(selectedOrder.discount, currency)}`}
                      />
                    ) : null}
                    {selectedOrder.serviceCharge > 0 ? (
                      <DetailRow
                        label="Service Charge"
                        value={formatCentavos(selectedOrder.serviceCharge, currency)}
                      />
                    ) : null}
                    {selectedOrder.tax > 0 ? (
                      <DetailRow label="VAT" value={formatCentavos(selectedOrder.tax, currency)} />
                    ) : null}
                    <DetailRow label="Total" value={formatCentavos(selectedOrder.total, currency)} bold />
                    <DetailRow
                      label="Payment Method"
                      value={`${selectedOrder.paymentMethod.toUpperCase()}${
                        selectedOrder.verification === 'manual' ? ' (Manual)' : ''
                      }`}
                    />
                    {selectedOrder.paymentReference ? (
                      <DetailRow label="Reference #" value={selectedOrder.paymentReference} />
                    ) : null}
                    <DetailRow label="Tendered" value={formatCentavos(selectedOrder.tendered, currency)} />
                    {selectedOrder.changeGiven > 0 ? (
                      <DetailRow label="Change" value={formatCentavos(selectedOrder.changeGiven, currency)} />
                    ) : null}
                  </View>

                  <View style={styles.actions}>
                    <Button
                      label="Close"
                      variant="secondary"
                      onPress={() => setSelectedOrder(null)}
                      style={{ flex: 1 }}
                    />
                    {canManageOrders && selectedOrder.status === 'completed' ? (
                      <Button
                        label={
                          refundSelectedIds.size > 0
                            ? `Refund Selected (${refundSelectedIds.size})`
                            : 'Refund All'
                        }
                        variant="danger"
                        onPress={() =>
                          confirmRefund(
                            {
                              id: selectedOrder.id,
                              receiptNo: selectedOrder.receiptNo,
                              status: selectedOrder.status,
                              total: selectedOrder.total,
                              createdAt: selectedOrder.createdAt,
                              paymentMethod: selectedOrder.paymentMethod,
                              verification: selectedOrder.verification,
                              paymentReference: selectedOrder.paymentReference,
                            },
                            refundSelectedIds.size > 0 ? Array.from(refundSelectedIds) : undefined
                          )
                        }
                        style={{ flex: 1 }}
                      />
                    ) : null}
                  </View>
                </>
              ) : null}
            </ScrollView>
          </Card>
        </View>
      </Modal>

      {/* Add Shop Expense Modal */}
      <Modal visible={expenseOpen} animationType="slide" transparent onRequestClose={() => setExpenseOpen(false)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setExpenseOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: theme.spacing.md }}>
                <Text style={[styles.modalTitle, { marginBottom: 0 }]}>
                  {editingExpense ? 'Edit Register Expense' : 'Add Register Expense'}
                </Text>
                {editingExpense ? (
                  <Pressable onPress={confirmDeleteExpense} disabled={savingExpense}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: theme.colors.danger }}>
                      Delete
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {expenseError ? <Banner message={expenseError} tone="danger" /> : null}
              <TextField
                label={`Amount (${currency})`}
                value={expenseAmt}
                onChangeText={setExpenseAmt}
                keyboardType="decimal-pad"
                placeholder="e.g. 250.00"
              />
              <TextField
                label="Description"
                value={expenseDesc}
                onChangeText={setExpenseDesc}
                maxLength={200}
                placeholder="e.g. Ice, cups, daily rent"
              />
              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setExpenseOpen(false)}
                  style={{ flex: 1 }}
                />
                <Button
                  label="Save Expense"
                  onPress={saveExpense}
                  loading={savingExpense}
                  style={{ flex: 1 }}
                />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Petty Cash Modal (Owner/Admin only) */}
      <Modal visible={pettyOpen} animationType="slide" transparent onRequestClose={() => setPettyOpen(false)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPettyOpen(false)} />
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

function DetailRow({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={[styles.row, { paddingVertical: 2 }]}>
      <Text style={[styles.meta, bold && { fontWeight: '700', color: theme.colors.primary }]}>
        {label}
      </Text>
      <Text style={[styles.meta, bold && { fontWeight: '700', color: theme.colors.primary }]}>
        {value}
      </Text>
    </View>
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
  expenseList: {
    marginTop: theme.spacing.md,
    paddingTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: 2,
  },
  expenseRow: { flexDirection: 'row', justifyContent: 'space-between' },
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
  modalCard: { width: '100%', maxWidth: 440, maxHeight: '90%' },
  modalTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: theme.colors.primary,
    marginBottom: theme.spacing.md,
  },
  detailItem: {
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  detailItemName: { fontSize: 14, fontWeight: '600', color: theme.colors.textPrimary },
  detailTotals: {
    marginTop: theme.spacing.md,
    paddingTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  actions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.md },
});
