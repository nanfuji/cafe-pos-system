import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

export function BusinessSetupScreen() {
  const { createBusiness, signOut } = useAuth();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleCreate = async () => {
    setErrorMsg(null);
    if (!name.trim()) {
      setErrorMsg('Please enter your business name.');
      return;
    }
    setBusy(true);
    try {
      await createBusiness(name.trim(), 'coffee_shop');
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.wrap}>
          <Text style={styles.title}>Set Up Your Business</Text>
          <Text style={styles.sub}>
            Create your shop workspace to start taking orders, or ask your manager to invite you.
          </Text>
          <Card>
            {errorMsg ? <Banner message={errorMsg} tone="danger" /> : null}
            <TextField
              label="Business Name"
              value={name}
              onChangeText={setName}
              placeholder="e.g. Kapihan Manila"
            />
            <Button label="Create Business" onPress={handleCreate} loading={busy} />
            <View style={{ height: theme.spacing.sm }} />
            <Button label="Sign Out" variant="ghost" onPress={signOut} />
          </Card>
        </View>
      </ScrollView>
    </Screen>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.spacing.lg,
  },
  wrap: {
    width: '100%',
    maxWidth: 420,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    color: theme.colors.primary,
    textAlign: 'center',
  },
  sub: {
    fontSize: 14,
    color: theme.colors.textSecondary,
    textAlign: 'center',
    marginTop: theme.spacing.xs,
    marginBottom: theme.spacing.xl,
  },
});
