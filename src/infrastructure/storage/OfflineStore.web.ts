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

const CATALOG_PREFIX = 'astro_pos_catalog_';
const CONTEXT_PREFIX = 'astro_pos_context_';
const KV_PREFIX = 'astro_pos_kv_';
const OUTBOX_KEY = 'astro_pos_outbox_v1';
const ACTION_OUTBOX_KEY = 'astro_pos_action_outbox_v1';

function readStorage(key: string): string | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string, throwOnError = false): void {
  try {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
  } catch (err) {
    if (throwOnError) {
      throw new Error('Local browser storage is full. Please sync pending orders or free up space.');
    }
  }
}

class WebOfflineStore {
  async saveCatalog(businessId: string, snapshot: CatalogSnapshot): Promise<void> {
    writeStorage(
      `${CATALOG_PREFIX}${businessId}`,
      JSON.stringify({ snapshot, updatedAt: new Date().toISOString() })
    );
  }

  async loadCatalog(businessId: string): Promise<{ snapshot: CatalogSnapshot; updatedAt: string } | null> {
    const raw = readStorage(`${CATALOG_PREFIX}${businessId}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { snapshot: CatalogSnapshot; updatedAt: string };
    } catch {
      return null;
    }
  }

  private readAllOutbox(): OutboxOrder[] {
    const raw = readStorage(OUTBOX_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as OutboxOrder[];
    } catch {
      return [];
    }
  }

  private writeAllOutbox(list: OutboxOrder[], throwOnError = false): void {
    writeStorage(OUTBOX_KEY, JSON.stringify(list), throwOnError);
  }

  async enqueueOrder(
    businessId: string,
    input: CreateOrderInput,
    totalCentavos: Centavos
  ): Promise<void> {
    if (!canQueueOffline(input.payment.method)) {
      throw new Error('This payment method cannot be queued offline.');
    }
    const all = this.readAllOutbox();
    if (all.some((o) => o.idempotencyKey === input.idempotencyKey)) return;
    all.push({
      idempotencyKey: input.idempotencyKey,
      businessId,
      branchId: input.branchId,
      payload: input,
      totalCentavos,
      status: 'local',
      lastError: null,
      createdAt: new Date().toISOString(),
    });
    this.writeAllOutbox(all, true);
  }

  async enqueueCashOrder(
    businessId: string,
    input: CreateOrderInput,
    totalCentavos: Centavos
  ): Promise<void> {
    return this.enqueueOrder(businessId, input, totalCentavos);
  }

  async listPendingOrders(businessId: string): Promise<OutboxOrder[]> {
    return this.readAllOutbox().filter((o) => o.businessId === businessId);
  }

  async setStatus(idempotencyKey: string, status: OutboxStatus, lastError: string | null): Promise<void> {
    const all = this.readAllOutbox();
    const target = all.find((o) => o.idempotencyKey === idempotencyKey);
    if (target) {
      target.status = status;
      target.lastError = lastError;
      this.writeAllOutbox(all);
    }
  }

  async removeConfirmed(idempotencyKey: string): Promise<void> {
    const next = this.readAllOutbox().filter((o) => o.idempotencyKey !== idempotencyKey);
    this.writeAllOutbox(next);
  }

  async saveMemberContexts(userId: string, contexts: MemberContext[]): Promise<void> {
    const serializable = contexts.map((c) => ({
      ...c,
      permissions: Array.from(c.permissions),
    }));
    writeStorage(`${CONTEXT_PREFIX}${userId}`, JSON.stringify(serializable));
  }

  async loadMemberContexts(userId: string): Promise<MemberContext[] | null> {
    const raw = readStorage(`${CONTEXT_PREFIX}${userId}`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Array<
        Omit<MemberContext, 'permissions'> & { permissions: string[] }
      >;
      return parsed.map((c) => ({
        ...c,
        permissions: new Set(c.permissions),
      }));
    } catch {
      return null;
    }
  }

  async clearAuthAndCatalogCaches(userId?: string): Promise<void> {
    if (typeof window === 'undefined') return;
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (!key) continue;
        if (key.startsWith(CATALOG_PREFIX) || key.startsWith(KV_PREFIX)) {
          toRemove.push(key);
        } else if (userId ? key === `${CONTEXT_PREFIX}${userId}` : key.startsWith(CONTEXT_PREFIX)) {
          toRemove.push(key);
        }
      }
      for (const k of toRemove) {
        window.localStorage.removeItem(k);
      }
    } catch {
      // Ignore storage access errors
    }
  }

  async saveCache<T>(key: string, data: T): Promise<void> {
    writeStorage(
      `${KV_PREFIX}${key}`,
      JSON.stringify({ data, updatedAt: new Date().toISOString() })
    );
  }

  async loadCache<T>(key: string): Promise<{ data: T; updatedAt: string } | null> {
    const raw = readStorage(`${KV_PREFIX}${key}`);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as { data: T; updatedAt: string };
    } catch {
      return null;
    }
  }

  private readAllActions(): OfflineActionItem[] {
    const raw = readStorage(ACTION_OUTBOX_KEY);
    if (!raw) return [];
    try {
      return JSON.parse(raw) as OfflineActionItem[];
    } catch {
      return [];
    }
  }

  private writeAllActions(list: OfflineActionItem[], throwOnError = false): void {
    writeStorage(ACTION_OUTBOX_KEY, JSON.stringify(list), throwOnError);
  }

  async enqueueAction<T>(input: {
    id: string;
    businessId: string;
    branchId?: string | null;
    kind: OfflineActionKind;
    payload: T;
    createdAt?: string;
  }): Promise<void> {
    const all = this.readAllActions();
    if (all.some((a) => a.id === input.id)) return;
    all.push({
      id: input.id,
      businessId: input.businessId,
      branchId: input.branchId ?? null,
      kind: input.kind,
      payload: input.payload as Record<string, unknown>,
      status: 'local',
      lastError: null,
      createdAt: input.createdAt ?? new Date().toISOString(),
    });
    this.writeAllActions(all, true);
  }

  async listPendingActions(businessId: string): Promise<OfflineActionItem[]> {
    return this.readAllActions()
      .filter((a) => a.businessId === businessId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  }

  async setActionStatus(id: string, status: OutboxStatus, lastError: string | null): Promise<void> {
    const all = this.readAllActions();
    const target = all.find((a) => a.id === id);
    if (target) {
      target.status = status;
      target.lastError = lastError;
      this.writeAllActions(all);
    }
  }

  async removeConfirmedAction(id: string): Promise<void> {
    const next = this.readAllActions().filter((a) => a.id !== id);
    this.writeAllActions(next);
  }
}

export const offlineStore = new WebOfflineStore();
