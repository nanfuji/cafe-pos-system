import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Button, Card, Screen } from '../../components/ui';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

export function SettingsScreen() {
  const { session, contexts, activeContext, activeBranch, selectBusiness, selectBranch, signOut } =
    useAuth();

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.container}>
        <Text style={styles.title}>Settings</Text>

        <Card style={styles.section}>
          <Text style={styles.label}>Account</Text>
          <Text style={styles.value}>{session?.user.email ?? 'Signed in'}</Text>
          <Text style={styles.meta}>Role: {activeContext?.roleName ?? '—'}</Text>
        </Card>

        {contexts.length > 0 ? (
          <Card style={styles.section}>
            <Text style={styles.label}>Business</Text>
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
          </Card>
        ) : null}

        {activeContext && activeContext.branches.length > 0 ? (
          <Card style={styles.section}>
            <Text style={styles.label}>Active Branch</Text>
            <View style={styles.chips}>
              {activeContext.branches.map((b) => {
                const active = b.id === activeBranch?.id;
                return (
                  <Pressable
                    key={b.id}
                    onPress={() => selectBranch(b.id)}
                    style={[styles.chip, active && styles.chipActive]}
                  >
                    <Text style={[styles.chipText, active && styles.chipTextActive]}>{b.name}</Text>
                  </Pressable>
                );
              })}
            </View>
          </Card>
        ) : null}

        <Button label="Sign Out" variant="danger" onPress={signOut} />
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: { padding: theme.spacing.lg, gap: theme.spacing.md },
  title: { fontSize: 22, fontWeight: '700', color: theme.colors.primary },
  section: { gap: theme.spacing.sm },
  label: { fontSize: 13, fontWeight: '600', color: theme.colors.textSecondary },
  value: { fontSize: 16, fontWeight: '600', color: theme.colors.textPrimary },
  meta: { fontSize: 13, color: theme.colors.textSecondary },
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
});
