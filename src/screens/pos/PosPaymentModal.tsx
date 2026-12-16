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
import { PaymentMethod } from '../../domain/entities/types';
import { Centavos, parsePesoToCentavos } from '../../domain/money';
import { CashPayment } from '../../domain/pricing';
import { formatCentavos } from '../../domain/services/CartService';
import { theme } from '../../theme/tokens';

const PAYMENT_METHODS: Array<{ key: PaymentMethod; label: string }> = [
  { key: 'cash', label: 'Cash' },
  { key: 'gcash', label: 'GCash (Manual)' },
  { key: 'maya', label: 'Maya (Manual)' },
  { key: 'card_external', label: 'Card (Manual)' },
];

export interface PosPaymentModalProps {
  visible: boolean;
  totalCentavos: Centavos;
  currency: string;
  submitting: boolean;
  externalError: string | null;
  onClose: () => void;
  onSubmit: (payment: {
    method: PaymentMethod;
    tendered?: Centavos;
    reference?: string;
  }) => Promise<void>;
}

export function PosPaymentModal({
  visible,
  totalCentavos,
  currency,
  submitting,
  externalError,
  onClose,
  onSubmit,
}: PosPaymentModalProps) {
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [tenderedInput, setTenderedInput] = useState('');
  const [refInput, setRefInput] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setPayMethod('cash');
      setTenderedInput((totalCentavos / 100).toFixed(2));
      setRefInput('');
      setLocalError(null);
    }
  }, [visible, totalCentavos]);

  const tenderedCentavos = useMemo(() => parsePesoToCentavos(tenderedInput), [tenderedInput]);

  const computedChange = useMemo(() => {
    if (payMethod !== 'cash') return 0;
    if (tenderedCentavos === null) return null;
    try {
      return CashPayment.change(totalCentavos, tenderedCentavos);
    } catch {
      return null;
    }
  }, [payMethod, totalCentavos, tenderedCentavos]);

  const handleComplete = () => {
    setLocalError(null);
    if (payMethod === 'cash' && (tenderedCentavos === null || computedChange === null)) {
      setLocalError('Enter a valid cash amount at least equal to the order total.');
      return;
    }
    if (payMethod !== 'cash' && !refInput.trim()) {
      setLocalError('Enter the payment reference number.');
      return;
    }
    void onSubmit(
      payMethod === 'cash'
        ? { method: 'cash', tendered: tenderedCentavos! }
        : { method: payMethod, reference: refInput.trim() }
    );
  };

  const errorBanner = localError ?? externalError;

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
      >
        <Pressable style={StyleSheet.absoluteFill} disabled={submitting} onPress={onClose} />
        <Card style={styles.modalCard}>
          <ScrollView keyboardShouldPersistTaps="handled" style={{ maxHeight: '100%' }}>
            <Text style={styles.modalTitle}>Payment · {formatCentavos(totalCentavos, currency)}</Text>
            {errorBanner ? <Banner message={errorBanner} tone="danger" /> : null}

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
                  {[totalCentavos, 10000, 50000, 100000].map((amt, idx) => (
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
                onPress={onClose}
                disabled={submitting}
                style={{ flex: 1 }}
              />
              <Button
                label="Complete Order"
                onPress={handleComplete}
                loading={submitting}
                style={{ flex: 1 }}
              />
            </View>
          </ScrollView>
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
  changeText: { fontSize: 16, fontWeight: '700', color: theme.colors.success, marginTop: theme.spacing.md },
  modalActions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.lg },
});
