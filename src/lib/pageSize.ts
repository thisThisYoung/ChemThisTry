/**
 * Publication page-size helpers for the Canvas composite-figure surface.
 *
 * All internal geometry is in *canvas pixels*; physical sizes are entered in
 * mm/cm and converted via the target DPI (publication default 300). Kept as a
 * pure module so the conversion math and the journal-preset table can be unit
 * tested without mounting the Fabric canvas.
 */

export type PageUnit = 'px' | 'cm' | 'mm'

export interface PagePreset {
  id: string
  /** Human label shown in the preset dropdown. */
  label: string
  /** Physical width in millimetres (unit-agnostic source of truth). */
  wMm: number
  /** Physical height in millimetres. */
  hMm: number
}

export const MM_PER_INCH = 25.4

/** Convert a physical length in millimetres to canvas pixels at `dpi`. */
export function mmToPx(mm: number, dpi: number): number {
  if (!(dpi > 0)) return mm
  return (mm / MM_PER_INCH) * dpi
}

/** Convert canvas pixels back to millimetres at `dpi`. */
export function pxToMm(px: number, dpi: number): number {
  if (!(dpi > 0)) return px
  return (px * MM_PER_INCH) / dpi
}

/** Canvas pixels → displayed value in the active unit (cm divides mm by 10; px is 1:1). */
export function pxToUnit(px: number, dpi: number, unit: PageUnit): number {
  if (unit === 'px') return px
  const mm = pxToMm(px, dpi)
  return unit === 'cm' ? mm / 10 : mm
}

/** Displayed value in the active unit → canvas pixels (px is 1:1). */
export function unitToPx(val: number, dpi: number, unit: PageUnit): number {
  if (unit === 'px') return val
  const mm = unit === 'cm' ? val * 10 : val
  return mmToPx(mm, dpi)
}

/** Common journal / column widths. Dimensions are physical mm. */
export const PAGE_PRESETS: PagePreset[] = [
  { id: 'single', label: 'Single column (~85 × 230 mm)', wMm: 85, hMm: 230 },
  { id: 'double', label: 'Double column (~174 × 230 mm)', wMm: 174, hMm: 230 },
  { id: 'jacs', label: 'JACS (8.1 × 10.8 cm)', wMm: 81, hMm: 108 },
  { id: 'angew', label: 'Angew. (8.2 × 11.4 cm)', wMm: 82, hMm: 114 },
  { id: 'advmat', label: 'Adv. Mater. (8.0 × 10.5 cm)', wMm: 80, hMm: 105 },
  { id: 'acs', label: 'ACS general (7.0 × 9.0 cm)', wMm: 70, hMm: 90 },
  { id: 'a4', label: 'A4 (210 × 297 mm)', wMm: 210, hMm: 297 },
  { id: 'letter', label: 'US Letter (215.9 × 279.4 mm)', wMm: 215.9, hMm: 279.4 },
  // --- More journal-specific figure widths (approximate, common values) ---
  // Dimensions below are widely-used approximations; always verify against the
  // target journal's current author guidelines before submission.
  { id: 'small', label: 'Small (13.0 × 18.0 cm)', wMm: 130, hMm: 180 },
  { id: 'natmat', label: 'Nat. Mater. / Nat. Phys. (8.9 × 11.4 cm)', wMm: 89, hMm: 114 },
  { id: 'chemcomm', label: 'Chem. Commun. (8.2 × 11.4 cm)', wMm: 82, hMm: 114 },
  { id: 'chemsci', label: 'Chem. Sci. (8.4 × 11.4 cm)', wMm: 84, hMm: 114 },
  { id: 'acscentral', label: 'ACS Cent. Sci. (9.0 × 11.4 cm)', wMm: 90, hMm: 114 },
  { id: 'langmuir', label: 'Langmuir (6.0 × 9.0 cm)', wMm: 60, hMm: 90 },
]

/** Resolve a preset's physical size to canvas pixels at `dpi`. */
export function presetToPx(p: PagePreset, dpi: number): { w: number; h: number } {
  return { w: mmToPx(p.wMm, dpi), h: mmToPx(p.hMm, dpi) }
}

/** Look up a preset by id; returns undefined when not found. */
export function findPreset(id: string): PagePreset | undefined {
  return PAGE_PRESETS.find((p) => p.id === id)
}
