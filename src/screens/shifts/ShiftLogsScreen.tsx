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
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

type ShiftDateFilter = 'today' | 'yesterday' | 'custom' | 'all';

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

function getShiftWindow(
  filter: ShiftDateFilter,
  customDate: string
): { startIso?: string; endIso?: string } | null {
  if (filter === 'all') return {};
  if (filter === 'custom') {
    const start = parseYmd(customDate);
    if (!start) return null;
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    return { startIso: start.toISOString(), endIso: end.toISOString() };
  }
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  if (filter === 'yesterday') start.setDate(start.getDate() - 1);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { startIso: start.toISOString(), endIso: end.toISOString() };
}

function formatDuration(clockInIso: string, clockOutIso: string | null): string {
  const startMs = new Date(clockInIso).getTime();
  const endMs = clockOutIso ? new Date(clockOutIso).getTime() : Date.now();
  const mins = Math.max(0, Math.round((endMs - startMs) / 60000));
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function ShiftLogsScreen() {
  const { activeContext, session } = useAuth();
  const repo = useMemo(() => new SupabaseManagementRepository(getSupabaseClient()), []);

  const [dateFilter, setDateFilter] = useState<ShiftDateFilter>('today');
  const [customDate, setCustomDate] = useState(getTodayYmd);
  const [shifts, setShifts] = useState<ShiftLogItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadShifts = useCallback(async () => {
    if (!activeContext) return;
    const win = getShiftWindow(dateFilter, customDate);
    if (!win) {
      setErrorMsg('Select a valid date.');
      setLoading(false);
      return;
    }
    setLoading(true);
    setErrorMsg(null);
    try {
      const list = await repo.fetchShiftLogs(activeContext.business.id, win);
      setShifts(list);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setLoading(false);
    }
  }, [activeContext, dateFilter, customDate, repo]);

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

  return (
    <Screen style={{ padding: theme.spacing.lg }}>
      <View style={styles.header}>
        <Text style={styles.title}>Time Logs</Text>
        <Button label="Refresh" variant="secondary" onPress={loadShifts} />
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
        <View style={styles.customRow}>
          <View style={{ flex: 1 }}>
            <DatePickerField label="Date" value={customDate} onChange={setCustomDate} />
          </View>
          <Button label="Apply" onPress={loadShifts} style={{ marginBottom: theme.spacing.md }} />
        </View>
      ) : null}

      {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}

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
  row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  name: { fontSize: 16, fontWeight: '700', color: theme.colors.textPrimary },
  duration: { fontSize: 14, fontWeight: '700', color: theme.colors.accent },
  meta: { fontSize: 13, color: theme.colors.textSecondary },
  empty: { textAlign: 'center', color: theme.colors.textSecondary, marginTop: 32 },
});
