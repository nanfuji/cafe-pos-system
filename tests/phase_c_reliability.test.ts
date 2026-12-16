const mockListPendingOrders = jest.fn();
const mockSetStatus = jest.fn();
const mockRemoveConfirmed = jest.fn();

jest.mock('../src/infrastructure/storage/OfflineStore', () => ({
  offlineStore: {
    listPendingOrders: (...args: unknown[]) => mockListPendingOrders(...args),
    setStatus: (...args: unknown[]) => mockSetStatus(...args),
    removeConfirmed: (...args: unknown[]) => mockRemoveConfirmed(...args),
  },
}));

import { normalizeError } from '../src/core/errors/AppError';
import {
  formatYmd,
  getDashboardRangeWindow,
  getDayWindow,
  getSimpleDateWindow,
  parseYmd,
} from '../src/core/utils/dateUtils';
import {
  invalidateCatalogCache,
  isCatalogFresh,
  markCatalogFresh,
  syncPendingOutbox,
} from '../src/infrastructure/storage/outboxSync';
import type { SupabaseOrderRepository } from '../src/infrastructure/repositories/OrderRepository';

describe('dateUtils', () => {
  it('parses valid YYYY-MM-DD dates and rejects invalid calendar dates', () => {
    const d = parseYmd('2026-12-16');
    expect(d).not.toBeNull();
    expect(formatYmd(d!.getFullYear(), d!.getMonth(), d!.getDate())).toBe('2026-12-16');

    expect(parseYmd('2026-02-30')).toBeNull();
    expect(parseYmd('not-a-date')).toBeNull();
  });

  it('computes simple, day, and dashboard range windows accurately', () => {
    expect(getSimpleDateWindow('all', '')).toEqual({});
    const custom = getDayWindow('custom', '2026-12-16');
    expect(custom).not.toBeNull();
    expect(custom?.shiftDate).toBe('2026-12-16');

    expect(getDashboardRangeWindow('custom', '2026-12-16', '2026-12-15')).toBeNull();
    const validRange = getDashboardRangeWindow('custom', '2026-12-10', '2026-12-16');
    expect(validRange).not.toBeNull();
    expect(new Date(validRange!.endIso).getTime()).toBeGreaterThan(
      new Date(validRange!.startIso).getTime()
    );
  });
});

describe('AppError iOS Safari offline detection', () => {
  it('classifies iOS Safari Load failed and Failed to fetch as retryable NETWORK_ERROR', () => {
    const safariErr = normalizeError(new TypeError('Load failed'));
    expect(safariErr.code).toBe('NETWORK_ERROR');
    expect(safariErr.retryable).toBe(true);

    const chromeErr = normalizeError(new TypeError('Failed to fetch'));
    expect(chromeErr.code).toBe('NETWORK_ERROR');
    expect(chromeErr.retryable).toBe(true);
  });
});

describe('outboxSync & catalog freshness', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('skips permanently failed rows during background auto-sync (includeFailed: false)', async () => {
    mockListPendingOrders.mockResolvedValue([
      {
        idempotencyKey: 'k-failed',
        businessId: 'biz-1',
        branchId: 'br-1',
        payload: { branchId: 'br-1', idempotencyKey: 'k-failed', items: [], payment: { method: 'cash', tendered: 100 } },
        totalCentavos: 100,
        status: 'failed',
        lastError: 'Invalid product',
        createdAt: '2026-12-16T00:00:00.000Z',
      },
      {
        idempotencyKey: 'k-local',
        businessId: 'biz-1',
        branchId: 'br-1',
        payload: { branchId: 'br-1', idempotencyKey: 'k-local', items: [], payment: { method: 'cash', tendered: 100 } },
        totalCentavos: 100,
        status: 'local',
        lastError: null,
        createdAt: '2026-12-16T00:01:00.000Z',
      },
    ]);

    const createOrder = jest.fn().mockResolvedValue({ orderId: 'o1' });
    const fakeRepo = { createOrder } as unknown as SupabaseOrderRepository;

    const res = await syncPendingOutbox({
      businessId: 'biz-1',
      includeFailed: false,
      orderRepo: fakeRepo,
    });

    expect(res).toEqual({ synced: 1, failed: 0, skippedDueToLock: false });
    expect(createOrder).toHaveBeenCalledTimes(1);
    expect(mockRemoveConfirmed).toHaveBeenCalledWith('k-local');
    expect(mockRemoveConfirmed).not.toHaveBeenCalledWith('k-failed');
  });

  it('tracks freshness per business and invalidates on demand', () => {
    invalidateCatalogCache();
    expect(isCatalogFresh('biz-1', 60_000)).toBe(false);

    markCatalogFresh('biz-1');
    expect(isCatalogFresh('biz-1', 60_000)).toBe(true);
    expect(isCatalogFresh('biz-2', 60_000)).toBe(false);

    invalidateCatalogCache('biz-1');
    expect(isCatalogFresh('biz-1', 60_000)).toBe(false);
  });
});
