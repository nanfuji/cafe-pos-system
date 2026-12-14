import { SupabaseClient } from '@supabase/supabase-js';
import { normalizeError } from '../../core/errors/AppError';
import { Centavos } from '../../domain/money';
import { AddonIngredient, Category, OptionChoice, OptionGroup, Product, RecipeLine, SubstituteIngredient } from '../../domain/entities/types';

export interface CatalogSnapshot {
  categories: Category[];
  products: Product[];
  substitutes: SubstituteIngredient[];
  addons?: AddonIngredient[];
}

export interface ProductAdminDetails {
  cost: Centavos;
  substituteQty: number | null;
  recipe: RecipeLine[];
}

export interface SaveProductWithOptionsInput {
  productId?: string;
  categoryId: string | null;
  name: string;
  price: Centavos;
  cost: Centavos;
  substituteQty?: number | null;
  isAvailable: boolean;
  hasHotIced: boolean;
  allowSweetness?: boolean;
  allowSubstitute?: boolean;
  allowAddons?: boolean;
  addons: Array<{ name: string; priceDelta: Centavos }>;
  recipe: RecipeLine[];
}

export interface ICatalogRepository {
  fetchCatalog(businessId: string): Promise<CatalogSnapshot>;
  fetchProductAdminDetails(businessId: string, productId: string): Promise<ProductAdminDetails>;
  createCategory(businessId: string, name: string, sortOrder?: number): Promise<Category>;
  saveProductWithOptions(businessId: string, input: SaveProductWithOptionsInput): Promise<string>;
  archiveProduct(businessId: string, productId: string, categoryId: string | null): Promise<void>;
}

export class SupabaseCatalogRepository implements ICatalogRepository {
  constructor(private readonly db: SupabaseClient) {}

  async fetchCatalog(businessId: string): Promise<CatalogSnapshot> {
    const [catRes, prodRes, grpRes, chcRes, subRes, addonRes] = await Promise.all([
      this.db
        .from('categories')
        .select('id, name, sort_order')
        .eq('business_id', businessId)
        .is('archived_at', null)
        .order('sort_order')
        .order('name'),
      this.db
        .from('products')
        .select('id, category_id, name, price, image_path, is_available, allow_sweetness, allow_substitute, allow_addons')
        .eq('business_id', businessId)
        .is('archived_at', null)
        .order('name'),
      this.db
        .from('option_groups')
        .select('id, product_id, name, is_required, is_multi, sort_order')
        .eq('business_id', businessId)
        .order('sort_order'),
      this.db
        .from('option_choices')
        .select('id, group_id, name, price_delta, is_available, sort_order')
        .eq('business_id', businessId)
        .eq('is_available', true)
        .order('sort_order'),
      this.db
        .from('ingredients')
        .select('id, name, substitute_price')
        .eq('business_id', businessId)
        .is('archived_at', null)
        .not('substitute_price', 'is', null)
        .order('name'),
      this.db
        .from('ingredients')
        .select('id, name, unit, addon_price, addon_qty')
        .eq('business_id', businessId)
        .is('archived_at', null)
        .not('addon_price', 'is', null)
        .order('name'),
    ]);

    if (catRes.error) throw normalizeError(catRes.error);
    if (prodRes.error) throw normalizeError(prodRes.error);
    if (grpRes.error) throw normalizeError(grpRes.error);
    if (chcRes.error) throw normalizeError(chcRes.error);
    if (subRes.error) throw normalizeError(subRes.error);
    if (addonRes.error) throw normalizeError(addonRes.error);

    const choicesByGroup = new Map<string, OptionChoice[]>();
    for (const c of chcRes.data ?? []) {
      const gid = String(c.group_id);
      const list = choicesByGroup.get(gid) ?? [];
      list.push({
        id: String(c.id),
        groupId: gid,
        name: String(c.name),
        priceDelta: Number(c.price_delta),
        isAvailable: Boolean(c.is_available),
        sortOrder: Number(c.sort_order),
      });
      choicesByGroup.set(gid, list);
    }

    const groupsByProduct = new Map<string, OptionGroup[]>();
    for (const g of grpRes.data ?? []) {
      const pid = String(g.product_id);
      const gid = String(g.id);
      const list = groupsByProduct.get(pid) ?? [];
      list.push({
        id: gid,
        productId: pid,
        name: String(g.name),
        isRequired: Boolean(g.is_required),
        isMulti: Boolean(g.is_multi),
        sortOrder: Number(g.sort_order),
        choices: choicesByGroup.get(gid) ?? [],
      });
      groupsByProduct.set(pid, list);
    }

    const categories: Category[] = (catRes.data ?? []).map((c) => ({
      id: String(c.id),
      name: String(c.name),
      sortOrder: Number(c.sort_order),
    }));

    const products: Product[] = (prodRes.data ?? []).map((p) => {
      const pid = String(p.id);
      return {
        id: pid,
        categoryId: (p.category_id as string | null) ?? null,
        name: String(p.name),
        price: Number(p.price),
        imagePath: (p.image_path as string | null) ?? null,
        isAvailable: Boolean(p.is_available),
        allowSweetness: Boolean(p.allow_sweetness),
        allowSubstitute: Boolean(p.allow_substitute),
        allowAddons: Boolean(p.allow_addons),
        optionGroups: groupsByProduct.get(pid) ?? [],
      };
    });

    const substitutes: SubstituteIngredient[] = (subRes.data ?? []).map((s) => ({
      id: String(s.id),
      name: String(s.name),
      substitutePrice: Number(s.substitute_price),
    }));

    const addons: AddonIngredient[] = (addonRes.data ?? []).map((a) => ({
      id: String(a.id),
      name: String(a.name),
      unit: String(a.unit),
      addonPrice: Number(a.addon_price),
      addonQty: a.addon_qty === null || a.addon_qty === undefined ? 1 : Number(a.addon_qty),
    }));

    return { categories, products, substitutes, addons };
  }

