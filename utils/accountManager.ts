export interface SavedAccountEntry {
  uid: string;
  email: string;
  username: string;
  fullName: string;
  avatarUrl: string;
  role?: string;
  providerId?: string;
  lastUsedAt: number;
}

export type ThemeMode = 'light' | 'dark';

const SAVED_ACCOUNTS_KEY = 'autobid_saved_accounts_v1';
const DEVICE_ID_KEY = 'autobid_device_id_v1';
const TEXT_SIZE_KEY = 'autobid_text_size_px_v1';
const LANGUAGE_KEY = 'autobid_language_v1';
const THEME_KEY = 'autobid_theme_mode_v1';

export const DEFAULT_TEXT_SIZE_PX = 15;
export const MIN_TEXT_SIZE_PX = 7;
export const MAX_TEXT_SIZE_PX = 22;

export const TEXT_SIZE_PRESETS = [
  { id: 'micro', label: 'Micro', px: 7, percent: 47 },
  { id: 'mini', label: 'Mini', px: 9, percent: 60 },
  { id: 'little', label: 'Little', px: 12, percent: 80 },
  { id: 'small', label: 'Small', px: 13, percent: 87 },
  { id: 'default', label: 'Default (Normal)', px: 15, percent: 100 },
  { id: 'medium', label: 'Medium', px: 17, percent: 113 },
  { id: 'large', label: 'Large', px: 19, percent: 127 },
  { id: 'xlarge', label: 'Extra Large', px: 21, percent: 140 },
] as const;

export function getSavedTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (raw === 'dark' || raw === 'light') return raw;
  } catch {
    // Ignore storage restriction
  }
  return 'light';
}

export function applyTheme(mode: ThemeMode): ThemeMode {
  const normalized: ThemeMode = mode === 'dark' ? 'dark' : 'light';
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.classList.toggle('dark', normalized === 'dark');
    root.dataset.theme = normalized;
    root.style.colorScheme = normalized;
    try { (window as any).AuksionPalette?.refresh?.(); } catch { /* palette optional */ }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(THEME_KEY, normalized);
    }
  } catch {
    // Ignore storage restriction
  }
  return normalized;
}

export function getOrCreateDeviceId(): string {
  if (typeof window === 'undefined') return 'server_device';
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id || id.trim().length < 8) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch {
    return `dev_mem_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function getSavedTextSizePx(): number {
  if (typeof window === 'undefined') return DEFAULT_TEXT_SIZE_PX;
  try {
    const raw = localStorage.getItem(TEXT_SIZE_KEY);
    if (!raw) return DEFAULT_TEXT_SIZE_PX;
    const num = Number(raw);
    if (Number.isFinite(num) && num >= MIN_TEXT_SIZE_PX && num <= MAX_TEXT_SIZE_PX) {
      return num;
    }
  } catch {
    // Ignore storage restriction
  }
  return DEFAULT_TEXT_SIZE_PX;
}

export function applyTextSizePx(px: number): number {
  const clamped = Number.isFinite(px)
    ? Math.min(MAX_TEXT_SIZE_PX, Math.max(MIN_TEXT_SIZE_PX, Math.round(px)))
    : DEFAULT_TEXT_SIZE_PX;

  if (typeof document !== 'undefined') {
    document.documentElement.style.fontSize = `${clamped}px`;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TEXT_SIZE_KEY, String(clamped));
    }
  } catch {
    // Ignore storage restriction
  }
  return clamped;
}

export function getSavedLanguage(): string {
  if (typeof window === 'undefined') return 'English (US)';
  try {
    return localStorage.getItem(LANGUAGE_KEY) || 'English (US)';
  } catch {
    return 'English (US)';
  }
}

export function saveLanguagePreference(lang: string): void {
  try {
    if (typeof localStorage !== 'undefined' && lang) {
      localStorage.setItem(LANGUAGE_KEY, lang);
    }
  } catch {
    // Ignore storage restriction
  }
}

export function getSavedAccounts(): SavedAccountEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((a) => a && typeof a.uid === 'string' && a.uid.trim().length > 0)
      .sort((a, b) => (b.lastUsedAt || 0) - (a.lastUsedAt || 0));
  } catch {
    return [];
  }
}

export function saveOrUpdateSavedAccount(entry: SavedAccountEntry): SavedAccountEntry[] {
  const list = getSavedAccounts().filter((a) => a.uid !== entry.uid);
  const next = [
    {
      ...entry,
      lastUsedAt: entry.lastUsedAt || Date.now(),
    },
    ...list,
  ].slice(0, 10);

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage restriction
  }
  return next;
}

export function removeSavedAccount(uid: string): SavedAccountEntry[] {
  const next = getSavedAccounts().filter((a) => a.uid !== uid);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
    }
  } catch {
    // Ignore storage restriction
  }
  return next;
}
