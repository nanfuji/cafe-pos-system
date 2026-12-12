export type StockStatus = 'ok' | 'low' | 'out';

export function classifyStock(quantity: number, lowStockThreshold: number): StockStatus {
  if (quantity <= 0) return 'out';
  if (quantity <= lowStockThreshold) return 'low';
  return 'ok';
}

export function normalizeAdjustmentDelta(
  reason: 'restock' | 'waste' | 'adjustment',
  rawAmount: string
): number | null {
  const trimmed = rawAmount.trim();
  if (!/^-?\d+(\.\d{1,3})?$/.test(trimmed)) return null;
  const num = Number.parseFloat(trimmed);
  if (!Number.isFinite(num) || num === 0) return null;

  if (reason === 'restock') return num > 0 ? num : null;
  if (reason === 'waste') return num > 0 ? -num : num < 0 ? num : null;
  return num;
}
