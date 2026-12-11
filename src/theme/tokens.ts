export const theme = {
  colors: {
    background: '#FAF6F2',       // Warm oat-milk neutral
    surface: '#FFFFFF',
    surfaceMuted: '#F2ECE6',
    border: '#E5DDD5',
    textPrimary: '#231715',      // Dark espresso
    textSecondary: '#6E5D57',
    textInverse: '#FFFFFF',
    primary: '#4A2C2A',          // Roasted espresso
    primaryPressed: '#361F1D',
    accent: '#B5693A',           // Caramel crema
    accentSoft: '#F6E8DF',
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
