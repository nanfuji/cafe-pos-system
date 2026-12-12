import { classifyStock, normalizeAdjustmentDelta } from '../src/domain/services/InventoryCalculator';

describe('InventoryCalculator', () => {
  it('classifies out, low, and ok stock levels', () => {
    expect(classifyStock(0, 10)).toBe('out');
    expect(classifyStock(-2, 10)).toBe('out');
    expect(classifyStock(10, 10)).toBe('low');
    expect(classifyStock(5.5, 10)).toBe('low');
    expect(classifyStock(10.1, 10)).toBe('ok');
  });

  it('validates and signs adjustment deltas by reason', () => {
    expect(normalizeAdjustmentDelta('restock', '500')).toBe(500);
    expect(normalizeAdjustmentDelta('restock', '-5')).toBeNull();
    expect(normalizeAdjustmentDelta('waste', '25.5')).toBe(-25.5);
    expect(normalizeAdjustmentDelta('waste', '-25.5')).toBe(-25.5);
    expect(normalizeAdjustmentDelta('adjustment', '-10.25')).toBe(-10.25);
    expect(normalizeAdjustmentDelta('adjustment', '0')).toBeNull();
    expect(normalizeAdjustmentDelta('restock', '12abc')).toBeNull();
  });
});
