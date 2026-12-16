import React, { useEffect, useMemo, useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Banner, Button, Card, TextField } from '../../components/ui';
import {
  AddonIngredient,
  OptionChoice,
  Product,
  SubstituteIngredient,
} from '../../domain/entities/types';
import { formatCentavos } from '../../domain/services/CartService';
import { theme } from '../../theme/tokens';

export interface PosCustomModalProps {
  product: Product | null;
  currency: string;
  substitutes: SubstituteIngredient[];
  addons: AddonIngredient[];
  extraCatalogItems: Product[];
  onClose: () => void;
  onAddExtraProduct: (extra: Product) => void;
  onConfirm: (payload: {
    product: Product;
    choices: OptionChoice[];
    quantity: number;
    note: string;
    substitute?: SubstituteIngredient;
    addons: AddonIngredient[];
  }) => void;
}

export function PosCustomModal({
  product,
  currency,
  substitutes,
  addons,
  extraCatalogItems,
  onClose,
  onAddExtraProduct,
  onConfirm,
}: PosCustomModalProps) {
  const [chosenIds, setChosenIds] = useState<Set<string>>(new Set());
  const [selectedSub, setSelectedSub] = useState<SubstituteIngredient | 'regular' | null>(null);
  const [selectedAddons, setSelectedAddons] = useState<AddonIngredient[]>([]);
  const [iceLevel, setIceLevel] = useState<'Normal Ice' | 'Less Ice' | null>(null);
  const [sweetLevel, setSweetLevel] = useState<'Normal Sweet' | 'Less Sweet' | null>(null);
  const [itemQty, setItemQty] = useState(1);
  const [itemNote, setItemNote] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  useEffect(() => {
    if (product) {
      setChosenIds(new Set());
      setSelectedSub(null);
      setSelectedAddons([]);
      setIceLevel(null);
      setSweetLevel(null);
      setItemQty(1);
      setItemNote('');
      setCustomError(null);
    }
  }, [product]);

  const toggleAddon = (addon: AddonIngredient) => {
    setSelectedAddons((prev) =>
      prev.some((a) => a.id === addon.id) ? prev.filter((a) => a.id !== addon.id) : [...prev, addon]
    );
  };

  const toggleChoice = (groupId: string, choiceId: string, isMulti: boolean) => {
    if (!product) return;
    const next = new Set(chosenIds);
    if (isMulti) {
      if (next.has(choiceId)) next.delete(choiceId);
      else next.add(choiceId);
    } else {
      const group = product.optionGroups.find((g) => g.id === groupId);
      for (const c of group?.choices ?? []) next.delete(c.id);
      next.add(choiceId);
    }
    setChosenIds(next);
  };

  const isIcedSelected = useMemo(() => {
    if (!product) return false;
    const serving = product.optionGroups.find((g) => g.name === 'Serving');
    if (!serving) return false;
    return serving.choices.some((c) => chosenIds.has(c.id) && c.name.toLowerCase() === 'iced');
  }, [product, chosenIds]);

  const handleConfirm = () => {
    if (!product) return;
    const selected: OptionChoice[] = [];
    for (const g of product.optionGroups) {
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
      onConfirm({
        product,
        choices: selected,
        quantity: itemQty,
        note: noteParts.join(', '),
        substitute: subObj,
        addons: selectedAddons,
      });
    } catch (e) {
      setCustomError(e instanceof Error ? e.message : 'Invalid selection');
    }
  };

  return (
    <Modal visible={Boolean(product)} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <Card style={{ ...styles.modalCard, maxHeight: '92%' }}>
          <Text style={styles.modalTitle}>{product?.name}</Text>
          {customError ? <Banner message={customError} tone="danger" /> : null}
          <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled">
            {product?.optionGroups.map((grp) => (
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

            {product?.allowSweetness ? (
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

            {product?.allowSubstitute && substitutes.length > 0 ? (
              <View style={{ marginBottom: theme.spacing.md }}>
                <Text style={styles.groupTitle}>Milk / Substitute</Text>
                <View style={styles.choiceWrap}>
                  <Pressable
                    onPress={() => setSelectedSub('regular')}
                    style={[styles.chip, selectedSub === 'regular' && styles.chipActive]}
                  >
                    <Text
                      style={[styles.chipText, selectedSub === 'regular' && styles.chipTextActive]}
                    >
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

            {product?.allowAddons && addons.length > 0 ? (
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
                      onPress={() => onAddExtraProduct(extra)}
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
            <Button label="Cancel" variant="secondary" onPress={onClose} style={{ flex: 1 }} />
            <Button label="Add to Order" onPress={handleConfirm} style={{ flex: 1 }} />
          </View>
        </Card>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  modalCard: { width: '100%', maxWidth: 440, maxHeight: '90%' },
  modalTitle: { fontSize: 19, fontWeight: '700', color: theme.colors.primary, marginBottom: theme.spacing.md },
  groupTitle: { fontSize: 14, fontWeight: '700', color: theme.colors.textPrimary, marginBottom: 6 },
  choiceWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.xs + 3,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipActive: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipText: { fontSize: 13, fontWeight: '600', color: theme.colors.textPrimary },
  chipTextActive: { color: theme.colors.textInverse },
  qtyRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: theme.spacing.sm },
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
  modalActions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.lg },
});
