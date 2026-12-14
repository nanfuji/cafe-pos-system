import { canQueueOffline } from '../src/domain/services/OutboxPolicy';

describe('OutboxPolicy', () => {
  it('allows cash and manually verified electronic/card orders to be queued offline', () => {
    expect(canQueueOffline('cash')).toBe(true);
    expect(canQueueOffline('gcash')).toBe(true);
    expect(canQueueOffline('maya')).toBe(true);
    expect(canQueueOffline('card_external')).toBe(true);
  });
});
