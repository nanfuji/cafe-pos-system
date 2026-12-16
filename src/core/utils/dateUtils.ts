export type SimpleDateFilter = 'today' | 'yesterday' | 'all' | 'custom';
export type DashboardRangeKey = 'today' | 'yesterday' | '7d' | 'custom';

export function formatYmd(year: number, monthIndex: number, day: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function getTodayYmd(): string {
  const n = new Date();
  return formatYmd(n.getFullYear(), n.getMonth(), n.getDate());
}

export function parseYmd(raw: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  if (
    d.getFullYear() !== Number(m[1]) ||
    d.getMonth() !== Number(m[2]) - 1 ||
    d.getDate() !== Number(m[3])
  ) {
    return null;
  }
  return d;
}

export function getSimpleDateWindow(
  filter: SimpleDateFilter,
  customDate: string
): { startIso?: string; endIso?: string } | null {
  if (filter === 'all') return {};
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  if (filter === 'today') {
    return {
      startIso: startToday.toISOString(),
      endIso: new Date(startToday.getTime() + 86_400_000).toISOString(),
    };
  }
  if (filter === 'yesterday') {
    return {
      startIso: new Date(startToday.getTime() - 86_400_000).toISOString(),
      endIso: startToday.toISOString(),
    };
  }
  const d = parseYmd(customDate);
  if (!d) return null;
  return {
    startIso: d.toISOString(),
    endIso: new Date(d.getTime() + 86_400_000).toISOString(),
  };
}

export function getDayWindow(
  filter: SimpleDateFilter,
  customDate: string
): { startIso?: string; endIso?: string; shiftDate?: string } | null {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  if (filter === 'all') return {};
  if (filter === 'today') {
    return {
      startIso: startToday.toISOString(),
      endIso: new Date(startToday.getTime() + 86_400_000).toISOString(),
      shiftDate: formatYmd(startToday.getFullYear(), startToday.getMonth(), startToday.getDate()),
    };
  }
  if (filter === 'yesterday') {
    const startYesterday = new Date(startToday.getTime() - 86_400_000);
    return {
      startIso: startYesterday.toISOString(),
      endIso: startToday.toISOString(),
      shiftDate: formatYmd(
        startYesterday.getFullYear(),
        startYesterday.getMonth(),
        startYesterday.getDate()
      ),
    };
  }
  const d = parseYmd(customDate);
  if (!d) return null;
  return {
    startIso: d.toISOString(),
    endIso: new Date(d.getTime() + 86_400_000).toISOString(),
    shiftDate: customDate.trim(),
  };
}

export function getDashboardRangeWindow(
  range: DashboardRangeKey,
  customFrom: string,
  customTo: string
): { startIso: string; endIso: string } | null {
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  if (range === 'today') {
    return {
      startIso: startToday.toISOString(),
      endIso: new Date(startToday.getTime() + 86_400_000).toISOString(),
    };
  }
  if (range === 'yesterday') {
    return {
      startIso: new Date(startToday.getTime() - 86_400_000).toISOString(),
      endIso: startToday.toISOString(),
    };
  }
  if (range === '7d') {
    return {
      startIso: new Date(startToday.getTime() - 6 * 86_400_000).toISOString(),
      endIso: new Date(startToday.getTime() + 86_400_000).toISOString(),
    };
  }
  const from = parseYmd(customFrom);
  const to = parseYmd(customTo);
  if (!from || !to || to.getTime() < from.getTime()) return null;
  return {
    startIso: from.toISOString(),
    endIso: new Date(to.getTime() + 86_400_000).toISOString(),
  };
}
