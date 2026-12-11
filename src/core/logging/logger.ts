const SENSITIVE_KEYS = new Set([
  'password',
  'token',
  'access_token',
  'refresh_token',
  'apikey',
  'api_key',
  'secret',
  'authorization',
  'cookie',
]);

function redact(value: unknown, depth = 0): unknown {
  if (depth > 4 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redact(v, depth + 1);
  }
  return out;
}

export const logger = {
  info(event: string, meta?: Record<string, unknown>): void {
    if (__DEV__) {
      console.info(JSON.stringify({ level: 'info', event, ...(meta ? { meta: redact(meta) } : {}) }));
    }
  },
  warn(event: string, meta?: Record<string, unknown>): void {
    console.warn(JSON.stringify({ level: 'warn', event, ...(meta ? { meta: redact(meta) } : {}) }));
  },
  error(event: string, err?: unknown, meta?: Record<string, unknown>): void {
    const message = err instanceof Error ? err.message : String(err ?? '');
    console.error(
      JSON.stringify({ level: 'error', event, message, ...(meta ? { meta: redact(meta) } : {}) })
    );
  },
};
