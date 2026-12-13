export const theme = {
  colors: {
    background: '#F6EFE6',       // Warm beige
    surface: '#FFFDF9',          // Soft cream card
    surfaceMuted: '#EDE3D5',     // Sand beige
    border: '#E0D3C3',
    textPrimary: '#1E1B18',      // Charcoal ink
    textSecondary: '#6B5E53',    // Warm taupe
    textInverse: '#FFFFFF',
    primary: '#F25400',          // Astro vibrant orange
    primaryPressed: '#CC4600',
    accent: '#D94B00',           // Deep burnt orange
    accentSoft: '#FDE8DC',       // Soft peach-orange
    success: '#2E6F40',
    successSoft: '#E6F2E9',
    warning: '#B26B00',
    warningSoft: '#FFF3DC',
    danger: '#B3261E',
    dangerSoft: '#FCE8E6',
  },
  spacing: {
    xs: 4,
    sm: 8,
    md: 12,
    lg: 16,
    xl: 24,
    xxl: 32,
  },
  radii: {
    sm: 8,
    md: 12,
    lg: 16,
    pill: 999,
  },
  touchTargetMin: 48,
} as const;
