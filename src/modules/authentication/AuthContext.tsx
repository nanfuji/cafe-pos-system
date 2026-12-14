import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { Session } from '@supabase/supabase-js';
import { AppError, normalizeError } from '../../core/errors/AppError';
import { Branch, MemberContext } from '../../domain/entities/types';
import { IAuthRepository, SupabaseAuthRepository } from '../../infrastructure/repositories/AuthRepository';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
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

  const refreshContexts = useCallback(async () => {
    setContextsLoading(true);
    try {
      const list = await repo.loadMemberContexts();
      setContexts(list);
      setError(null);
    } catch (e) {
      setError(normalizeError(e));
    } finally {
      setContextsLoading(false);
    }
  }, [repo]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const s = await repo.getSession();
        if (!mounted) return;
        setSession(s);
        if (s) await refreshContexts();
      } catch (e) {
        if (mounted) setError(normalizeError(e));
      } finally {
        if (mounted) setLoading(false);
      }
    })();

    const unsub = repo.onAuthStateChange((s) => {
      setSession((prev) => {
        if (s && prev?.user.id !== s.user.id) {
          void refreshContexts();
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

  useEffect(() => {
    if (!session?.user.id || !activeContext || !activeBranch) return;
    mgmtRepo.clockInShift(activeContext.business.id, activeBranch.id).catch(() => {
      // Best-effort shift clock-in; ignore if offline
    });
  }, [session?.user.id, activeContext?.business.id, activeBranch?.id, mgmtRepo]);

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
