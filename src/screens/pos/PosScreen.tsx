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
import { parsePesoToCentavos } from '../../domain/money';
import {
  AddonIngredient,
  Category,
  OptionChoice,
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
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

const PAYMENT_METHODS: Array<{ key: PaymentMethod; label: string }> = [
  { key: 'cash', label: 'Cash' },
  { key: 'gcash', label: 'GCash (Manual)' },
  { key: 'maya', label: 'Maya (Manual)' },
  { key: 'card_external', label: 'Card Terminal' },
];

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
  const [chosenIds, setChosenIds] = useState<Set<string>>(new Set());
  const [selectedSub, setSelectedSub] = useState<SubstituteIngredient | 'regular' | null>(null);
  const [selectedAddons, setSelectedAddons] = useState<AddonIngredient[]>([]);
  const [iceLevel, setIceLevel] = useState<'Normal Ice' | 'Less Ice' | null>(null);
  const [sweetLevel, setSweetLevel] = useState<'Normal Sweet' | 'Less Sweet' | null>(null);
  const [itemQty, setItemQty] = useState(1);
  const [itemNote, setItemNote] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  const [cartOpen, setCartOpen] = useState(false);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState<string | null>(null);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [tenderedInput, setTenderedInput] = useState('');
  const [refInput, setRefInput] = useState('');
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
    let failedCount = 0;
    try {
      const list = await offlineStore.listPendingOrders(activeContext.business.id);
      for (const item of list) {
        await offlineStore.setStatus(item.idempotencyKey, 'syncing', null);
        try {
          await orderRepo.createOrder({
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
        setErrorMsg(`${failedCount} offline order(s) failed to sync. Check Orders tab.`);
      } else {
        setOfflineBanner(null);
      }
      await refreshPending();
    } finally {
      setSyncing(false);
    }
  }, [activeContext, orderRepo, refreshPending, syncing]);

  const loadCatalog = useCallback(async () => {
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

    if (!hasCached) setLoading(true);
    try {
      const snap = await catalogRepo.fetchCatalog(activeContext.business.id);
      setCategories(snap.categories);
      setProducts(snap.products);
      setSubstitutes(snap.substitutes);
      setAddons(snap.addons ?? []);
      await offlineStore.saveCatalog(activeContext.business.id, snap);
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
    }, [loadCatalog, refreshPending])
  );

  useEffect(() => {
    if (pendingCount === 0) return;
    const t = setInterval(() => {
      void refreshPending();
    }, 5_000);
    return () => clearInterval(t);
  }, [pendingCount, refreshPending]);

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

  const openCustomizeModal = (product: Product) => {
    setChosenIds(new Set());
    setSelectedSub(null);
    setSelectedAddons([]);
    setIceLevel(null);
    setSweetLevel(null);
    setItemQty(1);
    setItemNote('');
    setCustomError(null);
    setCustomizing(product);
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
    openCustomizeModal(product);
  };

  const toggleAddon = (addon: AddonIngredient) => {
    setSelectedAddons((prev) =>
      prev.some((a) => a.id === addon.id) ? prev.filter((a) => a.id !== addon.id) : [...prev, addon]
    );
  };

  const toggleChoice = (groupId: string, choiceId: string, isMulti: boolean) => {
    if (!customizing) return;
    const next = new Set(chosenIds);
    if (isMulti) {
      if (next.has(choiceId)) next.delete(choiceId);
      else next.add(choiceId);
    } else {
      const group = customizing.optionGroups.find((g) => g.id === groupId);
      for (const c of group?.choices ?? []) next.delete(c.id);
      next.add(choiceId);
    }
    setChosenIds(next);
  };

  const isIcedSelected = useMemo(() => {
    if (!customizing) return false;
    const serving = customizing.optionGroups.find((g) => g.name === 'Serving');
    if (!serving) return false;
    return serving.choices.some((c) => chosenIds.has(c.id) && c.name.toLowerCase() === 'iced');
  }, [customizing, chosenIds]);

  const confirmCustomItem = () => {
    if (!customizing) return;
    const selected: OptionChoice[] = [];
    for (const g of customizing.optionGroups) {
      for (const c of g.choices) {
        if (chosenIds.has(c.id)) selected.push(c);
      }
    }
    const noteParts: string[] = [];
    if (isIcedSelected && iceLevel === 'Less Ice') noteParts.push('Less Ice');
    if (sweetLevel === 'Less Sweet') noteParts.push('Less Sweet');
    if (itemNote.trim()) noteParts.push(itemNote.trim());
    try {
      const subObj = selectedSub && selectedSub !== 'regular' ? selectedSub : undefined;
      cart.addItem(customizing, selected, itemQty, noteParts.join(', '), subObj, selectedAddons);
      bumpCart();
      setCustomizing(null);
    } catch (e) {
      setCustomError(e instanceof Error ? e.message : 'Invalid selection');
    }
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
    setPayMethod('cash');
    setTenderedInput((totals.total / 100).toFixed(2));
    setRefInput('');
    setPayError(null);
    setCartOpen(false);
    setCheckoutOpen(true);
  };

  const tenderedCentavos = useMemo(() => {
    return parsePesoToCentavos(tenderedInput);
  }, [tenderedInput]);

  const computedChange = useMemo(() => {
    if (payMethod !== 'cash') return 0;
    if (tenderedCentavos === null) return null;
    try {
      return CashPayment.change(totals.total, tenderedCentavos);
    } catch {
      return null;
    }
  }, [payMethod, totals.total, tenderedCentavos]);

  const submitOrder = async () => {
    if (!activeBranch || !idempotencyKey) return;
    setPayError(null);

    if (payMethod === 'cash' && (tenderedCentavos === null || computedChange === null)) {
      setPayError('Enter a valid cash amount at least equal to the order total.');
      return;
    }
    if (payMethod !== 'cash' && !refInput.trim()) {
      setPayError('Enter the payment reference number.');
      return;
    }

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
        payMethod === 'cash'
          ? { method: 'cash', tendered: tenderedCentavos ?? 0 }
          : { method: payMethod, reference: refInput.trim() },
      notes: orderNotes.trim() || undefined,
      createdAt: new Date().toISOString(),
    };

    try {
      const res = await orderRepo.createOrder(orderInput);

      cart.clear();
      setOrderNotes('');
      setIdempotencyKey(null);
      setCartTick((t) => t + 1);
      setCheckoutOpen(false);
      setReceipt(res);
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR' && canQueueOffline(payMethod) && activeContext) {
        try {
          await offlineStore.enqueueOrder(activeContext.business.id, orderInput, totals.total);
          const changeDue = computedChange ?? 0;
          const refLabel = refInput.trim();
          cart.clear();
          setOrderNotes('');
          setIdempotencyKey(null);
          setCartTick((t) => t + 1);
          setCheckoutOpen(false);
          await refreshPending();
          setOfflineBanner(
            payMethod === 'cash'
              ? `Saved locally (pending sync). Change due: ${formatCentavos(changeDue, currency)}`
              : `Saved locally (pending sync). Ref: ${refLabel}`
          );
        } catch {
          setPayError('Offline and unable to save locally. Please try again.');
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
            onRefresh={loadCatalog}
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
                onLongPress={() => item.isAvailable && openCustomizeModal(item)}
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
      <Modal visible={Boolean(customizing)} animationType="slide" transparent onRequestClose={() => setCustomizing(null)}>
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setCustomizing(null)} />
          <Card style={{ ...styles.modalCard, maxHeight: '92%' }}>
            <Text style={styles.modalTitle}>{customizing?.name}</Text>
            {customError ? <Banner message={customError} tone="danger" /> : null}
            <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled">
              {customizing?.optionGroups.map((grp) => (
                <View key={grp.id} style={{ marginBottom: theme.spacing.md }}>
                  <Text style={styles.groupTitle}>
                    {grp.name} {grp.isRequired ? '(Required)' : ''}
                  </Text>
                  <View style={styles.choiceWrap}>
                    {grp.choices.map((c) => {
                      const active = chosenIds.has(c.id);
                      return (
                        <Pressable
                          key={c.id}
                          onPress={() => toggleChoice(grp.id, c.id, grp.isMulti)}
                          style={[styles.chip, active && styles.chipActive]}
                        >
                          <Text style={[styles.chipText, active && styles.chipTextActive]}>
                            {c.name}
                            {c.priceDelta > 0 ? ` +${formatCentavos(c.priceDelta, currency)}` : ''}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ))}
              {isIcedSelected ? (
                <View style={{ marginBottom: theme.spacing.md }}>
                  <Text style={styles.groupTitle}>Ice Level</Text>
                  <View style={styles.choiceWrap}>
                    {(['Normal Ice', 'Less Ice'] as const).map((lvl) => (
                      <Pressable
                        key={lvl}
                        onPress={() => setIceLevel(lvl)}
                        style={[styles.chip, iceLevel === lvl && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, iceLevel === lvl && styles.chipTextActive]}>
                          {lvl}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              {customizing?.allowSweetness ? (
                <View style={{ marginBottom: theme.spacing.md }}>
                  <Text style={styles.groupTitle}>Sweetness</Text>
                  <View style={styles.choiceWrap}>
                    {(['Normal Sweet', 'Less Sweet'] as const).map((lvl) => (
                      <Pressable
                        key={lvl}
                        onPress={() => setSweetLevel(lvl)}
                        style={[styles.chip, sweetLevel === lvl && styles.chipActive]}
                      >
                        <Text style={[styles.chipText, sweetLevel === lvl && styles.chipTextActive]}>
                          {lvl}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              {customizing?.allowSubstitute && substitutes.length > 0 ? (
                <View style={{ marginBottom: theme.spacing.md }}>
                  <Text style={styles.groupTitle}>Milk / Substitute</Text>
                  <View style={styles.choiceWrap}>
                    <Pressable
                      onPress={() => setSelectedSub('regular')}
                      style={[styles.chip, selectedSub === 'regular' && styles.chipActive]}
                    >
                      <Text style={[styles.chipText, selectedSub === 'regular' && styles.chipTextActive]}>
                        Regular
                      </Text>
                    </Pressable>
                    {substitutes.map((s) => {
                      const active = selectedSub !== 'regular' && selectedSub?.id === s.id;
                      return (
                        <Pressable
                          key={s.id}
                          onPress={() => setSelectedSub(s)}
                          style={[styles.chip, active && styles.chipActive]}
                        >
                          <Text style={[styles.chipText, active && styles.chipTextActive]}>
                            Sub {s.name} (+{formatCentavos(s.substitutePrice, currency)})
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {customizing?.allowAddons && addons.length > 0 ? (
                <View style={{ marginBottom: theme.spacing.md }}>
                  <Text style={styles.groupTitle}>Extras / Add-ons</Text>
                  <View style={styles.choiceWrap}>
                    {addons.map((a) => {
                      const active = selectedAddons.some((sa) => sa.id === a.id);
                      return (
                        <Pressable
                          key={a.id}
                          onPress={() => toggleAddon(a)}
                          style={[styles.chip, active && styles.chipActive]}
                        >
                          <Text style={[styles.chipText, active && styles.chipTextActive]}>
                            + Extra {a.name} (+{formatCentavos(a.addonPrice, currency)})
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <TextField
                label="Item Note (optional)"
                value={itemNote}
                onChangeText={setItemNote}
                placeholder=""
              />
              {extraCatalogItems.length > 0 ? (
                <View style={{ marginBottom: theme.spacing.md }}>
                  <Text style={styles.groupTitle}>Extras / Add-ons (Tap to add to order)</Text>
                  <View style={styles.choiceWrap}>
                    {extraCatalogItems.map((extra) => (
                      <Pressable
                        key={extra.id}
                        onPress={() => {
                          cart.addItem(extra, [], 1);
                          bumpCart();
                        }}
                        style={styles.chip}
                      >
                        <Text style={styles.chipText}>
                          + {extra.name} ({formatCentavos(extra.price, currency)})
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}
              <View style={styles.qtyRow}>
                <Text style={styles.groupTitle}>Quantity</Text>
                <View style={styles.qtyControls}>
                  <Pressable
                    style={styles.qtyBtn}
                    onPress={() => setItemQty((q) => Math.max(1, q - 1))}
                  >
                    <Text style={styles.qtyBtnText}>-</Text>
                  </Pressable>
                  <Text style={styles.qtyValue}>{itemQty}</Text>
                  <Pressable style={styles.qtyBtn} onPress={() => setItemQty((q) => q + 1)}>
                    <Text style={styles.qtyBtnText}>+</Text>
                  </Pressable>
                </View>
              </View>
            </ScrollView>
            <View style={styles.modalActions}>
              <Button
                label="Cancel"
                variant="secondary"
                onPress={() => setCustomizing(null)}
                style={{ flex: 1 }}
              />
              <Button label="Add to Order" onPress={confirmCustomItem} style={{ flex: 1 }} />
            </View>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Payment modal */}
      <Modal
        visible={checkoutOpen}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (!submitting) setCheckoutOpen(false);
        }}
      >
        <KeyboardAvoidingView
          style={styles.backdrop}
          behavior={Platform.OS === 'web' ? undefined : 'padding'}
        >
          <Pressable
            style={StyleSheet.absoluteFill}
            disabled={submitting}
            onPress={() => setCheckoutOpen(false)}
          />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: '100%' }}>
              <Text style={styles.modalTitle}>
                Payment · {formatCentavos(totals.total, currency)}
              </Text>
              {payError ? <Banner message={payError} tone="danger" /> : null}

              <View style={styles.choiceWrap}>
                {PAYMENT_METHODS.map((m) => (
                  <Pressable
                    key={m.key}
                    onPress={() => setPayMethod(m.key)}
                    style={[styles.chip, payMethod === m.key && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, payMethod === m.key && styles.chipTextActive]}>
                      {m.label}
                    </Text>
                  </Pressable>
                ))}
              </View>

              {payMethod === 'cash' ? (
                <View style={{ marginTop: theme.spacing.md }}>
                  <TextField
                    label="Cash Tendered"
                    value={tenderedInput}
                    onChangeText={setTenderedInput}
                    keyboardType="decimal-pad"
                  />
                  <View style={styles.choiceWrap}>
                    {[totals.total, 10000, 50000, 100000].map((amt, idx) => (
                      <Pressable
                        key={idx}
                        onPress={() => setTenderedInput((amt / 100).toFixed(2))}
                        style={styles.chip}
                      >
                        <Text style={styles.chipText}>
                          {idx === 0 ? 'Exact' : formatCentavos(amt, currency)}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                  <Text style={styles.changeText}>
                    Change:{' '}
                    {tenderedCentavos === null
                      ? 'Invalid amount'
                      : computedChange === null
                      ? 'Insufficient'
                      : formatCentavos(computedChange, currency)}
                  </Text>
                </View>
              ) : (
                <View style={{ marginTop: theme.spacing.md }}>
                  <Banner
                    tone="warning"
                    message="Confirm payment on your store device first. Recorded as manually verified."
                  />
                  <TextField
                    label="Reference Number"
                    value={refInput}
                    onChangeText={setRefInput}
                    maxLength={64}
                    placeholder={
                      payMethod === 'maya'
                        ? 'e.g. Maya ref #123456'
                        : payMethod === 'gcash'
                        ? 'e.g. GCash ref #123456'
                        : 'e.g. Card ref #123456'
                    }
                  />
                </View>
              )}

              <View style={styles.modalActions}>
                <Button
                  label="Cancel"
                  variant="secondary"
                  onPress={() => setCheckoutOpen(false)}
                  disabled={submitting}
                  style={{ flex: 1 }}
                />
                <Button
                  label="Complete Order"
                  onPress={submitOrder}
                  loading={submitting}
                  style={{ flex: 1 }}
                />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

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
  discountRow: { flexDirection: 'row', marginTop: theme.spacing.md },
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
