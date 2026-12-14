import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { Session } from '@supabase/supabase-js';
import { AppError, normalizeError } from '../../core/errors/AppError';
import { Branch, MemberContext } from '../../domain/entities/types';
import { IAuthRepository, SupabaseAuthRepository } from '../../infrastructure/repositories/AuthRepository';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import { SupabaseOrderRepository } from '../../infrastructure/repositories/OrderRepository';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import { getSupabaseClient } from '../../infrastructure/supabase/client';

interface AuthState {
  loading: boolean;
  session: Session | null;
  contexts: MemberContext[];
  activeContext: MemberContext | null;
  activeBranch: Branch | null;
  error: AppError | null;
  selectBusiness: (businessId: string) => void;
  selectBranch: (branchId: string) => void;
  hasPermission: (code: string) => boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, fullName: string) => Promise<{ needsEmailConfirmation: boolean }>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  createBusiness: (name: string, businessType?: string) => Promise<void>;
  refreshContexts: () => Promise<void>;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({
  children,
  repository,
}: {
  children: React.ReactNode;
  repository?: IAuthRepository;
}) {
  const repo = useMemo(() => repository ?? new SupabaseAuthRepository(getSupabaseClient()), [repository]);

  const [loading, setLoading] = useState(true);
  const [contextsLoading, setContextsLoading] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  const [contexts, setContexts] = useState<MemberContext[]>([]);
  const [selectedBusinessId, setSelectedBusinessId] = useState<string | null>(null);
  const [selectedBranchId, setSelectedBranchId] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);

  const refreshContexts = useCallback(async (uidOverride?: string) => {
    setContextsLoading(true);
    const uid = uidOverride ?? session?.user.id;
    try {
      const list = await repo.loadMemberContexts();
      setContexts(list);
      setError(null);
      if (uid) {
        offlineStore.saveMemberContexts(uid, list).catch(() => {});
      }
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR' && uid) {
        const cached = await offlineStore.loadMemberContexts(uid).catch(() => null);
        if (cached && cached.length > 0) {
          setContexts(cached);
          setError(null);
          return;
        }
      }
      setError(norm);
    } finally {
      setContextsLoading(false);
    }
  }, [repo, session?.user.id]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const s = await repo.getSession();
        if (!mounted) return;
        setSession(s);
        if (s) await refreshContexts(s.user.id);
      } catch (e) {
        if (mounted) setError(normalizeError(e));
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    const unsub = repo.onAuthStateChange((s) => {
      setSession((prev) => {
        if (s && prev?.user.id !== s.user.id) {
          void refreshContexts(s.user.id);
        } else if (!s) {
          setContexts([]);
          setSelectedBusinessId(null);
          setSelectedBranchId(null);
        }
        return s;
      });
    });

    return () => {
      mounted = false;
      unsub();
    };
  }, [repo, refreshContexts]);

  const activeContext = useMemo(() => {
    if (contexts.length === 0) return null;
    return contexts.find((c) => c.business.id === selectedBusinessId) ?? contexts[0] ?? null;
  }, [contexts, selectedBusinessId]);

  const activeBranch = useMemo(() => {
    if (!activeContext || activeContext.branches.length === 0) return null;
    return (
      activeContext.branches.find((b) => b.id === selectedBranchId) ??
      activeContext.branches[0] ??
      null
    );
  }, [activeContext, selectedBranchId]);

  const mgmtRepo = useMemo(() => new SupabaseManagementRepository(getSupabaseClient()), []);
  const orderRepo = useMemo(() => new SupabaseOrderRepository(getSupabaseClient()), []);
  const autoSyncingRef = useRef(false);

  useEffect(() => {
    if (!session?.user.id || !activeContext || !activeBranch) return;
    mgmtRepo.clockInShift(activeContext.business.id, activeBranch.id).catch(() => {
      // Best-effort shift clock-in; ignore if offline
    });
  }, [session?.user.id, activeContext?.business.id, activeBranch?.id, mgmtRepo]);

  // Background auto-sync for queued offline cash orders
  useEffect(() => {
    if (!session?.user.id || !activeContext) return;
    const businessId = activeContext.business.id;

    const tryAutoSync = async () => {
      if (autoSyncingRef.current) return;
      autoSyncingRef.current = true;
      try {
        const pending = await offlineStore.listPendingOrders(businessId);
        if (pending.length === 0) return;
        for (const item of pending) {
          await offlineStore.setStatus(item.idempotencyKey, 'syncing', null);
          try {
            await orderRepo.createOrder({
              ...item.payload,
              createdAt: item.payload.createdAt ?? item.createdAt,
            });
            await offlineStore.removeConfirmed(item.idempotencyKey);
          } catch (err) {
            const norm = normalizeError(err);
            await offlineStore.setStatus(item.idempotencyKey, 'failed', norm.userMessage);
            if (norm.retryable) break;
          }
        }
      } catch {
        // Ignore SQLite read errors in non-native environments
      } finally {
        autoSyncingRef.current = false;
      }
    };

    void tryAutoSync();
    const timer = setInterval(() => {
      void tryAutoSync();
    }, 15_000);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void tryAutoSync();
    });

    return () => {
      clearInterval(timer);
      appSub.remove();
    };
  }, [session?.user.id, activeContext?.business.id, orderRepo]);

  const hasPermission = useCallback(
    (code: string) => Boolean(activeContext?.permissions.has(code)),
    [activeContext]
  );

  const signIn = useCallback(
    async (email: string, password: string) => {
      await repo.signIn(email, password);
    },
    [repo]
  );

  const signUp = useCallback(
    async (email: string, password: string, fullName: string) => repo.signUp(email, password, fullName),
    [repo]
  );

  const signOut = useCallback(async () => {
    try {
      if (activeContext) {
        await mgmtRepo.clockOutShift(activeContext.business.id).catch(() => {});
      }
      await repo.signOut();
    } finally {
      setSession(null);
      setContexts([]);
      setSelectedBusinessId(null);
      setSelectedBranchId(null);
    }
  }, [repo, activeContext, mgmtRepo]);

  const resetPassword = useCallback(
    async (email: string) => {
      await repo.resetPassword(email);
    },
    [repo]
  );

  const createBusiness = useCallback(
    async (name: string, businessType?: string) => {
      const id = await repo.createBusiness(name, businessType);
      setSelectedBusinessId(id);
      await refreshContexts();
    },
    [repo, refreshContexts]
  );

  const value: AuthState = {
    loading: loading || contextsLoading,
    session,
    contexts,
    activeContext,
    activeBranch,
    error,
    selectBusiness: (id) => {
      setSelectedBusinessId(id);
      setSelectedBranchId(null);
    },
    selectBranch: (id) => setSelectedBranchId(id),
    hasPermission,
    signIn,
    signUp,
    signOut,
    resetPassword,
    createBusiness,
    refreshContexts,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
