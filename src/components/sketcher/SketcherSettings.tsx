import React, { useEffect, useRef, useState } from 'react'
import * as KetcherCore from 'ketcher-core'
import { X, Upload, Download, RotateCcw } from 'lucide-react'
import { useT } from '../../i18n'
import { ColorField } from '../common/ColorField'
import './SketcherSettings.css'

// ketcher-core exports these runtime values; the shipped .d.ts is sometimes
// missing declarations, so we read them off the namespace defensively.
const KC = KetcherCore as unknown as {
  ShowHydrogenLabels: Record<string, string>
  ShowHydrogenLabelNames: Record<string, string>
  StereLabelStyleType: Record<string, string>
  StereoColoringType: Record<string, string>
  MeasurementUnits: Record<string, string>
  defaultBondThickness: number
}
const {
  ShowHydrogenLabels,
  ShowHydrogenLabelNames,
  StereLabelStyleType,
  StereoColoringType,
  MeasurementUnits,
  defaultBondThickness,
} = KC

// ---------------------------------------------------------------------------
// Field definitions — mirror Ketcher's native optionsSchema (ketcher-react
// dist, SettingsDialog) field-for-field, grouped into the same 7 tabs.
// ---------------------------------------------------------------------------

type FieldType = 'boolean' | 'enum' | 'number' | 'measure' | 'color' | 'text'

interface FieldDef {
  key: string
  label: string
  type: FieldType
  enumValues?: string[]
  enumNames?: string[]
  min?: number
  max?: number
  step?: number
  unitKey?: string // for 'measure'
  hint?: string
}

interface TabDef {
  key: string
  label: string
  disabled?: boolean
  fields: FieldDef[]
}

const UNIT_OPTIONS = Object.values(MeasurementUnits) // ['px','cm','pt','inch']

const IMAGE_RES_VALUES = ['600', '72']
const IMAGE_RES_NAMES = ['high', 'low']

// Font choices for the "Font" render option (cross-platform common fonts).
// Ketcher renders atom labels via Raphael's `font` attribute, which is parsed
// as a CSS `font` shorthand — so the value must be `"<size>px <family>"`. The
// leading size is irrelevant (the real label size is set separately via
// `font-size`), but the shorthand keeps Raphael from mis-splitting a family
// name that contains a space (e.g. "Times New Roman"). `FONT_FAMILIES` is the
// human-readable display name shown in the dropdown.
const FONT_FAMILIES = [
  'Arial',
  'Helvetica',
  'Times New Roman',
  'Courier New',
  'Verdana',
  'Georgia',
  'Tahoma',
]
const FONT_OPTIONS = FONT_FAMILIES.map((f) => `30px ${f}`)

const DEFAULT_SETTINGS: Record<string, unknown> = {
  // editor
  resetToSelect: 'paste',
  rotationStep: 15,
  // render — general / atoms
  showValenceWarnings: true,
  atomColoring: true,
  font: '30px Arial',
  fontsz: 20,
  fontszUnit: 'px',
  fontszsub: 20,
  fontszsubUnit: 'px',
  reactionComponentMarginSize: 20,
  reactionComponentMarginSizeUnit: 'px',
  imageResolution: '72',
  // render — stereo
  showStereoFlags: true,
  stereoLabelStyle: StereLabelStyleType.IUPAC,
  colorOfAbsoluteCenters: '#ff0000',
  colorOfAndCenters: '#0000cd',
  colorOfOrCenters: '#228b22',
  colorStereogenicCenters: StereoColoringType.LabelsOnly,
  autoFadeOfStereoLabels: true,
  absFlagLabel: 'ABS',
  andFlagLabel: 'AND Enantiomer',
  orFlagLabel: 'OR Enantiomer',
  mixedFlagLabel: 'Mixed',
  ignoreChiralFlag: false,
  // render — atoms
  carbonExplicitly: false,
  showCharge: true,
  showValence: true,
  showHydrogenLabels: ShowHydrogenLabels.Hetero,
  // render — bonds
  aromaticCircle: true,
  bondLength: 40,
  bondLengthUnit: 'px',
  bondSpacing: 15,
  bondThickness: defaultBondThickness,
  bondThicknessUnit: 'px',
  stereoBondWidth: 6,
  stereoBondWidthUnit: 'px',
  hashSpacing: 1.2,
  hashSpacingUnit: 'px',
  // server
  'smart-layout': true,
  'ignore-stereochemistry-errors': true,
  'mass-skip-error-on-pseudoatoms': false,
  'gross-formula-add-rsites': true,
  'gross-formula-add-isotopes': true,
  // 3D viewer (miew)
  miewMode: 'LN',
  miewTheme: 'light',
  miewAtomLabel: 'bright',
  // debugging
  showAtomIds: false,
  showBondIds: false,
  showHalfBondIds: false,
  showLoopIds: false,
}

