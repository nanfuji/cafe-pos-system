import { SupabaseClient } from '@supabase/supabase-js';
import { normalizeError } from '../../core/errors/AppError';
import { Centavos } from '../../domain/money';
import { OrderReceipt, PaymentMethod } from '../../domain/entities/types';

export interface CreateOrderItemPayload {
  productId: string;
  choiceIds: string[];
  substituteIngredientId?: string;
  addonIngredientIds?: string[];
  discountBps?: number;
  quantity: number;
  note?: string;
}

export interface CreateOrderInput {
  branchId: string;
  idempotencyKey: string;
  items: CreateOrderItemPayload[];
  payment:
    | { method: 'cash'; tendered: Centavos }
    | { method: Exclude<PaymentMethod, 'cash'>; reference: string };
  discountBasisPoints?: number;
  discountAmount?: Centavos;
  notes?: string;
  createdAt?: string;
  isOffline?: boolean;
}

export interface OrderSummary {
  id: string;
  receiptNo: number;
  status: string;
  total: Centavos;
  createdAt: string;
  paymentMethod: string;
  verification: string;
  paymentReference: string | null;
  isOffline?: boolean;
  details?: OrderDetails;
}

export interface OrderDetailItem {
  id: string;
  productName: string;
  unitPrice: Centavos;
  quantity: number;
  options: Array<{ group?: string; name: string; price_delta?: number }>;
  note: string | null;
  lineTotal: Centavos;
  isRefunded: boolean;
}

export interface OrderDetails {
  id: string;
  receiptNo: number;
  status: string;
  subtotal: Centavos;
  discount: Centavos;
  serviceCharge: Centavos;
  tax: Centavos;
  total: Centavos;
  notes: string | null;
  createdAt: string;
  paymentMethod: string;
  verification: string;
  paymentReference: string | null;
  tendered: Centavos;
  changeGiven: Centavos;
  isOffline?: boolean;
  items: OrderDetailItem[];
}

export interface RegisterExpenseItem {
  id: string;
  amount: Centavos;
  description: string;
  createdAt: string;
}

export interface RegisterSummary {
  totalSales: Centavos;
  cashSales: Centavos;
  qrSales: Centavos;
  orderCount: number;
  pettyCash: Centavos;
  totalExpenses: Centavos;
  expectedCashInRegister: Centavos;
}

export interface FetchOrdersOptions {
  startIso?: string;
  endIso?: string;
  ascending?: boolean;
  limit?: number;
  offset?: number;
}

export interface IOrderRepository {
  createOrder(input: CreateOrderInput): Promise<OrderReceipt>;
  fetchRecentOrders(branchId: string, options?: FetchOrdersOptions): Promise<OrderSummary[]>;
  fetchRegisterSummary(
    branchId: string,
    startIso: string,
    endIso: string,
    shiftDate?: string
  ): Promise<RegisterSummary>;
  setPettyCash(branchId: string, shiftDate: string, amount: Centavos, note?: string): Promise<void>;
}

export class SupabaseOrderRepository implements IOrderRepository {
  constructor(private readonly db: SupabaseClient) {}

  async createOrder(input: CreateOrderInput): Promise<OrderReceipt> {
    const { data, error } = await this.db.rpc('create_order', {
      p_branch: input.branchId,
      p_idempotency_key: input.idempotencyKey,
      p_items: input.items.map((i) => ({
        product_id: i.productId,
        choice_ids: i.choiceIds,
        quantity: i.quantity,
        ...(i.substituteIngredientId ? { substitute_ingredient_id: i.substituteIngredientId } : {}),
        ...(i.addonIngredientIds && i.addonIngredientIds.length > 0
          ? { addon_ingredient_ids: i.addonIngredientIds }
          : {}),
        ...(i.discountBps ? { discount_bps: i.discountBps } : {}),
        ...(i.note ? { note: i.note } : {}),
      })),
      p_payment: input.payment,
      p_discount_bps: input.discountBasisPoints ?? 0,
      p_notes: input.notes ?? null,
      p_discount_amount: input.discountAmount ?? 0,
      p_created_at: input.createdAt ?? null,
      p_is_offline: Boolean(input.isOffline),
    });

    if (error) throw normalizeError(error);

    const row = data as Record<string, unknown>;
    return {
      orderId: String(row.order_id),
      receiptNo: Number(row.receipt_no),
      subtotal: Number(row.subtotal),
      discount: Number(row.discount),
      serviceCharge: Number(row.service_charge),
      tax: Number(row.tax),
      total: Number(row.total),
      tendered: Number(row.tendered),
      change: Number(row.change),
      duplicate: Boolean(row.duplicate),
    };
  }

