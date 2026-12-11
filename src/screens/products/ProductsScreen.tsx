import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { parsePesoToCentavos } from '../../domain/money';
import { Category, Product } from '../../domain/entities/types';
import { formatCentavos } from '../../domain/services/CartService';
import { SupabaseCatalogRepository } from '../../infrastructure/repositories/CatalogRepository';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

export function ProductsScreen() {
  const { activeContext, hasPermission } = useAuth();
  const repo = useMemo(() => new SupabaseCatalogRepository(getSupabaseClient()), []);
  const canManage = hasPermission('products.manage');

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [addOpen, setAddOpen] = useState(false);
  const [name, setName] = useState('');
  const [priceInput, setPriceInput] = useState('');
  const [categoryName, setCategoryName] = useState('');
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

  const handleCreate = async () => {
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
      let catId: string | null = null;
      if (categoryName.trim()) {
        const existing = categories.find(
          (c) => c.name.toLowerCase() === categoryName.trim().toLowerCase()
        );
        if (existing) {
          catId = existing.id;
        } else {
          const created = await repo.createCategory(activeContext.business.id, categoryName.trim());
          catId = created.id;
        }
      }
      await repo.createProduct(activeContext.business.id, {
        categoryId: catId,
        name: name.trim(),
        price: priceCentavos,
      });
      setAddOpen(false);
      setName('');
      setPriceInput('');
      setCategoryName('');
      await load();
    } catch (e) {
      setFormError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleArchive = async (productId: string) => {
    if (!activeContext) return;
    try {
      await repo.archiveProduct(activeContext.business.id, productId);
      await load();
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    }
  };

  const currency = activeContext?.business.currency ?? 'PHP';

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Products</Text>
        {canManage ? <Button label="+ Add Product" onPress={() => setAddOpen(true)} /> : null}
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
                <Text style={styles.prodPrice}>{formatCentavos(item.price, currency)}</Text>
              </View>
              {canManage ? (
                <Button
                  label="Archive"
                  variant="secondary"
                  onPress={() => handleArchive(item.id)}
                />
              ) : null}
            </View>
          </Card>
        )}
      />

      <Modal visible={addOpen} animationType="slide" transparent>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>New Product</Text>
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
              <TextField
                label="Category (optional)"
                value={categoryName}
                onChangeText={setCategoryName}
                placeholder="e.g. Coffee"
              />
              <View style={styles.actions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setAddOpen(false)}
                  style={{ flex: 1 }}
                />
                <Button label="Save" onPress={handleCreate} loading={busy} style={{ flex: 1 }} />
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
  prodPrice: { fontSize: 14, fontWeight: '700', color: theme.colors.accent, marginTop: 4 },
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
