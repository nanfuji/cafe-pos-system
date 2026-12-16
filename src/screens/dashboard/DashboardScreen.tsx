import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { DatePickerField } from '../../components/DatePickerField';
import { Banner, Button, Card, Screen } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { formatCentavos } from '../../domain/services/CartService';
import {
  DashboardSummary,
  SupabaseManagementRepository,
} from '../../infrastructure/repositories/ManagementRepository';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

type RangeKey = 'today' | 'yesterday' | '7d' | 'custom';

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

function getDateWindow(
  range: RangeKey,
  customFrom: string,
  customTo: string
): { startIso: string; endIso: string } | null {
  const now = new Date();
  if (range === 'custom') {
    const start = parseYmd(customFrom);
    if (!start) return null;
    const endBase = customTo.trim() ? parseYmd(customTo) : start;
    if (!endBase || endBase < start) return null;
    const end = new Date(endBase);
    end.setDate(end.getDate() + 1);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  if (range === 'yesterday') {
    start.setDate(start.getDate() - 1);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }
  if (range === '7d') start.setDate(start.getDate() - 6);
  const end = new Date(now.getTime() + 60_000);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

export function DashboardScreen() {
  const { activeContext, activeBranch } = useAuth();
  const repo = useMemo(() => new SupabaseManagementRepository(getSupabaseClient()), []);

  const [range, setRange] = useState<RangeKey>('7d');
  const [customFrom, setCustomFrom] = useState(getTodayYmd);
  const [customTo, setCustomTo] = useState(getTodayYmd);
  const [appliedFrom, setAppliedFrom] = useState(getTodayYmd);
  const [appliedTo, setAppliedTo] = useState(getTodayYmd);
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!activeBranch) {
      setSummary(null);
      setLoading(false);
      return;
    }
    const win = getDateWindow(range, appliedFrom, appliedTo);
    if (!win) {
      setErrorMsg('Enter valid dates as YYYY-MM-DD (To must be on or after From).');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await repo.fetchDashboardSummary(activeBranch.id, win.startIso, win.endIso);
      setSummary(data);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeBranch, range, appliedFrom, appliedTo, repo]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const currency = activeContext?.business.currency ?? 'PHP';
  const maxTrend = useMemo(
    () => Math.max(1, ...(summary?.salesTrend.map((d) => d.total) ?? [0])),
    [summary]
  );
  const maxPay = useMemo(
    () => Math.max(1, ...(summary?.paymentBreakdown.map((p) => p.total) ?? [0])),
    [summary]
  );
  const maxProd = useMemo(
    () => Math.max(1, ...(summary?.topProducts.map((t) => t.revenue) ?? [0])),
    [summary]
  );

  return (
    <Screen>
      <View style={styles.topSection}>
        <View style={styles.header}>
          <View>
            <Text style={styles.title}>Dashboard</Text>
            <Text style={styles.sub}>{activeBranch?.name ?? 'No branch'}</Text>
          </View>
        </View>

        <View style={[styles.chips, { flexWrap: 'wrap' }]}>
          {(
            [
              ['today', 'Today'],
              ['yesterday', 'Yesterday'],
              ['7d', 'Last 7 Days'],
              ['custom', 'Custom Date'],
            ] as const
          ).map(([k, label]) => (
            <Pressable
              key={k}
              onPress={() => setRange(k)}
              style={[styles.chip, range === k && styles.chipActive]}
            >
              <Text style={[styles.chipText, range === k && styles.chipTextActive]}>{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
      >

        {range === 'custom' ? (
          <Card>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <DatePickerField label="From" value={customFrom} onChange={setCustomFrom} />
              </View>
              <View style={{ flex: 1 }}>
                <DatePickerField label="To" value={customTo} onChange={setCustomTo} />
              </View>
            </View>
            <Button
              label="Apply Date Filter"
              onPress={() => {
                setAppliedFrom(customFrom);
                setAppliedTo(customTo);
              }}
            />
          </Card>
        ) : null}

        {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

        {summary ? (
          <>
            <View style={styles.kpiGrid}>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Net Sales</Text>
                <Text style={styles.kpiVal}>{formatCentavos(summary.totalSales, currency)}</Text>
              </Card>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Gross Profit</Text>
                <Text style={[styles.kpiVal, { color: theme.colors.success }]}>
                  {formatCentavos(summary.grossProfit, currency)}
                </Text>
              </Card>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Cash Sales</Text>
                <Text style={styles.kpiVal}>{formatCentavos(summary.cashSales, currency)}</Text>
              </Card>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>QR Sales</Text>
                <Text style={styles.kpiVal}>{formatCentavos(summary.qrSales, currency)}</Text>
              </Card>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Total Refunds</Text>
                <Text
                  style={[
                    styles.kpiVal,
                    summary.totalRefunds > 0 && { color: theme.colors.danger },
                  ]}
                >
                  {formatCentavos(summary.totalRefunds, currency)}
                </Text>
              </Card>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Orders · Avg</Text>
                <Text style={styles.kpiVal}>
                  {summary.orderCount} · {formatCentavos(summary.avgOrderValue, currency)}
                </Text>
              </Card>
              <Card style={styles.kpiCard}>
                <Text style={styles.kpiLabel}>Low Stock Alerts</Text>
                <Text
                  style={[
                    styles.kpiVal,
                    summary.lowStockCount > 0 && { color: theme.colors.danger },
                  ]}
                >
                  {summary.lowStockCount}
                </Text>
              </Card>
            </View>

            {/* Sales Trend Vertical Bar Chart */}
            <Card>
              <Text style={styles.cardTitle}>Daily Sales Trend</Text>
              {summary.salesTrend.length === 0 ? (
                <Text style={styles.empty}>No sales recorded in this period.</Text>
              ) : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={styles.vChartWrap}>
                    {summary.salesTrend.map((d) => {
                      const heightPct = Math.max(8, Math.round((d.total / maxTrend) * 100));
                      return (
                        <View key={d.day} style={styles.vBarCol}>
                          <Text style={styles.vBarVal} numberOfLines={1}>
                            {formatCentavos(d.total, currency)}
                          </Text>
                          <View style={styles.vBarTrack}>
                            <View style={[styles.vBarFill, { height: `${heightPct}%` }]} />
                          </View>
                          <Text style={styles.vBarLabel}>{d.day}</Text>
                        </View>
                      );
                    })}
                  </View>
                </ScrollView>
              )}
            </Card>

            {/* Payment Breakdown Horizontal Bar Chart */}
            <Card>
              <Text style={styles.cardTitle}>Payment Method Mix</Text>
              {summary.paymentBreakdown.length === 0 ? (
                <Text style={styles.empty}>No completed payments in this period.</Text>
              ) : (
                <View style={{ gap: 10 }}>
                  {summary.paymentBreakdown.map((p, idx) => {
                    const pct = Math.max(4, Math.round((p.total / maxPay) * 100));
                    return (
                      <View key={`${p.method}-${p.verification}-${idx}`}>
                        <View style={styles.row}>
                          <Text style={styles.rowLabel}>
                            {p.method.toUpperCase()}
                            {p.verification === 'manual' ? ' (Manual)' : ''} · {p.count}x
                          </Text>
                          <Text style={styles.rowVal}>{formatCentavos(p.total, currency)}</Text>
                        </View>
                        <View style={styles.hBarTrack}>
                          <View
                            style={[
                              styles.hBarFill,
                              {
                                width: `${pct}%`,
                                backgroundColor:
                                  p.method === 'cash' ? theme.colors.success : theme.colors.accent,
                              },
                            ]}
                          />
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </Card>

            {/* Top Products Horizontal Bar Chart */}
            <Card>
              <Text style={styles.cardTitle}>Top Selling Products</Text>
              {summary.topProducts.length === 0 ? (
                <Text style={styles.empty}>No product sales in this period.</Text>
              ) : (
                <View style={{ gap: 10 }}>
                  {summary.topProducts.map((t, idx) => {
                    const pct = Math.max(4, Math.round((t.revenue / maxProd) * 100));
                    return (
                      <View key={`${t.productName}-${idx}`}>
                        <View style={styles.row}>
                          <Text style={styles.rowLabel}>
                            {t.productName} ({t.qty} sold)
                          </Text>
                          <Text style={styles.rowVal}>{formatCentavos(t.revenue, currency)}</Text>
                        </View>
                        <View style={styles.hBarTrack}>
                          <View style={[styles.hBarFill, { width: `${pct}%` }]} />
                        </View>
                      </View>
                    );
                  })}
                </View>
              )}
            </Card>
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  topSection: {
    paddingHorizontal: theme.spacing.lg,
    paddingTop: theme.spacing.lg,
    paddingBottom: theme.spacing.md,
    gap: theme.spacing.md,
  },
  container: {
    paddingHorizontal: theme.spacing.lg,
    paddingBottom: theme.spacing.lg,
    gap: theme.spacing.md,
  },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  title: { fontSize: 22, fontWeight: '700', color: theme.colors.primary },
  sub: { fontSize: 13, color: theme.colors.textSecondary },
  chips: { flexDirection: 'row', gap: 8 },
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
  kpiGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: theme.spacing.md },
  kpiCard: { width: '47%', flexGrow: 1 },
  kpiLabel: { fontSize: 12, color: theme.colors.textSecondary, fontWeight: '600' },
  kpiVal: { fontSize: 19, fontWeight: '700', color: theme.colors.primary, marginTop: 4 },
  cardTitle: { fontSize: 16, fontWeight: '700', color: theme.colors.primary, marginBottom: 10 },
  row: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 },
  rowLabel: { fontSize: 13, fontWeight: '600', color: theme.colors.textPrimary },
  rowVal: { fontSize: 13, fontWeight: '700', color: theme.colors.accent },
  hBarTrack: {
    height: 10,
    backgroundColor: theme.colors.surfaceMuted,
    borderRadius: theme.radii.pill,
    overflow: 'hidden',
  },
  hBarFill: {
    height: '100%',
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radii.pill,
  },
  vChartWrap: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 14,
    paddingTop: 8,
    minHeight: 150,
  },
  vBarCol: { alignItems: 'center', width: 58 },
  vBarVal: { fontSize: 10, color: theme.colors.textSecondary, marginBottom: 4 },
  vBarTrack: {
    width: 26,
    height: 100,
    backgroundColor: theme.colors.surfaceMuted,
    borderRadius: theme.radii.sm,
    justifyContent: 'flex-end',
    overflow: 'hidden',
  },
  vBarFill: {
    width: '100%',
    backgroundColor: theme.colors.accent,
    borderRadius: theme.radii.sm,
  },
  vBarLabel: { fontSize: 11, fontWeight: '600', color: theme.colors.textPrimary, marginTop: 4 },
  empty: { fontSize: 13, color: theme.colors.textSecondary },
});
