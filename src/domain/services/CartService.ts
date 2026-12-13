import { Centavos, mulDivRound } from '../money';
import { CartLine, Discount, OrderTotals, PricingConfig, PricingService } from '../pricing';
import { AddonIngredient, OptionChoice, Product, SubstituteIngredient } from '../entities/types';

export interface CartItem {
  key: string;
  product: Product;
  choices: OptionChoice[];
  substitute?: SubstituteIngredient;
  addons?: AddonIngredient[];
  quantity: number;
  note?: string;
  discountBps?: number;
}

export function formatCentavos(amount: Centavos, currency = 'PHP'): string {
  const symbol = currency === 'PHP' ? '₱' : `${currency} `;
  return `${symbol}${(amount / 100).toLocaleString('en-PH', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export class CartService {
  private items: CartItem[] = [];
  private discount?: Discount;
  private pricing: PricingService;

  constructor(config: PricingConfig) {
    this.pricing = new PricingService(config);
  }

  updatePricingConfig(config: PricingConfig): void {
    this.pricing = new PricingService(config);
  }

  getItems(): readonly CartItem[] {
    return this.items;
  }

  getDiscount(): Discount | undefined {
    return this.discount;
  }

  setDiscount(discount?: Discount): void {
    this.discount = discount;
  }

  addItem(
    product: Product,
    selectedChoices: OptionChoice[],
    quantity = 1,
    note?: string,
    substitute?: SubstituteIngredient,
    addons?: AddonIngredient[]
  ): void {
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new RangeError('Quantity must be at least 1');
    }

    const chosenIds = new Set(selectedChoices.map((c) => c.id));
    for (const group of product.optionGroups) {
      const count = group.choices.filter((c) => chosenIds.has(c.id)).length;
      if (group.isRequired && count === 0) {
        throw new Error(`Please select an option for ${group.name}`);
      }
      if (!group.isMulti && count > 1) {
        throw new Error(`Only one option allowed for ${group.name}`);
      }
    }

    const sortedChoices = [...selectedChoices].sort((a, b) => a.id.localeCompare(b.id));
    const sortedAddons = addons && addons.length > 0 ? [...addons].sort((a, b) => a.id.localeCompare(b.id)) : undefined;
    const trimmedNote = note?.trim() || undefined;
    const subKey = substitute?.id ?? '';
    const addonKey = sortedAddons ? sortedAddons.map((a) => a.id).join(',') : '';
    const key = `${product.id}:${sortedChoices.map((c) => c.id).join(',')}:${subKey}:${addonKey}:${trimmedNote ?? ''}`;

    const existing = this.items.find((i) => i.key === key);
    if (existing) {
      existing.quantity += quantity;
    } else {
      this.items.push({
        key,
        product,
        choices: sortedChoices,
        substitute,
        addons: sortedAddons,
        quantity,
        note: trimmedNote,
      });
    }
  }

  updateQuantity(key: string, quantity: number): void {
    if (quantity <= 0) {
      this.items = this.items.filter((i) => i.key !== key);
      return;
    }
    if (!Number.isInteger(quantity)) throw new RangeError('Quantity must be an integer');
    const item = this.items.find((i) => i.key === key);
    if (item) item.quantity = quantity;
  }

  setItemDiscount(key: string, discountBps: number): void {
    if (!Number.isInteger(discountBps) || discountBps < 0 || discountBps > 10000) {
      throw new RangeError('Discount percentage must be between 0% and 100%');
    }
    const item = this.items.find((i) => i.key === key);
    if (item) item.discountBps = discountBps;
  }

  clear(): void {
    this.items = [];
    this.discount = undefined;
  }

  totals(): OrderTotals {
    const lines: CartLine[] = this.items.map((item) => ({
      productName: item.product.name,
      basePrice: item.product.price,
      options: [
        ...item.choices.map((c) => ({ name: c.name, priceDelta: c.priceDelta })),
        ...(item.substitute
          ? [{ name: `Sub ${item.substitute.name}`, priceDelta: item.substitute.substitutePrice }]
          : []),
        ...(item.addons ?? []).map((a) => ({ name: `Extra ${a.name}`, priceDelta: a.addonPrice })),
      ],
      quantity: item.quantity,
    }));
    const itemDiscountTotal = this.items.reduce((sum, item, idx) => {
      const bps = item.discountBps ?? 0;
      if (bps <= 0) return sum;
      const lineAmt = this.pricing.lineTotal(lines[idx]!);
      return sum + mulDivRound(lineAmt, bps, 10000);
    }, 0);

    if (itemDiscountTotal > 0 && !this.discount) {
      return this.pricing.totals(lines, { kind: 'fixed', amount: itemDiscountTotal });
    }
    return this.pricing.totals(lines, this.discount);
  }

  itemCount(): number {
    return this.items.reduce((sum, i) => sum + i.quantity, 0);
  }
}