  private mapOrderDetails(data: Record<string, unknown>): OrderDetails {
    const payments =
      (data.payments as Array<{
        method: string;
        verification: string;
        reference: string | null;
        tendered: number;
        change_given: number;
      }>) ?? [];
    const p = payments[0];
    const rawItems =
      (data.order_items as Array<{
        id: string;
        product_name: string;
        unit_price: number;
        quantity: number;
        options: Array<{ group?: string; name: string; price_delta?: number }>;
        note: string | null;
        line_total: number;
        is_refunded: boolean;
      }>) ?? [];

    return {
      id: String(data.id),
      receiptNo: Number(data.receipt_no),
      status: String(data.status),
      subtotal: Number(data.subtotal),
      discount: Number(data.discount),
      serviceCharge: Number(data.service_charge),
      tax: Number(data.tax),
      total: Number(data.total),
      notes: (data.notes as string | null) ?? null,
      createdAt: String(data.created_at),
      paymentMethod: p?.method ?? 'unknown',
      verification: p?.verification ?? 'unknown',
      paymentReference: p?.reference ?? null,
      tendered: Number(p?.tendered ?? data.total),
      changeGiven: Number(p?.change_given ?? 0),
      isOffline: Boolean(data.is_offline),
      items: rawItems.map((it) => ({
        id: String(it.id),
        productName: String(it.product_name),
        unitPrice: Number(it.unit_price),
        quantity: Number(it.quantity),
        options: it.options ?? [],
        note: it.note ?? null,
        lineTotal: Number(it.line_total),
        isRefunded: Boolean(it.is_refunded),
      })),
    };
  }

  async fetchRecentOrders(branchId: string, options: FetchOrdersOptions = {}): Promise<OrderSummary[]> {
    let query = this.db
      .from('orders')
      .select(`
        id, receipt_no, status, subtotal, discount, service_charge, tax, total, notes, created_at, is_offline,
        order_items ( id, product_name, unit_price, quantity, options, note, line_total, is_refunded ),
        payments ( method, verification, reference, tendered, change_given )
      `)
      .eq('branch_id', branchId);

    if (options.startIso) query = query.gte('created_at', options.startIso);
    if (options.endIso) query = query.lt('created_at', options.endIso);

    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    const { data, error } = await query
      .order('created_at', { ascending: options.ascending ?? false })
      .range(offset, offset + limit - 1);

    if (error) throw normalizeError(error);

    return (data ?? []).map((o) => {
      const details = this.mapOrderDetails(o as unknown as Record<string, unknown>);
      return {
        id: details.id,
        receiptNo: details.receiptNo,
        status: details.status,
        total: details.total,
        createdAt: details.createdAt,
        paymentMethod: details.paymentMethod,
        verification: details.verification,
        paymentReference: details.paymentReference,
        isOffline: details.isOffline,
        details,
      };
    });
  }

  async fetchOrderDetails(orderId: string): Promise<OrderDetails> {
    const { data, error } = await this.db
      .from('orders')
      .select(`
        id, receipt_no, status, subtotal, discount, service_charge, tax, total, notes, created_at, is_offline,
        order_items ( id, product_name, unit_price, quantity, options, note, line_total, is_refunded ),
        payments ( method, verification, reference, tendered, change_given )
      `)
      .eq('id', orderId)
      .single();

    if (error) throw normalizeError(error);
    return this.mapOrderDetails(data as unknown as Record<string, unknown>);
  }

  async fetchRegisterSummary(
    branchId: string,
    startIso: string,
    endIso: string,
    shiftDate?: string
  ): Promise<RegisterSummary> {
    const { data, error } = await this.db.rpc('get_register_summary', {
      p_branch: branchId,
      p_start: startIso,
      p_end: endIso,
      p_shift_date: shiftDate ?? null,
    });
    if (error) throw normalizeError(error);
    const row = data as Record<string, unknown>;
    return {
      totalSales: Number(row.total_sales ?? 0),
      cashSales: Number(row.cash_sales ?? 0),
      qrSales: Number(row.qr_sales ?? 0),
      orderCount: Number(row.order_count ?? 0),
      pettyCash: Number(row.petty_cash ?? 0),
      totalExpenses: Number(row.total_expenses ?? 0),
      expectedCashInRegister: Number(row.expected_cash_in_register ?? 0),
    };
  }

  async fetchExpenses(branchId: string, shiftDate?: string): Promise<RegisterExpenseItem[]> {
    let query = this.db
      .from('register_expenses')
      .select('id, amount, description, created_at')
      .eq('branch_id', branchId);

    if (shiftDate) {
      query = query.eq('shift_date', shiftDate);
    }

    const { data, error } = await query
      .order('shift_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(200);
    if (error) throw normalizeError(error);
    return (data ?? []).map((e) => ({
      id: String(e.id),
      amount: Number(e.amount),
      description: String(e.description),
      createdAt: String(e.created_at),
    }));
  }

  async addExpense(
    branchId: string,
    shiftDate: string,
    amount: Centavos,
    description: string
  ): Promise<void> {
    const { error } = await this.db.rpc('add_register_expense', {
      p_branch: branchId,
      p_shift_date: shiftDate,
      p_amount: amount,
      p_description: description.trim(),
    });
    if (error) throw normalizeError(error);
  }

  async updateExpense(expenseId: string, amount: Centavos, description: string): Promise<void> {
    const { error } = await this.db.rpc('update_register_expense', {
      p_expense_id: expenseId,
      p_amount: amount,
      p_description: description.trim(),
    });
    if (error) throw normalizeError(error);
  }

  async deleteExpense(expenseId: string): Promise<void> {
    const { error } = await this.db.rpc('delete_register_expense', {
      p_expense_id: expenseId,
    });
    if (error) throw normalizeError(error);
  }

  async setPettyCash(
    branchId: string,
    shiftDate: string,
    amount: Centavos,
    note?: string
  ): Promise<void> {
    const { error } = await this.db.rpc('set_petty_cash', {
      p_branch: branchId,
      p_shift_date: shiftDate,
      p_amount: amount,
      p_note: note?.trim() || null,
    });
    if (error) throw normalizeError(error);
  }
}
