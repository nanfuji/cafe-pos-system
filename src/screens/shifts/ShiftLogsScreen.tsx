import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { DatePickerField } from '../../components/DatePickerField';
import { Banner, Button, Card, Screen } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import {
  ShiftLogItem,
  SupabaseManagementRepository,
} from '../../infrastructure/repositories/ManagementRepository';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import {
  getSimpleDateWindow,
  getTodayYmd,
  SimpleDateFilter,
} from '../../core/utils/dateUtils';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

type ShiftDateFilter = SimpleDateFilter;
const SHIFTS_PAGE_SIZE = 50;

function formatDuration(clockInIso: string, clockOutIso: string | null): string {
  const startMs = new Date(clockInIso).getTime();
  const endMs = clockOutIso ? new Date(clockOutIso).getTime() : Date.now();
  const mins = Math.max(0, Math.round((endMs - startMs) / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function formatHoursSummary(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h > 0 && m === 0) return `${h} ${h === 1 ? 'hour' : 'hours'}`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export function ShiftLogsScreen() {
  const { activeContext, session } = useAuth();
  const repo = useMemo(() => new SupabaseManagementRepository(getSupabaseClient()), []);

  const [dateFilter, setDateFilter] = useState<ShiftDateFilter>('today');
  const [customDate, setCustomDate] = useState(getTodayYmd);
  const [shifts, setShifts] = useState<ShiftLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);

  const loadShifts = useCallback(async () => {
    if (!activeContext) return;
    const win = getSimpleDateWindow(dateFilter, customDate);
    if (!win) {
      setErrorMsg('Select a valid date.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    setOfflineMode(false);
    const cacheKey = `shifts_${activeContext.business.id}_${dateFilter}_${customDate}`;

    const pendingActions = await offlineStore
      .listPendingActions(activeContext.business.id)
      .catch(() => []);
    const localClockIns: ShiftLogItem[] = pendingActions
      .filter((a) => a.kind === 'shift_clock_in')
      .map((a) => ({
        id: `offline-${a.id}`,
        userId: session?.user.id ?? 'local',
        fullName: 'Offline Clock-In (Pending Sync)',
        clockInAt: String((a.payload as Record<string, unknown>).timestamp ?? a.createdAt),
        clockOutAt: null,
      }));

    try {
      const list = await repo.fetchShiftLogs(activeContext.business.id, {
        ...win,
        limit: SHIFTS_PAGE_SIZE,
        offset: 0,
      });
      void offlineStore.saveCache(cacheKey, list);
      setShifts([...localClockIns, ...list]);
      setHasMore(list.length === SHIFTS_PAGE_SIZE);
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        setOfflineMode(true);
        const cached = await offlineStore.loadCache<ShiftLogItem[]>(cacheKey).catch(() => null);
        setShifts([...localClockIns, ...(cached?.data ?? [])]);
        setHasMore(false);
      } else {
        setErrorMsg(norm.userMessage);
      }
    } finally {
      setLoading(false);
    }
  }, [activeContext, dateFilter, customDate, repo, session?.user.id]);

  const loadMoreShifts = useCallback(async () => {
    if (!activeContext || loadingMore || !hasMore) return;
    const win = getSimpleDateWindow(dateFilter, customDate);
    if (!win) return;
    setLoadingMore(true);
    try {
      const more = await repo.fetchShiftLogs(activeContext.business.id, {
        ...win,
        limit: SHIFTS_PAGE_SIZE,
        offset: shifts.length,
      });
      setShifts((prev) => [...prev, ...more]);
      setHasMore(more.length === SHIFTS_PAGE_SIZE);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoadingMore(false);
    }
  }, [activeContext, loadingMore, hasMore, dateFilter, customDate, repo, shifts.length]);

  useFocusEffect(
    useCallback(() => {
      void loadShifts();
    }, [loadShifts])
  );

  const totalMinutes = useMemo(() => {
    return shifts.reduce((sum, s) => {
      const startMs = new Date(s.clockInAt).getTime();
      const endMs = s.clockOutAt ? new Date(s.clockOutAt).getTime() : Date.now();
      return sum + Math.max(0, Math.round((endMs - startMs) / 60000));
    }, 0);
  }, [shifts]);

  const totalHoursLabel = useMemo(() => {
    const h = Math.floor(totalMinutes / 60);
    const m = totalMinutes % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }, [totalMinutes]);

  const accountSummaries = useMemo(() => {
    const map = new Map<string, { userId: string; fullName: string; minutes: number }>();
    for (const s of shifts) {
      const startMs = new Date(s.clockInAt).getTime();
      const endMs = s.clockOutAt ? new Date(s.clockOutAt).getTime() : Date.now();
      const mins = Math.max(0, Math.round((endMs - startMs) / 60000));
      const key = s.userId;
      const existing = map.get(key);
      if (existing) {
        existing.minutes += mins;
      } else {
        map.set(key, { userId: s.userId, fullName: s.fullName, minutes: mins });
      }
    }
    return Array.from(map.values()).sort((a, b) => b.minutes - a.minutes);
  }, [shifts]);

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Time Logs</Text>
      </View>

      <View style={styles.chips}>
        {(
          [
            ['today', 'Today'],
            ['yesterday', 'Yesterday'],
            ['custom', 'Custom'],
            ['all', 'All'],
          ] as const
        ).map(([k, label]) => (
          <Pressable
            key={k}
            onPress={() => setDateFilter(k)}
            style={[styles.chip, dateFilter === k && styles.chipActive]}
          >
            <Text style={[styles.chipText, dateFilter === k && styles.chipTextActive]}>
              {label}
            </Text>
          </Pressable>
        ))}
      </View>

      {dateFilter === 'custom' ? (
        <DatePickerField label="Date" value={customDate} onChange={setCustomDate} />
      ) : null}

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}
      {offlineMode ? (
        <Banner
          message="Offline mode — showing cached shift logs. Offline clock-in/out events will auto-sync."
          tone="warning"
        />
      ) : null}

      <Card style={{ marginBottom: theme.spacing.md }}>
        <View style={styles.summaryRow}>
          <View>
            <Text style={styles.meta}>Total Shifts</Text>
            <Text style={styles.summaryVal}>{shifts.length}</Text>
          </View>
          <View style={{ alignItems: 'flex-end' }}>
            <Text style={styles.meta}>Total Hours Logged</Text>
            <Text style={styles.summaryVal}>{totalHoursLabel}</Text>
          </View>
        </View>
        {accountSummaries.length > 0 ? (
          <View style={styles.accountList}>
            <Text style={[styles.meta, { fontWeight: '700', marginBottom: 4 }]}>
              Logged Accounts
            </Text>
            {accountSummaries.map((acc) => (
              <Text key={acc.userId} style={styles.accountLine}>
                {acc.fullName}
                {acc.userId === session?.user.id ? ' (You)' : ''} - {formatHoursSummary(acc.minutes)}
              </Text>
            ))}
          </View>
        ) : null}
      </Card>

      <FlatList
        data={shifts}
        keyExtractor={(s) => s.id}
        refreshing={loading}
        onRefresh={loadShifts}
        initialNumToRender={15}
        maxToRenderPerBatch={15}
        windowSize={5}
        contentContainerStyle={{ gap: theme.spacing.md }}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {loading ? 'Loading time logs...' : 'No employee shifts logged for this period.'}
          </Text>
        }
        renderItem={({ item }) => {
          const inDate = new Date(item.clockInAt);
          const outDate = item.clockOutAt ? new Date(item.clockOutAt) : null;
          const isMe = item.userId === session?.user.id;
          return (
            <Card>
              <View style={styles.row}>
                <Text style={styles.name}>
                  {item.fullName}
                  {isMe ? ' (You)' : ''}
                </Text>
                <Text style={[styles.duration, !outDate && { color: theme.colors.success }]}>
                  {formatDuration(item.clockInAt, item.clockOutAt)}
                  {!outDate ? ' · Active' : ''}
                </Text>
              </View>
              <Text style={styles.meta}>
                {inDate.toLocaleDateString()} · In:{' '}
                {inDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                {outDate
                  ? ` · Out: ${outDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                  : ' · Currently signed in'}
              </Text>
            </Card>
          );
        }}
        ListFooterComponent={
          hasMore ? (
            <View style={{ paddingVertical: theme.spacing.md }}>
              <Button
                label="Load More Shifts"
                variant="secondary"
                onPress={loadMoreShifts}
                loading={loadingMore}
              />
            </View>
          ) : undefined
        }
      />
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
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: theme.spacing.md },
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
  customRow: { flexDirection: 'row', gap: 8, alignItems: 'flex-end' },
  summaryRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  summaryVal: { fontSize: 18, fontWeight: '700', color: theme.colors.primary, marginTop: 2 },
  accountList: {
    marginTop: theme.spacing.sm,
    paddingTop: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
    gap: 2,
  },
  accountLine: { fontSize: 14, fontWeight: '600', color: theme.colors.textPrimary },
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  name: { fontSize: 16, fontWeight: '700', color: theme.colors.textPrimary },
  duration: { fontSize: 14, fontWeight: '700', color: theme.colors.accent },
  meta: { fontSize: 13, color: theme.colors.textSecondary },
  empty: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
});
