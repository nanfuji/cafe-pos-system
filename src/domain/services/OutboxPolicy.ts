import { PaymentMethod } from '../entities/types';

export type OutboxStatus = 'local' | 'syncing' | 'failed';

/**
 * Cash and manually-verified electronic/card payments (confirmed via SMS/terminal
 * by staff) may be queued offline and synced when connectivity returns.
 */
export function canQueueOffline(method: PaymentMethod): boolean {
  return method === 'cash' || method === 'gcash' || method === 'maya' || method === 'card_external';
}
