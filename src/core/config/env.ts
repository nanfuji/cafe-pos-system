export interface EnvConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
}

export function getEnvConfig(): EnvConfig {
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim();
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim();

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      'Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY. Check your .env file.'
    );
  }

  return { supabaseUrl, supabaseAnonKey };
}