const TABS: TabDef[] = [
  {
    key: 'general',
    label: 'General',
    fields: [
      {
        key: 'resetToSelect',
        label: 'Reset to Select Tool',
        type: 'enum',
        enumValues: [String(true), 'paste', String(false)],
        enumNames: ['on', 'After Paste', 'off'],
      },
      { key: 'rotationStep', label: 'Rotation Step, º', type: 'number', min: 1, max: 90 },
      { key: 'showValenceWarnings', label: 'Show valence warnings', type: 'boolean' },
      { key: 'atomColoring', label: 'Atom coloring', type: 'boolean' },
      { key: 'font', label: 'Font', type: 'enum', enumValues: FONT_OPTIONS, enumNames: FONT_FAMILIES },
      { key: 'fontsz', label: 'Font size', type: 'measure', unitKey: 'fontszUnit', min: 1 },
      { key: 'fontszsub', label: 'Sub font size', type: 'measure', unitKey: 'fontszsubUnit', min: 1 },
      {
        key: 'reactionComponentMarginSize',
        label: 'Reaction component margin size',
        type: 'measure',
        unitKey: 'reactionComponentMarginSizeUnit',
      },
      {
        key: 'imageResolution',
        label: 'Image resolution',
        type: 'enum',
        enumValues: IMAGE_RES_VALUES,
        enumNames: IMAGE_RES_NAMES,
        hint: 'option applicable to PNG/SVG pictures renderer',
      },
    ],
  },
  {
    key: 'stereo',
    label: 'Stereochemistry',
    fields: [
      { key: 'showStereoFlags', label: 'Show the Stereo flags', type: 'boolean' },
      {
        key: 'stereoLabelStyle',
        label: 'Label display at stereogenic centers',
        type: 'enum',
        enumValues: [
          StereLabelStyleType.IUPAC,
          StereLabelStyleType.Classic,
          StereLabelStyleType.On,
          StereLabelStyleType.Off,
        ],
        enumNames: ['IUPAC style', 'Classic', 'On', 'Off'],
      },
      { key: 'colorOfAbsoluteCenters', label: 'Absolute Center color', type: 'color' },
      { key: 'colorOfAndCenters', label: 'AND Centers color', type: 'color' },
      { key: 'colorOfOrCenters', label: 'OR Centers color', type: 'color' },
      {
        key: 'colorStereogenicCenters',
        label: 'Color stereogenic centers',
        type: 'enum',
        enumValues: [
          StereoColoringType.LabelsOnly,
          StereoColoringType.BondsOnly,
          StereoColoringType.LabelsAndBonds,
          StereoColoringType.Off,
        ],
        enumNames: ['Labels Only', 'Bonds Only', 'Labels And Bonds', 'Off'],
      },
      { key: 'autoFadeOfStereoLabels', label: 'Auto fade And/Or center labels', type: 'boolean' },
      { key: 'absFlagLabel', label: 'Text of Absolute flag', type: 'text' },
      { key: 'andFlagLabel', label: 'Text of AND flag', type: 'text' },
      { key: 'orFlagLabel', label: 'Text of OR flag', type: 'text' },
      { key: 'mixedFlagLabel', label: 'Text of Mixed flag', type: 'text' },
      {
        key: 'ignoreChiralFlag',
        label: 'Ignore the chiral flag',
        type: 'boolean',
        hint: 'Ignore chiral flag while loading from molfiles. By default all the stereo will be ABS',
      },
    ],
  },
  {
    key: 'atoms',
    label: 'Atoms',
    fields: [
      { key: 'carbonExplicitly', label: 'Display carbon explicitly', type: 'boolean' },
      { key: 'showCharge', label: 'Display charge', type: 'boolean' },
      { key: 'showValence', label: 'Display valence', type: 'boolean' },
      {
        key: 'showHydrogenLabels',
        label: 'Show hydrogen labels',
        type: 'enum',
        enumValues: Object.values(ShowHydrogenLabels),
        enumNames: Object.values(ShowHydrogenLabelNames),
      },
    ],
  },
  {
    key: 'bonds',
    label: 'Bonds',
    fields: [
      { key: 'aromaticCircle', label: 'Aromatic Bonds as circle', type: 'boolean' },
      { key: 'bondLength', label: 'Bond length', type: 'measure', unitKey: 'bondLengthUnit' },
      { key: 'bondSpacing', label: 'Bond spacing', type: 'number', hint: '% of length', min: 1, max: 100 },
      { key: 'bondThickness', label: 'Bond thickness', type: 'measure', unitKey: 'bondThicknessUnit' },
      { key: 'stereoBondWidth', label: 'Stereo (Wedge) bond width', type: 'measure', unitKey: 'stereoBondWidthUnit' },
      { key: 'hashSpacing', label: 'Hash spacing', type: 'measure', unitKey: 'hashSpacingUnit' },
    ],
  },
  {
    key: 'debugging',
    label: 'Options for Debugging',
    fields: [
      { key: 'showAtomIds', label: 'Show atom Ids', type: 'boolean' },
      { key: 'showBondIds', label: 'Show bonds Ids', type: 'boolean' },
      { key: 'showHalfBondIds', label: 'Show half bonds Ids', type: 'boolean' },
      { key: 'showLoopIds', label: 'Show loop Ids', type: 'boolean' },
    ],
  },
]