  async fetchProductAdminDetails(businessId: string, productId: string): Promise<ProductAdminDetails> {
    const [costRes, recRes, prodRes] = await Promise.all([
      this.db
        .from('product_costs')
        .select('cost')
        .eq('product_id', productId)
        .eq('business_id', businessId)
        .maybeSingle(),
      this.db
        .from('recipe_items')
        .select('ingredient_id, quantity')
        .eq('product_id', productId)
        .eq('business_id', businessId),
      this.db
        .from('products')
        .select('substitute_qty')
        .eq('id', productId)
        .eq('business_id', businessId)
        .maybeSingle(),
    ]);
    if (costRes.error) throw normalizeError(costRes.error);
    if (recRes.error) throw normalizeError(recRes.error);
    if (prodRes.error) throw normalizeError(prodRes.error);

    return {
      cost: costRes.data ? Number(costRes.data.cost) : 0,
      substituteQty:
        prodRes.data?.substitute_qty === null || prodRes.data?.substitute_qty === undefined
          ? null
          : Number(prodRes.data.substitute_qty),
      recipe: (recRes.data ?? []).map((r) => ({
        ingredientId: String(r.ingredient_id),
        quantity: Number(r.quantity),
      })),
    };
  }

  async createCategory(businessId: string, name: string, sortOrder = 0): Promise<Category> {
    const { data, error } = await this.db
      .from('categories')
      .insert({ business_id: businessId, name: name.trim(), sort_order: sortOrder })
      .select('id, name, sort_order')
      .single();
    if (error) throw normalizeError(error);
    return { id: String(data.id), name: String(data.name), sortOrder: Number(data.sort_order) };
  }

  async saveProductWithOptions(businessId: string, input: SaveProductWithOptionsInput): Promise<string> {
    const { data, error } = await this.db.rpc('save_product_with_options', {
      p_business: businessId,
      p_product_id: input.productId ?? null,
      p_category_id: input.categoryId,
      p_name: input.name.trim(),
      p_price: input.price,
      p_is_available: input.isAvailable,
      p_has_hot_iced: input.hasHotIced,
      p_addons: input.addons.map((a) => ({ name: a.name.trim(), price_delta: a.priceDelta })),
      p_cost: input.cost,
      p_recipe: input.recipe.map((r) => ({ ingredient_id: r.ingredientId, quantity: r.quantity })),
      p_substitute_qty: input.substituteQty ?? null,
      p_allow_sweetness: input.allowSweetness ?? false,
      p_allow_substitute: input.allowSubstitute ?? false,
      p_allow_addons: input.allowAddons ?? false,
    });
    if (error) throw normalizeError(error);
    return String(data);
  }

  async archiveProduct(businessId: string, productId: string, categoryId: string | null): Promise<void> {
    const nowIso = new Date().toISOString();
    const { error } = await this.db
      .from('products')
      .update({ archived_at: nowIso })
      .eq('id', productId)
      .eq('business_id', businessId);
    if (error) throw normalizeError(error);

    if (categoryId) {
      const { count, error: countErr } = await this.db
        .from('products')
        .select('id', { count: 'exact', head: true })
        .eq('business_id', businessId)
        .eq('category_id', categoryId)
        .is('archived_at', null);
      if (!countErr && (count ?? 0) === 0) {
        await this.db
          .from('categories')
          .update({ archived_at: nowIso })
          .eq('id', categoryId)
          .eq('business_id', businessId);
      }
    }
  }
}
