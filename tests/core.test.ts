import { AppError, normalizeError } from '../src/core/errors/AppError';
import { parsePesoToCentavos } from '../src/domain/money';

describe('normalizeError', () => {
  it('preserves existing AppError', () => {
    const err = new AppError('PERMISSION_DENIED', 'Nope');
    expect(normalizeError(err)).toBe(err);
  });

  it('maps PostgreSQL insufficient payment without leaking raw DB details', () => {
    const err = normalizeError({ code: '22023', message: 'insufficient payment on line 42' });
    expect(err.code).toBe('INSUFFICIENT_PAYMENT');
    expect(err.userMessage).not.toContain('line 42');
  });

  it('maps JWT expired and unconfirmed email errors', () => {
    expect(normalizeError({ code: 'PGRST301', message: 'JWT expired' }).code).toBe('AUTH_REQUIRED');
    expect(normalizeError({ message: 'Email not confirmed' }).code).toBe('AUTH_REQUIRED');
    expect(normalizeError({ message: 'User already registered' }).code).toBe('VALIDATION_ERROR');
  });

  it('maps unknown errors to a generic safe message', () => {
    const err = normalizeError(new Error('relation "public.secret_table" does not exist'));
    expect(err.code).toBe('UNKNOWN_ERROR');
    expect(err.userMessage).not.toContain('secret_table');
  });
});

describe('parsePesoToCentavos', () => {
  it('parses valid decimal currency strings strictly', () => {
    expect(parsePesoToCentavos('120')).toBe(12000);
    expect(parsePesoToCentavos('120.5')).toBe(12050);
    expect(parsePesoToCentavos('0.05')).toBe(5);
  });

  it('rejects trailing junk, scientific notation, negatives, and overflow', () => {
    for (const bad of ['100abc', '1e20', '-5', '12.345', '', '99999999999999999']) {
      expect(parsePesoToCentavos(bad)).toBeNull();
    }
  });
});
