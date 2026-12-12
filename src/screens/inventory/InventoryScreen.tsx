import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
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

export function InventoryScreen() {
  const { activeContext, activeBranch } = useAuth();
  const repo = useMemo(() => new SupabaseInventoryRepository(getSupabaseClient()), []);

  const [tab, setTab] = useState<'stock' | 'history'>('stock');
  const [items, setItems] = useState<IngredientStock[]>([]);
  const [movements, setMovements] = useState<InventoryMovementItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // New ingredient modal
  const [addOpen, setAddOpen] = useState(false);
  const [ingName, setIngName] = useState('');
  const [ingUnit, setIngUnit] = useState<IngredientUnit>('g');
  const [ingThreshold, setIngThreshold] = useState('10');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Stock adjustment modal
  const [adjusting, setAdjusting] = useState<IngredientStock | null>(null);
  const [reason, setReason] = useState<'restock' | 'waste' | 'adjustment'>('restock');
  const [deltaInput, setDeltaInput] = useState('');
  const [noteInput, setNoteInput] = useState('');

  const load = useCallback(async () => {
    if (!activeContext || !activeBranch) {
      setItems([]);
      setMovements([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const [stockList, movList] = await Promise.all([
        repo.fetchIngredientsWithStock(activeContext.business.id, activeBranch.id),
        repo.fetchMovements(activeBranch.id),
      ]);
      setItems(stockList);
      setMovements(movList);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeContext, activeBranch, repo]);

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
    setBusy(true);
    try {
      await repo.createIngredient(activeContext.business.id, {
        name: ingName.trim(),
        unit: ingUnit,
        lowStockThreshold: threshold,
      });
      setAddOpen(false);
      setIngName('');
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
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
          <Button label="+ Ingredient" onPress={() => { setFormError(null); setAddOpen(true); }} />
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

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

      {tab === 'stock' ? (
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          refreshing={loading}
          onRefresh={load}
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
                    </Text>
                  </View>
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
          contentContainerStyle={{ gap: theme.spacing.sm }}
          ListEmptyComponent={
            <Text style={styles.empty}>{loading ? 'Loading...' : 'No stock movements yet.'}</Text>
          }
          renderItem={({ item }) => (
            <Card>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.itemName}>{item.ingredientName}</Text>
                  <Text style={styles.meta}>
                    {item.reason.toUpperCase()} {item.note ? `· ${item.note}` : ''}
                  </Text>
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
                {(['restock', 'waste', 'adjustment'] as const).map((r) => (
                  <Pressable
                    key={r}
                    onPress={() => setReason(r)}
                    style={[styles.chip, reason === r && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, reason === r && styles.chipTextActive]}>
                      {r.toUpperCase()}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <TextField
                label={`Quantity (${adjusting?.unit ?? ''})`}
                value={deltaInput}
                onChangeText={setDeltaInput}
                placeholder={reason === 'adjustment' ? 'e.g. -5 or 10' : 'e.g. 500'}
                keyboardType="numbers-and-punctuation"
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
  chips: { flexDirection: 'row', gap: 8, marginBottom: theme.spacing.md },
  chip: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipActive: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipText: { fontSize: 13, fontWeight: '600', color: theme.colors.textPrimary },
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
