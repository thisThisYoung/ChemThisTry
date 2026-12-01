/**
 * Built-in color palettes for scientific visualization.
 * Inspired by Nature Methods, ColorBrewer 2.0, and ggsci (ggpubr).
 */

export interface Palette {
  id: string
  name: string
  colors: string[]
  /** 'qualitative' | 'sequential' | 'diverging' */
  kind: 'qual' | 'seq' | 'div'
  /** Source attribution */
  source?: string
}

// ---- Nature Publishing Group palettes (ggsci-derived) ----
const npg: Palette = {
  id: 'npg', name: 'Nature NPG', kind: 'qual', source: 'ggsci::npg',
  colors: ['#E64B35', '#4DBBD5', '#00A087', '#3C5488', '#F39B7F',
           '#8491B4', '#91D1C2', '#DC0000', '#7E6148', '#B09C85'],
}

const aaas: Palette = {
  id: 'aaas', name: 'Science AAAS', kind: 'qual', source: 'ggsci::aaas',
  colors: ['#3B4992', '#EE0000', '#008B45', '#631879', '#008280',
           '#BB0021', '#5F559B', '#A20056', '#808180', '#1B1919'],
}

const jama: Palette = {
  id: 'jama', name: 'JAMA', kind: 'qual', source: 'ggsci::jama',
  colors: ['#374E55', '#DF8F44', '#00A1D5', '#B24745', '#79AF97',
           '#6A6599', '#80796B', '#0073C2', '#EFC000', '#868686'],
}

const nejm: Palette = {
  id: 'nejm', name: 'NEJM', kind: 'qual', source: 'ggsci::nejm',
  colors: ['#BC3C29', '#0072B5', '#E18727', '#20854E', '#7876B1',
           '#6F99AD', '#FFDC91', '#EE4C97', '#B09C85', '#4DBBD5'],
}

const lancet: Palette = {
  id: 'lancet', name: 'The Lancet', kind: 'qual', source: 'ggsci::lancet',
  colors: ['#00468B', '#ED0000', '#42B540', '#0099B4', '#925E9F',
           '#FDAF91', '#AD002A', '#ADB6B6', '#1B1919', '#FFDC91'],
}

// ---- ColorBrewer 2.0 (subset) ----
const set1: Palette = {
  id: 'set1', name: 'ColorBrewer Set1', kind: 'qual', source: 'ColorBrewer 2.0',
  colors: ['#E41A1C', '#377EB8', '#4DAF4A', '#984EA3', '#FF7F00',
           '#FFFF33', '#A65628', '#F781BF', '#999999'],
}

const set2: Palette = {
  id: 'set2', name: 'ColorBrewer Set2', kind: 'qual', source: 'ColorBrewer 2.0',
  colors: ['#66C2A5', '#FC8D62', '#8DA0CB', '#E78AC3', '#A6D854',
           '#FFD92F', '#E5C494', '#B3B3B3'],
}

const set3: Palette = {
  id: 'set3', name: 'ColorBrewer Set3', kind: 'qual', source: 'ColorBrewer 2.0',
  colors: ['#8DD3C7', '#FFFFB3', '#BEBADA', '#FB8072', '#80B1D3',
           '#FDB462', '#B3DE69', '#FCCDE5', '#D9D9D9', '#BC80BD',
           '#CCEBC5', '#FFED6F'],
}

const paired: Palette = {
  id: 'paired', name: 'ColorBrewer Paired', kind: 'qual', source: 'ColorBrewer 2.0',
  colors: ['#A6CEE3', '#1F78B4', '#B2DF8A', '#33A02C', '#FB9A99',
           '#E31A1C', '#FDBF6F', '#FF7F00', '#CAB2D6', '#6A3D9A',
           '#FFFF99', '#B15928'],
}

const dark2: Palette = {
  id: 'dark2', name: 'ColorBrewer Dark2', kind: 'qual', source: 'ColorBrewer 2.0',
  colors: ['#1B9E77', '#D95F02', '#7570B3', '#E7298A', '#66A61E',
           '#E6AB02', '#A6761D', '#666666'],
}

const accent: Palette = {
  id: 'accent', name: 'ColorBrewer Accent', kind: 'qual', source: 'ColorBrewer 2.0',
  colors: ['#7FC97F', '#BEAED4', '#FDC086', '#FFFF99', '#386CB0',
           '#F0027F', '#BF5B17', '#666666'],
}

