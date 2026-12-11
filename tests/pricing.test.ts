import { CashPayment, CartLine, PricingService } from '../src/domain/pricing';

const spanishLatte: CartLine = {
  productName: 'Iced Spanish Latte',
  basePrice: 12000,
  options: [
    { name: 'Large', priceDelta: 2000 },
    { name: 'Extra Espresso Shot', priceDelta: 3000 },
  ],
  quantity: 2,
};

describe('PricingService', () => {
  const exclusive = new PricingService({ taxBasisPoints: 1200, taxInclusive: false, serviceChargeBasisPoints: 0 });
  const inclusive = new PricingService({ taxBasisPoints: 1200, taxInclusive: true, serviceChargeBasisPoints: 0 });

  it('prices the example order: (120+20+30) x 2 = 340.00', () => {
    expect(exclusive.lineTotal(spanishLatte)).toBe(34000);
  });

  it('adds exclusive tax', () => {
    const t = exclusive.totals([spanishLatte]);
    expect(t).toEqual({ subtotal: 34000, discount: 0, serviceCharge: 0, tax: 4080, total: 38080 });
  });

  it('extracts inclusive tax without changing the total', () => {
    const t = inclusive.totals([spanishLatte]);
    expect(t.total).toBe(34000);
    expect(t.tax).toBe(3643); // 34000 - round(34000/1.12)
  });

  it('applies percent and capped fixed discounts', () => {
    expect(exclusive.totals([spanishLatte], { kind: 'percent', basisPoints: 1000 }).discount).toBe(3400);
    expect(exclusive.totals([spanishLatte], { kind: 'fixed', amount: 999999 }).total).toBe(0);
  });

  it('applies service charge before tax', () => {
    const svc = new PricingService({ taxBasisPoints: 1200, taxInclusive: false, serviceChargeBasisPoints: 1000 });
    const t = svc.totals([spanishLatte]);
    expect(t.serviceCharge).toBe(3400);
    expect(t.total).toBe(37400 + 4488);
  });

  it('rejects invalid quantities and negative money', () => {
    expect(() => exclusive.lineTotal({ ...spanishLatte, quantity: 0 })).toThrow(RangeError);
    expect(() => exclusive.lineTotal({ ...spanishLatte, basePrice: -1 })).toThrow(RangeError);
    expect(() => exclusive.lineTotal({ ...spanishLatte, basePrice: 1.5 })).toThrow(RangeError);
  });

  it('has no float drift across many lines', () => {
    const lines: CartLine[] = Array.from({ length: 1000 }, () => ({ productName: 'x', basePrice: 10, options: [], quantity: 1 }));
    expect(exclusive.totals(lines).subtotal).toBe(10000);
  });
});

describe('PricingService validation (QA P-1)', () => {
  it('rejects NaN, fractional and negative rates', () => {
    for (const bad of [NaN, 1.5, -1, Infinity]) {
      expect(() => new PricingService({ taxBasisPoints: bad, taxInclusive: false, serviceChargeBasisPoints: 0 })).toThrow(RangeError);
    }
  });
  it('rounds half up and handles a 100% discount', () => {
    const s0 = new PricingService({ taxBasisPoints: 0, taxInclusive: false, serviceChargeBasisPoints: 0 });
    expect(() => s0.totals([{ productName: 'x', basePrice: 100, options: [], quantity: 1 }], { kind: 'percent', basisPoints: 12.5 })).toThrow(RangeError);
    const large = new PricingService({ taxBasisPoints: 1200, taxInclusive: false, serviceChargeBasisPoints: 0 });
    expect(large.totals([{ productName: 'x', basePrice: 500_000_000_000, options: [], quantity: 1 }]).tax).toBe(60_000_000_000);
    const s = new PricingService({ taxBasisPoints: 1200, taxInclusive: false, serviceChargeBasisPoints: 0 });
    const line: CartLine = { productName: 'x', basePrice: 5, options: [], quantity: 1 };
    expect(s.totals([line]).tax).toBe(1); // 0.6 -> 1
    expect(s.totals([line], { kind: 'percent', basisPoints: 10000 }).total).toBe(0);
  });
});

describe('CashPayment', () => {
  it('computes change', () => expect(CashPayment.change(38080, 50000)).toBe(11920));
  it('accepts exact payment', () => expect(CashPayment.change(100, 100)).toBe(0));
  it('rejects insufficient payment', () => expect(() => CashPayment.change(100, 99)).toThrow('insufficient'));
});
