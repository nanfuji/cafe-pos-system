import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { parsePesoToCentavos } from '../../domain/money';
import { Category, Product } from '../../domain/entities/types';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseCatalogRepository } from '../../infrastructure/repositories/CatalogRepository';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

const NEW_CAT_SENTINEL = '__new__';

export function ProductsScreen() {
  const { activeContext, hasPermission } = useAuth();
  const repo = useMemo(() => new SupabaseCatalogRepository(getSupabaseClient()), []);
  const canManage = hasPermission('products.manage');

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [name, setName] = useState('');
  const [priceInput, setPriceInput] = useState('');
  const [selectedCatId, setSelectedCatId] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [hasHotIced, setHasHotIced] = useState(false);
  const [addons, setAddons] = useState<Array<{ name: string; priceInput: string }>>([]);
  const [isAvailable, setIsAvailable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeContext) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const snap = await repo.fetchCatalog(activeContext.business.id);
      setCategories(snap.categories);
      setProducts(snap.products);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeContext, repo]);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreateModal = () => {
    setEditingProduct(null);
    setName('');
    setPriceInput('');
    setSelectedCatId(categories[0]?.id ?? null);
    setNewCategoryName('');
    setHasHotIced(false);
    setAddons([]);
    setIsAvailable(true);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = (product: Product) => {
    setEditingProduct(product);
    setName(product.name);
    setPriceInput((product.price / 100).toFixed(2));
    setSelectedCatId(product.categoryId);
    setNewCategoryName('');
    const servingGrp = product.optionGroups.find((g) => g.name === 'Serving');
    const addonGrp = product.optionGroups.find((g) => g.name === 'Add-ons');
    setHasHotIced(Boolean(servingGrp));
    setAddons(
      (addonGrp?.choices ?? []).map((c) => ({
        name: c.name,
        priceInput: (c.priceDelta / 100).toFixed(2),
      }))
    );
    setIsAvailable(product.isAvailable);
    setFormError(null);
    setModalOpen(true);
  };

  const handleSave = async () => {
    if (!activeContext) return;
    setFormError(null);
    const priceCentavos = parsePesoToCentavos(priceInput);
    if (!name.trim()) {
      setFormError('Product name is required.');
      return;
    }
    if (priceCentavos === null) {
      setFormError('Enter a valid non-negative price (up to 2 decimals).');
      return;
    }

    setBusy(true);
    try {
      let resolvedCatId: string | null = selectedCatId === NEW_CAT_SENTINEL ? null : selectedCatId;
      if (selectedCatId === NEW_CAT_SENTINEL) {
        const trimmedCat = newCategoryName.trim();
        if (!trimmedCat) {
          setFormError('Enter a new category name or choose an existing category.');
          setBusy(false);
          return;
        }
        const existing = categories.find(
          (c) => c.name.toLowerCase() === trimmedCat.toLowerCase()
        );
        if (existing) {
          resolvedCatId = existing.id;
        } else {
          const created = await repo.createCategory(activeContext.business.id, trimmedCat);
          resolvedCatId = created.id;
        }
      }

      const parsedAddons: Array<{ name: string; priceDelta: number }> = [];
      for (const a of addons) {
        if (!a.name.trim()) {
          setFormError('Every extra/add-on needs a name.');
          setBusy(false);
          return;
        }
        const delta = parsePesoToCentavos(a.priceInput || '0');
        if (delta === null) {
          setFormError(`Invalid price for extra "${a.name}".`);
          setBusy(false);
          return;
        }
        parsedAddons.push({ name: a.name.trim(), priceDelta: delta });
      }

      await repo.saveProductWithOptions(activeContext.business.id, {
        productId: editingProduct?.id,
        categoryId: resolvedCatId,
        name: name.trim(),
        price: priceCentavos,
        isAvailable,
        hasHotIced,
        addons: parsedAddons,
      });
      setModalOpen(false);
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async (product: Product) => {
    if (!activeContext) return;
    try {
      await repo.archiveProduct(activeContext.business.id, product.id, product.categoryId);
      await load();
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    }
  };

  const categoryNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of categories) m.set(c.id, c.name);
    return m;
  }, [categories]);

  const currency = activeContext?.business.currency ?? 'PHP';

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Products</Text>
        <View style={styles.btnGroup}>
          <Button label="Refresh" variant="secondary" onPress={load} />
          {canManage ? <Button label="+ Add Product" onPress={openCreateModal} /> : null}
        </View>
      </View>

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

      <FlatList
        data={products}
        keyExtractor={(p) => p.id}
        refreshing={loading}
        onRefresh={load}
        contentContainerStyle={{ gap: theme.spacing.md }}
        ListEmptyComponent={
          <Text style={styles.empty}>{loading ? 'Loading...' : 'No products yet.'}</Text>
        }
        renderItem={({ item }) => (
          <Card>
            <View style={styles.row}>
              <View style={{ flex: 1 }}>
                <Text style={styles.prodName}>{item.name}</Text>
                <Text style={styles.prodMeta}>
                  {item.categoryId ? categoryNameById.get(item.categoryId) ?? 'Category' : 'Uncategorized'}
                  {!item.isAvailable ? ' · Unavailable' : ''}
                </Text>
                <Text style={styles.prodPrice}>{formatCentavos(item.price, currency)}</Text>
              </View>
              {canManage ? (
                <View style={styles.btnGroup}>
                  <Button
                    label="Edit"
                    variant="secondary"
                    onPress={() => openEditModal(item)}
                  />
                  <Button
                    label="Archive"
                    variant="secondary"
                    onPress={() => handleArchive(item)}
                  />
                </View>
              ) : null}
            </View>
          </Card>
        )}
      />

      <Modal visible={modalOpen} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>
                {editingProduct ? 'Edit Product' : 'New Product'}
              </Text>
              {formError ? <Banner message={formError} tone="danger" /> : null}

              <TextField
                label="Product Name"
                value={name}
                onChangeText={setName}
                placeholder="e.g. Iced Spanish Latte"
              />
              <TextField
                label={`Price (${currency})`}
                value={priceInput}
                onChangeText={setPriceInput}
                placeholder="e.g. 120.00"
                keyboardType="decimal-pad"
              />

              {/* Category dropdown / selector presented AHEAD of new-category text input */}
              <Text style={styles.fieldLabel}>Category</Text>
              <View style={styles.catGrid}>
                <Pressable
                  onPress={() => setSelectedCatId(null)}
                  style={[styles.chip, selectedCatId === null && styles.chipActive]}
                >
                  <Text style={[styles.chipText, selectedCatId === null && styles.chipTextActive]}>
                    None
                  </Text>
                </Pressable>
                {categories.map((c) => {
                  const active = selectedCatId === c.id;
                  return (
                    <Pressable
                      key={c.id}
                      onPress={() => setSelectedCatId(c.id)}
                      style={[styles.chip, active && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, active && styles.chipTextActive]}>
                        {c.name}
                      </Text>
                    </Pressable>
                  );
                })}
                <Pressable
                  onPress={() => setSelectedCatId(NEW_CAT_SENTINEL)}
                  style={[styles.chip, selectedCatId === NEW_CAT_SENTINEL && styles.chipActive]}
                >
                  <Text
                    style={[
                      styles.chipText,
                      selectedCatId === NEW_CAT_SENTINEL && styles.chipTextActive,
                    ]}
                  >
                    + New Category
                  </Text>
                </Pressable>
              </View>

              {selectedCatId === NEW_CAT_SENTINEL ? (
                <TextField
                  label="New Category Name"
                  value={newCategoryName}
                  onChangeText={setNewCategoryName}
                  placeholder="e.g. Coffee"
                />
              ) : null}

              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Hot / Iced Sub-Category</Text>
                <Switch value={hasHotIced} onValueChange={setHasHotIced} />
              </View>

              <View style={styles.switchRow}>
                <Text style={styles.fieldLabel}>Extras / Add-ons (optional)</Text>
                <Pressable
                  onPress={() => setAddons((prev) => [...prev, { name: '', priceInput: '0.00' }])}
                >
                  <Text style={{ fontSize: 13, fontWeight: '700', color: theme.colors.accent }}>
                    + Add Extra
                  </Text>
                </Pressable>
              </View>
              {addons.map((a, idx) => (
                <View key={idx} style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', marginBottom: 8 }}>
                  <View style={{ flex: 2 }}>
                    <TextField
                      label="Extra Name"
                      value={a.name}
                      onChangeText={(txt) =>
                        setAddons((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, name: txt } : row))
                        )
                      }
                      placeholder="e.g. Sub Oat Milk"
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <TextField
                      label={`+${currency}`}
                      value={a.priceInput}
                      onChangeText={(txt) =>
                        setAddons((prev) =>
                          prev.map((row, i) => (i === idx ? { ...row, priceInput: txt } : row))
                        )
                      }
                      keyboardType="decimal-pad"
                    />
                  </View>
                  <Button
                    label="×"
                    variant="secondary"
                    onPress={() => setAddons((prev) => prev.filter((_, i) => i !== idx))}
                    style={{ marginBottom: theme.spacing.md }}
                  />
                </View>
              ))}

              {editingProduct ? (
                <View style={styles.switchRow}>
                  <Text style={styles.switchLabel}>Available for Sale</Text>
                  <Switch value={isAvailable} onValueChange={setIsAvailable} />
                </View>
              ) : null}

              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setModalOpen(false)}
                  style={{ flex: 1 }}
                />
                <Button label="Save" onPress={handleSave} loading={busy} style={{ flex: 1 }} />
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
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 },
  prodName: { fontSize: 16, fontWeight: '600', color: theme.colors.textPrimary },
  prodMeta: { fontSize: 12, color: theme.colors.textSecondary, marginTop: 2 },
  prodPrice: { fontSize: 14, fontWeight: '700', color: theme.colors.accent, marginTop: 4 },
  btnGroup: { flexDirection: 'row', gap: 8 },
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
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
    color: theme.colors.textSecondary,
    marginBottom: theme.spacing.xs,
  },
  catGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: theme.spacing.md },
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
  switchRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  switchLabel: { fontSize: 15, fontWeight: '600', color: theme.colors.textPrimary },
  actions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.md },
});
