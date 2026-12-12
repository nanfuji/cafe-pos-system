# Environment Setup

## Prerequisites
- Node.js 20+ and npm
- Expo Go app on iOS/Android, or Xcode (iOS Simulator) / Android Studio (Android Emulator)

## Configuration
1. Copy `.env.example` to `.env` in the repository root:
   ```zsh
   cp .env.example .env
   ```
2. Fill in:
   - `EXPO_PUBLIC_SUPABASE_URL`: Your Supabase project URL.
   - `EXPO_PUBLIC_SUPABASE_ANON_KEY`: Your Supabase **publishable** (`sb_publishable_...`) or `anon` key.
3. **Never** place `service_role` keys, database passwords, or private API keys in `.env` or any `EXPO_PUBLIC_*` variable.

## Supabase Auth Settings (Dashboard)
- Enable **Confirm email**
- Set minimum password length to **8** or more
- Disable **Anonymous sign-ins**
- Under **Authentication -> URL Configuration**, add `cafepos://**` (and `exp://**` for Expo Go) to Redirect URLs, or set **Site URL** to a live confirmation page.
