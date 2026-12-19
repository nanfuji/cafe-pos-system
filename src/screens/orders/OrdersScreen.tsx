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
import * as Crypto from 'expo-crypto';
import { DatePickerField } from '../../components/DatePickerField';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { confirmDestructive } from '../../core/utils/confirmAlert';
import { parsePesoToCentavos } from '../../domain/money';
import { PricingService } from '../../domain/pricing';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseInventoryRepository } from '../../infrastructure/repositories/InventoryRepository';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import {
  OrderDetails,
  OrderSummary,
  RegisterExpenseItem,
  RegisterSummary,
  SupabaseOrderRepository,
} from '../../infrastructure/repositories/OrderRepository';
import { getDayWindow, getTodayYmd, SimpleDateFilter } from '../../core/utils/dateUtils';
import {
  OfflineActionItem,
  offlineStore,
  OutboxOrder,
} from '../../infrastructure/storage/OfflineStore';
import { syncPendingActions, syncPendingOutbox } from '../../infrastructure/storage/outboxSync';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

type DateFilter = SimpleDateFilter;
const ORDERS_PAGE_SIZE = 50;

export function OrdersScreen() {
  const { activeContext, activeBranch, hasPermission } = useAuth();
  const db = useMemo(() => getSupabaseClient(), []);
  const repo = useMemo(() => new SupabaseOrderRepository(db), [db]);
  const mgmtRepo = useMemo(() => new SupabaseManagementRepository(db), [db]);
  const invRepo = useMemo(() => new SupabaseInventoryRepository(db), [db]);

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
  const [pendingActions, setPendingActions] = useState<OfflineActionItem[]>([]);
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
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);
  const [lastReceiptNo, setLastReceiptNo] = useState(0);
  const [productNameMap, setProductNameMap] = useState<Record<string, string>>({});
  const [showAllExpenses, setShowAllExpenses] = useState(false);

  const loadOrders = useCallback(async () => {
    if (!activeBranch || !activeContext) {
      setOrders([]);
      setPendingOrders([]);
      setExpenses([]);
      setRegister(null);
      setHasMore(false);
      setOfflineMode(false);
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
    setOfflineMode(false);
    const regStart = win.startIso ?? new Date(Date.now() - 30 * 86_400_000).toISOString();
    const regEnd = win.endIso ?? new Date(Date.now() + 60_000).toISOString();

    // Always read local offline orders & actions first so they still display even when offline
    try {
      const [pending, actions, cat] = await Promise.all([
        offlineStore.listPendingOrders(activeContext.business.id),
        offlineStore.listPendingActions(activeContext.business.id),
        offlineStore.loadCatalog(activeContext.business.id).catch(() => null),
      ]);
      setPendingOrders(pending.filter((p) => p.branchId === activeBranch.id));
      setPendingActions(actions.filter((a) => a.branchId === activeBranch.id));
      if (cat?.snapshot.products) {
        const map: Record<string, string> = {};
        for (const prod of cat.snapshot.products) {
          map[prod.id] = prod.name;
        }
        setProductNameMap(map);
      }
    } catch {
      setPendingOrders([]);
      setPendingActions([]);
    }

    const cacheKey = `orders_view_${activeBranch.id}_${dateFilter}_${customDate}`;
    const receiptCacheKey = `last_receipt_no_${activeBranch.id}`;
    const cachedReceipt = await offlineStore.loadCache<number>(receiptCacheKey).catch(() => null);
    if (cachedReceipt) {
      setLastReceiptNo((prev) => Math.max(prev, cachedReceipt.data));
    }

    try {
      const [list, regSummary, expList] = await Promise.all([
        repo.fetchRecentOrders(activeBranch.id, {
          startIso: win.startIso,
          endIso: win.endIso,
          ascending: false,
          limit: ORDERS_PAGE_SIZE,
          offset: 0,
        }),
        repo.fetchRegisterSummary(activeBranch.id, regStart, regEnd, win.shiftDate),
        repo.fetchExpenses(activeBranch.id, win.shiftDate),
      ]);
      setOrders(list);
      setHasMore(list.length === ORDERS_PAGE_SIZE);
      setRegister(regSummary);
      setExpenses(expList);
      const maxFromList = list.reduce((m, o) => Math.max(m, o.receiptNo), 0);
      const nextMax = Math.max(cachedReceipt?.data ?? 0, maxFromList);
      setLastReceiptNo(nextMax);
      void offlineStore.saveCache(receiptCacheKey, nextMax);
      void offlineStore.saveCache(cacheKey, {
        orders: list,
        register: regSummary,
        expenses: expList,
      });
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        setOfflineMode(true);
        const cached = await offlineStore
          .loadCache<{
            orders: OrderSummary[];
            register: RegisterSummary | null;
            expenses: RegisterExpenseItem[];
          }>(cacheKey)
          .catch(() => null);
        if (cached) {
          setOrders(cached.data.orders);
          setRegister(cached.data.register);
          setExpenses(cached.data.expenses);
          setHasMore(false);
        }
      } else {
        setErrorMsg(norm.userMessage);
      }
    } finally {
      setLoading(false);
    }
  }, [activeBranch, activeContext, dateFilter, customDate, repo]);

  const loadMoreOrders = useCallback(async () => {
    if (!activeBranch || loadingMore || !hasMore) return;
    const win = getDayWindow(dateFilter, customDate);
    if (!win) return;
    setLoadingMore(true);
    try {
      const more = await repo.fetchRecentOrders(activeBranch.id, {
        startIso: win.startIso,
        endIso: win.endIso,
        ascending: false,
        limit: ORDERS_PAGE_SIZE,
        offset: orders.length,
      });
      setOrders((prev) => [...prev, ...more]);
      setHasMore(more.length === ORDERS_PAGE_SIZE);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoadingMore(false);
    }
  }, [activeBranch, loadingMore, hasMore, dateFilter, customDate, repo, orders.length]);

  const matchingPendingOrders = useMemo(() => {
    const win = getDayWindow(dateFilter, customDate);
    if (!win) return [];
    const startMs = win.startIso ? new Date(win.startIso).getTime() : null;
    const endMs = win.endIso ? new Date(win.endIso).getTime() : null;
    return pendingOrders.filter((p) => {
      const ts = new Date(p.payload.createdAt ?? p.createdAt).getTime();
      if (startMs !== null && ts < startMs) return false;
      if (endMs !== null && ts >= endMs) return false;
      return true;
    });
  }, [pendingOrders, dateFilter, customDate]);

  const matchingPendingExpenses = useMemo<RegisterExpenseItem[]>(() => {
    const win = getDayWindow(dateFilter, customDate);
    if (!win) return [];
    return pendingActions
      .filter((a) => a.kind === 'expense_add')
      .filter((a) => {
        const sd = String((a.payload as Record<string, unknown>).shiftDate ?? '');
        if (!win.shiftDate) return true;
        return sd === win.shiftDate;
      })
      .map((a) => {
        const p = a.payload as Record<string, unknown>;
        return {
          id: `offline-${a.id}`,
          amount: Number(p.amount ?? 0),
          description: `${String(p.description ?? '')} (Offline)`,
          createdAt: a.createdAt,
        };
      });
  }, [pendingActions, dateFilter, customDate]);

  const displayExpenses = useMemo(
    () =>
      [...matchingPendingExpenses, ...expenses].sort(
        (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
      ),
    [matchingPendingExpenses, expenses]
  );

  const visibleExpenses = useMemo(
    () =>
      dateFilter === 'all' && !showAllExpenses
        ? displayExpenses.slice(0, 5)
        : displayExpenses,
    [displayExpenses, dateFilter, showAllExpenses]
  );

  const effectiveRegister = useMemo<RegisterSummary | null>(() => {
    const win = getDayWindow(dateFilter, customDate);
    const matchingPetty = pendingActions
      .filter((a) => a.kind === 'petty_cash_set')
      .filter((a) => {
        const sd = String((a.payload as Record<string, unknown>).shiftDate ?? '');
        return !win?.shiftDate || sd === win.shiftDate;
      });
    const latestPetty =
      matchingPetty.length > 0 ? matchingPetty[matchingPetty.length - 1] : null;

    if (!register && matchingPendingOrders.length === 0 && matchingPendingExpenses.length === 0 && !latestPetty) {
      return null;
    }
    const base: RegisterSummary = register ?? {
      totalSales: 0,
      cashSales: 0,
      qrSales: 0,
      orderCount: 0,
      pettyCash: 0,
      totalExpenses: 0,
      expectedCashInRegister: 0,
    };

    let offlineTotal = 0;
    let offlineCash = 0;
    let offlineQr = 0;
    for (const p of matchingPendingOrders) {
      offlineTotal += p.totalCentavos;
      const method = p.payload.payment.method;
      if (method === 'cash') offlineCash += p.totalCentavos;
      else if (method === 'gcash' || method === 'maya') offlineQr += p.totalCentavos;
    }
    const offlineExp = matchingPendingExpenses.reduce((sum, e) => sum + e.amount, 0);
    const pettyCash = latestPetty
      ? Number((latestPetty.payload as Record<string, unknown>).amount ?? base.pettyCash)
      : base.pettyCash;
    const pettyDelta = pettyCash - base.pettyCash;

    return {
      ...base,
      totalSales: base.totalSales + offlineTotal,
      cashSales: base.cashSales + offlineCash,
      qrSales: base.qrSales + offlineQr,
      orderCount: base.orderCount + matchingPendingOrders.length,
      pettyCash,
      totalExpenses: base.totalExpenses + offlineExp,
      expectedCashInRegister:
        base.expectedCashInRegister + offlineCash - offlineExp + pettyDelta,
    };
  }, [register, matchingPendingOrders, matchingPendingExpenses, pendingActions, dateFilter, customDate]);

  const pendingReceiptMap = useMemo(() => {
    const base = Math.max(
      lastReceiptNo,
      orders.reduce((m, o) => Math.max(m, o.receiptNo), 0)
    );
    const sorted = [...pendingOrders].sort(
      (a, b) =>
        new Date(a.payload.createdAt ?? a.createdAt).getTime() -
        new Date(b.payload.createdAt ?? b.createdAt).getTime()
    );
    const map = new Map<string, number>();
    sorted.forEach((p, idx) => {
      map.set(p.idempotencyKey, base + idx + 1);
    });
    return map;
  }, [pendingOrders, orders, lastReceiptNo]);

  type OrderListItem =
    | { kind: 'synced'; key: string; createdAt: string; order: OrderSummary }
    | { kind: 'pending'; key: string; createdAt: string; pending: OutboxOrder };

  const displayOrders = useMemo<OrderListItem[]>(() => {
    const combined: OrderListItem[] = [
      ...matchingPendingOrders.map((p) => ({
        kind: 'pending' as const,
        key: `pending-${p.idempotencyKey}`,
        createdAt: p.payload.createdAt ?? p.createdAt,
        pending: p,
      })),
      ...orders.map((o) => ({
        kind: 'synced' as const,
        key: o.id,
        createdAt: o.createdAt,
        order: o,
      })),
    ];
    combined.sort((a, b) => {
      const diff = new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      return sortAsc ? -diff : diff;
    });
    return combined;
  }, [orders, matchingPendingOrders, sortAsc]);

  useFocusEffect(
    useCallback(() => {
      void loadOrders();
    }, [loadOrders])
  );

  const syncPending = async () => {
    if (!activeContext || !activeBranch || syncing) return;
    setSyncing(true);
    setErrorMsg(null);
    try {
      const [orderRes, actionRes] = await Promise.all([
        syncPendingOutbox({
          businessId: activeContext.business.id,
          branchId: activeBranch.id,
          includeFailed: true,
          orderRepo: repo,
        }),
        syncPendingActions({
          businessId: activeContext.business.id,
          includeFailed: true,
          orderRepo: repo,
          invRepo,
          mgmtRepo,
        }),
      ]);
      const totalFailed = orderRes.failed + actionRes.failed;
      if (totalFailed > 0) {
        setErrorMsg(`${totalFailed} offline item(s) failed to sync.`);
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
    if (!activeBranch || !activeContext) return;
    const centavos = parsePesoToCentavos(pettyInput);
    if (centavos === null) {
      setPettyError('Enter a valid non-negative amount.');
      return;
    }
    setSavingPetty(true);
    setPettyError(null);
    const win = getDayWindow(dateFilter, customDate);
    if (!win?.shiftDate) {
      setPettyError('Select a specific date.');
      setSavingPetty(false);
      return;
    }
    try {
      await repo.setPettyCash(activeBranch.id, win.shiftDate, centavos, pettyNote);
      setPettyOpen(false);
      await loadOrders();
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        await offlineStore.enqueueAction({
          id: Crypto.randomUUID(),
          businessId: activeContext.business.id,
          branchId: activeBranch.id,
          kind: 'petty_cash_set',
          payload: {
            branchId: activeBranch.id,
            shiftDate: win.shiftDate,
            amount: centavos,
            note: pettyNote.trim() || undefined,
          },
        });
        setPettyOpen(false);
        await loadOrders();
      } else {
        setPettyError(norm.userMessage);
      }
    } finally {
      setSavingPetty(false);
    }
  };

  const saveExpense = async () => {
    if (!activeBranch || !activeContext) return;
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
    const win = getDayWindow(dateFilter, customDate);
    if (!win?.shiftDate) {
      setExpenseError('Select a specific date.');
      setSavingExpense(false);
      return;
    }
    try {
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
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR' && !editingExpense) {
        await offlineStore.enqueueAction({
          id: Crypto.randomUUID(),
          businessId: activeContext.business.id,
          branchId: activeBranch.id,
          kind: 'expense_add',
          payload: {
            branchId: activeBranch.id,
            shiftDate: win.shiftDate,
            amount: centavos,
            description: expenseDesc.trim(),
          },
        });
        setExpenseOpen(false);
        setEditingExpense(null);
        setExpenseAmt('');
        setExpenseDesc('');
        await loadOrders();
      } else {
        setExpenseError(norm.userMessage);
      }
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

  const openPendingOrderDetail = async (p: OutboxOrder) => {
    if (!activeContext) return;
    setLoadingDetail(true);
    try {
      const cat = await offlineStore.loadCatalog(activeContext.business.id).catch(() => null);
      const snap = cat?.snapshot;
      const prodMap = new Map((snap?.products ?? []).map((pr) => [pr.id, pr]));
      const subMap = new Map((snap?.substitutes ?? []).map((s) => [s.id, s]));
      const addonMap = new Map((snap?.addons ?? []).map((a) => [a.id, a]));

      let subtotal = 0;
      let totalDiscount = 0;
      const detailItems = p.payload.items.map((it, idx) => {
        const prod = prodMap.get(it.productId);
        let unitDelta = 0;
        const opts: Array<{ group?: string; name: string; price_delta?: number }> = [];

        const choiceLookup = new Map<string, { group: string; name: string; priceDelta: number }>();
        for (const g of prod?.optionGroups ?? []) {
          for (const c of g.choices) {
            choiceLookup.set(c.id, { group: g.name, name: c.name, priceDelta: c.priceDelta });
          }
        }
        for (const cid of it.choiceIds) {
          const ch = choiceLookup.get(cid);
          if (ch) {
            unitDelta += ch.priceDelta;
            opts.push({ group: ch.group, name: ch.name, price_delta: ch.priceDelta });
          }
        }
        if (it.substituteIngredientId) {
          const sub = subMap.get(it.substituteIngredientId);
          const delta = sub?.substitutePrice ?? 0;
          unitDelta += delta;
          opts.push({
            group: 'Substitute',
            name: sub ? `Sub ${sub.name}` : 'Substitute',
            price_delta: delta,
          });
        }
        for (const aid of it.addonIngredientIds ?? []) {
          const ad = addonMap.get(aid);
          const delta = ad?.addonPrice ?? 0;
          unitDelta += delta;
          opts.push({
            group: 'Extra',
            name: ad ? `Extra ${ad.name}` : 'Extra',
            price_delta: delta,
          });
        }

        const unitPrice = (prod?.price ?? 0) + unitDelta;
        const lineTotal = unitPrice * it.quantity;
        subtotal += lineTotal;

        if (it.discountBps && it.discountBps > 0) {
          const discAmt = Math.floor((lineTotal * it.discountBps * 2 + 10000) / 20000);
          totalDiscount += discAmt;
          opts.push({
            group: 'Discount',
            name: `${Number((it.discountBps / 100).toFixed(2))}% Off`,
            price_delta: -discAmt,
          });
        }

        return {
          id: `${p.idempotencyKey}-${idx}`,
          productName: prod?.name ?? 'Menu Item',
          unitPrice,
          quantity: it.quantity,
          options: opts,
          note: it.note ?? null,
          lineTotal,
          isRefunded: false,
        };
      });

      const pricing = new PricingService({
        taxBasisPoints: activeContext.business.taxBasisPoints ?? 0,
        taxInclusive: activeContext.business.taxInclusive ?? true,
        serviceChargeBasisPoints: activeContext.business.serviceChargeBasisPoints ?? 0,
      });
      const calc = pricing.totals(
        [
          {
            productName: 'Offline Order',
            basePrice: subtotal || p.totalCentavos,
            options: [],
            quantity: 1,
          },
        ],
        totalDiscount > 0 ? { kind: 'fixed', amount: totalDiscount } : undefined
      );
      const pay = p.payload.payment;
      const tendered = pay.method === 'cash' ? pay.tendered : p.totalCentavos;

      setSelectedOrder({
        id: `pending-${p.idempotencyKey}`,
        receiptNo: pendingReceiptMap.get(p.idempotencyKey) ?? 0,
        status: p.status === 'failed' ? 'sync_failed' : 'pending_sync',
        subtotal: subtotal > 0 ? subtotal : p.totalCentavos,
        discount: totalDiscount,
        serviceCharge: subtotal > 0 ? calc.serviceCharge : 0,
        tax: subtotal > 0 ? calc.tax : 0,
        total: p.totalCentavos,
        notes: p.payload.notes ?? null,
        createdAt: p.payload.createdAt ?? p.createdAt,
        paymentMethod: pay.method,
        verification: pay.method === 'cash' ? 'cash' : 'manual',
        paymentReference: pay.method !== 'cash' ? pay.reference : null,
        tendered,
        changeGiven: Math.max(0, tendered - p.totalCentavos),
        isOffline: true,
        items: detailItems,
      });
      setRefundSelectedIds(new Set());
    } finally {
      setLoadingDetail(false);
    }
  };

  const openOrderDetail = async (order: OrderSummary) => {
    if (offlineMode && order.details) {
      setSelectedOrder(order.details);
      setRefundSelectedIds(new Set());
      return;
    }
    setLoadingDetail(true);
    try {
      const details = await repo.fetchOrderDetails(order.id);
      void offlineStore.saveCache(`order_detail_${order.id}`, details);
      setSelectedOrder(details);
      setRefundSelectedIds(new Set());
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        if (order.details) {
          setSelectedOrder(order.details);
          setRefundSelectedIds(new Set());
          return;
        }
        const cached = await offlineStore
          .loadCache<OrderDetails>(`order_detail_${order.id}`)
          .catch(() => null);
        if (cached) {
          setSelectedOrder(cached.data);
          setRefundSelectedIds(new Set());
          return;
        }
      }
      setErrorMsg(norm.userMessage);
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
        <DatePickerField label="Date" value={customDate} onChange={setCustomDate} />
      ) : null}

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}
      {offlineMode ? (
        <Banner
          message="Offline mode — showing local offline transactions. They will auto-sync when internet returns."
          tone="warning"
        />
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
        data={displayOrders}
        keyExtractor={(o) => o.key}
        refreshing={loading || loadingDetail}
        onRefresh={loadOrders}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={5}
        removeClippedSubviews
        contentContainerStyle={{ gap: theme.spacing.md, paddingBottom: 24 }}
        ListHeaderComponent={
          effectiveRegister ? (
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

              {matchingPendingOrders.length > 0 ? (
                <Text style={styles.offlineTallyNote}>
                  Includes {matchingPendingOrders.length} offline transaction
                  {matchingPendingOrders.length > 1 ? 's' : ''} (pending sync)
                </Text>
              ) : null}

              <View style={styles.tallyGrid}>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Total Sales ({effectiveRegister.orderCount})</Text>
                  <Text style={styles.tallyVal}>
                    {formatCentavos(effectiveRegister.totalSales, currency)}
                  </Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Cash Sales</Text>
                  <Text style={styles.tallyVal}>
                    {formatCentavos(effectiveRegister.cashSales, currency)}
                  </Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>QR Sales (GCash/Maya)</Text>
                  <Text style={styles.tallyVal}>
                    {formatCentavos(effectiveRegister.qrSales, currency)}
                  </Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Petty Cash (Float)</Text>
                  <Text style={styles.tallyVal}>
                    {formatCentavos(effectiveRegister.pettyCash, currency)}
                  </Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Shop Expenses</Text>
                  <Text style={[styles.tallyVal, { color: theme.colors.danger }]}>
                    -{formatCentavos(effectiveRegister.totalExpenses, currency)}
                  </Text>
                </View>
                <View style={styles.tallyCell}>
                  <Text style={styles.meta}>Expected Cash in Drawer</Text>
                  <Text style={[styles.tallyVal, { color: theme.colors.success }]}>
                    {formatCentavos(effectiveRegister.expectedCashInRegister, currency)}
                  </Text>
                </View>
              </View>

              {displayExpenses.length > 0 ? (
                <View style={styles.expenseList}>
                  <Text style={[styles.meta, { fontWeight: '700', marginBottom: 4 }]}>
                    Expenses ({displayExpenses.length})
                  </Text>
                  {visibleExpenses.map((ex) => {
                    const isLocal = ex.id.startsWith('offline-');
                    return (
                      <Pressable
                        key={ex.id}
                        style={styles.expenseRow}
                        onPress={() => {
                          if (!canProcessPayments || isLocal) return;
                          setEditingExpense(ex);
                          setExpenseAmt((ex.amount / 100).toFixed(2));
                          setExpenseDesc(ex.description);
                          setExpenseError(null);
                          setExpenseOpen(true);
                        }}
                      >
                        <View style={{ flex: 1, paddingRight: 8 }}>
                          <Text style={styles.meta}>
                            {ex.description} {canProcessPayments && !isLocal ? '(Edit)' : ''}
                          </Text>
                          <Text style={[styles.meta, { fontSize: 11 }]}>
                            {new Date(ex.createdAt).toLocaleString()}
                          </Text>
                        </View>
                        <Text style={[styles.meta, { color: theme.colors.danger, fontWeight: '700' }]}>
                          -{formatCentavos(ex.amount, currency)}
                        </Text>
                      </Pressable>
                    );
                  })}
                  {dateFilter === 'all' && displayExpenses.length > 5 ? (
                    <Pressable
                      onPress={() => setShowAllExpenses((v) => !v)}
                      style={{ alignSelf: 'flex-start', marginTop: 4 }}
                    >
                      <Text style={styles.link}>
                        {showAllExpenses ? 'Show less' : 'See More'}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
            </Card>
          ) : undefined
        }
        ListEmptyComponent={
          <Text style={styles.empty}>{loading ? 'Loading orders...' : 'No orders for this period.'}</Text>
        }
        renderItem={({ item }) => {
          if (item.kind === 'pending') {
            const p = item.pending;
            const totalItems = p.payload.items.reduce((sum, i) => sum + i.quantity, 0);
            const pay = p.payload.payment;
            const ref = pay.method !== 'cash' ? pay.reference : null;
            const isFailed = p.status === 'failed';
            const itemsSummary = p.payload.items
              .map((it) => `${it.quantity}× ${productNameMap[it.productId] ?? 'Menu Item'}`)
              .join(', ');
            return (
              <Pressable onPress={() => void openPendingOrderDetail(p)}>
                <Card style={styles.offlineCard}>
                  <View style={styles.row}>
                    <View style={styles.receiptRow}>
                      <Text style={styles.receipt}>
                        Receipt #{pendingReceiptMap.get(p.idempotencyKey) ?? 0}
                      </Text>
                      <View
                        style={[
                          styles.offlineBadge,
                          isFailed && { backgroundColor: '#FEE2E2', borderColor: '#DC2626' },
                        ]}
                      >
                        <Text
                          style={[
                            styles.offlineBadgeText,
                            isFailed && { color: '#B91C1C' },
                          ]}
                        >
                          {isFailed ? 'OFFLINE · SYNC FAILED' : 'OFFLINE · PENDING SYNC'}
                        </Text>
                      </View>
                    </View>
                    <Text style={styles.total}>{formatCentavos(p.totalCentavos, currency)}</Text>
                  </View>
                  {itemsSummary ? (
                    <Text style={styles.itemsSummary} numberOfLines={2}>
                      {itemsSummary}
                    </Text>
                  ) : null}
                  <View style={[styles.row, { marginTop: 6 }]}>
                    <Text style={styles.meta}>
                      {pay.method.toUpperCase()}
                      {pay.method !== 'cash' ? ' (Manual Verified)' : ''} · {totalItems} item
                      {totalItems === 1 ? '' : 's'}
                    </Text>
                    <Text style={styles.meta}>{new Date(item.createdAt).toLocaleString()}</Text>
                  </View>
                  {ref ? (
                    <Text style={[styles.meta, { marginTop: 4, fontWeight: '600', color: theme.colors.primary }]}>
                      Ref: {ref}
                    </Text>
                  ) : null}
                  {p.payload.notes ? (
                    <Text style={[styles.meta, { marginTop: 4 }]}>Note: {p.payload.notes}</Text>
                  ) : null}
                  {isFailed && p.lastError ? (
                    <Text style={[styles.meta, { marginTop: 4, color: theme.colors.danger }]}>
                      Sync error: {p.lastError}
                    </Text>
                  ) : null}
                  <Text style={[styles.meta, { marginTop: 4, color: theme.colors.accent }]}>
                    Tap for full order details
                  </Text>
                </Card>
              </Pressable>
            );
          }

          const o = item.order;
          const itemsSummary =
            o.details?.items?.map((it) => `${it.quantity}× ${it.productName}`).join(', ') ?? '';
          return (
            <Pressable onPress={() => void openOrderDetail(o)}>
              <Card style={o.isOffline ? styles.offlineCard : undefined}>
                <View style={styles.row}>
                  <View style={styles.receiptRow}>
                    <Text style={styles.receipt}>Receipt #{o.receiptNo}</Text>
                    {o.isOffline ? (
                      <View style={styles.offlineBadge}>
                        <Text style={styles.offlineBadgeText}>OFFLINE</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.total}>{formatCentavos(o.total, currency)}</Text>
                </View>
                {itemsSummary ? (
                  <Text style={styles.itemsSummary} numberOfLines={2}>
                    {itemsSummary}
                  </Text>
                ) : null}
                <View style={[styles.row, { marginTop: 6 }]}>
                  <Text style={styles.meta}>
                    {o.paymentMethod.toUpperCase()}
                    {o.verification === 'manual' ? ' (Manual Verified)' : ''} · {o.status}
                  </Text>
                  <Text style={styles.meta}>{new Date(o.createdAt).toLocaleString()}</Text>
                </View>
                {o.paymentReference ? (
                  <Text style={[styles.meta, { marginTop: 4, fontWeight: '600', color: theme.colors.primary }]}>
                    Ref: {o.paymentReference}
                  </Text>
                ) : null}
                <Text style={[styles.meta, { marginTop: 4, color: theme.colors.accent }]}>
                  Tap for full order details
                </Text>
              </Card>
            </Pressable>
          );
        }}
        ListFooterComponent={
          hasMore ? (
            <View style={{ paddingVertical: theme.spacing.md }}>
              <Button
                label="Load More Orders"
                variant="secondary"
                onPress={loadMoreOrders}
                loading={loadingMore}
              />
            </View>
          ) : undefined
        }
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
                    <View style={styles.receiptRow}>
                      <Text style={styles.modalTitle}>
                        {selectedOrder.receiptNo > 0
                          ? `Receipt #${selectedOrder.receiptNo}`
                          : 'Offline Order'}
                      </Text>
                      {selectedOrder.isOffline ? (
                        <View style={[styles.offlineBadge, { marginBottom: theme.spacing.md }]}>
                          <Text style={styles.offlineBadgeText}>OFFLINE</Text>
                        </View>
                      ) : null}
                    </View>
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
                    {!offlineMode && canManageOrders && selectedOrder.status === 'completed' ? (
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
  receiptRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap', flex: 1 },
  offlineCard: {
    backgroundColor: '#FFFBEB',
    borderColor: '#F59E0B',
    borderLeftWidth: 4,
    borderLeftColor: '#D97706',
  },
  itemsSummary: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textPrimary,
    marginTop: 4,
  },
  offlineBadge: {
    backgroundColor: '#FEF3C7',
    borderWidth: 1,
    borderColor: '#D97706',
    borderRadius: theme.radii.pill,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  offlineBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: '#B45309',
  },
  offlineTallyNote: {
    fontSize: 12,
    fontWeight: '600',
    color: '#B45309',
    marginTop: 6,
  },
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
