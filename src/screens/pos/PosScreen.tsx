import React, { useCallback, useEffect, useMemo, useState } from 'react';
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
  TextInput,
  useWindowDimensions,
  View,
} from 'react-native';
import * as Crypto from 'expo-crypto';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { Centavos } from '../../domain/money';
import {
  AddonIngredient,
  Category,
  OrderReceipt,
  PaymentMethod,
  Product,
  SubstituteIngredient,
} from '../../domain/entities/types';
import { CashPayment } from '../../domain/pricing';
import { CartItem, CartService, formatCentavos } from '../../domain/services/CartService';
import { canQueueOffline } from '../../domain/services/OutboxPolicy';
import { SupabaseCatalogRepository } from '../../infrastructure/repositories/CatalogRepository';
import { CreateOrderInput, SupabaseOrderRepository } from '../../infrastructure/repositories/OrderRepository';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import {
  isCatalogFresh,
  markCatalogFresh,
  syncPendingOutbox,
} from '../../infrastructure/storage/outboxSync';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';
import { PosCustomModal } from './PosCustomModal';
import { PosPaymentModal } from './PosPaymentModal';

export function PosScreen() {
  const { width } = useWindowDimensions();
  const isTablet = width >= 768;
  const { activeContext, activeBranch, hasPermission } = useAuth();

  const db = useMemo(() => getSupabaseClient(), []);
  const catalogRepo = useMemo(() => new SupabaseCatalogRepository(db), [db]);
  const orderRepo = useMemo(() => new SupabaseOrderRepository(db), [db]);

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [substitutes, setSubstitutes] = useState<SubstituteIngredient[]>([]);
  const [addons, setAddons] = useState<AddonIngredient[]>([]);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [offlineBanner, setOfflineBanner] = useState<string | null>(null);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const cart = useMemo(
    () =>
      new CartService({
        taxBasisPoints: activeContext?.business.taxBasisPoints ?? 0,
        taxInclusive: activeContext?.business.taxInclusive ?? true,
        serviceChargeBasisPoints: activeContext?.business.serviceChargeBasisPoints ?? 0,
      }),
    [
      activeContext?.business.taxBasisPoints,
      activeContext?.business.taxInclusive,
      activeContext?.business.serviceChargeBasisPoints,
    ]
  );
  const [cartTick, setCartTick] = useState(0);
  const [orderNotes, setOrderNotes] = useState('');
  const [discountItem, setDiscountItem] = useState<CartItem | null>(null);
  const [itemDiscPct, setItemDiscPct] = useState('');
  const [itemDiscError, setItemDiscError] = useState<string | null>(null);

  // Modals
  const [customizing, setCustomizing] = useState<Product | null>(null);
  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<OrderReceipt | null>(null);

  const refreshPending = useCallback(async () => {
    if (!activeContext) return;
    try {
      const list = await offlineStore.listPendingOrders(activeContext.business.id);
      setPendingCount(list.length);
    } catch {
      // Ignore SQLite read error in non-native test environments
    }
  }, [activeContext]);

  const syncOutbox = useCallback(async () => {
    if (!activeContext || syncing) return;
    setSyncing(true);
    setErrorMsg(null);
    try {
      const res = await syncPendingOutbox({
        businessId: activeContext.business.id,
        includeFailed: true,
        orderRepo,
      });
      if (res.failed > 0) {
        setErrorMsg(`${res.failed} offline order(s) failed to sync. Check Orders tab.`);
      } else if (!res.skippedDueToLock) {
        setOfflineBanner(null);
      }
      await refreshPending();
    } finally {
      setSyncing(false);
    }
  }, [activeContext, orderRepo, refreshPending, syncing]);

  const loadCatalog = useCallback(async (force = false) => {
    if (!activeContext) return;
    setErrorMsg(null);
    setOfflineBanner(null);

    let hasCached = false;
    try {
      const cached = await offlineStore.loadCatalog(activeContext.business.id);
      if (cached) {
        setCategories(cached.snapshot.categories);
        setProducts(cached.snapshot.products);
        setSubstitutes(cached.snapshot.substitutes ?? []);
        setAddons(cached.snapshot.addons ?? []);
        setLoading(false);
        hasCached = true;
      }
    } catch {
      // Ignore cache read error
    }

    if (!force && hasCached && isCatalogFresh(activeContext.business.id, 60_000)) {
      return;
    }

    if (!hasCached) setLoading(true);
    try {
      const snap = await catalogRepo.fetchCatalog(activeContext.business.id);
      setCategories(snap.categories);
      setProducts(snap.products);
      setSubstitutes(snap.substitutes);
      setAddons(snap.addons ?? []);
      await offlineStore.saveCatalog(activeContext.business.id, snap);
      markCatalogFresh(activeContext.business.id);
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR' && hasCached) {
        setOfflineBanner('Offline mode — showing cached menu. Orders will queue locally and auto-sync.');
        return;
      }
      setErrorMsg(norm.userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeContext, catalogRepo]);

  useFocusEffect(
    useCallback(() => {
      void loadCatalog();
      void refreshPending();
      if (pendingCount === 0) return undefined;
      const t = setInterval(() => {
        void refreshPending();
      }, 5_000);
      return () => clearInterval(t);
    }, [loadCatalog, refreshPending, pendingCount])
  );

  // HIGH-001: clear cart and checkout state when switching business or branch
  useEffect(() => {
    cart.clear();
    setDiscountItem(null);
    setOrderNotes('');
    setIdempotencyKey(null);
    setCustomizing(null);
    setCartOpen(false);
    setCheckoutOpen(false);
    setReceipt(null);
    setCartTick((t) => t + 1);
  }, [cart, activeContext?.business.id, activeBranch?.id]);

  const activeCategories = useMemo(() => {
    const usedIds = new Set(products.map((p) => p.categoryId).filter(Boolean));
    return categories.filter((c) => usedIds.has(c.id));
  }, [categories, products]);

  useEffect(() => {
    if (selectedCategoryId && !activeCategories.some((c) => c.id === selectedCategoryId)) {
      setSelectedCategoryId(null);
    }
  }, [activeCategories, selectedCategoryId]);

  const extraCatalogItems = useMemo(() => {
    const extraCatIds = new Set(
      categories
        .filter((c) => ['extras', 'add-ons', 'addons'].includes(c.name.trim().toLowerCase()))
        .map((c) => c.id)
    );
    return products.filter((p) => p.isAvailable && p.categoryId && extraCatIds.has(p.categoryId));
  }, [categories, products]);

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategoryId && p.categoryId !== selectedCategoryId) return false;
      if (q && !p.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, selectedCategoryId, search]);

  const totals = useMemo(() => {
    void cartTick;
    return cart.totals();
  }, [cart, cartTick]);

  const currency = activeContext?.business.currency ?? 'PHP';

  const bumpCart = () => {
    setCartTick((t) => t + 1);
    setIdempotencyKey(null);
  };

  const handleProductPress = (product: Product) => {
    if (!product.isAvailable) return;
    const hasCustomOptions =
      product.optionGroups.length > 0 ||
      Boolean(product.allowSweetness) ||
      (Boolean(product.allowSubstitute) && substitutes.length > 0) ||
      (Boolean(product.allowAddons) && addons.length > 0);
    if (!hasCustomOptions) {
      cart.addItem(product, [], 1);
      bumpCart();
      return;
    }
    setCustomizing(product);
  };

  const openItemDiscount = (item: CartItem) => {
    if (!hasPermission('discounts.apply')) return;
    setDiscountItem(item);
    setItemDiscPct(item.discountBps ? String(item.discountBps / 100) : '');
    setItemDiscError(null);
  };

  const saveItemDiscount = () => {
    if (!discountItem) return;
    const raw = itemDiscPct.trim();
    if (!raw) {
      cart.setItemDiscount(discountItem.key, 0);
      bumpCart();
      setDiscountItem(null);
      return;
    }
    const pct = Number.parseFloat(raw);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      setItemDiscError('Enter a percentage between 0 and 100.');
      return;
    }
    cart.setItemDiscount(discountItem.key, Math.round(pct * 100));
    bumpCart();
    setDiscountItem(null);
  };

  const openCheckout = () => {
    if (cart.itemCount() === 0) return;
    if (!idempotencyKey) setIdempotencyKey(Crypto.randomUUID());
    setPayError(null);
    setCartOpen(false);
    setCheckoutOpen(true);
  };

  const submitOrder = async (payment: {
    method: PaymentMethod;
    tendered?: Centavos;
    reference?: string;
  }) => {
    if (!activeBranch || !idempotencyKey) return;
    setPayError(null);
    setSubmitting(true);

    const orderInput: CreateOrderInput = {
      branchId: activeBranch.id,
      idempotencyKey,
      items: cart.getItems().map((i) => ({
        productId: i.product.id,
        choiceIds: i.choices.map((c) => c.id),
        ...(i.substitute ? { substituteIngredientId: i.substitute.id } : {}),
        ...(i.addons && i.addons.length > 0 ? { addonIngredientIds: i.addons.map((a) => a.id) } : {}),
        ...(i.discountBps ? { discountBps: i.discountBps } : {}),
        quantity: i.quantity,
        note: i.note,
      })),
      payment:
        payment.method === 'cash'
          ? { method: 'cash', tendered: payment.tendered ?? 0 }
          : { method: payment.method, reference: payment.reference ?? '' },
      notes: orderNotes.trim() || undefined,
      createdAt: new Date().toISOString(),
    };

    try {
      if (pendingCount > 0 && activeContext) {
        await syncPendingOutbox({
          businessId: activeContext.business.id,
          includeFailed: false,
          orderRepo,
        });
      }
      const res = await orderRepo.createOrder(orderInput);

      cart.clear();
      setOrderNotes('');
      setIdempotencyKey(null);
      setCartTick((t) => t + 1);
      setCheckoutOpen(false);
      setReceipt(res);
      if (pendingCount > 0) void refreshPending();
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR' && canQueueOffline(payment.method) && activeContext) {
        try {
          await offlineStore.enqueueOrder(activeContext.business.id, orderInput, totals.total);
          const changeDue =
            payment.method === 'cash'
              ? CashPayment.change(totals.total, payment.tendered ?? totals.total)
              : 0;
          const refLabel = payment.reference ?? '';
          cart.clear();
          setOrderNotes('');
          setIdempotencyKey(null);
          setCartTick((t) => t + 1);
          setCheckoutOpen(false);
          await refreshPending();
          setOfflineBanner(
            payment.method === 'cash'
              ? `Saved locally (pending sync). Change due: ${formatCentavos(changeDue, currency)}`
              : `Saved locally (pending sync). Ref: ${refLabel}`
          );
        } catch (storageErr) {
          setPayError(
            storageErr instanceof Error
              ? storageErr.message
              : 'Offline and unable to save locally. Please try again.'
          );
        }
      } else {
        setPayError(norm.userMessage);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const renderCartContent = () => (
    <View style={styles.cartContainer}>
      <View style={styles.cartHeader}>
        <Text style={styles.sectionTitle}>Current Order ({cart.itemCount()})</Text>
        {cart.itemCount() > 0 ? (
          <Pressable
            onPress={() => {
              cart.clear();
              setOrderNotes('');
              bumpCart();
            }}
          >
            <Text style={styles.clearLink}>Clear</Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView style={{ flex: 1 }}>
        {cart.getItems().length === 0 ? (
          <Text style={styles.emptyText}>Tap a product to start an order.</Text>
        ) : (
          cart.getItems().map((item) => (
            <View key={item.key} style={styles.cartRow}>
              <Pressable style={{ flex: 1 }} onPress={() => openItemDiscount(item)}>
                <Text style={styles.cartItemName}>{item.product.name}</Text>
                {item.choices.length > 0 || item.substitute || (item.addons && item.addons.length > 0) ? (
                  <Text style={styles.cartItemMeta}>
                    {[
                      ...item.choices.map((c) => c.name),
                      ...(item.substitute ? [`Sub ${item.substitute.name}`] : []),
                      ...(item.addons ?? []).map((a) => `Extra ${a.name}`),
                    ].join(', ')}
                  </Text>
                ) : null}
                {item.discountBps && item.discountBps > 0 ? (
                  <Text style={[styles.cartItemMeta, { color: theme.colors.accent, fontWeight: '700' }]}>
                    {item.discountBps / 100}% Off
                  </Text>
                ) : hasPermission('discounts.apply') ? (
                  <Text style={[styles.cartItemMeta, { color: theme.colors.accent }]}>
                    Tap to add % discount
                  </Text>
                ) : null}
                {item.note ? <Text style={styles.cartItemMeta}>Note: {item.note}</Text> : null}
              </Pressable>
              <View style={styles.qtyControls}>
                <Pressable
                  style={styles.qtyBtn}
                  onPress={() => {
                    cart.updateQuantity(item.key, item.quantity - 1);
                    bumpCart();
                  }}
                >
                  <Text style={styles.qtyBtnText}>-</Text>
                </Pressable>
                <Text style={styles.qtyValue}>{item.quantity}</Text>
                <Pressable
                  style={styles.qtyBtn}
                  onPress={() => {
                    cart.updateQuantity(item.key, item.quantity + 1);
                    bumpCart();
                  }}
                >
                  <Text style={styles.qtyBtnText}>+</Text>
                </Pressable>
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {cart.itemCount() > 0 ? (
        <TextInput
          value={orderNotes}
          onChangeText={setOrderNotes}
          maxLength={500}
          placeholder="Order note"
          placeholderTextColor={theme.colors.textSecondary}
          style={[styles.searchInput, { marginTop: theme.spacing.sm, marginBottom: 0 }]}
        />
      ) : null}

      <View style={styles.totalsBox}>
        <Row label="Subtotal" value={formatCentavos(totals.subtotal, currency)} />
        {totals.discount > 0 ? (
          <Row label="Discount" value={`-${formatCentavos(totals.discount, currency)}`} />
        ) : null}
        {totals.serviceCharge > 0 ? (
          <Row label="Service Charge" value={formatCentavos(totals.serviceCharge, currency)} />
        ) : null}
        {totals.tax > 0 ? (
          <Row
            label={activeContext?.business.taxInclusive ? 'VAT (Incl.)' : 'VAT'}
            value={formatCentavos(totals.tax, currency)}
          />
        ) : null}
        <Row label="Total" value={formatCentavos(totals.total, currency)} bold />
      </View>

      <Button
        label={`Charge ${formatCentavos(totals.total, currency)}`}
        onPress={openCheckout}
        disabled={cart.itemCount() === 0 || !activeBranch}
      />
    </View>
  );

  return (
    <Screen>
      <View style={styles.header}>
        <View>
          <Text style={styles.bizName}>{activeContext?.business.name ?? 'Cafe POS'}</Text>
          <Text style={styles.branchName}>{activeBranch?.name ?? 'No active branch'}</Text>
        </View>
      </View>

      {offlineBanner ? (
        <View style={{ paddingHorizontal: theme.spacing.lg }}>
          <Banner message={offlineBanner} tone="warning" />
        </View>
      ) : null}

      {pendingCount > 0 ? (
        <View style={{ paddingHorizontal: theme.spacing.lg, marginBottom: theme.spacing.sm }}>
          <Button
            label={syncing ? 'Syncing...' : `Sync ${pendingCount} Offline Cash Order(s)`}
            variant="secondary"
            onPress={syncOutbox}
            loading={syncing}
          />
        </View>
      ) : null}

      {errorMsg ? (
        <View style={{ paddingHorizontal: theme.spacing.lg }}>
          <Banner message={errorMsg} tone="danger" />
        </View>
      ) : null}

      <View style={[styles.body, isTablet && styles.bodyTablet]}>
        <View style={styles.catalogPane}>
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search menu..."
            placeholderTextColor={theme.colors.textSecondary}
            style={styles.searchInput}
          />

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.catBar}
            contentContainerStyle={styles.catBarContent}
          >
            <Pressable
              onPress={() => setSelectedCategoryId(null)}
              style={[styles.chip, selectedCategoryId === null && styles.chipActive]}
            >
              <Text style={[styles.chipText, selectedCategoryId === null && styles.chipTextActive]}>
                All
              </Text>
            </Pressable>
            {activeCategories.map((c) => (
              <Pressable
                key={c.id}
                onPress={() => setSelectedCategoryId(c.id)}
                style={[styles.chip, selectedCategoryId === c.id && styles.chipActive]}
              >
                <Text style={[styles.chipText, selectedCategoryId === c.id && styles.chipTextActive]}>
                  {c.name}
                </Text>
              </Pressable>
            ))}
          </ScrollView>

          <FlatList
            data={filteredProducts}
            keyExtractor={(item) => item.id}
            numColumns={isTablet ? 3 : 2}
            key={isTablet ? 'tablet-3' : 'phone-2'}
            refreshing={loading}
            onRefresh={() => loadCatalog(true)}
            initialNumToRender={12}
            maxToRenderPerBatch={12}
            windowSize={5}
            removeClippedSubviews
            columnWrapperStyle={{ gap: theme.spacing.md }}
            contentContainerStyle={{ gap: theme.spacing.md, paddingBottom: 100 }}
            ListEmptyComponent={
              <Text style={styles.emptyText}>
                {loading ? 'Loading menu...' : 'No products found. Add items in the Products tab.'}
              </Text>
            }
            renderItem={({ item }) => (
              <Pressable
                onPress={() => handleProductPress(item)}
                onLongPress={() => item.isAvailable && setCustomizing(item)}
                disabled={!item.isAvailable}
                style={({ pressed }) => [
                  styles.productCard,
                  { maxWidth: isTablet ? '32%' : '48%' },
                  !item.isAvailable && { opacity: 0.45 },
                  pressed && { opacity: 0.85 },
                ]}
              >
                <Text style={styles.productName} numberOfLines={2}>
                  {item.name}
                </Text>
                <Text style={styles.productPrice}>{formatCentavos(item.price, currency)}</Text>
                {!item.isAvailable ? <Text style={styles.soldOut}>Unavailable</Text> : null}
              </Pressable>
            )}
          />
        </View>

        {isTablet ? (
          <View style={styles.cartPane}>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === 'web' ? undefined : 'padding'}
            >
              {renderCartContent()}
            </KeyboardAvoidingView>
          </View>
        ) : null}
      </View>

      {!isTablet && cart.itemCount() > 0 ? (
        <View style={styles.phoneCartBar}>
          <Button
            label={`View Order (${cart.itemCount()}) · ${formatCentavos(totals.total, currency)}`}
            onPress={() => setCartOpen(true)}
          />
        </View>
      ) : null}

      {/* Phone cart sheet */}
      <Modal visible={cartOpen} animationType="slide" onRequestClose={() => setCartOpen(false)}>
        <Screen style={{ padding: theme.spacing.lg }}>
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === 'web' ? undefined : 'padding'}
          >
            <View style={styles.modalTop}>
              <Text style={styles.modalTitle}>Order Summary</Text>
              <Button label="Close" variant="ghost" onPress={() => setCartOpen(false)} />
            </View>
            {renderCartContent()}
          </KeyboardAvoidingView>
        </Screen>
      </Modal>

      {/* Product customization modal */}
      <PosCustomModal
        product={customizing}
        currency={currency}
        substitutes={substitutes}
        addons={addons}
        extraCatalogItems={extraCatalogItems}
        onClose={() => setCustomizing(null)}
        onAddExtraProduct={(extra) => {
          cart.addItem(extra, [], 1);
          bumpCart();
        }}
        onConfirm={({ product, choices, quantity, note, substitute, addons: chosenAddons }) => {
          cart.addItem(product, choices, quantity, note, substitute, chosenAddons);
          bumpCart();
          setCustomizing(null);
        }}
      />

      {/* Payment modal */}
      <PosPaymentModal
        visible={checkoutOpen}
        totalCentavos={totals.total}
        currency={currency}
        submitting={submitting}
        externalError={payError}
        onClose={() => setCheckoutOpen(false)}
        onSubmit={submitOrder}
      />

      {/* Per-Item Discount (%) Modal */}
      <Modal visible={Boolean(discountItem)} animationType="fade" transparent onRequestClose={() => setDiscountItem(null)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDiscountItem(null)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Discount · {discountItem?.product.name}</Text>
              {itemDiscError ? <Banner message={itemDiscError} tone="danger" /> : null}
              <TextField
                label="Discount Percentage (%)"
                value={itemDiscPct}
                onChangeText={setItemDiscPct}
                keyboardType="decimal-pad"
                placeholder="e.g. 20 (leave blank for 0%)"
              />
              <View style={styles.modalActions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setDiscountItem(null)}
                  style={{ flex: 1 }}
                />
                <Button label="Apply" onPress={saveItemDiscount} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Receipt modal */}
      <Modal visible={Boolean(receipt)} animationType="fade" transparent onRequestClose={() => setReceipt(null)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setReceipt(null)} />
          <Card style={styles.modalCard}>
            <Text style={styles.modalTitle}>Order Complete</Text>
            {receipt ? (
              <View style={{ gap: theme.spacing.xs, marginVertical: theme.spacing.md }}>
                <Row label="Receipt #" value={String(receipt.receiptNo)} bold />
                <Row label="Subtotal" value={formatCentavos(receipt.subtotal, currency)} />
                {receipt.discount > 0 ? (
                  <Row label="Discount" value={`-${formatCentavos(receipt.discount, currency)}`} />
                ) : null}
                {receipt.serviceCharge > 0 ? (
                  <Row
                    label="Service Charge"
                    value={formatCentavos(receipt.serviceCharge, currency)}
                  />
                ) : null}
                {receipt.tax > 0 ? (
                  <Row label="VAT" value={formatCentavos(receipt.tax, currency)} />
                ) : null}
                <Row label="Total" value={formatCentavos(receipt.total, currency)} bold />
                <Row label="Tendered" value={formatCentavos(receipt.tendered, currency)} />
                <Row label="Change" value={formatCentavos(receipt.change, currency)} bold />
              </View>
            ) : null}
            <Button label="New Order" onPress={() => setReceipt(null)} />
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}

function Row({ label, value, bold = false }: { label: string; value: string; bold?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={[styles.rowLabel, bold && styles.rowBold]}>{label}</Text>
      <Text style={[styles.rowVal, bold && styles.rowBold]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: theme.spacing.lg,
    paddingVertical: theme.spacing.md,
  },
  bizName: { fontSize: 20, fontWeight: '700', color: theme.colors.primary },
  branchName: { fontSize: 13, color: theme.colors.textSecondary },
  body: { flex: 1, paddingHorizontal: theme.spacing.lg },
  bodyTablet: { flexDirection: 'row', gap: theme.spacing.lg },
  catalogPane: { flex: 1 },
  cartPane: {
    width: 340,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: theme.spacing.lg,
    marginBottom: theme.spacing.lg,
  },
  searchInput: {
    minHeight: 44,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.radii.md,
    paddingHorizontal: theme.spacing.md,
    marginBottom: theme.spacing.sm,
    color: theme.colors.textPrimary,
  },
  catBar: { flexGrow: 0, flexShrink: 0, minHeight: 40, marginBottom: theme.spacing.md },
  catBarContent: { alignItems: 'center', paddingVertical: 2 },
  chip: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs + 2,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: theme.colors.border,
    marginRight: theme.spacing.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipActive: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipText: { fontSize: 12, fontWeight: '600', color: theme.colors.textPrimary },
  chipTextActive: { color: theme.colors.textInverse },
  productCard: {
    flex: 1,
    minHeight: 96,
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radii.md,
    borderWidth: 1,
    borderColor: theme.colors.border,
    padding: theme.spacing.md,
    justifyContent: 'space-between',
  },
  productName: { fontSize: 15, fontWeight: '600', color: theme.colors.textPrimary },
  productPrice: { fontSize: 14, fontWeight: '700', color: theme.colors.accent, marginTop: 8 },
  soldOut: { fontSize: 11, color: theme.colors.danger, marginTop: 4 },
  emptyText: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
  phoneCartBar: {
    position: 'absolute',
    left: theme.spacing.lg,
    right: theme.spacing.lg,
    bottom: theme.spacing.lg,
  },
  cartContainer: { flex: 1 },
  cartHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  sectionTitle: { fontSize: 17, fontWeight: '700', color: theme.colors.primary },
  clearLink: { fontSize: 13, fontWeight: '600', color: theme.colors.danger },
  cartRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: theme.spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  cartItemName: { fontSize: 14, fontWeight: '600', color: theme.colors.textPrimary },
  cartItemMeta: { fontSize: 12, color: theme.colors.textSecondary },
  qtyControls: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  qtyBtn: {
    width: 34,
    height: 34,
    borderRadius: theme.radii.sm,
    backgroundColor: theme.colors.surfaceMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qtyBtnText: { fontSize: 18, fontWeight: '700', color: theme.colors.primary },
  qtyValue: { minWidth: 20, textAlign: 'center', fontWeight: '700' },
  totalsBox: {
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    paddingTop: theme.spacing.md,
    marginVertical: theme.spacing.md,
    gap: 4,
  },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  rowLabel: { fontSize: 14, color: theme.colors.textSecondary },
  rowVal: { fontSize: 14, color: theme.colors.textPrimary },
  rowBold: { fontSize: 16, fontWeight: '700', color: theme.colors.primary },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  modalCard: { width: '100%', maxWidth: 460 },
  modalTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: theme.spacing.md,
  },
  modalTitle: {
    fontSize: 19,
    fontWeight: '700',
    color: theme.colors.primary,
    marginBottom: theme.spacing.md,
  },
  groupTitle: { fontSize: 14, fontWeight: '600', color: theme.colors.textPrimary, marginBottom: 6 },
  choiceWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  qtyRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: theme.spacing.sm,
  },
  changeText: {
    fontSize: 16,
    fontWeight: '700',
    color: theme.colors.primary,
    marginTop: theme.spacing.md,
  },
  modalActions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.lg },
});
