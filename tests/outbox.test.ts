import { canQueueOffline } from '../src/domain/services/OutboxPolicy';

describe('OutboxPolicy', () => {
  it('allows only cash orders to be queued offline', () => {
    expect(canQueueOffline('cash')).toBe(true);
    expect(canQueueOffline('gcash')).toBe(false);
    expect(canQueueOffline('maya')).toBe(false);
    expect(canQueueOffline('card_external')).toBe(false);
  });
});
