import { Product } from '../src/domain/entities/types';
import { CartService, formatCentavos } from '../src/domain/services/CartService';

const latte: Product = {
  id: 'prod-1',
  categoryId: 'cat-1',
  name: 'Iced Spanish Latte',
  price: 12000,
  imagePath: null,
  isAvailable: true,
  optionGroups: [
    {
      id: 'grp-size',
      productId: 'prod-1',
      name: 'Size',
      isRequired: true,
      isMulti: false,
      sortOrder: 1,
      choices: [
        { id: 'sz-reg', groupId: 'grp-size', name: 'Regular', priceDelta: 0, isAvailable: true, sortOrder: 1 },
        { id: 'sz-lrg', groupId: 'grp-size', name: 'Large', priceDelta: 2000, isAvailable: true, sortOrder: 2 },
      ],
    },
    {
      id: 'grp-addons',
      productId: 'prod-1',
      name: 'Add-ons',
      isRequired: false,
      isMulti: true,
      sortOrder: 2,
      choices: [
        { id: 'add-shot', groupId: 'grp-addons', name: 'Extra Espresso Shot', priceDelta: 3000, isAvailable: true, sortOrder: 1 },
        { id: 'add-oat', groupId: 'grp-addons', name: 'Oat Milk', priceDelta: 2500, isAvailable: true, sortOrder: 2 },
      ],
    },
  ],
};

describe('CartService', () => {
  it('merges identical product+option lines and computes totals', () => {
    const cart = new CartService({ taxBasisPoints: 1200, taxInclusive: true, serviceChargeBasisPoints: 0 });
    const large = latte.optionGroups[0]!.choices[1]!;
    const shot = latte.optionGroups[1]!.choices[0]!;

    cart.addItem(latte, [large, shot], 1);
    cart.addItem(latte, [shot, large], 1);

    expect(cart.getItems()).toHaveLength(1);
    expect(cart.itemCount()).toBe(2);
    expect(cart.totals().total).toBe(34000);
  });

  it('enforces required and single-select option groups', () => {
    const cart = new CartService({ taxBasisPoints: 0, taxInclusive: true, serviceChargeBasisPoints: 0 });
    expect(() => cart.addItem(latte, [], 1)).toThrow('Size');
    expect(() => cart.addItem(latte, latte.optionGroups[0]!.choices, 1)).toThrow('Only one option');
  });

  it('removes item when quantity updated to 0', () => {
    const cart = new CartService({ taxBasisPoints: 0, taxInclusive: true, serviceChargeBasisPoints: 0 });
    cart.addItem(latte, [latte.optionGroups[0]!.choices[0]!], 2);
    const key = cart.getItems()[0]!.key;
    cart.updateQuantity(key, 0);
    expect(cart.getItems()).toHaveLength(0);
  });

  it('adds substitute ingredient upcharge to cart totals', () => {
    const cart = new CartService({ taxBasisPoints: 0, taxInclusive: true, serviceChargeBasisPoints: 0 });
    const reg = latte.optionGroups[0]!.choices[0]!;
    cart.addItem(latte, [reg], 1, 'Less Ice', { id: 'ing-oat', name: 'Oat Milk', substitutePrice: 5000 });
    expect(cart.totals().total).toBe(17000);
  });

  it('adds inventory-backed add-ons to cart totals and merges matching addon sets', () => {
    const cart = new CartService({ taxBasisPoints: 0, taxInclusive: true, serviceChargeBasisPoints: 0 });
    const reg = latte.optionGroups[0]!.choices[0]!;
    const extraShot = { id: 'ing-esp', name: 'Espresso', unit: 'shots', addonPrice: 3000, addonQty: 1 };
    const extraSyrup = { id: 'ing-syr', name: 'Vanilla Syrup', unit: 'ml', addonPrice: 1500, addonQty: 15 };
    cart.addItem(latte, [reg], 1, undefined, undefined, [extraShot, extraSyrup]);
    cart.addItem(latte, [reg], 1, undefined, undefined, [extraSyrup, extraShot]);
    expect(cart.getItems()).toHaveLength(1);
    expect(cart.itemCount()).toBe(2);
    expect(cart.totals().total).toBe(33000);
  });

  it('applies per-item percentage discount only to that item', () => {
    const cart = new CartService({ taxBasisPoints: 0, taxInclusive: true, serviceChargeBasisPoints: 0 });
    const reg = latte.optionGroups[0]!.choices[0]!;
    const water: Product = { id: 'prod-2', categoryId: 'cat-1', name: 'Water', price: 3000, imagePath: null, isAvailable: true, optionGroups: [] };
    cart.addItem(latte, [reg], 1); // 120.00
    cart.addItem(water, [], 1);    // 30.00
    const latteKey = cart.getItems()[0]!.key;
    cart.setItemDiscount(latteKey, 2000); // 20% off 120.00 = 24.00
    const t = cart.totals();
    expect(t.discount).toBe(2400);
    expect(t.total).toBe(12600);
  });

  it('formats PHP centavos cleanly', () => {
    expect(formatCentavos(34000)).toBe('₱340.00');
  });
});
