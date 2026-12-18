import * as SQLite from 'expo-sqlite';
import { MemberContext } from '../../domain/entities/types';
import { Centavos } from '../../domain/money';
import { canQueueOffline, OutboxStatus } from '../../domain/services/OutboxPolicy';
import { CatalogSnapshot } from '../repositories/CatalogRepository';
import { CreateOrderInput } from '../repositories/OrderRepository';

export interface OutboxOrder {
  idempotencyKey: string;
  businessId: string;
  branchId: string;
  payload: CreateOrderInput;
  totalCentavos: Centavos;
  status: OutboxStatus;
  lastError: string | null;
  createdAt: string;
}

export type OfflineActionKind =
  | 'expense_add'
  | 'petty_cash_set'
  | 'stock_adjust'
  | 'shift_clock_in'
  | 'shift_clock_out';

export interface OfflineActionItem<T = Record<string, unknown>> {
  id: string;
  businessId: string;
  branchId: string | null;
  kind: OfflineActionKind;
  payload: T;
  status: OutboxStatus;
  lastError: string | null;
  createdAt: string;
}

class OfflineStore {
  private dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

  private async getDb(): Promise<SQLite.SQLiteDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = (async () => {
        const db = await SQLite.openDatabaseAsync('cafe_pos_offline.db');
        await db.execAsync(`
          CREATE TABLE IF NOT EXISTS catalog_cache (
            business_id TEXT PRIMARY KEY NOT NULL,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS order_outbox (
            idempotency_key TEXT PRIMARY KEY NOT NULL,
            business_id TEXT NOT NULL,
            branch_id TEXT NOT NULL,
            payload TEXT NOT NULL,
            total_centavos INTEGER NOT NULL,
            status TEXT NOT NULL,
            last_error TEXT,
            created_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS auth_context_cache (
            user_id TEXT PRIMARY KEY NOT NULL,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS kv_cache (
            cache_key TEXT PRIMARY KEY NOT NULL,
            payload TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          CREATE TABLE IF NOT EXISTS action_outbox (
            id TEXT PRIMARY KEY NOT NULL,
            business_id TEXT NOT NULL,
            branch_id TEXT,
            kind TEXT NOT NULL,
            payload TEXT NOT NULL,
            status TEXT NOT NULL,
            last_error TEXT,
            created_at TEXT NOT NULL
          );
        `);
        return db;
      })().catch((err) => {
        this.dbPromise = null;
        throw err;
      });
    }
    return this.dbPromise;
  }

  async saveCatalog(businessId: string, snapshot: CatalogSnapshot): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      `INSERT INTO catalog_cache (business_id, payload, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(business_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      businessId,
      JSON.stringify(snapshot),
      new Date().toISOString()
    );
  }

  async loadCatalog(businessId: string): Promise<{ snapshot: CatalogSnapshot; updatedAt: string } | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ payload: string; updated_at: string }>(
      'SELECT payload, updated_at FROM catalog_cache WHERE business_id = ?',
      businessId
    );
    if (!row) return null;
    return {
      snapshot: JSON.parse(row.payload) as CatalogSnapshot,
      updatedAt: row.updated_at,
    };
  }

  async enqueueOrder(
    businessId: string,
    input: CreateOrderInput,
    totalCentavos: Centavos
  ): Promise<void> {
    if (!canQueueOffline(input.payment.method)) {
      throw new Error('This payment method cannot be queued offline.');
    }
    const db = await this.getDb();
    await db.runAsync(
      `INSERT OR IGNORE INTO order_outbox (idempotency_key, business_id, branch_id, payload, total_centavos, status, last_error, created_at)
       VALUES (?, ?, ?, ?, ?, 'local', NULL, ?)`,
      input.idempotencyKey,
      businessId,
      input.branchId,
      JSON.stringify(input),
      totalCentavos,
      new Date().toISOString()
    );
  }

  async enqueueCashOrder(
    businessId: string,
    input: CreateOrderInput,
    totalCentavos: Centavos
  ): Promise<void> {
    return this.enqueueOrder(businessId, input, totalCentavos);
  }

  async listPendingOrders(businessId: string): Promise<OutboxOrder[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<{
      idempotency_key: string;
      business_id: string;
      branch_id: string;
      payload: string;
      total_centavos: number;
      status: OutboxStatus;
      last_error: string | null;
      created_at: string;
    }>(
      'SELECT * FROM order_outbox WHERE business_id = ? ORDER BY created_at ASC',
      businessId
    );
    return rows.map((r) => ({
      idempotencyKey: r.idempotency_key,
      businessId: r.business_id,
      branchId: r.branch_id,
      payload: JSON.parse(r.payload) as CreateOrderInput,
      totalCentavos: r.total_centavos,
      status: r.status,
      lastError: r.last_error,
      createdAt: r.created_at,
    }));
  }

  async setStatus(idempotencyKey: string, status: OutboxStatus, lastError: string | null): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      'UPDATE order_outbox SET status = ?, last_error = ? WHERE idempotency_key = ?',
      status,
      lastError,
      idempotencyKey
    );
  }

  async removeConfirmed(idempotencyKey: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync('DELETE FROM order_outbox WHERE idempotency_key = ?', idempotencyKey);
  }

  async saveMemberContexts(userId: string, contexts: MemberContext[]): Promise<void> {
    const db = await this.getDb();
    const serializable = contexts.map((c) => ({
      ...c,
      permissions: Array.from(c.permissions),
    }));
    await db.runAsync(
      `INSERT INTO auth_context_cache (user_id, payload, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      userId,
      JSON.stringify(serializable),
      new Date().toISOString()
    );
  }

  async loadMemberContexts(userId: string): Promise<MemberContext[] | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ payload: string }>(
      'SELECT payload FROM auth_context_cache WHERE user_id = ?',
      userId
    );
    if (!row) return null;
    const raw = JSON.parse(row.payload) as Array<
      Omit<MemberContext, 'permissions'> & { permissions: string[] }
    >;
    return raw.map((c) => ({
      ...c,
      permissions: new Set(c.permissions),
    }));
  }

  async clearAuthAndCatalogCaches(userId?: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync('DELETE FROM catalog_cache');
    await db.runAsync('DELETE FROM kv_cache');
    if (userId) {
      await db.runAsync('DELETE FROM auth_context_cache WHERE user_id = ?', userId);
    } else {
      await db.runAsync('DELETE FROM auth_context_cache');
    }
  }

  async saveCache<T>(key: string, data: T): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      `INSERT INTO kv_cache (cache_key, payload, updated_at)
       VALUES (?, ?, ?)
       ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`,
      key,
      JSON.stringify(data),
      new Date().toISOString()
    );
  }

  async loadCache<T>(key: string): Promise<{ data: T; updatedAt: string } | null> {
    const db = await this.getDb();
    const row = await db.getFirstAsync<{ payload: string; updated_at: string }>(
      'SELECT payload, updated_at FROM kv_cache WHERE cache_key = ?',
      key
    );
    if (!row) return null;
    try {
      return { data: JSON.parse(row.payload) as T, updatedAt: row.updated_at };
    } catch {
      return null;
    }
  }

  async enqueueAction<T>(input: {
    id: string;
    businessId: string;
    branchId?: string | null;
    kind: OfflineActionKind;
    payload: T;
    createdAt?: string;
  }): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      `INSERT OR IGNORE INTO action_outbox (id, business_id, branch_id, kind, payload, status, last_error, created_at)
       VALUES (?, ?, ?, ?, ?, 'local', NULL, ?)`,
      input.id,
      input.businessId,
      input.branchId ?? null,
      input.kind,
      JSON.stringify(input.payload),
      input.createdAt ?? new Date().toISOString()
    );
  }

  async listPendingActions(businessId: string): Promise<OfflineActionItem[]> {
    const db = await this.getDb();
    const rows = await db.getAllAsync<{
      id: string;
      business_id: string;
      branch_id: string | null;
      kind: OfflineActionKind;
      payload: string;
      status: OutboxStatus;
      last_error: string | null;
      created_at: string;
    }>(
      'SELECT * FROM action_outbox WHERE business_id = ? ORDER BY created_at ASC',
      businessId
    );
    return rows.map((r) => ({
      id: r.id,
      businessId: r.business_id,
      branchId: r.branch_id,
      kind: r.kind,
      payload: JSON.parse(r.payload) as Record<string, unknown>,
      status: r.status,
      lastError: r.last_error,
      createdAt: r.created_at,
    }));
  }

  async setActionStatus(id: string, status: OutboxStatus, lastError: string | null): Promise<void> {
    const db = await this.getDb();
    await db.runAsync(
      'UPDATE action_outbox SET status = ?, last_error = ? WHERE id = ?',
      status,
      lastError,
      id
    );
  }

  async removeConfirmedAction(id: string): Promise<void> {
    const db = await this.getDb();
    await db.runAsync('DELETE FROM action_outbox WHERE id = ?', id);
  }
}

export const offlineStore = new OfflineStore();