function mergeDefaults(saved: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const base: Record<string, unknown> = { ...DEFAULT_SETTINGS }
  if (saved && typeof saved === 'object') {
    for (const k of Object.keys(saved)) {
      base[k] = saved[k]
    }
  }
  return base
}

function clone(obj: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(obj))
}

// Clamp a raw <input type="number"> string to the field's minimum. Returns the
// raw string for transient/invalid states (empty, "-", "1e") so the user can
// keep typing; only floors a valid negative number to `min` (font sizes must
// never be negative — see issue "字体大小不应为负数").
function clampInput(raw: string, min?: number): number | string {
  if (raw === '' || raw === '-') return raw
  const n = Number(raw)
  if (Number.isNaN(n)) return raw
  if (min != null && n < min) return min
  return n
}

export interface SketcherSettingsProps {
  open: boolean
  initialSettings?: Record<string, unknown> | null
  styleMode: 'default' | 'acs1996'
  onStyleChange: (mode: 'default' | 'acs1996') => void
  onApply: (settings: Record<string, unknown>) => void
  onClose: () => void
}

export default function SketcherSettings({
  open,
  initialSettings,
  styleMode,
  onStyleChange,
  onApply,
  onClose,
}: SketcherSettingsProps) {
  const [settings, setSettings] = useState<Record<string, unknown>>(() =>
    mergeDefaults(initialSettings)
  )
  const [activeTab, setActiveTab] = useState<string>('general')
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const t = useT()

  // --- Draggable panel -------------------------------------------------
  // The modal is centered by the overlay's flex layout until the user starts
  // dragging; once a drag begins we capture its absolute viewport position and
  // switch to `position: absolute` so it can be moved freely (clamped to the
  // viewport). The header is the drag handle; buttons inside it are ignored.
  const modalRef = useRef<HTMLDivElement | null>(null)
  const dragOffset = useRef({ dx: 0, dy: 0 })
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const [dragging, setDragging] = useState(false)

  const handleMouseMove = useRef((e: MouseEvent) => {
    const off = dragOffset.current
    const el = modalRef.current
    let x = e.clientX - off.dx
    let y = e.clientY - off.dy
    if (el) {
      const maxX = Math.max(0, window.innerWidth - el.offsetWidth)
      const maxY = Math.max(0, window.innerHeight - el.offsetHeight)
      x = Math.max(0, Math.min(x, maxX))
      y = Math.max(0, Math.min(y, maxY))
    }
    setPos({ x, y })
  })
  const handleMouseUp = useRef(() => {
    window.removeEventListener('mousemove', handleMouseMove.current)
    window.removeEventListener('mouseup', handleMouseUp.current)
    setDragging(false)
  })
  const startDrag = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button')) return
    const el = modalRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    dragOffset.current = { dx: e.clientX - rect.left, dy: e.clientY - rect.top }
    setPos({ x: rect.left, y: rect.top })
    setDragging(true)
    window.addEventListener('mousemove', handleMouseMove.current)
    window.addEventListener('mouseup', handleMouseUp.current)
    e.preventDefault()
  }

  // Re-sync the working copy from the latest saved settings every time the
  // modal is (re)opened, so Cancel discards edits and reopening reflects state.
  useEffect(() => {
    if (open) {
      setSettings(mergeDefaults(initialSettings))
      setActiveTab('general')
    }
  }, [open, initialSettings])

  // Tabs are the static TABS array directly (Server & 3D Viewer were removed —
  // standalone has no remote server and no embedded 3D (miew) viewer here).
  const tabs = TABS

  const update = (key: string, value: unknown) =>
    setSettings((prev) => ({ ...prev, [key]: value }))

  const handleReset = () => setSettings(clone(DEFAULT_SETTINGS))

  const handleOpenFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // allow re-selecting the same file
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      try {
        const text = String(reader.result || '')
        const parsed = JSON.parse(text) as Record<string, unknown>
        setSettings((prev) => {
          const next = { ...prev }
          for (const k of Object.keys(parsed)) {
            if (k in DEFAULT_SETTINGS) {
              let v = parsed[k]
              // Font sizes must never be negative — floor imported values too.
              if (
                (k === 'fontsz' || k === 'fontszsub') &&
                typeof v === 'number' &&
                v < 1
              ) {
                v = 1
              }
              next[k] = v
            }
          }
          return next
        })
      } catch {
        /* ignore parse errors */
      }
    }
    reader.onerror = () => {
      /* ignore */
    }
    reader.readAsText(file)
  }

  const handleSaveFile = () => {
    const blob = new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'ketcher-settings.json'
    a.click()
    URL.revokeObjectURL(url)
  }

  if (!open) return null

  const activeFields = tabs.find((tab) => tab.key === activeTab)?.fields ?? []

  const renderControl = (f: FieldDef) => {
    const value = settings[f.key]
    switch (f.type) {
      case 'boolean':
        return (
          <input
            type="checkbox"
            checked={value === true}
            onChange={(e) => update(f.key, e.target.checked)}
          />
        )
      case 'enum':
        return (
          <select
            value={String(value)}
            onChange={(e) => {
              const raw = e.target.value
              // resetToSelect's enum is [true,'paste',false]; the <select> only
              // carries strings, so coerce back to real booleans for fidelity.
              let next: unknown = raw
              if (f.key === 'resetToSelect') {
                if (raw === 'true') next = true
                else if (raw === 'false') next = false
              }
              update(f.key, next)
            }}
          >
            {f.enumValues!.map((v, i) => (
              <option key={v} value={v}>
                {t(f.enumNames?.[i] ?? v)}
              </option>
            ))}
          </select>
        )
      case 'number':
        return (
          <input
            type="number"
            value={Number(value)}
            min={f.min}
            max={f.max}
            onChange={(e) => update(f.key, clampInput(e.target.value, f.min))}
          />
        )
      case 'measure':
        return (
          <div className="ctt-settings-control">
            <input
              type="number"
              value={Number(value)}
              min={f.min}
              max={f.max}
              step={f.step ?? 'any'}
              onChange={(e) => update(f.key, clampInput(e.target.value, f.min))}
            />
            <select
              value={String(settings[f.unitKey!])}
              onChange={(e) => update(f.unitKey!, e.target.value)}
            >
              {UNIT_OPTIONS.map((u) => (
                <option key={u} value={u}>
                  {u}
                </option>
              ))}
            </select>
          </div>
        )
      case 'color':
        return (
          <ColorField
            value={String(value)}
            onChange={(v) => update(f.key, v)}
            allowTransparent={false}
          />
        )
      case 'text':
        return (
          <input
            type="text"
            value={String(value)}
            onChange={(e) => update(f.key, e.target.value)}
          />
        )
      default:
        return null
    }
  }

  return (
    <div
      className="ctt-settings-overlay"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className={`ctt-settings-modal${dragging ? ' is-dragging' : ''}`}
        role="dialog"
        aria-label={t('Settings')}
        ref={modalRef}
        style={{
          position: pos ? 'absolute' : undefined,
          left: pos ? pos.x : undefined,
          top: pos ? pos.y : undefined,
        }}
      >
        <header className="ctt-settings-head" onMouseDown={startDrag}>
          <span className="ctt-settings-title">{t('Settings')}</span>
          <div className="ctt-settings-head-actions">
            <button className="ctt-settings-btn" onClick={() => fileInputRef.current?.click()}>
              <Upload size={14} style={{ marginRight: 4, verticalAlign: '-2px' }} />
              {t('Open')}
            </button>
            <button className="ctt-settings-btn" onClick={handleSaveFile}>
              <Download size={14} style={{ marginRight: 4, verticalAlign: '-2px' }} />
              {t('Save')}
            </button>
            <button className="ctt-settings-btn" onClick={handleReset}>
              <RotateCcw size={14} style={{ marginRight: 4, verticalAlign: '-2px' }} />
              {t('Reset')}
            </button>
            <button className="ctt-settings-btn icon" onClick={onClose} aria-label={t('Close')}>
              <X size={16} />
            </button>
          </div>
        </header>

        <nav className="ctt-settings-tabs">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              className={`ctt-settings-tab${tab.key === activeTab ? ' active' : ''}`}
              onClick={() => setActiveTab(tab.key)}
            >
              {t(tab.label)}
            </button>
          ))}
        </nav>

        <div className="ctt-settings-body">
          <div className="ctt-settings-row">
            <label>{t('sketcher.style')}</label>
            <div className="ctt-settings-control">
              <select
                value={styleMode}
                onChange={(e) => onStyleChange(e.target.value as 'default' | 'acs1996')}
              >
                <option value="default">{t('sketcher.styleDefault')}</option>
                <option value="acs1996">{t('sketcher.styleAcs1996')}</option>
              </select>
            </div>
          </div>
          {activeTab === 'general' && <div className="ctt-settings-group-title">{t('General')}</div>}
          {activeFields.map((f) => (
            <div className="ctt-settings-row" key={f.key}>
              <label>
                {t(f.label)}
                {f.hint && <span className="ctt-settings-hint">{t(f.hint)}</span>}
              </label>
              <div className="ctt-settings-control">{renderControl(f)}</div>
            </div>
          ))}
        </div>

        <footer className="ctt-settings-foot">
          <button className="ctt-settings-btn" onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="ctt-settings-btn primary" onClick={() => onApply(settings)}>
            {t('Apply')}
          </button>
        </footer>

        <input
          ref={fileInputRef}
          type="file"
          accept="application/json,.json"
          style={{ display: 'none' }}
          onChange={handleOpenFile}
        />
      </div>
    </div>
  )
}
