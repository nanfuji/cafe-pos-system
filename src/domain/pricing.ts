import { Centavos, assertCentavos, mulDivRound } from './money';

export interface SelectedOption {
  name: string;
  /** price delta in centavos (size upcharge, add-on price, ...) */
  priceDelta: Centavos;
}

export interface CartLine {
  productName: string;
  basePrice: Centavos;
  options: SelectedOption[];
  quantity: number;
}

export type Discount =
  | { kind: 'percent'; basisPoints: number } // 1000 = 10%
  | { kind: 'fixed'; amount: Centavos };

export interface PricingConfig {
  /** VAT/tax rate in basis points (1200 = 12%) */
  taxBasisPoints: number;
  /** true: listed prices already include tax (PH retail convention) */
  taxInclusive: boolean;
  serviceChargeBasisPoints: number;
}

export interface OrderTotals {
  subtotal: Centavos;
  discount: Centavos;
  serviceCharge: Centavos;
  tax: Centavos;
  total: Centavos;
}

export class PricingService {
  constructor(private readonly config: PricingConfig) {
    for (const r of [config.taxBasisPoints, config.serviceChargeBasisPoints]) {
      if (!Number.isInteger(r) || r < 0) throw new RangeError('rates must be non-negative integers (basis points)');
    }
  }

  lineTotal(line: CartLine): Centavos {
    if (!Number.isInteger(line.quantity) || line.quantity < 1) {
      throw new RangeError('quantity must be a positive integer');
    }
    assertCentavos(line.basePrice, 'basePrice');
    const unit = line.options.reduce((sum, o) => {
      assertCentavos(o.priceDelta, 'priceDelta');
      return sum + o.priceDelta;
    }, line.basePrice);
    return unit * line.quantity;
  }

  /** Display-only on the client. The server recomputes authoritative totals. */
  totals(lines: CartLine[], discount?: Discount): OrderTotals {
    const subtotal = lines.reduce((s, l) => s + this.lineTotal(l), 0);
    const discountAmt = this.discountAmount(subtotal, discount);
    const net = subtotal - discountAmt;
    const serviceCharge = mulDivRound(net, this.config.serviceChargeBasisPoints, 10000);
    const base = net + serviceCharge;
    const rate = this.config.taxBasisPoints;
    let tax: Centavos;
    let total: Centavos;
    if (this.config.taxInclusive) {
      tax = base - mulDivRound(base, 10000, 10000 + rate);
      total = base;
    } else {
      tax = mulDivRound(base, rate, 10000);
      total = base + tax;
    }
    for (const v of [subtotal, discountAmt, serviceCharge, tax, total]) {
      if (!Number.isSafeInteger(v)) throw new RangeError('amount out of safe range');
    }
    return { subtotal, discount: discountAmt, serviceCharge, tax, total };
  }

  private discountAmount(subtotal: Centavos, d?: Discount): Centavos {
    if (!d) return 0;
    if (d.kind === 'percent') {
      if (!Number.isInteger(d.basisPoints) || d.basisPoints < 0 || d.basisPoints > 10000) throw new RangeError('invalid percent discount');
      return mulDivRound(subtotal, d.basisPoints, 10000);
    }
    assertCentavos(d.amount, 'discount');
    return Math.min(d.amount, subtotal);
  }
}

export class CashPayment {
  /** Returns change in centavos; throws if the tendered amount is insufficient. */
  static change(total: Centavos, tendered: Centavos): Centavos {
    assertCentavos(total, 'total');
    assertCentavos(tendered, 'tendered');
    if (tendered < total) throw new RangeError('insufficient payment');
    return tendered - total;
  }
}
