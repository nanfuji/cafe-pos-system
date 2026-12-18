import { normalizeError } from '../../core/errors/AppError';
import { SupabaseOrderRepository } from '../repositories/OrderRepository';
import { offlineStore } from './OfflineStore';

export interface SyncOutboxResult {
  synced: number;
  failed: number;
  skippedDueToLock: boolean;
}

let inFlightSync: Promise<SyncOutboxResult> | null = null;

/**
 * Coordinates all outbox sync callers (AuthContext background sync, PosScreen,
 * OrdersScreen) behind a single mutex so concurrent calls never race.
 * Background syncs pass `includeFailed: false` so permanently failed orders do
 * not loop infinitely every 15s; manual "Sync Now" taps pass `includeFailed: true`.
 */
export async function syncPendingOutbox(params: {
  businessId: string;
  branchId?: string;
  includeFailed: boolean;
  orderRepo: SupabaseOrderRepository;
}): Promise<SyncOutboxResult> {
  if (inFlightSync) {
    return { synced: 0, failed: 0, skippedDueToLock: true };
  }

  const run = (async (): Promise<SyncOutboxResult> => {
    let synced = 0;
    let failed = 0;
    try {
      const pending = await offlineStore.listPendingOrders(params.businessId);
      const targets = pending
        .filter((item) => {
          if (params.branchId && item.branchId !== params.branchId) return false;
          if (!params.includeFailed && item.status === 'failed') return false;
          return true;
        })
        .sort((a, b) => {
          const ta = new Date(a.payload.createdAt ?? a.createdAt).getTime();
          const tb = new Date(b.payload.createdAt ?? b.createdAt).getTime();
          return ta - tb;
        });

      for (const item of targets) {
        await offlineStore.setStatus(item.idempotencyKey, 'syncing', null);
        try {
          await params.orderRepo.createOrder({
            ...item.payload,
            createdAt: item.payload.createdAt ?? item.createdAt,
            isOffline: true,
          });
          await offlineStore.removeConfirmed(item.idempotencyKey);
          synced += 1;
        } catch (err) {
          const norm = normalizeError(err);
          await offlineStore.setStatus(item.idempotencyKey, 'failed', norm.userMessage);
          failed += 1;
          if (norm.retryable) break;
        }
      }
    } catch {
      // Ignore SQLite read errors in non-native environments
    }
    return { synced, failed, skippedDueToLock: false };
  })();

  inFlightSync = run;
  try {
    return await run;
  } finally {
    inFlightSync = null;
  }
}

// In-memory catalog freshness tracker (per business) so rapid tab switches don't
// hammer Supabase with 5-6 SELECTs every few seconds, while product/inventory
// edits immediately invalidate the cache.
const catalogFetchedAt = new Map<string, number>();

export function markCatalogFresh(businessId: string): void {
  catalogFetchedAt.set(businessId, Date.now());
}

export function isCatalogFresh(businessId: string, ttlMs = 60_000): boolean {
  const ts = catalogFetchedAt.get(businessId);
  return ts !== undefined && Date.now() - ts < ttlMs;
}

export function invalidateCatalogCache(businessId?: string): void {
  if (businessId) {
    catalogFetchedAt.delete(businessId);
  } else {
    catalogFetchedAt.clear();
  }
}
