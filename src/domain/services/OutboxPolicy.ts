import { PaymentMethod } from '../entities/types';

export type OutboxStatus = 'local' | 'syncing' | 'failed';

/**
 * Only cash payments may be queued offline. Electronic or external-terminal
 * tenders require live connectivity and must never be marked paid offline.
 */
export function canQueueOffline(method: PaymentMethod): boolean {
  return method === 'cash';
}
