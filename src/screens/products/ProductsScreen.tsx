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
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { confirmDestructive } from '../../core/utils/confirmAlert';
import { parsePesoToCentavos } from '../../domain/money';
import { Category, Product, RecipeLine } from '../../domain/entities/types';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseCatalogRepository } from '../../infrastructure/repositories/CatalogRepository';
import {
  IngredientStock,
  SupabaseInventoryRepository,
} from '../../infrastructure/repositories/InventoryRepository';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import { invalidateCatalogCache } from '../../infrastructure/storage/outboxSync';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

const NEW_CAT_SENTINEL = '__new__';

export function ProductsScreen() {
  const { activeContext, activeBranch, hasPermission } = useAuth();
  const db = useMemo(() => getSupabaseClient(), []);
  const repo = useMemo(() => new SupabaseCatalogRepository(db), [db]);
  const invRepo = useMemo(() => new SupabaseInventoryRepository(db), [db]);
  const canManage = hasPermission('products.manage');

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [ingredients, setIngredients] = useState<IngredientStock[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [name, setName] = useState('');
  const [priceInput, setPriceInput] = useState('');
  const [costInput, setCostInput] = useState('0.00');
  const [selectedCatId, setSelectedCatId] = useState<string | null>(null);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [hasHotIced, setHasHotIced] = useState(false);
  const [allowSweetness, setAllowSweetness] = useState(false);
  const [allowSubstitute, setAllowSubstitute] = useState(false);
  const [allowAddons, setAllowAddons] = useState(false);
  const [recipeRows, setRecipeRows] = useState<Array<{ ingredientId: string; qtyInput: string }>>([]);
  const [isAvailable, setIsAvailable] = useState(true);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);

  const load = useCallback(async () => {
    if (!activeContext) return;
    setLoading(true);
    setErrorMsg(null);
    setOfflineMode(false);
    const cacheKey = `products_view_${activeContext.business.id}`;
    try {
      const [snap, ingList] = await Promise.all([
        repo.fetchCatalog(activeContext.business.id),
        canManage ? invRepo.fetchIngredientsList(activeContext.business.id) : Promise.resolve([]),
      ]);
      setCategories(snap.categories);
      setProducts(snap.products);
      setIngredients(ingList);
      void offlineStore.saveCache(cacheKey, {
        categories: snap.categories,
        products: snap.products,
        ingredients: ingList,
      });
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        setOfflineMode(true);
        const cached = await offlineStore
          .loadCache<{ categories: Category[]; products: Product[]; ingredients: IngredientStock[] }>(
            cacheKey
          )
          .catch(() => null);
        if (cached) {
          setCategories(cached.data.categories);
          setProducts(cached.data.products);
          setIngredients(cached.data.ingredients);
        }
      } else {
        setErrorMsg(norm.userMessage);
      }
    } finally {
      setLoading(false);
    }
  }, [activeContext, canManage, repo, invRepo]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const openCreateModal = () => {
    setEditingProduct(null);
    setName('');
    setPriceInput('');
    setCostInput('0.00');
    setSelectedCatId(categories[0]?.id ?? NEW_CAT_SENTINEL);
    setNewCategoryName('');
    setHasHotIced(false);
    setAllowSweetness(false);
    setAllowSubstitute(false);
    setAllowAddons(false);
    setRecipeRows([]);
    setIsAvailable(true);
    setFormError(null);
    setModalOpen(true);
  };

  const openEditModal = async (product: Product) => {
    if (!activeContext) return;
    setEditingProduct(product);
    setName(product.name);
    setPriceInput((product.price / 100).toFixed(2));
    setCostInput('0.00');
    setSelectedCatId(product.categoryId ?? categories[0]?.id ?? NEW_CAT_SENTINEL);
    setNewCategoryName('');
    const servingGrp = product.optionGroups.find((g) => g.name === 'Serving');
    setHasHotIced(Boolean(servingGrp));
    setAllowSweetness(Boolean(product.allowSweetness));
    setAllowSubstitute(Boolean(product.allowSubstitute));
    setAllowAddons(Boolean(product.allowAddons));
    setRecipeRows([]);
    setIsAvailable(product.isAvailable);
    setFormError(null);
    setModalOpen(true);

    try {
      const details = await repo.fetchProductAdminDetails(activeContext.business.id, product.id);
      setCostInput((details.cost / 100).toFixed(2));
      setRecipeRows(
        details.recipe.map((r) => ({ ingredientId: r.ingredientId, qtyInput: String(r.quantity) }))
      );
    } catch {
      // Keep defaults if offline
    }
  };

  const addRecipeIngredient = (ingId: string) => {
    if (recipeRows.some((r) => r.ingredientId === ingId)) return;
    setRecipeRows((prev) => [...prev, { ingredientId: ingId, qtyInput: '1' }]);
  };

  const handleSave = async () => {
    if (!activeContext) return;
    setFormError(null);
    const priceCentavos = parsePesoToCentavos(priceInput);
    const costCentavos = parsePesoToCentavos(costInput.trim() || '0');
    if (!name.trim()) {
      setFormError('Product name is required.');
      return;
    }
    if (priceCentavos === null) {
      setFormError('Enter a valid non-negative price (up to 2 decimals).');
      return;
    }
    if (costCentavos === null) {
      setFormError('Enter a valid non-negative cost to make.');
      return;
    }

    const parsedRecipe: RecipeLine[] = [];
    for (const row of recipeRows) {
      const q = Number.parseFloat(row.qtyInput);
      if (!Number.isFinite(q) || q <= 0) {
        setFormError('Every ingredient quantity must be greater than 0.');
        return;
      }
      parsedRecipe.push({ ingredientId: row.ingredientId, quantity: q });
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

      if (!resolvedCatId) {
        setFormError('Please select or create a category.');
        setBusy(false);
        return;
      }

      await repo.saveProductWithOptions(activeContext.business.id, {
        productId: editingProduct?.id,
        categoryId: resolvedCatId,
        name: name.trim(),
        price: priceCentavos,
        cost: costCentavos,
        isAvailable,
        hasHotIced,
        allowSweetness,
        allowSubstitute,
        allowAddons,
        addons: [],
        recipe: parsedRecipe,
      });
      setModalOpen(false);
      invalidateCatalogCache(activeContext.business.id);
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteProduct = (product: Product) => {
    if (!activeContext) return;
    confirmDestructive(
      `Delete ${product.name}?`,
      'This removes the product from the menu while preserving historical order records.',
      'Delete',
      async () => {
        setBusy(true);
        try {
          await repo.archiveProduct(activeContext.business.id, product.id, product.categoryId);
          setModalOpen(false);
          invalidateCatalogCache(activeContext.business.id);
          await load();
        } catch (e) {
          setFormError(normalizeError(e).userMessage);
        } finally {
          setBusy(false);
        }
      }
    );
  };

  const categoryNameById = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of categories) m.set(c.id, c.name);
    return m;
  }, [categories]);

  const ingredientById = useMemo(() => {
    const m = new Map<string, IngredientStock>();
    for (const i of ingredients) m.set(i.id, i);
    return m;
  }, [ingredients]);

  const currency = activeContext?.business.currency ?? 'PHP';

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Products</Text>
        {canManage ? <Button label="+ Add Product" onPress={openCreateModal} /> : null}
      </View>

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}
      {offlineMode ? (
        <Banner message="Offline mode — showing cached products (read-only)." tone="warning" />
      ) : null}

      <FlatList
        data={products}
        keyExtractor={(p) => p.id}
        refreshing={loading}
        onRefresh={load}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={5}
        removeClippedSubviews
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
                <Button label="Edit" variant="secondary" onPress={() => void openEditModal(item)} />
              ) : null}
            </View>
          </Card>
        )}
      />

      <Modal visible={modalOpen} animationType="slide" transparent onRequestClose={() => setModalOpen(false)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setModalOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: theme.spacing.md }}>
                <Text style={[styles.modalTitle, { marginBottom: 0 }]}>
                  {editingProduct ? 'Edit Product' : 'New Product'}
                </Text>
                {editingProduct ? (
                  <Pressable onPress={() => confirmDeleteProduct(editingProduct)} disabled={busy}>
                    <Text style={{ fontSize: 13, fontWeight: '700', color: theme.colors.danger }}>
                      Delete
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              {formError ? <Banner message={formError} tone="danger" /> : null}

              <TextField
                label="Product Name"
                value={name}
                onChangeText={setName}
                placeholder="e.g. Iced Spanish Latte"
              />
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <View style={{ flex: 1 }}>
                  <TextField
                    label={`Selling Price (${currency})`}
                    value={priceInput}
                    onChangeText={setPriceInput}
                    placeholder="120.00"
                    keyboardType="decimal-pad"
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <TextField
                    label={`Cost to Make (${currency})`}
                    value={costInput}
                    onChangeText={setCostInput}
                    placeholder="45.00"
                    keyboardType="decimal-pad"
                  />
                </View>
              </View>

              <Text style={styles.fieldLabel}>Category</Text>
              <View style={styles.catGrid}>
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
                <Text style={styles.switchLabel}>Enable Sweetness Options</Text>
                <Switch value={allowSweetness} onValueChange={setAllowSweetness} />
              </View>
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Enable Milk / Substitute Options</Text>
                <Switch value={allowSubstitute} onValueChange={setAllowSubstitute} />
              </View>
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>Enable Extras / Add-ons</Text>
                <Switch value={allowAddons} onValueChange={setAllowAddons} />
              </View>

              {/* Drink Composition / Recipe Ingredients */}
              <Text style={styles.fieldLabel}>Drink Composition (Deducted from Inventory)</Text>
              {ingredients.length === 0 ? (
                <Text style={[styles.prodMeta, { marginBottom: theme.spacing.md }]}>
                  Add ingredients in the Inventory tab first to link a recipe.
                </Text>
              ) : (
                <View style={styles.catGrid}>
                  {ingredients.map((ing) => {
                    const added = recipeRows.some((r) => r.ingredientId === ing.id);
                    return (
                      <Pressable
                        key={ing.id}
                        onPress={() => addRecipeIngredient(ing.id)}
                        style={[styles.chip, added && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, added && styles.chipTextActive]}>
                          + {ing.name} ({ing.unit})
                        </Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}

              {recipeRows.map((row) => {
                const ing = ingredientById.get(row.ingredientId);
                return (
                  <View
                    key={row.ingredientId}
                    style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-end', marginBottom: 6 }}
                  >
                    <View style={{ flex: 1 }}>
                      <TextField
                        label={`${ing?.name ?? 'Ingredient'} (${ing?.unit ?? ''})`}
                        value={row.qtyInput}
                        onChangeText={(txt) =>
                          setRecipeRows((prev) =>
                            prev.map((r) =>
                              r.ingredientId === row.ingredientId ? { ...r, qtyInput: txt } : r
                            )
                          )
                        }
                        keyboardType="decimal-pad"
                      />
                    </View>
                    <Button
                      label="×"
                      variant="secondary"
                      onPress={() =>
                        setRecipeRows((prev) =>
                          prev.filter((r) => r.ingredientId !== row.ingredientId)
                        )
                      }
                      style={{ marginBottom: theme.spacing.md }}
                    />
                  </View>
                );
              })}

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
  empty: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  modalCard: { width: '100%', maxWidth: 460, maxHeight: '92%' },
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
