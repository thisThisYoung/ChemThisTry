import { useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../i18n'

// ---------------------------------------------------------------------------
// Element colour (Jmol/CPK) — full 118-element map, used for the periodic
// table tiles AND kept consistent with the 3D scene colouring. Carbon is the
// muted grey the user approved (#909090).
// ---------------------------------------------------------------------------
// (The element-color palette is defined further below, after the periodic-table
// data it depends on — see `cpk` near the bottom of this file.)

// ---------------------------------------------------------------------------
// Periodic-table data (18-column layout; f-block on rows 8 & 9).
// ---------------------------------------------------------------------------
export interface PTElem { z: number; sym: string; name: string; period: number; group: number }
export const PERIODIC_TABLE: PTElem[] = [
  { z: 1, sym: 'H', name: 'Hydrogen', period: 1, group: 1 },
  { z: 2, sym: 'He', name: 'Helium', period: 1, group: 18 },
  { z: 3, sym: 'Li', name: 'Lithium', period: 2, group: 1 },
  { z: 4, sym: 'Be', name: 'Beryllium', period: 2, group: 2 },
  { z: 5, sym: 'B', name: 'Boron', period: 2, group: 13 },
  { z: 6, sym: 'C', name: 'Carbon', period: 2, group: 14 },
  { z: 7, sym: 'N', name: 'Nitrogen', period: 2, group: 15 },
  { z: 8, sym: 'O', name: 'Oxygen', period: 2, group: 16 },
  { z: 9, sym: 'F', name: 'Fluorine', period: 2, group: 17 },
  { z: 10, sym: 'Ne', name: 'Neon', period: 2, group: 18 },
  { z: 11, sym: 'Na', name: 'Sodium', period: 3, group: 1 },
  { z: 12, sym: 'Mg', name: 'Magnesium', period: 3, group: 2 },
  { z: 13, sym: 'Al', name: 'Aluminium', period: 3, group: 13 },
  { z: 14, sym: 'Si', name: 'Silicon', period: 3, group: 14 },
  { z: 15, sym: 'P', name: 'Phosphorus', period: 3, group: 15 },
  { z: 16, sym: 'S', name: 'Sulfur', period: 3, group: 16 },
  { z: 17, sym: 'Cl', name: 'Chlorine', period: 3, group: 17 },
  { z: 18, sym: 'Ar', name: 'Argon', period: 3, group: 18 },
  { z: 19, sym: 'K', name: 'Potassium', period: 4, group: 1 },
  { z: 20, sym: 'Ca', name: 'Calcium', period: 4, group: 2 },
  { z: 21, sym: 'Sc', name: 'Scandium', period: 4, group: 3 },
  { z: 22, sym: 'Ti', name: 'Titanium', period: 4, group: 4 },
  { z: 23, sym: 'V', name: 'Vanadium', period: 4, group: 5 },
  { z: 24, sym: 'Cr', name: 'Chromium', period: 4, group: 6 },
  { z: 25, sym: 'Mn', name: 'Manganese', period: 4, group: 7 },
  { z: 26, sym: 'Fe', name: 'Iron', period: 4, group: 8 },
  { z: 27, sym: 'Co', name: 'Cobalt', period: 4, group: 9 },
  { z: 28, sym: 'Ni', name: 'Nickel', period: 4, group: 10 },
  { z: 29, sym: 'Cu', name: 'Copper', period: 4, group: 11 },
  { z: 30, sym: 'Zn', name: 'Zinc', period: 4, group: 12 },
  { z: 31, sym: 'Ga', name: 'Gallium', period: 4, group: 13 },
  { z: 32, sym: 'Ge', name: 'Germanium', period: 4, group: 14 },
  { z: 33, sym: 'As', name: 'Arsenic', period: 4, group: 15 },
  { z: 34, sym: 'Se', name: 'Selenium', period: 4, group: 16 },
  { z: 35, sym: 'Br', name: 'Bromine', period: 4, group: 17 },
  { z: 36, sym: 'Kr', name: 'Krypton', period: 4, group: 18 },
  { z: 37, sym: 'Rb', name: 'Rubidium', period: 5, group: 1 },
  { z: 38, sym: 'Sr', name: 'Strontium', period: 5, group: 2 },
  { z: 39, sym: 'Y', name: 'Yttrium', period: 5, group: 3 },
  { z: 40, sym: 'Zr', name: 'Zirconium', period: 5, group: 4 },
  { z: 41, sym: 'Nb', name: 'Niobium', period: 5, group: 5 },
  { z: 42, sym: 'Mo', name: 'Molybdenum', period: 5, group: 6 },
  { z: 43, sym: 'Tc', name: 'Technetium', period: 5, group: 7 },
  { z: 44, sym: 'Ru', name: 'Ruthenium', period: 5, group: 8 },
  { z: 45, sym: 'Rh', name: 'Rhodium', period: 5, group: 9 },
  { z: 46, sym: 'Pd', name: 'Palladium', period: 5, group: 10 },
  { z: 47, sym: 'Ag', name: 'Silver', period: 5, group: 11 },
  { z: 48, sym: 'Cd', name: 'Cadmium', period: 5, group: 12 },
  { z: 49, sym: 'In', name: 'Indium', period: 5, group: 13 },
  { z: 50, sym: 'Sn', name: 'Tin', period: 5, group: 14 },
  { z: 51, sym: 'Sb', name: 'Antimony', period: 5, group: 15 },
  { z: 52, sym: 'Te', name: 'Tellurium', period: 5, group: 16 },
  { z: 53, sym: 'I', name: 'Iodine', period: 5, group: 17 },
  { z: 54, sym: 'Xe', name: 'Xenon', period: 5, group: 18 },
  { z: 55, sym: 'Cs', name: 'Caesium', period: 6, group: 1 },
  { z: 56, sym: 'Ba', name: 'Barium', period: 6, group: 2 },
  { z: 57, sym: 'La', name: 'Lanthanum', period: 6, group: 3 },
  { z: 72, sym: 'Hf', name: 'Hafnium', period: 6, group: 4 },
  { z: 73, sym: 'Ta', name: 'Tantalum', period: 6, group: 5 },
  { z: 74, sym: 'W', name: 'Tungsten', period: 6, group: 6 },
  { z: 75, sym: 'Re', name: 'Rhenium', period: 6, group: 7 },
  { z: 76, sym: 'Os', name: 'Osmium', period: 6, group: 8 },
  { z: 77, sym: 'Ir', name: 'Iridium', period: 6, group: 9 },
  { z: 78, sym: 'Pt', name: 'Platinum', period: 6, group: 10 },
  { z: 79, sym: 'Au', name: 'Gold', period: 6, group: 11 },
  { z: 80, sym: 'Hg', name: 'Mercury', period: 6, group: 12 },
  { z: 81, sym: 'Tl', name: 'Thallium', period: 6, group: 13 },
  { z: 82, sym: 'Pb', name: 'Lead', period: 6, group: 14 },
  { z: 83, sym: 'Bi', name: 'Bismuth', period: 6, group: 15 },
  { z: 84, sym: 'Po', name: 'Polonium', period: 6, group: 16 },
  { z: 85, sym: 'At', name: 'Astatine', period: 6, group: 17 },
  { z: 86, sym: 'Rn', name: 'Radon', period: 6, group: 18 },
  { z: 87, sym: 'Fr', name: 'Francium', period: 7, group: 1 },
  { z: 88, sym: 'Ra', name: 'Radium', period: 7, group: 2 },
  { z: 89, sym: 'Ac', name: 'Actinium', period: 7, group: 3 },
  { z: 104, sym: 'Rf', name: 'Rutherfordium', period: 7, group: 4 },
  { z: 105, sym: 'Db', name: 'Dubnium', period: 7, group: 5 },
  { z: 106, sym: 'Sg', name: 'Seaborgium', period: 7, group: 6 },
  { z: 107, sym: 'Bh', name: 'Bohrium', period: 7, group: 7 },
  { z: 108, sym: 'Hs', name: 'Hassium', period: 7, group: 8 },
  { z: 109, sym: 'Mt', name: 'Meitnerium', period: 7, group: 9 },
  { z: 110, sym: 'Ds', name: 'Darmstadtium', period: 7, group: 10 },
  { z: 111, sym: 'Rg', name: 'Roentgenium', period: 7, group: 11 },
  { z: 112, sym: 'Cn', name: 'Copernicium', period: 7, group: 12 },
  { z: 113, sym: 'Nh', name: 'Nihonium', period: 7, group: 13 },
  { z: 114, sym: 'Fl', name: 'Flerovium', period: 7, group: 14 },
  { z: 115, sym: 'Mc', name: 'Moscovium', period: 7, group: 15 },
  { z: 116, sym: 'Lv', name: 'Livermorium', period: 7, group: 16 },
  { z: 117, sym: 'Ts', name: 'Tennessine', period: 7, group: 17 },
  { z: 118, sym: 'Og', name: 'Oganesson', period: 7, group: 18 },
  // Lanthanides (row 8, groups 3..16)
  { z: 58, sym: 'Ce', name: 'Cerium', period: 8, group: 3 },
  { z: 59, sym: 'Pr', name: 'Praseodymium', period: 8, group: 4 },
  { z: 60, sym: 'Nd', name: 'Neodymium', period: 8, group: 5 },
  { z: 61, sym: 'Pm', name: 'Promethium', period: 8, group: 6 },
  { z: 62, sym: 'Sm', name: 'Samarium', period: 8, group: 7 },
  { z: 63, sym: 'Eu', name: 'Europium', period: 8, group: 8 },
  { z: 64, sym: 'Gd', name: 'Gadolinium', period: 8, group: 9 },
  { z: 65, sym: 'Tb', name: 'Terbium', period: 8, group: 10 },
  { z: 66, sym: 'Dy', name: 'Dysprosium', period: 8, group: 11 },
  { z: 67, sym: 'Ho', name: 'Holmium', period: 8, group: 12 },
  { z: 68, sym: 'Er', name: 'Erbium', period: 8, group: 13 },
  { z: 69, sym: 'Tm', name: 'Thulium', period: 8, group: 14 },
  { z: 70, sym: 'Yb', name: 'Ytterbium', period: 8, group: 15 },
  { z: 71, sym: 'Lu', name: 'Lutetium', period: 8, group: 16 },
  // Actinides (row 9, groups 3..16)
  { z: 90, sym: 'Th', name: 'Thorium', period: 9, group: 3 },
  { z: 91, sym: 'Pa', name: 'Protactinium', period: 9, group: 4 },
  { z: 92, sym: 'U', name: 'Uranium', period: 9, group: 5 },
  { z: 93, sym: 'Np', name: 'Neptunium', period: 9, group: 6 },
  { z: 94, sym: 'Pu', name: 'Plutonium', period: 9, group: 7 },
  { z: 95, sym: 'Am', name: 'Americium', period: 9, group: 8 },
  { z: 96, sym: 'Cm', name: 'Curium', period: 9, group: 9 },
  { z: 97, sym: 'Bk', name: 'Berkelium', period: 9, group: 10 },
  { z: 98, sym: 'Cf', name: 'Californium', period: 9, group: 11 },
  { z: 99, sym: 'Es', name: 'Einsteinium', period: 9, group: 12 },
  { z: 100, sym: 'Fm', name: 'Fermium', period: 9, group: 13 },
  { z: 101, sym: 'Md', name: 'Mendelevium', period: 9, group: 14 },
  { z: 102, sym: 'No', name: 'Nobelium', period: 9, group: 15 },
  { z: 103, sym: 'Lr', name: 'Lawrencium', period: 9, group: 16 },
]
const PT_BY_SYM: Record<string, PTElem> = Object.fromEntries(PERIODIC_TABLE.map((e) => [e.sym.toUpperCase(), e]))

// ---------------------------------------------------------------------------
// Full 118-element Jmol / CPK colour palette. Every element gets its standard
// CPK colour; there is no HSL/RGB fallback for known table elements. Carbon
// keeps the approved muted grey (#909090).
// ---------------------------------------------------------------------------
const CONV_CP: Record<string, string> = {
  H:'#FFFFFF', HE:'#D9FFFF', LI:'#CC80FF', BE:'#C2FF00', B:'#FFB5B5',
  C:'#909090', N:'#3050F8', O:'#FF0D0D', F:'#90E050', NE:'#B3E3F5',
  NA:'#AB5CF2', MG:'#8AFF00', AL:'#BFA6A6', SI:'#F0C8A0', P:'#FF8000',
  S:'#FFFF30', CL:'#1FF01F', AR:'#80D1E3', K:'#8F40D4', CA:'#3DFF00',
  SC:'#E6E6E6', TI:'#BFC2C7', V:'#A6A6AB', CR:'#8A99C7', MN:'#9C7AC7',
  FE:'#E06633', CO:'#F090A0', NI:'#50D050', CU:'#C88033', ZN:'#7D80B0',
  GA:'#C28F8F', GE:'#668F8F', AS:'#BD80E3', SE:'#FFA100', BR:'#A62929',
  KR:'#5CB8D1', RB:'#702EB0', SR:'#00FF00', Y:'#94FFFF', ZR:'#94E0E0',
  NB:'#73C2C2', MO:'#54B5B5', TC:'#3B9E9E', RU:'#248F8F', RH:'#0A7D8C',
  PD:'#006985', AG:'#C0C0C0', CD:'#FFD98F', IN:'#A67573', SN:'#668080',
  SB:'#9E63B5', TE:'#D47A00', I:'#940094', XE:'#429EB0', CS:'#57178F',
  BA:'#00C900', LA:'#70D4FF', CE:'#FFFFC7', PR:'#D9FFC7', ND:'#C7FFC7',
  PM:'#A3FFC7', SM:'#8FFFC7', EU:'#61FFC7', GD:'#45FFC7', TB:'#30FFC7',
  DY:'#1FFFC7', HO:'#00FF9C', ER:'#00E675', TM:'#00D452', YB:'#00BF38',
  LU:'#00AB24', HF:'#4DC2FF', TA:'#4DA6FF', W:'#2194D6', RE:'#267DAB',
  OS:'#266696', IR:'#175487', PT:'#D0D0E0', AU:'#FFD123', HG:'#B8B8D0',
  TL:'#A6544D', PB:'#575961', BI:'#9E4FB5', PO:'#AB5C00', AT:'#754F45',
  RN:'#428296', FR:'#420066', RA:'#007D00', AC:'#70ABFA', TH:'#00BAFF',
  PA:'#00A1FF', U:'#008FFF', NP:'#0080FF', PU:'#006BFF', AM:'#545CF2',
  CM:'#785CE3', BK:'#8A4FE3', CF:'#A136D4', ES:'#B31FD4', FM:'#B31FBA',
  MD:'#B30DA6', NO:'#BD0D87', LR:'#C70066',
}
/** Canonical element symbol with standard IUPAC capitalisation (Cu, Cl, Na, C). */
export function elementSymbol(s: string): string {
  const sym = (s || '').trim()
  if (!sym) return 'X'
  const known = PT_BY_SYM[sym.toUpperCase()]
  if (known) return known.sym
  return sym[0].toUpperCase() + sym.slice(1).toLowerCase()
}

export function cpk(s: string): string {
  const sym = (s || '').toUpperCase()
  const c = CONV_CP[sym]
  if (c) return c
  return '#C8C8C8'
}

// ---------------------------------------------------------------------------
// Valence-based fragment generation.
// ---------------------------------------------------------------------------
function valenceOf(sym: string): number {
  const e = PT_BY_SYM[sym.toUpperCase()]
  if (!e) return 0
  const g = e.group
  if (g === 18) return 0 // noble gases
  if (g === 1) return 1
  if (g === 2) return 2
  if (g === 13) return 3
  if (g === 14) return 4
  if (g === 15) return 3
  if (g === 16) return 2
  if (g === 17) return 1
  if (g >= 3 && g <= 12) {
    const map: Record<number, number> = { 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: 3, 9: 3, 10: 2, 11: 1, 12: 2 }
    return map[g] ?? 2
  }
  return 0
}

const SUBS = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉']
const sub = (n: number) => SUBS[n] ?? String(n)
const bondSym = (b: number) => (b === 1 ? '-' : b === 2 ? '=' : b === 3 ? '≡' : '')

// For these elements hydrogen is conventionally written first in the formula
// (H₂O, H₂S, HF, HCl, …) rather than after the central symbol (CH₄, NH₃).
const H_FIRST = new Set(['O', 'S', 'Se', 'Te', 'F', 'Cl', 'Br', 'I', 'At'])

export interface FragTemplate { elem: string; h: number; label: string }

// Build the fragment menu for an element. `b` = number of bonds to non-H
// neighbours, `h` = number of hydrogens, with b + h = valence. Looping b from
// 0 to v covers BOTH extremes the user asked for:
//   • b = 0  → fully hydrogenated (CH₄, NH₃, H₂O, HF, …)
//   • b = v  → fully dehydrogenated (bare C, O, N, Cl, …)
export function getFragmentTemplates(sym: string): FragTemplate[] {
  const vRaw = valenceOf(sym)
  const v = Math.min(vRaw, 4)
  if (v <= 0) return [{ elem: sym, h: 0, label: sym }]
  const out: FragTemplate[] = []
  for (let b = 0; b <= v; b++) {
    const h = v - b
    if (h < 0 || h > 4) continue
    let label: string
    if (b === 0) {
      // Fully hydrogenated: write H first for O/S/Se/Te/halogens.
      label = H_FIRST.has(sym) && h > 0 ? `H${sub(h)}${sym}` : `${sym}${h > 0 ? 'H' + sub(h) : ''}`
    } else {
      label = bondSym(b) + sym + (h > 0 ? 'H' + sub(h) : '')
    }
    out.push({ elem: sym, h, label })
  }
  if (out.length === 0) out.push({ elem: sym, h: 0, label: sym })
  return out
}

// ---------------------------------------------------------------------------
// Ring icon (n-gon; aromatic => inner dashed ring; hetero => "N" at a vertex).
// ---------------------------------------------------------------------------
export function RingIcon({
  n,
  aromatic = false,
  hetero = false,
  size = 18,
  color = 'currentColor',
}: {
  n: number
  aromatic?: boolean
  hetero?: boolean
  size?: number
  color?: string
}) {
  const cx = 11
  const cy = 11
  const R = 9
  const pts: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
    pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a)])
  }
  const poly = pts.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' ')
  const inner = pts.map(([x, y]) => [cx + (x - cx) * 0.52, cy + (y - cy) * 0.52])
  const innerPoly = inner.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(' ')
  const top = pts[0]
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" aria-hidden>
      <polygon points={poly} fill="none" stroke={color} strokeWidth="1.6" strokeLinejoin="round" />
      {aromatic && (
        <polygon points={innerPoly} fill="none" stroke={color} strokeWidth="1" strokeLinejoin="round" strokeDasharray="2 1.6" opacity="0.85" />
      )}
      {hetero && (
        <text x={top[0]} y={top[1] + 3} fontSize="7.5" textAnchor="middle" fill={color} fontWeight={700}>
          N
        </text>
      )}
    </svg>
  )
}

