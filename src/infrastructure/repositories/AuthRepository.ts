import { SupabaseClient, Session } from '@supabase/supabase-js';
import { normalizeError } from '../../core/errors/AppError';
import { logger } from '../../core/logging/logger';
import { Branch, Business, MemberContext } from '../../domain/entities/types';

export interface IAuthRepository {
  getSession(): Promise<Session | null>;
  onAuthStateChange(cb: (session: Session | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, fullName: string): Promise<{ needsEmailConfirmation: boolean }>;
  signOut(): Promise<void>;
  signOutOthers(): Promise<void>;
  signOutLocal(): Promise<void>;
  claimActiveSession(token: string): Promise<boolean>;
  verifyActiveSession(token: string): Promise<boolean>;
  releaseActiveSession(token: string): Promise<void>;
  resetPassword(email: string): Promise<void>;
  loadMemberContexts(userId?: string): Promise<MemberContext[]>;
  createBusiness(name: string, businessType?: string): Promise<string>;
}

export class SupabaseAuthRepository implements IAuthRepository {
  constructor(private readonly db: SupabaseClient) {}

  async getSession(): Promise<Session | null> {
    const { data, error } = await this.db.auth.getSession();
    if (error) throw normalizeError(error);
    return data.session;
  }

  onAuthStateChange(cb: (session: Session | null) => void): () => void {
    const { data } = this.db.auth.onAuthStateChange((_event, session) => {
      cb(session);
    });
    return () => data.subscription.unsubscribe();
  }

  async signIn(email: string, password: string): Promise<void> {
    const { error } = await this.db.auth.signInWithPassword({
      email: email.trim().toLowerCase(),
      password,
    });
    if (error) {
      logger.warn('auth.sign_in_failed');
      throw normalizeError(error);
    }
    logger.info('auth.sign_in_ok');
  }

  async signUp(email: string, password: string, fullName: string): Promise<{ needsEmailConfirmation: boolean }> {
    const { data, error } = await this.db.auth.signUp({
      email: email.trim().toLowerCase(),
      password,
      options: { data: { full_name: fullName.trim() } },
    });
    if (error) throw normalizeError(error);
    return { needsEmailConfirmation: !data.session };
  }

  async signOut(): Promise<void> {
    const { error } = await this.db.auth.signOut();
    if (error) throw normalizeError(error);
  }

  async signOutOthers(): Promise<void> {
    const { error } = await this.db.auth.signOut({ scope: 'others' });
    if (error) throw normalizeError(error);
  }

  async signOutLocal(): Promise<void> {
    const { error } = await this.db.auth.signOut({ scope: 'local' });
    if (error) throw normalizeError(error);
  }

  async claimActiveSession(token: string): Promise<boolean> {
    const { data, error } = await this.db.rpc('claim_active_session', { p_session_token: token });
    if (error) throw normalizeError(error);
    return Boolean(data);
  }

  async verifyActiveSession(token: string): Promise<boolean> {
    const { data, error } = await this.db.rpc('verify_active_session', { p_session_token: token });
    if (error) throw normalizeError(error);
    return Boolean(data);
  }

  async releaseActiveSession(token: string): Promise<void> {
    const { error } = await this.db.rpc('release_active_session', { p_session_token: token });
    if (error) throw normalizeError(error);
  }

  async resetPassword(email: string): Promise<void> {
    const { error } = await this.db.auth.resetPasswordForEmail(email.trim().toLowerCase());
    if (error) throw normalizeError(error);
  }

  async loadMemberContexts(userId?: string): Promise<MemberContext[]> {
    let uid = userId;
    if (!uid) {
      const { data: userData, error: userErr } = await this.db.auth.getUser();
      if (userErr) throw normalizeError(userErr);
      uid = userData.user?.id;
    }
    if (!uid) return [];

    const { data: members, error } = await this.db
      .from('business_members')
      .select(`
        business_id,
        branch_ids,
        is_active,
        businesses!inner ( id, name, business_type, currency, timezone, settings, deleted_at ),
        roles!inner ( key, name, role_permissions ( permission_code ) )
      `)
      .eq('user_id', uid)
      .eq('is_active', true)
      .is('businesses.deleted_at', null);

    if (error) throw normalizeError(error);
    if (!members || members.length === 0) return [];

    const bizIds = members.map((m) => m.business_id as string);
    const { data: branches, error: branchErr } = await this.db
      .from('branches')
      .select('id, business_id, name, address, is_active')
      .in('business_id', bizIds)
      .eq('is_active', true)
      .order('name');

    if (branchErr) throw normalizeError(branchErr);

    return members.map((m) => {
      const bRow = m.businesses as unknown as Record<string, unknown>;
      const rRow = m.roles as unknown as {
        key: string;
        name: string;
        role_permissions: Array<{ permission_code: string }>;
      };
      const settings = (bRow.settings as Record<string, unknown>) ?? {};
      const allowedBranchIds = (m.branch_ids as string[]) ?? [];

      const business: Business = {
        id: String(bRow.id),
        name: String(bRow.name),
        businessType: String(bRow.business_type ?? 'coffee_shop'),
        currency: String(bRow.currency ?? 'PHP'),
        timezone: String(bRow.timezone ?? 'Asia/Manila'),
        taxBasisPoints: Number(settings.tax_bps ?? 0),
        taxInclusive: settings.tax_inclusive !== false,
        serviceChargeBasisPoints: Number(settings.service_charge_bps ?? 0),
      };

      const bizBranches: Branch[] = (branches ?? [])
        .filter(
          (br) =>
            br.business_id === business.id &&
            (allowedBranchIds.length === 0 || allowedBranchIds.includes(br.id as string))
        )
        .map((br) => ({
          id: String(br.id),
          businessId: String(br.business_id),
          name: String(br.name),
          address: (br.address as string | null) ?? null,
          isActive: Boolean(br.is_active),
        }));

      return {
        business,
        branches: bizBranches,
        roleKey: rRow.key,
        roleName: rRow.name,
        permissions: new Set((rRow.role_permissions ?? []).map((p) => p.permission_code)),
      };
    });
  }

  async createBusiness(name: string, businessType = 'coffee_shop'): Promise<string> {
    const { data, error } = await this.db.rpc('create_business', {
      p_name: name,
      p_business_type: businessType,
    });
    if (error) throw normalizeError(error);
    return String(data);
  }
}
