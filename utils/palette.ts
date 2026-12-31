// Typed wrapper around /palette.js (which loads before the app so there is no colour flash)
export interface PaletteInfo {
  id: string;
  name: string;
  base: string;
  baseName: string;
  accent: string;
  accentName: string;
  onAccent: string;
}

const api = () => (typeof window !== 'undefined' ? (window as any).AuksionPalette : undefined);

export const PALETTE_LIST: PaletteInfo[] = (api()?.PALETTES as PaletteInfo[]) || [
  { id: 'default', name: 'Soft Black + Demonic', base: '#000000', baseName: 'Soft Black', accent: '#bb2234', accentName: 'Demonic', onAccent: '#ffffff' },
  { id: 'embed', name: 'Embed + Juicy', base: '#171717', baseName: 'Embed', accent: '#f2572b', accentName: 'Juicy', onAccent: '#ffffff' },
  { id: 'violet', name: 'Soft Black + Violet', base: '#000000', baseName: 'Soft Black', accent: '#7e3bed', accentName: 'Violet', onAccent: '#ffffff' },
  { id: 'atomic', name: 'Demonic + Atomic', base: '#bb2234', baseName: 'Demonic', accent: '#fb8603', accentName: 'Atomic', onAccent: '#1a0a00' },
  { id: 'autumn', name: 'Autumn + Firmament', base: '#fae4cf', baseName: 'Autumn', accent: '#0a0f23', accentName: 'Firmament', onAccent: '#fae4cf' },
  { id: 'autumnviolet', name: 'Autumn + Violet', base: '#fae4cf', baseName: 'Autumn', accent: '#7e3bed', accentName: 'Violet', onAccent: '#ffffff' },
];

export function getPaletteId(): string {
  try { return api()?.get?.() || 'default'; } catch { return 'default'; }
}

export function setPaletteId(id: string): void {
  try { api()?.set?.(id); } catch { /* ignore */ }
}
