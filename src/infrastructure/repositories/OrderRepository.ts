import { SupabaseClient } from '@supabase/supabase-js';
import { normalizeError } from '../../core/errors/AppError';
import { Centavos } from '../../domain/money';
import { OrderReceipt, PaymentMethod } from '../../domain/entities/types';

export interface CreateOrderItemPayload {
  productId: string;
  choiceIds: string[];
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
  notes?: string;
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
}

export interface RegisterSummary {
  totalSales: Centavos;
  cashSales: Centavos;
  orderCount: number;
  pettyCash: Centavos;
  expectedCashInRegister: Centavos;
}

export interface FetchOrdersOptions {
  startIso?: string;
  endIso?: string;
  ascending?: boolean;
  limit?: number;
}

export interface IOrderRepository {
  createOrder(input: CreateOrderInput): Promise<OrderReceipt>;
  fetchRecentOrders(branchId: string, options?: FetchOrdersOptions): Promise<OrderSummary[]>;
  fetchRegisterSummary(
    branchId: string,
    startIso: string,
    endIso: string,
    shiftDate: string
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
        ...(i.note ? { note: i.note } : {}),
      })),
      p_payment: input.payment,
      p_discount_bps: input.discountBasisPoints ?? 0,
      p_notes: input.notes ?? null,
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

  async fetchRecentOrders(branchId: string, options: FetchOrdersOptions = {}): Promise<OrderSummary[]> {
    let query = this.db
      .from('orders')
      .select('id, receipt_no, status, total, created_at, payments ( method, verification, reference )')
      .eq('branch_id', branchId);

    if (options.startIso) query = query.gte('created_at', options.startIso);
    if (options.endIso) query = query.lt('created_at', options.endIso);

    const { data, error } = await query
      .order('created_at', { ascending: options.ascending ?? false })
      .limit(options.limit ?? 50);

    if (error) throw normalizeError(error);

    return (data ?? []).map((o) => {
      const payments =
        (o.payments as Array<{ method: string; verification: string; reference: string | null }>) ??
        [];
      const firstPay = payments[0];
      return {
        id: String(o.id),
        receiptNo: Number(o.receipt_no),
        status: String(o.status),
        total: Number(o.total),
        createdAt: String(o.created_at),
        paymentMethod: firstPay?.method ?? 'unknown',
        verification: firstPay?.verification ?? 'unknown',
        paymentReference: firstPay?.reference ?? null,
      };
    });
  }

  async fetchRegisterSummary(
    branchId: string,
    startIso: string,
    endIso: string,
    shiftDate: string
  ): Promise<RegisterSummary> {
    const { data, error } = await this.db.rpc('get_register_summary', {
      p_branch: branchId,
      p_start: startIso,
      p_end: endIso,
      p_shift_date: shiftDate,
    });
    if (error) throw normalizeError(error);
    const row = data as Record<string, unknown>;
    return {
      totalSales: Number(row.total_sales ?? 0),
      cashSales: Number(row.cash_sales ?? 0),
      orderCount: Number(row.order_count ?? 0),
      pettyCash: Number(row.petty_cash ?? 0),
      expectedCashInRegister: Number(row.expected_cash_in_register ?? 0),
    };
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
