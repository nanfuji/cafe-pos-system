import { SupabaseClient } from '@supabase/supabase-js';
import { normalizeError } from '../../core/errors/AppError';
import { Centavos } from '../../domain/money';

export interface DashboardSummary {
  totalSales: Centavos;
  orderCount: number;
  avgOrderValue: Centavos;
  totalCost: Centavos;
  grossProfit: Centavos;
  totalRefunds: Centavos;
  cashSales: Centavos;
  qrSales: Centavos;
  lowStockCount: number;
  paymentBreakdown: Array<{
    method: string;
    verification: string;
    count: number;
    total: Centavos;
  }>;
  topProducts: Array<{
    productName: string;
    qty: number;
    revenue: Centavos;
  }>;
  salesTrend: Array<{
    day: string;
    count: number;
    total: Centavos;
  }>;
}

export interface RoleOption {
  id: string;
  key: string;
  name: string;
}

export interface BusinessMemberItem {
  id: string;
  userId: string;
  fullName: string;
  roleId: string;
  roleKey: string;
  roleName: string;
  branchIds: string[];
  isActive: boolean;
}

export interface ShiftLogItem {
  id: string;
  userId: string;
  fullName: string;
  clockInAt: string;
  clockOutAt: string | null;
}

export class SupabaseManagementRepository {
  constructor(private readonly db: SupabaseClient) {}

  async fetchDashboardSummary(branchId: string, startIso: string, endIso: string): Promise<DashboardSummary> {
    const { data, error } = await this.db.rpc('get_dashboard_summary', {
      p_branch: branchId,
      p_start: startIso,
      p_end: endIso,
    });
    if (error) throw normalizeError(error);

    const row = data as Record<string, unknown>;
    const payments = (row.payment_breakdown as Array<Record<string, unknown>>) ?? [];
    const top = (row.top_products as Array<Record<string, unknown>>) ?? [];
    const trend = (row.sales_trend as Array<Record<string, unknown>>) ?? [];

    return {
      totalSales: Number(row.total_sales ?? 0),
      orderCount: Number(row.order_count ?? 0),
      avgOrderValue: Number(row.avg_order_value ?? 0),
      totalCost: Number(row.total_cost ?? 0),
      grossProfit: Number(row.gross_profit ?? 0),
      totalRefunds: Number(row.total_refunds ?? 0),
      cashSales: Number(row.cash_sales ?? 0),
      qrSales: Number(row.qr_sales ?? 0),
      lowStockCount: Number(row.low_stock_count ?? 0),
      paymentBreakdown: payments.map((p) => ({
        method: String(p.method),
        verification: String(p.verification),
        count: Number(p.count),
        total: Number(p.total),
      })),
      topProducts: top.map((t) => ({
        productName: String(t.product_name),
        qty: Number(t.qty),
        revenue: Number(t.revenue),
      })),
      salesTrend: trend.map((d) => ({
        day: String(d.day),
        count: Number(d.count),
        total: Number(d.total),
      })),
    };
  }

  async cancelOrRefundOrder(
    orderId: string,
    action: 'cancel' | 'refund',
    reason?: string,
    itemIds?: string[]
  ): Promise<void> {
    const { error } = await this.db.rpc('cancel_or_refund_order', {
      p_order: orderId,
      p_action: action,
      p_reason: reason?.trim() || null,
      p_item_ids: itemIds && itemIds.length > 0 ? itemIds : null,
    });
    if (error) throw normalizeError(error);
  }

  async createBranch(businessId: string, name: string, address?: string): Promise<void> {
    const { error } = await this.db.from('branches').insert({
      business_id: businessId,
      name: name.trim(),
      address: address?.trim() || null,
    });
    if (error) throw normalizeError(error);
  }

  async updateBusinessSettings(input: {
    businessId: string;
    taxBasisPoints: number;
    taxInclusive: boolean;
    serviceChargeBasisPoints: number;
    currency: string;
    timezone: string;
  }): Promise<void> {
    const { error } = await this.db.rpc('update_business_settings', {
      p_business: input.businessId,
      p_tax_bps: input.taxBasisPoints,
      p_tax_inclusive: input.taxInclusive,
      p_service_charge_bps: input.serviceChargeBasisPoints,
      p_currency: input.currency.trim().toUpperCase(),
      p_timezone: input.timezone.trim(),
    });
    if (error) throw normalizeError(error);
  }

  async fetchRoles(businessId: string): Promise<RoleOption[]> {
    const { data, error } = await this.db
      .from('roles')
      .select('id, key, name')
      .or(`business_id.is.null,business_id.eq.${businessId}`)
      .order('name');
    if (error) throw normalizeError(error);
    return (data ?? []).map((r) => ({ id: String(r.id), key: String(r.key), name: String(r.name) }));
  }

