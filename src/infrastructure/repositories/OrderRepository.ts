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
}

export interface IOrderRepository {
  createOrder(input: CreateOrderInput): Promise<OrderReceipt>;
  fetchRecentOrders(branchId: string, limit?: number): Promise<OrderSummary[]>;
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

  async fetchRecentOrders(branchId: string, limit = 30): Promise<OrderSummary[]> {
    const { data, error } = await this.db
      .from('orders')
      .select('id, receipt_no, status, total, created_at, payments ( method, verification )')
      .eq('branch_id', branchId)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw normalizeError(error);

    return (data ?? []).map((o) => {
      const payments = (o.payments as Array<{ method: string; verification: string }>) ?? [];
      const firstPay = payments[0];
      return {
        id: String(o.id),
        receiptNo: Number(o.receipt_no),
        status: String(o.status),
        total: Number(o.total),
        createdAt: String(o.created_at),
        paymentMethod: firstPay?.method ?? 'unknown',
        verification: firstPay?.verification ?? 'unknown',
      };
    });
  }
}
