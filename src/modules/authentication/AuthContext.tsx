import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Session } from '@supabase/supabase-js';
import { AppError, normalizeError } from '../../core/errors/AppError';
import { Branch, MemberContext } from '../../domain/entities/types';
import { IAuthRepository, SupabaseAuthRepository } from '../../infrastructure/repositories/AuthRepository';
import { SupabaseInventoryRepository } from '../../infrastructure/repositories/InventoryRepository';
import { SupabaseManagementRepository } from '../../infrastructure/repositories/ManagementRepository';
import { SupabaseOrderRepository } from '../../infrastructure/repositories/OrderRepository';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import {
  invalidateCatalogCache,
  syncPendingActions,
  syncPendingOutbox,
} from '../../infrastructure/storage/outboxSync';
import { getSupabaseClient } from '../../infrastructure/supabase/client';

interface AuthState {
  loading: boolean;
  session: Session | null;
  contexts: MemberContext[];
  activeContext: MemberContext | null;
  activeBranch: Branch | null;
  error: AppError | null;
  sessionNotice: string | null;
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
const DEVICE_TOKEN_KEY = 'astro_pos_device_session_token';

async function readDeviceToken(): Promise<string | null> {
  try {
    if (Platform.OS === 'web') {
      return typeof window !== 'undefined' ? window.localStorage.getItem(DEVICE_TOKEN_KEY) : null;
    }
    return await SecureStore.getItemAsync(DEVICE_TOKEN_KEY);
  } catch {
    return null;
  }
}

async function saveDeviceToken(token: string): Promise<void> {
  try {
    if (Platform.OS === 'web') {
      if (typeof window !== 'undefined') window.localStorage.setItem(DEVICE_TOKEN_KEY, token);
      return;
    }
    await SecureStore.setItemAsync(DEVICE_TOKEN_KEY, token);
  } catch {
    // Ignore secure storage write failure
  }
}

async function getOrCreateDeviceToken(): Promise<string> {
  const existing = await readDeviceToken();
  if (existing) return existing;
  const fresh = Crypto.randomUUID();
  await saveDeviceToken(fresh);
  return fresh;
}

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
  const [sessionNotice, setSessionNotice] = useState<string | null>(null);
  const sessionUserIdRef = useRef<string | undefined>(undefined);
  sessionUserIdRef.current = session?.user.id;

