import React, { useState } from 'react';
import { Image, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Banner, Button, Card, Screen, TextField } from '../../components/ui';
import { normalizeError } from '../../core/errors/AppError';
import { useAuth } from '../../modules/authentication/AuthContext';
import { theme } from '../../theme/tokens';

type Mode = 'signin' | 'signup' | 'reset';

export function LoginScreen() {
  const { signIn, signUp, resetPassword, sessionNotice } = useAuth();
  const [mode, setMode] = useState<Mode>('signin');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);

  const handleSubmit = async () => {
    setErrorMsg(null);
    setInfoMsg(null);

    if (!email.trim()) {
      setErrorMsg('Please enter your email.');
      return;
    }
    if (mode !== 'reset' && password.length < 8) {
      setErrorMsg('Password must be at least 8 characters.');
      return;
    }
    if (mode === 'signup' && !fullName.trim()) {
      setErrorMsg('Please enter your full name.');
      return;
    }
    if (mode === 'signup' && password !== confirmPassword) {
      setErrorMsg('Passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      if (mode === 'signin') {
        await signIn(email, password);
      } else if (mode === 'signup') {
        const res = await signUp(email, password, fullName);
        if (res.needsEmailConfirmation) {
          setInfoMsg('Account created. Check your email to confirm before signing in.');
          setMode('signin');
          setPassword('');
          setConfirmPassword('');
        }
      } else {
        await resetPassword(email);
        setInfoMsg('Password reset email sent if an account exists.');
        setMode('signin');
      }
    } catch (e) {
      setErrorMsg(normalizeError(e).userMessage);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'web' ? undefined : 'padding'}
      >
        <ScrollView
          contentContainerStyle={styles.container}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.cardWrap}>
            <Image
              source={require('../../../assets/logos/astro-orange-on-white.png')}
              style={styles.logo}
              resizeMode="contain"
            />
            <Text style={styles.subtitle}>
              {mode === 'signin'
                ? 'Sign in to your shift'
                : mode === 'signup'
                ? 'Create an owner account'
                : 'Reset your password'}
            </Text>

            <Card>
              {errorMsg || sessionNotice ? (
                <Banner message={(errorMsg ?? sessionNotice)!} tone="danger" />
              ) : null}
              {infoMsg ? <Banner message={infoMsg} tone="success" /> : null}

              {mode === 'signup' ? (
                <TextField
                  label="Full Name"
                  value={fullName}
                  onChangeText={setFullName}
                  placeholder="Juan Dela Cruz"
                  autoCapitalize="words"
                  returnKeyType="next"
                  onSubmitEditing={() => { if (!busy) void handleSubmit(); }}
                />
              ) : null}

              <TextField
                label="Email"
                value={email}
                onChangeText={setEmail}
                placeholder="cashier@cafe.ph"
                keyboardType="email-address"
                autoCapitalize="none"
                autoCorrect={false}
                returnKeyType={mode === 'reset' ? 'send' : 'go'}
                onSubmitEditing={() => { if (!busy) void handleSubmit(); }}
              />

              {mode !== 'reset' ? (
                <TextField
                  label="Password"
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Minimum 8 characters"
                  secureTextEntry
                  autoCapitalize="none"
                  returnKeyType={mode === 'signup' ? 'next' : 'go'}
                  onSubmitEditing={() => { if (!busy) void handleSubmit(); }}
                />
              ) : null}

              {mode === 'signup' ? (
                <TextField
                  label="Confirm Password"
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  placeholder="Re-enter your password"
                  secureTextEntry
                  autoCapitalize="none"
                  returnKeyType="go"
                  onSubmitEditing={() => { if (!busy) void handleSubmit(); }}
                />
              ) : null}

              <Button
                label={
                  mode === 'signin'
                    ? 'Sign In'
                    : mode === 'signup'
                    ? 'Create Account'
                    : 'Send Reset Link'
                }
                onPress={handleSubmit}
                loading={busy}
              />

              <View style={styles.links}>
                {mode !== 'signin' ? (
                  <Button label="Back to Sign In" variant="ghost" onPress={() => setMode('signin')} />
                ) : (
                  <>
                    <Button label="Create Account" variant="ghost" onPress={() => setMode('signup')} />
                    <Button label="Forgot Password?" variant="ghost" onPress={() => setMode('reset')} />
                  </>
                )}
              </View>
            </Card>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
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
  cardWrap: {
    width: '100%',
    maxWidth: 420,
  },
  logo: {
    width: 300,
    height: 150,
    alignSelf: 'center',
    borderRadius: 16,
    marginBottom: -44,
  },
  subtitle: {
    fontSize: 15,
    color: theme.colors.textSecondary,
    textAlign: 'center',
    marginTop: 0,
    marginBottom: theme.spacing.md,
  },
  links: {
    marginTop: theme.spacing.sm,
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
});
