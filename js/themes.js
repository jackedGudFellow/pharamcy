// Colour themes. The CSS for each lives in styles.css under [data-theme="id"];
// this list drives the picker, the 3D background and the browser bar colour.
export const THEMES = [
  { id: 'coral', en: 'Coral studio', ar: 'مرجاني', dark: false, scene: '#ecebee', bar: '#1d1b20', sw: ['#2B272C', '#EC5F57', '#FDE6E4', '#EFEEF1', '#F59E0B'] },
  { id: 'mint', en: 'Mint clinic', ar: 'نعناعي', dark: false, scene: '#d6ebe4', bar: '#0f5f59', sw: ['#0F5F59', '#14B8A6', '#CCFBF1', '#E3F1EC', '#F59E0B'] },
  { id: 'green', en: 'Pharmacy green', ar: 'أخضر صيدلي', dark: false, scene: '#dcebd5', bar: '#14532d', sw: ['#14532D', '#22C55E', '#DCFCE7', '#E9F3E5', '#EAB308'] },
  { id: 'ocean', en: 'Ocean blue', ar: 'أزرق محيطي', dark: false, scene: '#d9e4f3', bar: '#1e3a8a', sw: ['#1E3A8A', '#3B82F6', '#DBEAFE', '#E7EFFA', '#F97316'] },
  { id: 'lavender', en: 'Lavender', ar: 'لافندر', dark: false, scene: '#e6e0f5', bar: '#4c1d95', sw: ['#4C1D95', '#8B5CF6', '#EDE9FE', '#EFEBFA', '#EC4899'] },
  { id: 'sand', en: 'Warm sand', ar: 'رملي دافئ', dark: false, scene: '#f0e3cf', bar: '#7c2d12', sw: ['#7C2D12', '#EA580C', '#FFEDD5', '#F8EEDF', '#0D9488'] },
  { id: 'night', en: 'Night teal', ar: 'ليلي', dark: true, scene: '#0b1220', bar: '#0d1424', sw: ['#0D1424', '#2DD4BF', '#123F3B', '#0A0F1A', '#FBBF24'] },
];

// "auto" follows the device: Night teal in dark mode, Coral studio otherwise.
export const deviceDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

// Older saves used "light" / "dark".
export function themeOf(id) {
  if (id === 'auto') id = deviceDark() ? 'night' : 'coral';
  const fixed = id === 'dark' ? 'night' : id === 'light' || !id ? 'coral' : id;
  return THEMES.find((x) => x.id === fixed) || THEMES[0];
}

// The colour a shelf is drawn in. Cabinets follow the app theme unless the
// shelf has "match theme" switched off; other shelves keep their own colour
// unless switched on.
export function shelfColor(u, themeId) {
  const th = themeOf(themeId);
  const themed = u.themed ?? u.type === 'cabinet';
  return themed ? (th.dark ? th.sw[1] : th.sw[0]) : u.color;
}