  const refreshContexts = useCallback(async (uidOverride?: string) => {
    setContextsLoading(true);
    const uid = uidOverride ?? sessionUserIdRef.current;
    try {
      const list = await repo.loadMemberContexts(uid);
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
  }, [repo]);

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
      if (signingInRef.current) return;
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
  const invRepo = useMemo(() => new SupabaseInventoryRepository(getSupabaseClient()), []);
  const signingInRef = useRef(false);

  useEffect(() => {
    if (!session?.user.id || !activeContext || !activeBranch) return;
    const bizId = activeContext.business.id;
    const brId = activeBranch.id;
    const nowIso = new Date().toISOString();
    mgmtRepo.clockInShift(bizId, brId, nowIso).catch((err) => {
      const norm = normalizeError(err);
      if (norm.code === 'NETWORK_ERROR') {
        void offlineStore.enqueueAction({
          id: Crypto.randomUUID(),
          businessId: bizId,
          branchId: brId,
          kind: 'shift_clock_in',
          payload: { businessId: bizId, branchId: brId, timestamp: nowIso },
          createdAt: nowIso,
        });
      }
    });
  }, [session?.user.id, activeContext?.business.id, activeBranch?.id, mgmtRepo]);

  // Background auto-sync for queued offline orders & actions (skips permanently failed rows)
  useEffect(() => {
    if (!session?.user.id || !activeContext) return;
    const businessId = activeContext.business.id;

    const tryAutoSync = () => {
      void syncPendingOutbox({
        businessId,
        includeFailed: false,
        orderRepo,
      });
      void syncPendingActions({
        businessId,
        includeFailed: false,
        orderRepo,
        invRepo,
        mgmtRepo,
      });
    };

    tryAutoSync();
    const timer = setInterval(tryAutoSync, 15_000);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') tryAutoSync();
    });

    return () => {
      clearInterval(timer);
      appSub.remove();
    };
  }, [session?.user.id, activeContext?.business.id, orderRepo, invRepo, mgmtRepo]);

  // Single active session check: Realtime instant kickout + 5-min fallback & foreground check
  useEffect(() => {
    const uid = session?.user.id;
    if (!uid) return;
    let cancelled = false;
    let myToken: string | null = null;

    const forceDisplacedSignOut = async () => {
      if (cancelled) return;
      setSessionNotice('Signed out because this account was signed in on another device.');
      await repo.signOutLocal().catch(() => {});
      await offlineStore.clearAuthAndCatalogCaches(sessionUserIdRef.current).catch(() => {});
      invalidateCatalogCache();
      setSession(null);
      setContexts([]);
      setSelectedBusinessId(null);
      setSelectedBranchId(null);
    };

    const checkSession = async (retryOnNetworkWake = false) => {
      try {
        const token = myToken ?? (await getOrCreateDeviceToken());
        myToken = token;
        const valid = await repo.verifyActiveSession(token);
        if (!cancelled && !valid) {
          await forceDisplacedSignOut();
        }
      } catch {
        // Ignore network errors while offline so offline POS continues uninterrupted;
        // on app/tab wake, retry once after 1.5s in case mobile Wi-Fi is still reconnecting.
        if (retryOnNetworkWake && !cancelled) {
          setTimeout(() => {
            if (!cancelled) void checkSession(false);
          }, 1500);
        }
      }
    };

    void checkSession();
    const timer = setInterval(() => {
      if (Platform.OS === 'web' && typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void checkSession();
    }, 15_000);
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void checkSession(true);
    });

    const onWebWake = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
        void checkSession(true);
      }
    };
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('focus', onWebWake);
      window.addEventListener('pageshow', onWebWake);
      document.addEventListener('visibilitychange', onWebWake);
    }

    const db = getSupabaseClient();
    const channel = db
      .channel(`active_session_${uid}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'user_active_sessions',
          filter: `user_id=eq.${uid}`,
        },
        async (payload) => {
          const nextToken = (payload.new as { session_token?: string } | null)?.session_token;
          if (!nextToken) return;
          const token = myToken ?? (await getOrCreateDeviceToken());
          myToken = token;
          if (nextToken !== token) {
            await forceDisplacedSignOut();
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          void checkSession(true);
        }
      });

    return () => {
      cancelled = true;
      clearInterval(timer);
      appSub.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('focus', onWebWake);
        window.removeEventListener('pageshow', onWebWake);
        document.removeEventListener('visibilitychange', onWebWake);
      }
      void db.removeChannel(channel);
    };
  }, [session?.user.id, repo]);

  const hasPermission = useCallback(
    (code: string) => Boolean(activeContext?.permissions.has(code)),
    [activeContext]
  );

  const signIn = useCallback(
    async (email: string, password: string) => {
      setSessionNotice(null);
      signingInRef.current = true;
      try {
        const token = await getOrCreateDeviceToken();
        await repo.signIn(email, password);
        const claimed = await repo.claimActiveSession(token);
        if (!claimed) {
          await repo.signOutLocal().catch(() => {});
          throw new AppError(
            'AUTH_REQUIRED',
            'Sign in failed, the same account is still active on another device.'
          );
        }
        const s = await repo.getSession();
        setSession(s);
        if (s) await refreshContexts(s.user.id);
      } finally {
        signingInRef.current = false;
      }
    },
    [repo, refreshContexts]
  );

  const signUp = useCallback(
    async (email: string, password: string, fullName: string) => repo.signUp(email, password, fullName),
    [repo]
  );

  const signOut = useCallback(async () => {
    const uid = sessionUserIdRef.current;
    try {
      const token = await readDeviceToken();
      await Promise.all([
        activeContext
          ? mgmtRepo.clockOutShift(activeContext.business.id, new Date().toISOString()).catch((err) => {
              const norm = normalizeError(err);
              if (norm.code === 'NETWORK_ERROR') {
                const nowIso = new Date().toISOString();
                return offlineStore.enqueueAction({
                  id: Crypto.randomUUID(),
                  businessId: activeContext.business.id,
                  branchId: activeBranch?.id ?? null,
                  kind: 'shift_clock_out',
                  payload: { businessId: activeContext.business.id, timestamp: nowIso },
                  createdAt: nowIso,
                });
              }
              return undefined;
            })
          : Promise.resolve(),
        token ? repo.releaseActiveSession(token).catch(() => {}) : Promise.resolve(),
      ]);
      await repo.signOutLocal();
    } finally {
      await offlineStore.clearAuthAndCatalogCaches(uid).catch(() => {});
      invalidateCatalogCache();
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

  const selectBusiness = useCallback((id: string) => {
    setSelectedBusinessId(id);
    setSelectedBranchId(null);
  }, []);

  const selectBranch = useCallback((id: string) => {
    setSelectedBranchId(id);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      loading: loading || contextsLoading,
      session,
      contexts,
      activeContext,
      activeBranch,
      error,
      sessionNotice,
      selectBusiness,
      selectBranch,
      hasPermission,
      signIn,
      signUp,
      signOut,
      resetPassword,
      createBusiness,
      refreshContexts,
    }),
    [
      loading,
      contextsLoading,
      session,
      contexts,
      activeContext,
      activeBranch,
      error,
      sessionNotice,
      selectBusiness,
      selectBranch,
      hasPermission,
      signIn,
      signUp,
      signOut,
      resetPassword,
      createBusiness,
      refreshContexts,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