  async fetchMembers(businessId: string): Promise<BusinessMemberItem[]> {
    const { data, error } = await this.db
      .from('business_members')
      .select('id, user_id, role_id, branch_ids, is_active, roles!inner(key, name)')
      .eq('business_id', businessId);
    if (error) throw normalizeError(error);

    const userIds = (data ?? []).map((m) => String(m.user_id));
    const nameMap = new Map<string, string>();
    if (userIds.length > 0) {
      const { data: profiles } = await this.db
        .from('profiles')
        .select('id, full_name')
        .in('id', userIds);
      for (const p of profiles ?? []) {
        if (p.full_name) nameMap.set(String(p.id), String(p.full_name));
      }
    }

    return (data ?? []).map((m) => {
      const role = m.roles as unknown as { key: string; name: string };
      const uid = String(m.user_id);
      return {
        id: String(m.id),
        userId: uid,
        fullName: nameMap.get(uid) ?? uid.slice(0, 8),
        roleId: String(m.role_id),
        roleKey: role.key,
        roleName: role.name,
        branchIds: (m.branch_ids as string[]) ?? [],
        isActive: Boolean(m.is_active),
      };
    });
  }

  async inviteMember(businessId: string, email: string, roleId: string): Promise<void> {
    const { error } = await this.db.rpc('invite_member_by_email', {
      p_business: businessId,
      p_email: email.trim(),
      p_role_id: roleId,
      p_branch_ids: [],
    });
    if (error) throw normalizeError(error);
  }

  async updateMember(input: {
    businessId: string;
    memberId: string;
    roleId: string;
    branchIds: string[];
    isActive: boolean;
  }): Promise<void> {
    const { error } = await this.db.rpc('update_member_role', {
      p_business: input.businessId,
      p_member_id: input.memberId,
      p_role_id: input.roleId,
      p_branch_ids: input.branchIds,
      p_is_active: input.isActive,
    });
    if (error) throw normalizeError(error);
  }

  async removeMember(businessId: string, memberId: string): Promise<void> {
    const { error } = await this.db.rpc('remove_business_member', {
      p_business: businessId,
      p_member_id: memberId,
    });
    if (error) throw normalizeError(error);
  }

  async deleteBusiness(businessId: string): Promise<void> {
    const { error } = await this.db.rpc('delete_business', {
      p_business: businessId,
    });
    if (error) throw normalizeError(error);
  }

  async renameBusiness(businessId: string, name: string): Promise<void> {
    const { error } = await this.db.rpc('rename_business', {
      p_business: businessId,
      p_name: name.trim(),
    });
    if (error) throw normalizeError(error);
  }

  async clockInShift(businessId: string, branchId: string, atIso?: string): Promise<void> {
    const { error } = await this.db.rpc('clock_in_shift', {
      p_business: businessId,
      p_branch: branchId,
      p_at: atIso ?? null,
    });
    if (error) throw normalizeError(error);
  }

  async clockOutShift(businessId: string, atIso?: string): Promise<void> {
    const { error } = await this.db.rpc('clock_out_shift', {
      p_business: businessId,
      p_at: atIso ?? null,
    });
    if (error) throw normalizeError(error);
  }

  async fetchShiftLogs(
    businessId: string,
    options: { startIso?: string; endIso?: string; limit?: number; offset?: number } = {}
  ): Promise<ShiftLogItem[]> {
    const limit = options.limit ?? 50;
    const offset = options.offset ?? 0;

    let query = this.db
      .from('employee_shifts')
      .select('id, user_id, clock_in_at, clock_out_at')
      .eq('business_id', businessId)
      .order('clock_in_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (options.startIso) query = query.gte('clock_in_at', options.startIso);
    if (options.endIso) query = query.lt('clock_in_at', options.endIso);

    const { data, error } = await query;
    if (error) throw normalizeError(error);

    const userIds = Array.from(new Set((data ?? []).map((s) => String(s.user_id))));
    const nameMap = new Map<string, string>();
    if (userIds.length > 0) {
      const { data: profiles } = await this.db
        .from('profiles')
        .select('id, full_name')
        .in('id', userIds);
      for (const p of profiles ?? []) {
        if (p.full_name) nameMap.set(String(p.id), String(p.full_name));
      }
    }

    return (data ?? []).map((s) => {
      const uid = String(s.user_id);
      return {
        id: String(s.id),
        userId: uid,
        fullName: nameMap.get(uid) ?? uid.slice(0, 8),
        clockInAt: String(s.clock_in_at),
        clockOutAt: s.clock_out_at ? String(s.clock_out_at) : null,
      };
    });
  }
}
