export type ErrorCode =
  | 'AUTH_REQUIRED'
  | 'AUTH_INVALID_CREDENTIALS'
  | 'PERMISSION_DENIED'
  | 'NOT_FOUND'
  | 'VALIDATION_ERROR'
  | 'INSUFFICIENT_PAYMENT'
  | 'DUPLICATE_REFERENCE'
  | 'NETWORK_ERROR'
  | 'UNKNOWN_ERROR';

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    public readonly userMessage: string,
    public readonly retryable = false,
    cause?: unknown
  ) {
    super(userMessage, { cause });
    this.name = 'AppError';
  }
}

const PG_CODE_MAP: Record<string, { code: ErrorCode; message: string }> = {
  '28000': { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' },
  '42501': { code: 'PERMISSION_DENIED', message: 'You do not have permission for this action.' },
  P0002: { code: 'NOT_FOUND', message: 'The requested item or branch is unavailable.' },
  '22023': { code: 'VALIDATION_ERROR', message: 'Please check your input and try again.' },
  '23505': { code: 'DUPLICATE_REFERENCE', message: 'This reference or record already exists.' },
  '54000': { code: 'VALIDATION_ERROR', message: 'Account limit reached.' },
};

/** Maps raw Supabase/network errors to safe user-facing AppErrors without leaking DB internals. */
export function normalizeError(err: unknown): AppError {
  if (err instanceof AppError) return err;

  if (typeof err === 'object' && err !== null) {
    const rec = err as Record<string, unknown>;
    const pgCode = typeof rec.code === 'string' ? rec.code : undefined;
    const msg = typeof rec.message === 'string' ? rec.message : '';

    if (pgCode && PG_CODE_MAP[pgCode]) {
      const mapped = PG_CODE_MAP[pgCode];
      if (msg.includes('insufficient payment')) {
        return new AppError('INSUFFICIENT_PAYMENT', 'Cash tendered is less than the order total.');
      }
      return new AppError(mapped.code, mapped.message, false, err);
    }

    if (pgCode === 'PGRST301' || msg.toLowerCase().includes('jwt expired')) {
      return new AppError('AUTH_REQUIRED', 'Your session expired. Please sign in again.', false, err);
    }

    if (msg.toLowerCase().includes('email not confirmed')) {
      return new AppError('AUTH_REQUIRED', 'Please confirm your email before signing in.', false, err);
    }

    if (msg.toLowerCase().includes('user already registered')) {
      return new AppError('VALIDATION_ERROR', 'An account with this email already exists.', false, err);
    }

    if (msg.toLowerCase().includes('invalid login credentials')) {
      return new AppError('AUTH_INVALID_CREDENTIALS', 'Invalid email or password.');
    }

    const lowerMsg = msg.toLowerCase();
    if (
      lowerMsg.includes('network') ||
      lowerMsg.includes('fetch') ||
      lowerMsg.includes('load failed') ||
      lowerMsg.includes('offline')
    ) {
      return new AppError('NETWORK_ERROR', 'Network connection unavailable. Please try again.', true, err);
    }
  }

  return new AppError('UNKNOWN_ERROR', 'Something went wrong. Please try again.', false, err);
}