const blues: Palette = {
  id: 'blues', name: 'Blues (seq)', kind: 'seq', source: 'ColorBrewer 2.0',
  colors: ['#F7FBFF', '#DEEBF7', '#C6DBEF', '#9ECAE1', '#6BAED6',
           '#4292C6', '#2171B5', '#08519C', '#08306B'],
}

const reds: Palette = {
  id: 'reds', name: 'Reds (seq)', kind: 'seq', source: 'ColorBrewer 2.0',
  colors: ['#FFF5F0', '#FEE0D2', '#FCBBA1', '#FC9272', '#FB6A4A',
           '#EF3B2C', '#CB181D', '#A50F15', '#67000D'],
}

const greens: Palette = {
  id: 'greens', name: 'Greens (seq)', kind: 'seq', source: 'ColorBrewer 2.0',
  colors: ['#F7FCF5', '#E5F5E0', '#C7E9C0', '#A1D99B', '#74C476',
           '#41AB5D', '#238B45', '#006D2C', '#00441B'],
}

const rdBu: Palette = {
  id: 'rdbu', name: 'RdBu (div)', kind: 'div', source: 'ColorBrewer 2.0',
  colors: ['#67001F', '#B2182B', '#D6604D', '#F4A582', '#FDDBC7',
           '#F7F7F7', '#D1E5F0', '#92C5DE', '#4393C3', '#2166AC',
           '#053061'],
}

const puOr: Palette = {
  id: 'puor', name: 'PuOr (div)', kind: 'div', source: 'ColorBrewer 2.0',
  colors: ['#7F3B08', '#B35806', '#E08214', '#FDB863', '#FEE0B6',
           '#F7F7F7', '#D8DAEB', '#B2ABD2', '#8073AC', '#542788',
           '#2D004B'],
}

const rdYlBu: Palette = {
  id: 'rdylbu', name: 'RdYlBu (div)', kind: 'div', source: 'ColorBrewer 2.0',
  colors: ['#A50026', '#D73027', '#F46D43', '#FDAE61', '#FEE090',
           '#FFFFBF', '#E0F3F8', '#ABD9E9', '#74ADD1', '#4575B4',
           '#313695'],
}

// ---- All built-in palettes ----
export const BUILTIN_PALETTES: Palette[] = [
  // Journal palettes
  npg, aaas, jama, nejm, lancet,
  // ColorBrewer qualitative
  set1, set2, set3, paired, dark2, accent,
  // ColorBrewer sequential
  blues, reds, greens,
  // ColorBrewer diverging
  rdBu, puOr, rdYlBu,
]

// ---- Default quick palette (14 colors shown in the compact grid) ----
export const QUICK_COLORS = [
  '#111827', '#ffffff', '#ef4444', '#f59e0b', '#eab308', '#22c55e', '#10b981',
  '#06b6d4', '#3b82f6', '#6366f1', '#8b5cf6', '#ec4899', '#9ca3af', '#000000',
]

// ---- Custom palettes (user-defined, stored in localStorage) ----
const CUSTOM_KEY = 'chemthis.customPalettes'

export interface CustomPalette {
  id: string
  name: string
  colors: string[]
}

export function listCustomPalettes(): CustomPalette[] {
  try {
    const raw = localStorage.getItem(CUSTOM_KEY)
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

export function saveCustomPalette(name: string, colors: string[]): CustomPalette[] {
  const all = listCustomPalettes()
  const idx = all.findIndex((p) => p.id === name)
  const entry = { id: name, name, colors }
  if (idx >= 0) all[idx] = entry
  else all.push(entry)
  localStorage.setItem(CUSTOM_KEY, JSON.stringify(all))
  return all
}

export function deleteCustomPalette(id: string): CustomPalette[] {
  const all = listCustomPalettes().filter((p) => p.id !== id)
  localStorage.setItem(CUSTOM_KEY, JSON.stringify(all))
  return all
}

/** Flatten all palettes (built-in + custom) for the dropdown selector. */
export function allPalettes(): (Palette | CustomPalette)[] {
  return [...BUILTIN_PALETTES, ...listCustomPalettes().map((p) => ({
    id: p.id, name: `◎ ${p.name}`, colors: p.colors, kind: 'qual' as const,
  }))]
}
