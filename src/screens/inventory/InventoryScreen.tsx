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
  Switch,
  Text,
  View,
} from 'react-native';
import * as Crypto from 'expo-crypto';
import { DatePickerField } from '../../components/DatePickerField';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { confirmDestructive } from '../../core/utils/confirmAlert';
import { parsePesoToCentavos } from '../../domain/money';
import { formatCentavos } from '../../domain/services/CartService';
import {
  classifyStock,
  normalizeAdjustmentDelta,
} from '../../domain/services/InventoryCalculator';
import {
  IngredientStock,
  IngredientUnit,
  InventoryMovementItem,
  SupabaseInventoryRepository,
} from '../../infrastructure/repositories/InventoryRepository';
import {
  getSimpleDateWindow,
  getTodayYmd,
  SimpleDateFilter,
} from '../../core/utils/dateUtils';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import { invalidateCatalogCache } from '../../infrastructure/storage/outboxSync';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

const UNITS: IngredientUnit[] = ['ml', 'g', 'pc'];
type MovDateFilter = SimpleDateFilter;
const MOVEMENTS_PAGE_SIZE = 50;

export function InventoryScreen() {
  const { activeContext, activeBranch, hasPermission } = useAuth();
  const repo = useMemo(() => new SupabaseInventoryRepository(getSupabaseClient()), []);
  const canManageInventory = hasPermission('inventory.manage');

  const [tab, setTab] = useState<'stock' | 'history'>('stock');
  const [movFilter, setMovFilter] = useState<MovDateFilter>('today');
  const [customDate, setCustomDate] = useState(getTodayYmd);
  const [sortAsc, setSortAsc] = useState(false);

  const [items, setItems] = useState<IngredientStock[]>([]);
  const [movements, setMovements] = useState<InventoryMovementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // New ingredient modal
  const [addOpen, setAddOpen] = useState(false);
  const [ingName, setIngName] = useState('');
  const [ingUnit, setIngUnit] = useState<IngredientUnit>('g');
  const [ingThreshold, setIngThreshold] = useState('10');
  const [ingSubEnabled, setIngSubEnabled] = useState(false);
  const [ingSubPrice, setIngSubPrice] = useState('50.00');
  const [ingSubQty, setIngSubQty] = useState('');
  const [ingAddonEnabled, setIngAddonEnabled] = useState(false);
  const [ingAddonPrice, setIngAddonPrice] = useState('30.00');
  const [ingAddonQty, setIngAddonQty] = useState('1');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Manage ingredient modal (Adjust Stock / Edit Details / Delete)
  const [managing, setManaging] = useState<IngredientStock | null>(null);
  const [manageSection, setManageSection] = useState<'adjust' | 'edit'>('adjust');
  const [reason, setReason] = useState<'restock' | 'waste'>('restock');
  const [deltaInput, setDeltaInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  const [editName, setEditName] = useState('');
  const [editUnit, setEditUnit] = useState<IngredientUnit>('g');
  const [editThreshold, setEditThreshold] = useState('10');
  const [editSubEnabled, setEditSubEnabled] = useState(false);
  const [editSubPrice, setEditSubPrice] = useState('');
  const [editSubQty, setEditSubQty] = useState('');
  const [editAddonEnabled, setEditAddonEnabled] = useState(false);
  const [editAddonPrice, setEditAddonPrice] = useState('');
  const [editAddonQty, setEditAddonQty] = useState('1');
  const [ingIsBaseMilk, setIngIsBaseMilk] = useState(false);
  const [editIsBaseMilk, setEditIsBaseMilk] = useState(false);
  const [hasMoreMovements, setHasMoreMovements] = useState(false);
  const [loadingMoreMovements, setLoadingMoreMovements] = useState(false);
  const [offlineMode, setOfflineMode] = useState(false);

  const load = useCallback(async () => {
    if (!activeContext || !activeBranch) {
      setItems([]);
      setMovements([]);
      setHasMoreMovements(false);
      setOfflineMode(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setOfflineMode(false);

    const pendingActions = await offlineStore
      .listPendingActions(activeContext.business.id)
      .catch(() => []);
    const pendingStockAdjusts = pendingActions.filter(
      (a) => a.kind === 'stock_adjust' && a.branchId === activeBranch.id
    );

    const applyLocalAdjustsToStock = (list: IngredientStock[]): IngredientStock[] => {
      if (pendingStockAdjusts.length === 0) return list;
      const deltaMap = new Map<string, number>();
      for (const act of pendingStockAdjusts) {
        const p = act.payload as Record<string, unknown>;
        const ingId = String(p.ingredientId ?? '');
        deltaMap.set(ingId, (deltaMap.get(ingId) ?? 0) + Number(p.delta ?? 0));
      }
      return list.map((it) => ({
        ...it,
        quantity: it.quantity + (deltaMap.get(it.id) ?? 0),
      }));
    };

    const stockCacheKey = `inventory_stock_${activeContext.business.id}_${activeBranch.id}`;
    const movCacheKey = `inventory_movements_${activeBranch.id}_${movFilter}_${customDate}`;

    try {
      if (tab === 'stock') {
        const stockList = await repo.fetchIngredientsWithStock(
          activeContext.business.id,
          activeBranch.id
        );
        void offlineStore.saveCache(stockCacheKey, stockList);
        setItems(applyLocalAdjustsToStock(stockList));
      } else {
        const win = getSimpleDateWindow(movFilter, customDate);
        if (!win) {
          setErrorMsg('Enter a valid date as YYYY-MM-DD.');
          setLoading(false);
          return;
        }
        const movList = await repo.fetchMovements(activeBranch.id, {
          startIso: win.startIso,
          endIso: win.endIso,
          ascending: false,
          limit: MOVEMENTS_PAGE_SIZE,
          offset: 0,
        });
        void offlineStore.saveCache(movCacheKey, movList);
        const localMovs: InventoryMovementItem[] = pendingStockAdjusts.map((a, idx) => {
          const p = a.payload as Record<string, unknown>;
          return {
            id: -(idx + 1),
            ingredientName: String(p.ingredientName ?? 'Ingredient'),
            unit: String(p.unit ?? ''),
            delta: Number(p.delta ?? 0),
            reason: `${String(p.reason ?? 'restock')} (Offline)`,
            note: p.note ? String(p.note) : null,
            createdAt: a.createdAt,
          };
        });
        setMovements([...localMovs, ...movList]);
        setHasMoreMovements(movList.length === MOVEMENTS_PAGE_SIZE);
      }
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        setOfflineMode(true);
        if (tab === 'stock') {
          const cached = await offlineStore.loadCache<IngredientStock[]>(stockCacheKey).catch(() => null);
          if (cached) setItems(applyLocalAdjustsToStock(cached.data));
        } else {
          const cached = await offlineStore
            .loadCache<InventoryMovementItem[]>(movCacheKey)
            .catch(() => null);
          const localMovs: InventoryMovementItem[] = pendingStockAdjusts.map((a, idx) => {
            const p = a.payload as Record<string, unknown>;
            return {
              id: -(idx + 1),
              ingredientName: String(p.ingredientName ?? 'Ingredient'),
              unit: String(p.unit ?? ''),
              delta: Number(p.delta ?? 0),
              reason: `${String(p.reason ?? 'restock')} (Offline)`,
              note: p.note ? String(p.note) : null,
              createdAt: a.createdAt,
            };
          });
          setMovements([...localMovs, ...(cached?.data ?? [])]);
          setHasMoreMovements(false);
        }
      } else {
        setErrorMsg(norm.userMessage);
      }
    } finally {
      setLoading(false);
    }
  }, [activeContext, activeBranch, tab, movFilter, customDate, repo]);

  const loadMoreMovements = useCallback(async () => {
    if (!activeBranch || loadingMoreMovements || !hasMoreMovements) return;
    const win = getSimpleDateWindow(movFilter, customDate);
    if (!win) return;
    setLoadingMoreMovements(true);
    try {
      const more = await repo.fetchMovements(activeBranch.id, {
        startIso: win.startIso,
        endIso: win.endIso,
        ascending: false,
        limit: MOVEMENTS_PAGE_SIZE,
        offset: movements.length,
      });
      setMovements((prev) => [...prev, ...more]);
      setHasMoreMovements(more.length === MOVEMENTS_PAGE_SIZE);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoadingMoreMovements(false);
    }
  }, [activeBranch, loadingMoreMovements, hasMoreMovements, movFilter, customDate, repo, movements.length]);

  const sortedMovements = useMemo(
    () => (sortAsc ? [...movements].reverse() : movements),
    [movements, sortAsc]
  );

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const openManageModal = (item: IngredientStock) => {
    setManaging(item);
    setManageSection('adjust');
    setReason('restock');
    setDeltaInput('');
    setNoteInput('');
    setEditName(item.name);
    setEditUnit(item.unit);
    setEditThreshold(String(item.lowStockThreshold));
    setEditSubEnabled(item.substitutePrice !== null);
    setEditSubPrice(item.substitutePrice !== null ? (item.substitutePrice / 100).toFixed(2) : '50.00');
    setEditSubQty(item.substituteQty !== null ? String(item.substituteQty) : '');
    setEditAddonEnabled(item.addonPrice !== null);
    setEditAddonPrice(item.addonPrice !== null ? (item.addonPrice / 100).toFixed(2) : '30.00');
    setEditAddonQty(item.addonQty !== null ? String(item.addonQty) : '1');
    setEditIsBaseMilk(item.isBaseMilk);
    setFormError(null);
  };

  const handleCreateIngredient = async () => {
    if (!activeContext) return;
    setFormError(null);
    const threshold = Number.parseFloat(ingThreshold);
    if (!ingName.trim()) {
      setFormError('Ingredient name is required.');
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 0) {
      setFormError('Low-stock threshold must be 0 or greater.');
      return;
    }
    let subCentavos: number | null = null;
    let subQtyVal: number | null = null;
    if (ingSubEnabled) {
      subCentavos = parsePesoToCentavos(ingSubPrice);
      if (subCentavos === null) {
        setFormError('Enter a valid substitute price.');
        return;
      }
      if (ingSubQty.trim()) {
        const parsedSubQty = Number.parseFloat(ingSubQty);
        if (!Number.isFinite(parsedSubQty) || parsedSubQty <= 0) {
          setFormError('Substitute deduction quantity must be greater than 0.');
          return;
        }
        subQtyVal = parsedSubQty;
      }
    }
    let addonCentavos: number | null = null;
    let addonQtyVal: number | null = null;
    if (ingAddonEnabled) {
      addonCentavos = parsePesoToCentavos(ingAddonPrice);
      if (addonCentavos === null) {
        setFormError('Enter a valid add-on price.');
        return;
      }
      const parsedQty = Number.parseFloat(ingAddonQty);
      if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
        setFormError('Add-on deduction quantity must be greater than 0.');
        return;
      }
      addonQtyVal = parsedQty;
    }
    setBusy(true);
    try {
      await repo.createIngredient(activeContext.business.id, {
        name: ingName.trim(),
        unit: ingUnit,
        lowStockThreshold: threshold,
        substitutePrice: subCentavos,
        substituteQty: subQtyVal,
        addonPrice: addonCentavos,
        addonQty: addonQtyVal,
        isBaseMilk: ingIsBaseMilk,
      });
      setAddOpen(false);
      setIngName('');
      setIngSubEnabled(false);
      setIngSubQty('');
      setIngAddonEnabled(false);
      setIngAddonQty('1');
      setIngIsBaseMilk(false);
      invalidateCatalogCache(activeContext.business.id);
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleAdjust = async () => {
    if (!activeBranch || !managing) return;
    setFormError(null);
    const delta = normalizeAdjustmentDelta(reason, deltaInput);
    if (delta === null) {
      setFormError(
        reason === 'restock'
          ? 'Enter a positive quantity to restock.'
          : 'Enter a valid non-zero quantity.'
      );
      return;
    }
    setBusy(true);
    try {
      await repo.adjustStock({
        branchId: activeBranch.id,
        ingredientId: managing.id,
        delta,
        reason,
        note: noteInput,
      });
      setManaging(null);
      if (activeContext) invalidateCatalogCache(activeContext.business.id);
      await load();
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR' && activeContext) {
        await offlineStore.enqueueAction({
          id: Crypto.randomUUID(),
          businessId: activeContext.business.id,
          branchId: activeBranch.id,
          kind: 'stock_adjust',
          payload: {
            branchId: activeBranch.id,
            ingredientId: managing.id,
            ingredientName: managing.name,
            unit: managing.unit,
            delta,
            reason,
            note: noteInput.trim() || undefined,
          },
        });
        setManaging(null);
        await load();
      } else {
        setFormError(norm.userMessage);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!activeContext || !managing) return;
    setFormError(null);
    const threshold = Number.parseFloat(editThreshold);
    if (!editName.trim()) {
      setFormError('Ingredient name is required.');
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 0) {
      setFormError('Low-stock threshold must be 0 or greater.');
      return;
    }
    let subCentavos: number | null = null;
    let subQtyVal: number | null = null;
    if (editSubEnabled) {
      subCentavos = parsePesoToCentavos(editSubPrice);
      if (subCentavos === null) {
        setFormError('Enter a valid substitute price.');
        return;
      }
      if (editSubQty.trim()) {
        const parsedSubQty = Number.parseFloat(editSubQty);
        if (!Number.isFinite(parsedSubQty) || parsedSubQty <= 0) {
          setFormError('Substitute deduction quantity must be greater than 0.');
          return;
        }
        subQtyVal = parsedSubQty;
      }
    }
    let addonCentavos: number | null = null;
    let addonQtyVal: number | null = null;
    if (editAddonEnabled) {
      addonCentavos = parsePesoToCentavos(editAddonPrice);
      if (addonCentavos === null) {
        setFormError('Enter a valid add-on price.');
        return;
      }
      const parsedQty = Number.parseFloat(editAddonQty);
      if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
        setFormError('Add-on deduction quantity must be greater than 0.');
        return;
      }
      addonQtyVal = parsedQty;
    }
    setBusy(true);
    try {
      await repo.updateIngredient(activeContext.business.id, managing.id, {
        name: editName.trim(),
        unit: editUnit,
        lowStockThreshold: threshold,
        substitutePrice: subCentavos,
        substituteQty: subQtyVal,
        addonPrice: addonCentavos,
        addonQty: addonQtyVal,
        isBaseMilk: editIsBaseMilk,
      });
      setManaging(null);
      if (activeContext) invalidateCatalogCache(activeContext.business.id);
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteIngredient = (ing: IngredientStock) => {
    if (!activeContext) return;
    confirmDestructive(
      `Delete ${ing.name}?`,
      'This removes the ingredient from active inventory while preserving historical movement records.',
      'Delete',
      async () => {
        try {
          await repo.archiveIngredient(activeContext.business.id, ing.id);
          setManaging(null);
          invalidateCatalogCache(activeContext.business.id);
          await load();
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
        <Text style={styles.title}>Inventory</Text>
        {canManageInventory ? (
          <Button
            label="+ Ingredient"
            onPress={() => {
              setFormError(null);
              setIngSubEnabled(false);
              setIngAddonEnabled(false);
              setIngAddonQty('1');
              setIngIsBaseMilk(false);
              setAddOpen(true);
            }}
          />
        ) : null}
      </View>

      <View style={styles.chips}>
        <Pressable
          onPress={() => setTab('stock')}
          style={[styles.chip, tab === 'stock' && styles.chipActive]}
        >
          <Text style={[styles.chipText, tab === 'stock' && styles.chipTextActive]}>
            Stock Levels
          </Text>
        </Pressable>
        <Pressable
          onPress={() => setTab('history')}
          style={[styles.chip, tab === 'history' && styles.chipActive]}
        >
          <Text style={[styles.chipText, tab === 'history' && styles.chipTextActive]}>
            Movements
          </Text>
        </Pressable>
      </View>

      {tab === 'history' ? (
        <View style={{ marginBottom: theme.spacing.md }}>
          <View style={styles.controlsRow}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, flex: 1 }}>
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
                  onPress={() => setMovFilter(k)}
                  style={[styles.chip, movFilter === k && styles.chipActive]}
                >
                  <Text style={[styles.chipText, movFilter === k && styles.chipTextActive]}>
                    {label}
                  </Text>
                </Pressable>
              ))}
            </View>
            <Pressable onPress={() => setSortAsc((s) => !s)} style={styles.chip}>
              <Text style={styles.chipText}>{sortAsc ? 'Oldest ↑' : 'Newest ↓'}</Text>
            </Pressable>
          </View>
          {movFilter === 'custom' ? (
            <View style={{ marginTop: 8 }}>
              <DatePickerField label="Date" value={customDate} onChange={setCustomDate} />
            </View>
          ) : null}
        </View>
      ) : null}

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}
      {offlineMode ? (
        <Banner
          message="Offline mode — showing cached inventory. Stock adjustments will queue locally and auto-sync."
          tone="warning"
        />
      ) : null}

      {tab === 'stock' ? (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          refreshing={loading}
          onRefresh={load}
          initialNumToRender={12}
          maxToRenderPerBatch={12}
          windowSize={5}
          removeClippedSubviews
          contentContainerStyle={{ gap: theme.spacing.md }}
          ListEmptyComponent={
            <Text style={styles.empty}>{loading ? 'Loading...' : 'No ingredients yet.'}</Text>
          }
          renderItem={({ item }) => {
            const status = classifyStock(item.quantity, item.lowStockThreshold);
            return (
              <Card>
                <View style={styles.row}>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.itemName}>{item.name}</Text>
                    <Text
                      style={[
                        styles.qty,
                        status === 'out' && { color: theme.colors.danger },
                        status === 'low' && { color: theme.colors.warning },
                      ]}
                    >
                      {item.quantity} {item.unit} · {status.toUpperCase()}
                      {item.substitutePrice !== null
                        ? ` · Sub +${formatCentavos(item.substitutePrice, currency)}`
                        : ''}
                      {item.addonPrice !== null
                        ? ` · Extra +${formatCentavos(item.addonPrice, currency)} (${item.addonQty ?? 1} ${item.unit})`
                        : ''}
                    </Text>
                  </View>
                  {canManageInventory ? (
                    <Button
                      label="Manage"
                      variant="secondary"
                      onPress={() => openManageModal(item)}
                    />
                  ) : null}
                </View>
              </Card>
            );
          }}
        />
      ) : (
        <FlatList
          data={sortedMovements}
          keyExtractor={(m) => String(m.id)}
          refreshing={loading}
          onRefresh={load}
          initialNumToRender={15}
          maxToRenderPerBatch={15}
          windowSize={5}
          removeClippedSubviews
          contentContainerStyle={{ gap: theme.spacing.sm }}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {loading ? 'Loading...' : 'No stock movements for this period.'}
            </Text>
          }
          renderItem={({ item }) => (
            <Card>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemName}>{item.ingredientName}</Text>
                  <Text style={styles.meta}>
                    {(item.reason === 'waste' ? 'consumed' : item.reason).toUpperCase()}
                    {item.note ? ` · ${item.note}` : ''}
                  </Text>
                  <Text style={styles.meta}>{new Date(item.createdAt).toLocaleString()}</Text>
                </View>
                <Text
                  style={[
                    styles.delta,
                    { color: item.delta >= 0 ? theme.colors.success : theme.colors.danger },
                  ]}
                >
                  {item.delta >= 0 ? `+${item.delta}` : item.delta} {item.unit}
                </Text>
              </View>
            </Card>
          )}
          ListFooterComponent={
            hasMoreMovements ? (
              <View style={{ paddingVertical: theme.spacing.md }}>
                <Button
                  label="Load More History"
                  variant="secondary"
                  onPress={loadMoreMovements}
                  loading={loadingMoreMovements}
                />
              </View>
            ) : undefined
          }
        />
      )}

      {/* New Ingredient Modal */}
      <Modal visible={addOpen} animationType="slide" transparent onRequestClose={() => setAddOpen(false)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAddOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>New Ingredient</Text>
              {formError ? <Banner message={formError} tone="danger" /> : null}
              <TextField
                label="Name"
                value={ingName}
                onChangeText={setIngName}
                placeholder="e.g. Fresh Milk"
              />
              <Text style={styles.label}>Unit</Text>
              <View style={[styles.chips, { marginBottom: theme.spacing.md }]}>
                {UNITS.map((u) => (
                  <Pressable
                    key={u}
                    onPress={() => setIngUnit(u)}
                    style={[styles.chip, ingUnit === u && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, ingUnit === u && styles.chipTextActive]}>
                      {u}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextField
                label="Low Stock Alert Threshold"
                value={ingThreshold}
                onChangeText={setIngThreshold}
                keyboardType="decimal-pad"
              />
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Base Milk (replaced on substitute)</Text>
                <Switch value={ingIsBaseMilk} onValueChange={setIngIsBaseMilk} />
              </View>
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Enable Sub Price (e.g. Oat Milk)</Text>
                <Switch value={ingSubEnabled} onValueChange={setIngSubEnabled} />
              </View>
              {ingSubEnabled ? (
                <>
                  <TextField
                    label={`POS Substitute Upcharge (${currency})`}
                    value={ingSubPrice}
                    onChangeText={setIngSubPrice}
                    keyboardType="decimal-pad"
                    placeholder="50.00"
                  />
                  <TextField
                    label={`Deduct Qty per Extra (${ingUnit})`}
                    value={ingSubQty}
                    onChangeText={setIngSubQty}
                    keyboardType="decimal-pad"
                    placeholder="Optional (defaults to recipe milk qty)"
                  />
                </>
              ) : null}
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Enable Extra / Add-on (e.g. Extra Shot)</Text>
                <Switch value={ingAddonEnabled} onValueChange={setIngAddonEnabled} />
              </View>
              {ingAddonEnabled ? (
                <>
                  <TextField
                    label={`POS Add-on Upcharge (${currency})`}
                    value={ingAddonPrice}
                    onChangeText={setIngAddonPrice}
                    keyboardType="decimal-pad"
                    placeholder="30.00"
                  />
                  <TextField
                    label={`Deduct Qty per Extra (${ingUnit})`}
                    value={ingAddonQty}
                    onChangeText={setIngAddonQty}
                    keyboardType="decimal-pad"
                    placeholder="1"
                  />
                </>
              ) : null}
              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setAddOpen(false)}
                  style={{ flex: 1 }}
                />
                <Button
                  label="Save"
                  onPress={handleCreateIngredient}
                  loading={busy}
                  style={{ flex: 1 }}
                />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Manage Ingredient Modal (Adjust Stock | Edit Details | Delete) */}
      <Modal visible={Boolean(managing)} animationType="slide" transparent onRequestClose={() => setManaging(null)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setManaging(null)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <View style={styles.modalHeaderRow}>
                <Text style={[styles.modalTitle, { marginBottom: 0, flex: 1 }]}>
                  Manage · {managing?.name}
                </Text>
                <Pressable
                  onPress={() => managing && confirmDeleteIngredient(managing)}
                  hitSlop={8}
                >
                  <Text style={styles.deleteHeaderLink}>Delete Ingredient</Text>
                </Pressable>
              </View>
              {formError ? <Banner message={formError} tone="danger" /> : null}

              {manageSection === 'adjust' ? (
                <>
                  <View style={[styles.chips, { marginBottom: theme.spacing.md }]}>
                    {(['restock', 'waste'] as const).map((r) => (
                      <Pressable
                        key={r}
                        onPress={() => setReason(r)}
                        style={[styles.chip, reason === r && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, reason === r && styles.chipTextActive]}>
                          {r === 'waste' ? 'CONSUMED' : r.toUpperCase()}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextField
                    label={`Quantity (${managing?.unit ?? ''})`}
                    value={deltaInput}
                    onChangeText={setDeltaInput}
                    placeholder="e.g. 500"
                    keyboardType="decimal-pad"
                  />
                  <TextField
                    label="Note (optional)"
                    value={noteInput}
                    onChangeText={setNoteInput}
                    maxLength={200}
                    placeholder="Supplier delivery or reason"
                  />
                  <View style={{ marginTop: theme.spacing.sm }}>
                    <Button
                      label="Edit Ingredient"
                      variant="secondary"
                      onPress={() => {
                        setManageSection('edit');
                        setFormError(null);
                      }}
                    />
                  </View>
                  <View style={styles.actions}>
                    <Button
                      label="Cancel"
                      variant="secondary"
                      onPress={() => setManaging(null)}
                      style={{ flex: 1 }}
                    />
                    <Button label="Apply" onPress={handleAdjust} loading={busy} style={{ flex: 1 }} />
                  </View>
                </>
              ) : (
                <>
                  <TextField
                    label="Name"
                    value={editName}
                    onChangeText={setEditName}
                    placeholder="Ingredient name"
                  />
                  <Text style={styles.label}>Unit</Text>
                  <View style={[styles.chips, { marginBottom: theme.spacing.md }]}>
                    {UNITS.map((u) => (
                      <Pressable
                        key={u}
                        onPress={() => setEditUnit(u)}
                        style={[styles.chip, editUnit === u && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, editUnit === u && styles.chipTextActive]}>
                          {u}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <TextField
                    label="Low Stock Alert Threshold"
                    value={editThreshold}
                    onChangeText={setEditThreshold}
                    keyboardType="decimal-pad"
                  />
                  <View style={styles.switchRow}>
                    <Text style={styles.switchLabel}>Base Milk (replaced on substitute)</Text>
                    <Switch value={editIsBaseMilk} onValueChange={setEditIsBaseMilk} />
                  </View>
                  <View style={styles.switchRow}>
                    <Text style={styles.switchLabel}>Enable Sub Price</Text>
                    <Switch value={editSubEnabled} onValueChange={setEditSubEnabled} />
                  </View>
                  {editSubEnabled ? (
                    <>
                      <TextField
                        label={`POS Substitute Upcharge (${currency})`}
                        value={editSubPrice}
                        onChangeText={setEditSubPrice}
                        keyboardType="decimal-pad"
                        placeholder="50.00"
                      />
                      <TextField
                        label={`Deduct Qty per Extra (${editUnit})`}
                        value={editSubQty}
                        onChangeText={setEditSubQty}
                        keyboardType="decimal-pad"
                        placeholder="Optional (defaults to recipe milk qty)"
                      />
                    </>
                  ) : null}
                  <View style={styles.switchRow}>
                    <Text style={styles.switchLabel}>Enable Extra / Add-on</Text>
                    <Switch value={editAddonEnabled} onValueChange={setEditAddonEnabled} />
                  </View>
                  {editAddonEnabled ? (
                    <>
                      <TextField
                        label={`POS Add-on Upcharge (${currency})`}
                        value={editAddonPrice}
                        onChangeText={setEditAddonPrice}
                        keyboardType="decimal-pad"
                        placeholder="30.00"
                      />
                      <TextField
                        label={`Deduct Qty per Extra (${editUnit})`}
                        value={editAddonQty}
                        onChangeText={setEditAddonQty}
                        keyboardType="decimal-pad"
                        placeholder="1"
                      />
                    </>
                  ) : null}
                  <View style={{ marginTop: theme.spacing.sm }}>
                    <Button
                      label="Adjust Stock"
                      variant="secondary"
                      onPress={() => {
                        setManageSection('adjust');
                        setFormError(null);
                      }}
                    />
                  </View>
                  <View style={styles.actions}>
                    <Button
                      label="Cancel"
                      variant="secondary"
                      onPress={() => setManaging(null)}
                      style={{ flex: 1 }}
                    />
                    <Button
                      label="Save Changes"
                      onPress={handleSaveEdit}
                      loading={busy}
                      style={{ flex: 1 }}
                    />
                  </View>
                </>
              )}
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
    marginBottom: theme.spacing.md,
  },
  title: { fontSize: 22, fontWeight: '700', color: theme.colors.primary },
  controlsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
  },
  chips: { flexDirection: 'row', gap: 8, marginBottom: theme.spacing.md },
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
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  itemName: { fontSize: 16, fontWeight: '600', color: theme.colors.textPrimary },
  qty: { fontSize: 14, fontWeight: '700', color: theme.colors.success, marginTop: 4 },
  meta: { fontSize: 12, color: theme.colors.textSecondary, marginTop: 2 },
  delta: { fontSize: 15, fontWeight: '700' },
  empty: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  modalCard: { width: '100%', maxWidth: 420, maxHeight: '90%' },
  modalTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: theme.colors.primary,
    marginBottom: theme.spacing.md,
  },
  modalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
    gap: 8,
  },
  deleteHeaderLink: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.colors.danger,
  },
  label: { fontSize: 13, fontWeight: '600', color: theme.colors.textSecondary, marginBottom: 6 },
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  switchLabel: { fontSize: 14, fontWeight: '600', color: theme.colors.textPrimary },
  actions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.md },
});
