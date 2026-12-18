import React, { useCallback, useMemo, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { confirmDestructive } from '../../core/utils/confirmAlert';
import {
  BusinessMemberItem,
  RoleOption,
  SupabaseManagementRepository,
} from '../../infrastructure/repositories/ManagementRepository';
import { offlineStore } from '../../infrastructure/storage/OfflineStore';
import { getSupabaseClient } from '../../infrastructure/supabase/client';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

export function SettingsScreen() {
  const {
    session,
    contexts,
    activeContext,
    selectBusiness,
    hasPermission,
    createBusiness,
    refreshContexts,
    signOut,
  } = useAuth();

  const repo = useMemo(() => new SupabaseManagementRepository(getSupabaseClient()), []);
  const canManageBusiness = hasPermission('business.manage');
  const canManageEmployees = hasPermission('employees.manage');

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  // New / Rename Business modal
  const [modifyBizOpen, setModifyBizOpen] = useState(false);
  const [bizOpen, setBizOpen] = useState(false);
  const [bizName, setBizName] = useState('');
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameName, setRenameName] = useState('');
  const [busy, setBusy] = useState(false);

  // Business tax settings modal
  const [taxOpen, setTaxOpen] = useState(false);
  const [taxPct, setTaxPct] = useState('12');
  const [svcPct, setSvcPct] = useState('0');
  const [taxInclusive, setTaxInclusive] = useState(true);
  const [currency, setCurrency] = useState('PHP');

  // Team management
  const [members, setMembers] = useState<BusinessMemberItem[]>([]);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');
  const [managingMember, setManagingMember] = useState<BusinessMemberItem | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);

  const loadTeam = useCallback(async () => {
    if (!activeContext || !canManageEmployees) {
      setMembers([]);
      setOfflineMode(false);
      return;
    }
    setOfflineMode(false);
    const cacheKey = `settings_team_${activeContext.business.id}`;
    try {
      const [mList, rList] = await Promise.all([
        repo.fetchMembers(activeContext.business.id),
        repo.fetchRoles(activeContext.business.id),
      ]);
      setMembers(mList);
      setRoles(rList);
      void offlineStore.saveCache(cacheKey, { members: mList, roles: rList });
      const firstRoleId = rList[0]?.id;
      if (firstRoleId) {
        setInviteRoleId((prev) => prev || firstRoleId);
      }
    } catch (e) {
      const norm = normalizeError(e);
      if (norm.code === 'NETWORK_ERROR') {
        setOfflineMode(true);
        const cached = await offlineStore
          .loadCache<{ members: BusinessMemberItem[]; roles: RoleOption[] }>(cacheKey)
          .catch(() => null);
        if (cached) {
          setMembers(cached.data.members);
          setRoles(cached.data.roles);
        }
      } else {
        setErrorMsg(norm.userMessage);
      }
    }
  }, [activeContext, canManageEmployees, repo]);

  useFocusEffect(
    useCallback(() => {
      void loadTeam();
    }, [loadTeam])
  );

  const openTaxModal = () => {
    if (!activeContext) return;
    setModalError(null);
    setTaxPct(String(activeContext.business.taxBasisPoints / 100));
    setSvcPct(String(activeContext.business.serviceChargeBasisPoints / 100));
    setTaxInclusive(activeContext.business.taxInclusive);
    setCurrency(activeContext.business.currency);
    setTaxOpen(true);
  };

  const handleRenameBusiness = async () => {
    if (!activeContext) return;
    if (renameName.trim().length < 2) {
      setModalError('Business name must be at least 2 characters.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await repo.renameBusiness(activeContext.business.id, renameName.trim());
      setRenameOpen(false);
      await refreshContexts();
      setInfoMsg(`Business renamed to "${renameName.trim()}".`);
    } catch (e) {
      setModalError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBusiness = async () => {
    if (!bizName.trim()) {
      setModalError('Business name is required.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await createBusiness(bizName.trim(), 'coffee_shop');
      setBizOpen(false);
      setBizName('');
      setInfoMsg('New cafe created and selected.');
    } catch (e) {
      setModalError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveTax = async () => {
    if (!activeContext) return;
    const tNum = Number.parseFloat(taxPct);
    const sNum = Number.parseFloat(svcPct);
    if (!Number.isFinite(tNum) || tNum < 0 || tNum > 100 || !Number.isFinite(sNum) || sNum < 0 || sNum > 100) {
      setModalError('Tax and service charge must be between 0 and 100%.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await repo.updateBusinessSettings({
        businessId: activeContext.business.id,
        taxBasisPoints: Math.round(tNum * 100),
        taxInclusive,
        serviceChargeBasisPoints: Math.round(sNum * 100),
        currency,
        timezone: activeContext.business.timezone,
      });
      setTaxOpen(false);
      await refreshContexts();
      setInfoMsg('Business settings updated.');
    } catch (e) {
      setModalError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const handleInvite = async () => {
    if (!activeContext || !inviteEmail.trim() || !inviteRoleId) {
      setModalError('Email and role are required.');
      return;
    }
    setBusy(true);
    setModalError(null);
    try {
      await repo.inviteMember(activeContext.business.id, inviteEmail, inviteRoleId);
      setInviteOpen(false);
      setInviteEmail('');
      await loadTeam();
      setInfoMsg('Team member added.');
    } catch (e) {
      setModalError(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const toggleMemberActive = async (m: BusinessMemberItem) => {
    if (!activeContext) return;
    setErrorMsg(null);
    setBusy(true);
    try {
      await repo.updateMember({
        businessId: activeContext.business.id,
        memberId: m.id,
        roleId: m.roleId,
        branchIds: m.branchIds,
        isActive: !m.isActive,
      });
      setManagingMember(null);
      await loadTeam();
      setInfoMsg(m.isActive ? `${m.fullName} deactivated.` : `${m.fullName} activated.`);
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  const confirmDeleteMember = (m: BusinessMemberItem) => {
    if (!activeContext) return;
    confirmDestructive(
      `Delete ${m.fullName}?`,
      'This permanently removes this account from this cafe.',
      'Delete Account',
      async () => {
        setBusy(true);
        setErrorMsg(null);
        try {
          await repo.removeMember(activeContext.business.id, m.id);
          setManagingMember(null);
          await loadTeam();
          setInfoMsg(`${m.fullName} removed.`);
        } catch (e) {
          setErrorMsg(normalizeError(e).userMessage);
        } finally {
          setBusy(false);
        }
      }
    );
  };

  const confirmDeleteCafe = () => {
    if (!activeContext) return;
    const cafeName = activeContext.business.name;
    confirmDestructive(
      `Delete "${cafeName}"?`,
      'This will delete this cafe and all of its menu, inventory, and team access. This cannot be undone.',
      'Delete Cafe',
      async () => {
        setBusy(true);
        setErrorMsg(null);
        try {
          await repo.deleteBusiness(activeContext.business.id);
          await refreshContexts();
          setInfoMsg(`"${cafeName}" deleted.`);
        } catch (e) {
          setErrorMsg(normalizeError(e).userMessage);
        } finally {
          setBusy(false);
        }
      }
    );
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.container}>
        <View style={styles.rowBetween}>
          <Text style={styles.title}>Settings</Text>
        </View>

        {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}
        {infoMsg ? <Banner message={infoMsg} tone="success" /> : null}
        {offlineMode ? (
          <Banner message="Offline mode — showing cached team list (read-only)." tone="warning" />
        ) : null}

        <Card style={styles.section}>
          <Text style={styles.label}>Account</Text>
          <Text style={styles.value}>{session?.user.email ?? 'Signed in'}</Text>
          <Text style={styles.meta}>Role: {activeContext?.roleName ?? '—'}</Text>
        </Card>

        {contexts.length > 0 ? (
          <Card style={styles.section}>
            <View style={styles.rowBetween}>
              <Text style={styles.label}>Business</Text>
              {activeContext?.roleKey === 'owner' || activeContext?.roleKey === 'admin' ? (
                <Pressable onPress={() => { setModalError(null); setModifyBizOpen(true); }}>
                  <Text style={styles.link}>Modify</Text>
                </Pressable>
              ) : null}
            </View>
            <View style={styles.chips}>
              {contexts.map((c) => {
                const active = c.business.id === activeContext?.business.id;
                return (
                  <Pressable
                    key={c.business.id}
                    onPress={() => selectBusiness(c.business.id)}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>
                      {c.business.name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {canManageBusiness ? (
              <Button label="Tax & Currency Settings" variant="secondary" onPress={openTaxModal} />
            ) : null}
          </Card>
        ) : null}

        {canManageEmployees ? (
          <Card style={styles.section}>
            <View style={styles.rowBetween}>
              <Text style={styles.label}>Team Members</Text>
              <Pressable onPress={() => { setModalError(null); setInviteOpen(true); }}>
                <Text style={styles.link}>+ Add Member</Text>
              </Pressable>
            </View>
            {members.map((m) => (
              <View key={m.id} style={styles.memberRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.value}>{m.fullName}</Text>
                  <Text style={styles.meta}>
                    {m.roleName} · {m.isActive ? 'Active' : 'Inactive'}
                  </Text>
                </View>
                <Button
                  label="Manage"
                  variant="secondary"
                  onPress={() => setManagingMember(m)}
                />
              </View>
            ))}
          </Card>
        ) : null}

        <Button label="Sign Out" variant="danger" onPress={signOut} />
      </ScrollView>

      {/* Modify Business Modal (Add Business / Delete Business) */}
      <Modal visible={modifyBizOpen} animationType="slide" transparent onRequestClose={() => setModifyBizOpen(false)}>
        <View style={styles.backdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setModifyBizOpen(false)} />
          <Card style={styles.modalCard}>
            <Text style={styles.modalTitle}>Modify Business</Text>
            <Text style={[styles.meta, { marginBottom: theme.spacing.md }]}>
              Active: {activeContext?.business.name ?? '—'}
            </Text>
            <View style={{ gap: theme.spacing.sm }}>
              <Button
                label="Add Business"
                onPress={() => {
                  setModifyBizOpen(false);
                  setModalError(null);
                  setBizOpen(true);
                }}
              />
              {canManageBusiness ? (
                <Button
                  label="Rename Business"
                  variant="secondary"
                  onPress={() => {
                    setModifyBizOpen(false);
                    setModalError(null);
                    setRenameName(activeContext?.business.name ?? '');
                    setRenameOpen(true);
                  }}
                />
              ) : null}
              {canManageBusiness ? (
                <Button
                  label="Delete Business"
                  variant="danger"
                  onPress={() => {
                    setModifyBizOpen(false);
                    confirmDeleteCafe();
                  }}
                  disabled={busy}
                />
              ) : null}
              <Button
                label="Close"
                variant="ghost"
                onPress={() => setModifyBizOpen(false)}
              />
            </View>
          </Card>
        </View>
      </Modal>

      {/* Rename Business Modal */}
      <Modal visible={renameOpen} animationType="slide" transparent onRequestClose={() => setRenameOpen(false)}>
        <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setRenameOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Rename Business</Text>
              {modalError ? <Banner message={modalError} tone="danger" /> : null}
              <TextField
                label="Business Name"
                value={renameName}
                onChangeText={setRenameName}
                placeholder="e.g. Astro Coffee BGC"
              />
              <View style={styles.actions}>
                <Button label="Cancel" variant="secondary" onPress={() => setRenameOpen(false)} style={{ flex: 1 }} />
                <Button label="Save" onPress={handleRenameBusiness} loading={busy} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* New Business Modal */}
      <Modal visible={bizOpen} animationType="slide" transparent onRequestClose={() => setBizOpen(false)}>
        <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setBizOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>New Cafe / Business</Text>
              {modalError ? <Banner message={modalError} tone="danger" /> : null}
              <TextField
                label="Business Name"
                value={bizName}
                onChangeText={setBizName}
                placeholder="e.g. Astro Coffee BGC"
              />
              <View style={styles.actions}>
                <Button label="Cancel" variant="secondary" onPress={() => setBizOpen(false)} style={{ flex: 1 }} />
                <Button label="Create" onPress={handleCreateBusiness} loading={busy} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Tax & Currency Settings Modal */}
      <Modal visible={taxOpen} animationType="slide" transparent onRequestClose={() => setTaxOpen(false)}>
        <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setTaxOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Business Settings</Text>
              {modalError ? <Banner message={modalError} tone="danger" /> : null}
              <TextField label="VAT / Tax (%)" value={taxPct} onChangeText={setTaxPct} keyboardType="decimal-pad" />
              <View style={[styles.rowBetween, { marginBottom: theme.spacing.md }]}>
                <Text style={styles.value}>Prices Include Tax</Text>
                <Switch value={taxInclusive} onValueChange={setTaxInclusive} />
              </View>
              <TextField label="Service Charge (%)" value={svcPct} onChangeText={setSvcPct} keyboardType="decimal-pad" />
              <TextField label="Currency (3-letter)" value={currency} onChangeText={setCurrency} autoCapitalize="characters" maxLength={3} />
              <View style={styles.actions}>
                <Button label="Cancel" variant="secondary" onPress={() => setTaxOpen(false)} style={{ flex: 1 }} />
                <Button label="Save" onPress={handleSaveTax} loading={busy} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>

      {/* Add Member Modal */}
      <Modal visible={inviteOpen} animationType="slide" transparent onRequestClose={() => setInviteOpen(false)}>
        <KeyboardAvoidingView style={styles.backdrop} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setInviteOpen(false)} />
          <Card style={styles.modalCard}>
            <ScrollView keyboardShouldPersistTaps="handled">
              <Text style={styles.modalTitle}>Add Team Member</Text>
              {modalError ? <Banner message={modalError} tone="danger" /> : null}
              <Text style={[styles.meta, { marginBottom: theme.spacing.md }]}>
                The employee must first register an account with their email.
              </Text>
              <TextField
                label="Employee Email"
                value={inviteEmail}
                onChangeText={setInviteEmail}
                keyboardType="email-address"
                autoCapitalize="none"
              />
              <Text style={styles.label}>Role</Text>
              <View style={[styles.chips, { marginBottom: theme.spacing.md }]}>
                {roles.map((r) => (
                  <Pressable
                    key={r.id}
                    onPress={() => setInviteRoleId(r.id)}
                    style={[styles.chip, inviteRoleId === r.id && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, inviteRoleId === r.id && styles.chipTextActive]}>
                      {r.name}
                    </Text>
                  </Pressable>
                ))}
              </View>
              <View style={styles.actions}>
                <Button label="Cancel" variant="secondary" onPress={() => setInviteOpen(false)} style={{ flex: 1 }} />
                <Button label="Add" onPress={handleInvite} loading={busy} style={{ flex: 1 }} />
              </View>
            </ScrollView>
          </Card>
        </KeyboardAvoidingView>
      </Modal>
      {/* Manage Team Member Modal */}
      <Modal
        visible={Boolean(managingMember)}
        animationType="slide"
        transparent
        onRequestClose={() => {
          if (!busy) setManagingMember(null);
        }}
      >
        <View style={styles.backdrop}>
          <Pressable
            style={StyleSheet.absoluteFill}
            disabled={busy}
            onPress={() => setManagingMember(null)}
          />
          <Card style={styles.modalCard}>
            <Text style={styles.modalTitle}>Manage · {managingMember?.fullName}</Text>
            <Text style={[styles.meta, { marginBottom: theme.spacing.md }]}>
              {managingMember?.roleName} · {managingMember?.isActive ? 'Active' : 'Inactive'}
            </Text>
            <View style={{ gap: theme.spacing.sm }}>
              <Button
                label={managingMember?.isActive ? 'Deactivate Account' : 'Activate Account'}
                variant="secondary"
                onPress={() => managingMember && toggleMemberActive(managingMember)}
                loading={busy}
              />
              <Button
                label="Delete Account"
                variant="danger"
                onPress={() => managingMember && confirmDeleteMember(managingMember)}
                disabled={busy}
              />
              <Button
                label="Close"
                variant="ghost"
                onPress={() => setManagingMember(null)}
                disabled={busy}
              />
            </View>
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { padding: theme.spacing.lg, gap: theme.spacing.md },
  title: { fontSize: 22, fontWeight: '700', color: theme.colors.primary },
  section: { gap: theme.spacing.sm },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  label: { fontSize: 13, fontWeight: '600', color: theme.colors.textSecondary },
  value: { fontSize: 16, fontWeight: '600', color: theme.colors.textPrimary },
  meta: { fontSize: 13, color: theme.colors.textSecondary },
  link: { fontSize: 13, fontWeight: '700', color: theme.colors.accent },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    paddingHorizontal: theme.spacing.md,
    paddingVertical: theme.spacing.sm,
    borderRadius: theme.radii.pill,
    backgroundColor: theme.colors.surfaceMuted,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipActive: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  chipText: { fontSize: 13, fontWeight: '600', color: theme.colors.textPrimary },
  chipTextActive: { color: theme.colors.textInverse },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: theme.spacing.sm,
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  modalCard: { width: '100%', maxWidth: 420 },
  modalTitle: { fontSize: 19, fontWeight: '700', color: theme.colors.primary, marginBottom: theme.spacing.md },
  actions: { flexDirection: 'row', gap: theme.spacing.md, marginTop: theme.spacing.md },
});
