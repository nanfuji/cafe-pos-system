import 'react-native-url-polyfill/auto';
import { Platform } from 'react-native';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { getEnvConfig } from '../../core/config/env';

const MAX_CHUNK_BYTES = 1800;

/** Splits a string into chunks each <= maxBytes in UTF-8 without splitting surrogate pairs. */
export function splitUtf8Chunks(value: string, maxBytes = MAX_CHUNK_BYTES): string[] {
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const ch of value) {
    const cp = ch.codePointAt(0) ?? 0;
    const chBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (currentBytes + chBytes > maxBytes && current.length > 0) {
      chunks.push(current);
      current = ch;
      currentBytes = chBytes;
    } else {
      current += ch;
      currentBytes += chBytes;
    }
  }
  if (current.length > 0 || chunks.length === 0) {
    chunks.push(current);
  }
  return chunks;
}

/**
 * Chunked SecureStore adapter respecting the 2048-byte UTF-8 per-item limit on iOS/Android
 * and writing new chunks before cleaning up old ones so an interruption never drops the session.
 */
const secureStoreAdapter = {
  async getItem(key: string): Promise<string | null> {
    const countRaw = await SecureStore.getItemAsync(`${key}_chunks`);
    if (!countRaw) {
      return SecureStore.getItemAsync(key);
    }
    const count = Number.parseInt(countRaw, 10);
    if (!Number.isInteger(count) || count <= 0) return null;

    const parts: string[] = [];
    for (let i = 0; i < count; i++) {
      const part = await SecureStore.getItemAsync(`${key}_chunk_${i}`);
      if (part === null) return null;
      parts.push(part);
    }
    return parts.join('');
  },

  async setItem(key: string, value: string): Promise<void> {
    const prevCountRaw = await SecureStore.getItemAsync(`${key}_chunks`);
    const prevCount = prevCountRaw ? Number.parseInt(prevCountRaw, 10) : 0;
    const chunks = splitUtf8Chunks(value, MAX_CHUNK_BYTES);

    if (chunks.length === 1) {
      await SecureStore.setItemAsync(key, chunks[0] ?? '');
      if (Number.isInteger(prevCount) && prevCount > 0) {
        await SecureStore.deleteItemAsync(`${key}_chunks`);
        for (let i = 0; i < prevCount; i++) {
          await SecureStore.deleteItemAsync(`${key}_chunk_${i}`);
        }
      }
      return;
    }

    for (let i = 0; i < chunks.length; i++) {
      await SecureStore.setItemAsync(`${key}_chunk_${i}`, chunks[i] ?? '');
    }
    await SecureStore.setItemAsync(`${key}_chunks`, String(chunks.length));
    await SecureStore.deleteItemAsync(key);

    if (Number.isInteger(prevCount) && prevCount > chunks.length) {
      for (let i = chunks.length; i < prevCount; i++) {
        await SecureStore.deleteItemAsync(`${key}_chunk_${i}`);
      }
    }
  },

  async removeItem(key: string): Promise<void> {
    const countRaw = await SecureStore.getItemAsync(`${key}_chunks`);
    if (countRaw) {
      const count = Number.parseInt(countRaw, 10);
      if (Number.isInteger(count) && count > 0) {
        for (let i = 0; i < count; i++) {
          await SecureStore.deleteItemAsync(`${key}_chunk_${i}`);
        }
      }
      await SecureStore.deleteItemAsync(`${key}_chunks`);
    }
    await SecureStore.deleteItemAsync(key);
  },
};

const webStorageAdapter = {
  async getItem(key: string): Promise<string | null> {
    return typeof window !== 'undefined' ? window.localStorage.getItem(key) : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
  },
  async removeItem(key: string): Promise<void> {
    if (typeof window !== 'undefined') window.localStorage.removeItem(key);
  },
};

let client: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient {
  if (client) return client;
  const { supabaseUrl, supabaseAnonKey } = getEnvConfig();
  client = createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      storage: Platform.OS === 'web' ? webStorageAdapter : secureStoreAdapter,
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
    },
  });
  return client;
}
