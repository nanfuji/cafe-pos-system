import { SupabaseClient } from '@supabase/supabase-js';
import { normalizeError } from '../../core/errors/AppError';

export type IngredientUnit = 'ml' | 'g' | 'pc' | 'shot';

export interface IngredientStock {
  id: string;
  name: string;
  unit: IngredientUnit;
  lowStockThreshold: number;
  substitutePrice: number | null;
  substituteQty: number | null;
  addonPrice: number | null;
  addonQty: number | null;
  isBaseMilk: boolean;
  quantity: number;
}

export interface InventoryMovementItem {
  id: number;
  ingredientName: string;
  unit: string;
  delta: number;
  reason: string;
  note: string | null;
  createdAt: string;
}

export class SupabaseInventoryRepository {
  constructor(private readonly db: SupabaseClient) {}

  async fetchIngredientsList(businessId: string): Promise<IngredientStock[]> {
    const { data, error } = await this.db
      .from('ingredients')
      .select('id, name, unit, low_stock_threshold, substitute_price, substitute_qty, addon_price, addon_qty, is_base_milk')
      .eq('business_id', businessId)
      .is('archived_at', null)
      .order('name');
    if (error) throw normalizeError(error);
    return (data ?? []).map((i) => ({
      id: String(i.id),
      name: String(i.name),
      unit: i.unit as IngredientUnit,
      lowStockThreshold: Number(i.low_stock_threshold),
      substitutePrice: i.substitute_price === null ? null : Number(i.substitute_price),
      substituteQty:
        i.substitute_qty === null || i.substitute_qty === undefined ? null : Number(i.substitute_qty),
      addonPrice: i.addon_price === null || i.addon_price === undefined ? null : Number(i.addon_price),
      addonQty: i.addon_qty === null || i.addon_qty === undefined ? null : Number(i.addon_qty),
      isBaseMilk: Boolean(i.is_base_milk),
      quantity: 0,
    }));
  }

  async fetchIngredientsWithStock(businessId: string, branchId: string): Promise<IngredientStock[]> {
    const [ingRes, stkRes] = await Promise.all([
      this.db
        .from('ingredients')
        .select('id, name, unit, low_stock_threshold, substitute_price, substitute_qty, addon_price, addon_qty, is_base_milk')
        .eq('business_id', businessId)
        .is('archived_at', null)
        .order('name'),
      this.db
        .from('stock_levels')
        .select('ingredient_id, quantity')
        .eq('branch_id', branchId),
    ]);

    if (ingRes.error) throw normalizeError(ingRes.error);
    if (stkRes.error) throw normalizeError(stkRes.error);

    const qtyMap = new Map<string, number>();
    for (const s of stkRes.data ?? []) {
      qtyMap.set(String(s.ingredient_id), Number(s.quantity));
    }

    return (ingRes.data ?? []).map((i) => ({
      id: String(i.id),
      name: String(i.name),
      unit: i.unit as IngredientUnit,
      lowStockThreshold: Number(i.low_stock_threshold),
      substitutePrice: i.substitute_price === null ? null : Number(i.substitute_price),
      substituteQty:
        i.substitute_qty === null || i.substitute_qty === undefined ? null : Number(i.substitute_qty),
      addonPrice: i.addon_price === null || i.addon_price === undefined ? null : Number(i.addon_price),
      addonQty: i.addon_qty === null || i.addon_qty === undefined ? null : Number(i.addon_qty),
      isBaseMilk: Boolean(i.is_base_milk),
      quantity: qtyMap.get(String(i.id)) ?? 0,
    }));
  }

  async createIngredient(
    businessId: string,
    input: {
      name: string;
      unit: IngredientUnit;
      lowStockThreshold: number;
      substitutePrice?: number | null;
      substituteQty?: number | null;
      addonPrice?: number | null;
      addonQty?: number | null;
      isBaseMilk?: boolean;
    }
  ): Promise<void> {
    const { error } = await this.db.from('ingredients').insert({
      business_id: businessId,
      name: input.name.trim(),
      unit: input.unit,
      low_stock_threshold: input.lowStockThreshold,
      substitute_price: input.substitutePrice ?? null,
      substitute_qty: input.substituteQty ?? null,
      addon_price: input.addonPrice ?? null,
      addon_qty: input.addonQty ?? null,
      is_base_milk: input.isBaseMilk ?? false,
    });
    if (error) throw normalizeError(error);
  }

  async updateIngredient(
    businessId: string,
    ingredientId: string,
    input: {
      name: string;
      unit: IngredientUnit;
      lowStockThreshold: number;
      substitutePrice: number | null;
      substituteQty: number | null;
      addonPrice: number | null;
      addonQty: number | null;
      isBaseMilk: boolean;
    }
  ): Promise<void> {
    const { error } = await this.db
      .from('ingredients')
      .update({
        name: input.name.trim(),
        unit: input.unit,
        low_stock_threshold: input.lowStockThreshold,
        substitute_price: input.substitutePrice,
        substitute_qty: input.substituteQty,
        addon_price: input.addonPrice,
        addon_qty: input.addonQty,
        is_base_milk: input.isBaseMilk,
      })
      .eq('id', ingredientId)
      .eq('business_id', businessId);
    if (error) throw normalizeError(error);
  }

  async updateIngredientSubstitutePrice(
    businessId: string,
    ingredientId: string,
    substitutePrice: number | null
  ): Promise<void> {
    const { error } = await this.db
      .from('ingredients')
      .update({ substitute_price: substitutePrice })
      .eq('id', ingredientId)
      .eq('business_id', businessId);
    if (error) throw normalizeError(error);
  }

  async archiveIngredient(businessId: string, ingredientId: string): Promise<void> {
    const { error } = await this.db
      .from('ingredients')
      .update({ archived_at: new Date().toISOString() })
      .eq('id', ingredientId)
      .eq('business_id', businessId);
    if (error) throw normalizeError(error);
  }

  async adjustStock(input: {
    branchId: string;
    ingredientId: string;
    delta: number;
    reason: 'restock' | 'waste' | 'adjustment';
    note?: string;
  }): Promise<number> {
    const { data, error } = await this.db.rpc('adjust_stock', {
      p_branch: input.branchId,
      p_ingredient: input.ingredientId,
      p_delta: input.delta,
      p_reason: input.reason,
      p_note: input.note?.trim() || null,
    });
    if (error) throw normalizeError(error);
    return Number(data);
  }

  async fetchMovements(
    branchId: string,
    options: { startIso?: string; endIso?: string; ascending?: boolean; limit?: number; offset?: number } = {}
  ): Promise<InventoryMovementItem[]> {
    let query = this.db
      .from('inventory_movements')
      .select('id, delta, reason, note, created_at, ingredients!inner(name, unit)')
      .eq('branch_id', branchId);

    if (options.startIso) query = query.gte('created_at', options.startIso);
    if (options.endIso) query = query.lt('created_at', options.endIso);

    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    const { data, error } = await query
      .order('created_at', { ascending: options.ascending ?? false })
      .range(offset, offset + limit - 1);

    if (error) throw normalizeError(error);

    return (data ?? []).map((m) => {
      const ing = m.ingredients as unknown as { name: string; unit: string };
      return {
        id: Number(m.id),
        ingredientName: ing.name,
        unit: ing.unit,
        delta: Number(m.delta),
        reason: String(m.reason),
        note: (m.note as string | null) ?? null,
        createdAt: String(m.created_at),
      };
    });
  }
}
