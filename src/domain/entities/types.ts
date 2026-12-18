import { Centavos } from '../money';

export type PaymentMethod = 'cash' | 'gcash' | 'maya' | 'card_external';

export interface Business {
  id: string;
  name: string;
  businessType: string;
  currency: string;
  timezone: string;
  taxBasisPoints: number;
  taxInclusive: boolean;
  serviceChargeBasisPoints: number;
}

export interface Branch {
  id: string;
  businessId: string;
  name: string;
  address: string | null;
  isActive: boolean;
}

export interface MemberContext {
  business: Business;
  branches: Branch[];
  roleKey: string;
  roleName: string;
  permissions: Set<string>;
}

export interface Category {
  id: string;
  name: string;
  sortOrder: number;
}

export interface OptionChoice {
  id: string;
  groupId: string;
  name: string;
  priceDelta: Centavos;
  isAvailable: boolean;
  sortOrder: number;
}

export interface OptionGroup {
  id: string;
  productId: string;
  name: string;
  isRequired: boolean;
  isMulti: boolean;
  sortOrder: number;
  choices: OptionChoice[];
}

export interface SubstituteIngredient {
  id: string;
  name: string;
  substitutePrice: Centavos;
  subDeductQty?: number | null;
}

export interface AddonIngredient {
  id: string;
  name: string;
  unit: string;
  addonPrice: Centavos;
  addonQty: number;
}

export interface RecipeLine {
  ingredientId: string;
  quantity: number;
}

export interface Product {
  id: string;
  categoryId: string | null;
  name: string;
  price: Centavos;
  imagePath: string | null;
  isAvailable: boolean;
  allowSweetness?: boolean;
  allowSubstitute?: boolean;
  allowAddons?: boolean;
  optionGroups: OptionGroup[];
}

export interface OrderReceipt {
  orderId: string;
  receiptNo: number;
  subtotal: Centavos;
  discount: Centavos;
  serviceCharge: Centavos;
  tax: Centavos;
  total: Centavos;
  tendered: Centavos;
  change: Centavos;
  duplicate: boolean;
}
