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
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

const UNITS: IngredientUnit[] = ['ml', 'g', 'pc', 'shot'];
type MovDateFilter = 'today' | 'yesterday' | 'all' | 'custom';

function parseYmd(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  if (d.getFullYear() !== Number(m[1]) || d.getMonth() !== Number(m[2]) - 1 || d.getDate() !== Number(m[3])) {
    return null;
  }
  return d;
}

function getTodayYmd(): string {
  const n = new Date();
  return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
}

function getMovWindow(
  filter: MovDateFilter,
  customDate: string
): { startIso?: string; endIso?: string } | null {
  if (filter === 'all') return {};
  if (filter === 'custom') {
    const start = parseYmd(customDate);
    if (!start) return null;
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (filter === 'yesterday') start.setDate(start.getDate() - 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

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
  const [ingSubPrice, setIngSubPrice] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Edit substitute price modal
  const [subEditing, setSubEditing] = useState<IngredientStock | null>(null);
  const [subPriceInput, setSubPriceInput] = useState('');

  // Stock adjustment modal
  const [adjusting, setAdjusting] = useState<IngredientStock | null>(null);
  const [reason, setReason] = useState<'restock' | 'waste'>('restock');
  const [deltaInput, setDeltaInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  const load = useCallback(async () => {
    if (!activeContext || !activeBranch) {
      setItems([]);
      setMovements([]);
      setLoading(false);
      return;
    }
    const win = getMovWindow(movFilter, customDate);
    if (!win) {
      setErrorMsg('Enter a valid date as YYYY-MM-DD.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [stockList, movList] = await Promise.all([
        repo.fetchIngredientsWithStock(activeContext.business.id, activeBranch.id),
        repo.fetchMovements(activeBranch.id, {
          startIso: win.startIso,
          endIso: win.endIso,
          ascending: sortAsc,
        }),
      ]);
      setItems(stockList);
      setMovements(movList);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeContext, activeBranch, movFilter, customDate, sortAsc, repo]);

  useEffect(() => {
    void load();
  }, [load]);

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
    if (ingSubPrice.trim()) {
      subCentavos = parsePesoToCentavos(ingSubPrice);
      if (subCentavos === null) {
        setFormError('Enter a valid substitute upcharge or leave blank.');
        return;
      }
    }
    setBusy(true);
    try {
      await repo.createIngredient(activeContext.business.id, {
        name: ingName.trim(),
        unit: ingUnit,
        lowStockThreshold: threshold,
        substitutePrice: subCentavos,
      });
      setAddOpen(false);
      setIngName('');
      setIngSubPrice('');
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSubPrice = async () => {
    if (!activeContext || !subEditing) return;
    setFormError(null);
    let subCentavos: number | null = null;
    if (subPriceInput.trim()) {
      subCentavos = parsePesoToCentavos(subPriceInput);
      if (subCentavos === null) {
        setFormError('Enter a valid non-negative price or leave blank to disable substitute.');
        return;
      }
    }
    setBusy(true);
    try {
      await repo.updateIngredientSubstitutePrice(activeContext.business.id, subEditing.id, subCentavos);
      setSubEditing(null);
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteIngredient = (ing: IngredientStock) => {
    if (!activeContext) return;
    Alert.alert(
      `Delete ${ing.name}?`,
      'This removes the ingredient from active inventory while preserving historical movement records.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: async () => {
            try {
              await repo.archiveIngredient(activeContext.business.id, ing.id);
              await load();
            } catch (e) {
              setErrorMsg(normalizeError(e).userMessage);
            }
          },
        },
      ]
    );
  };

  const handleAdjust = async () => {
    if (!activeBranch || !adjusting) return;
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
        ingredientId: adjusting.id,
        delta,
        reason,
        note: noteInput,
      });
      setAdjusting(null);
      setDeltaInput('');
      setNoteInput('');
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Inventory</Text>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label="Refresh" variant="secondary" onPress={load} />
          {canManageInventory ? (
            <Button label="+ Ingredient" onPress={() => { setFormError(null); setAddOpen(true); }} />
          ) : null}
        </View>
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
            <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', marginTop: 8 }}>
              <View style={{ flex: 1 }}>
                <DatePickerField label="Date" value={customDate} onChange={setCustomDate} />
              </View>
              <Button label="Apply" onPress={load} style={{ marginBottom: theme.spacing.md }} />
            </View>
          ) : null}
        </View>
      ) : null}

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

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
                        ? ` · Sub +${formatCentavos(item.substitutePrice, activeContext?.business.currency ?? 'PHP')}`
                        : ''}
                    </Text>
                  </View>
                  {canManageInventory ? (
                    <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap' }}>
                      <Button
                        label="Adjust"
                        variant="secondary"
                        onPress={() => {
                          setAdjusting(item);
                          setReason('restock');
                          setDeltaInput('');
                          setNoteInput('');
                          setFormError(null);
                        }}
                      />
                      <Button
                        label="Sub ₱"
                        variant="secondary"
                        onPress={() => {
                          setSubEditing(item);
                          setSubPriceInput(
                            item.substitutePrice !== null
                              ? (item.substitutePrice / 100).toFixed(2)
                              : ''
                          );
                          setFormError(null);
                        }}
                      />
                      <Button
                        label="Delete"
                        variant="secondary"
                        onPress={() => confirmDeleteIngredient(item)}
                      />
                    </View>
                  ) : null}
                </View>
              </Card>
            );
          }}
        />
      ) : (
        <FlatList
          data={movements}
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
        />
      )}

      {/* New Ingredient Modal */}
      <Modal visible={addOpen} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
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
              <TextField
                label="POS Substitute Upcharge (optional, e.g. 50.00 for Oat Milk)"
                value={ingSubPrice}
                onChangeText={setIngSubPrice}
                keyboardType="decimal-pad"
                placeholder="Leave blank if not a substitute"
              />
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

      {/* Edit Substitute Price Modal */}
      <Modal visible={Boolean(subEditing)} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Substitute Price · {subEditing?.name}</Text>
              {formError ? <Banner message={formError} tone="danger" /> : null}
              <TextField
                label="Upcharge in POS (leave blank to disable)"
                value={subPriceInput}
                onChangeText={setSubPriceInput}
                keyboardType="decimal-pad"
                placeholder="e.g. 50.00"
              />
              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setSubEditing(null)}
                  style={{ flex: 1 }}
                />
                <Button label="Save" onPress={handleSaveSubPrice} loading={busy} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Adjust Stock Modal */}
      <Modal visible={Boolean(adjusting)} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Adjust {adjusting?.name}</Text>
              {formError ? <Banner message={formError} tone="danger" /> : null}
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
                label={`Quantity (${adjusting?.unit ?? ''})`}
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
              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setAdjusting(null)}
                  style={{ flex: 1 }}
                />
                <Button label="Apply" onPress={handleAdjust} loading={busy} style={{ flex: 1 }} />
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
  modalCard: { width: '100%', maxWidth: 420 },
  modalTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: theme.colors.primary,
    marginBottom: theme.spacing.md,
  },
  label: { fontSize: 13, fontWeight: '600', color: theme.colors.textSecondary, marginBottom: 6 },
  actions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.md },
});