// ---------------------------------------------------------------------------
// Periodic-table modal.
// ---------------------------------------------------------------------------
export function PeriodicTableModal({
  open,
  onClose,
  onPick,
}: {
  open: boolean
  onClose: () => void
  onPick: (t: FragTemplate) => void
}) {
  const [step, setStep] = useState<'table' | 'frags'>('table')
  const [picked, setPicked] = useState<string | null>(null)
  const t = useT()
  if (!open) return null
  const close = () => {
    onClose()
    setStep('table')
    setPicked(null)
  }
  const pick = (sym: string) => {
    setPicked(sym)
    setStep('frags')
  }
  const templates = picked ? getFragmentTemplates(picked) : []
  const pe = picked ? PT_BY_SYM[picked.toUpperCase()] : null
  return createPortal(
    <div className="pt-overlay" onMouseDown={close} onTouchStart={close}>
      <div className="pt-modal" onMouseDown={(e) => e.stopPropagation()} onTouchStart={(e) => e.stopPropagation()}>
        <div className="pt-head">
          <span>
            {step === 'table'
              ? t('moleculer.fragments.pickElement')
              : t('moleculer.fragments.pickFragment').replace('{sym}', pe?.sym ?? '').replace('{name}', pe?.name ?? '')}
          </span>
          <button className="pt-x" onClick={close} title={t('common.close')}>
            ×
          </button>
        </div>
        {step === 'table' ? (
          <div className="pt-grid">
            {PERIODIC_TABLE.map((e) => {
              const v = valenceOf(e.sym)
              return (
                <button
                  key={e.z}
                  className="pt-cell"
                  style={{ gridColumn: e.group, gridRow: e.period }}
                  onClick={() => pick(e.sym)}
                  title={`${e.name} (Z=${e.z})`}
                >
                  <span className="pt-z">{e.z}</span>
                  <span className="pt-sym" style={{ color: cpk(e.sym) }}>
                    {e.sym}
                  </span>
                  <span className="pt-v">{v > 0 ? `v${v}` : '—'}</span>
                </button>
              )
            })}
            <div className="pt-fblock-label" style={{ gridColumn: 3, gridRow: 8 }}>
              La
            </div>
            <div className="pt-fblock-label" style={{ gridColumn: 3, gridRow: 9 }}>
              Ac
            </div>
          </div>
        ) : (
          <div className="pt-frags">
            <button className="pt-back" onClick={() => { setStep('table'); setPicked(null) }}>
              ← back
            </button>
            <div className="pt-frag-list">
              {templates.map((t) => (
                <button
                  key={t.label}
                  className="pt-frag"
                  onClick={() => {
                    onPick(t)
                    close()
                  }}
                  title={`${t.elem} with ${t.h} hydrogen(s); click an atom to substitute, a bond to insert, or empty space to add`}
                >
                  <span className="pt-frag-label">{t.label}</span>
                  <span className="pt-frag-sub">
                    {t.elem} · {t.h} H
                  </span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  )
}
