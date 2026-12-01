/**
 * Articler — chrome controls.
 *
 * Two exports, matching the two ViewerFrame slots:
 *
 *   • `ArticlerToolbar`        → the horizontal TOP menu bar content: every
 *     formatting / insertion tool, rendered from one declarative table.
 *   • `ArticlerViewToggle`     → the Page/Source view switch in the LEFT toolbox
 *     (Ctrl+Tab, bound by the host in `Articler.tsx`).
 *   • `ArticlerHeadingButtons` → H1–H6 in the LEFT toolbox, under the toggle:
 *     headings are document structure rather than character formatting, so they
 *     live with the document-level controls instead of in the formatting bar.
 *
 * ## Mode-agnostic by construction
 * The bar is bound to a `ToolHost` (see `toolHost.ts`), not to a TipTap editor.
 * Page mode publishes the TipTap-backed host, source mode publishes the
 * CodeMirror-backed one, and this file never branches on which is which — it
 * asks the host for `isActive` / `can` and calls `run`. That is what makes the
 * buttons live in *both* modes.
 *
 * ## Button look
 * Deliberately NOT `ToolButton` (that is the 32×32 toolbox button). The top bar
 * matches the Canvas toolbar: compact 26×26 icon buttons separated by thin
 * rules. `onMouseDown` is prevented so clicking never steals focus from the
 * document — the selection surviving is the whole point of a formatting bar.
 *
 * ## Group order
 * Headings come first (leftmost) because they are the most-reached-for control
 * when structuring a document; history sits immediately after them, then the
 * inline marks. Grouping is expressed purely by `LAYOUT` below.
 */
import { useEffect, useState, type ReactNode } from 'react'
import {
  Bold,
  Brackets,
  Code,
  FileText,
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Heading5,
  Heading6,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  MessageSquareQuote,
  Minus,
  Quote,
  Redo2,
  Sigma,
  SquareCode,
  Strikethrough,
  Subscript,
  Superscript,
  Table,
  Underline,
  Undo2,
  type LucideIcon,
} from 'lucide-react'
import { ToolButton } from '../../components/workspace/ViewerFrame'
import { useT } from '../../i18n'
import type { CmdId, ToolHost } from './toolHost'
import { formatShortcut } from '../../lib/shortcut'

/** Icon footprint inside the top bar (Canvas uses 16px there). */
const BAR_ICON = 16

export type ArticlerMode = 'page' | 'source'

/** Icon per command — a total record, so a new `CmdId` fails to compile here. */
const ICON: Record<CmdId, LucideIcon> = {
  undo: Undo2,
  redo: Redo2,
  bold: Bold,
  italic: Italic,
  underline: Underline,
  strike: Strikethrough,
  code: Code,
  superscript: Superscript,
  subscript: Subscript,
  highlight: Highlighter,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  h4: Heading4,
  h5: Heading5,
  h6: Heading6,
  bulletList: List,
  orderedList: ListOrdered,
  taskList: ListChecks,
  blockquote: Quote,
  codeBlock: SquareCode,
  table: Table,
  link: Link2,
  image: ImageIcon,
  callout: MessageSquareQuote,
  math: Sigma,
  wikilink: Brackets,
  pageBreak: Minus,
}

/** Tooltip i18n key per command (also a total record). */
const TITLE_KEY: Record<CmdId, string> = {
  undo: 'articler.undo',
  redo: 'articler.redo',
  bold: 'articler.bold',
  italic: 'articler.italic',
  underline: 'articler.underline',
  strike: 'articler.strike',
  code: 'articler.code',
  superscript: 'articler.superscript',
  subscript: 'articler.subscript',
  highlight: 'articler.highlight',
  h1: 'articler.h1',
  h2: 'articler.h2',
  h3: 'articler.h3',
  h4: 'articler.h4',
  h5: 'articler.h5',
  h6: 'articler.h6',
  bulletList: 'articler.bulletList',
  orderedList: 'articler.orderedList',
  taskList: 'articler.taskList',
  blockquote: 'articler.quote',
  codeBlock: 'articler.codeBlock',
  table: 'articler.table',
  link: 'articler.link',
  image: 'articler.image',
  callout: 'articler.callout',
  math: 'articler.math',
  wikilink: 'articler.wikilink',
  pageBreak: 'articler.insertBreak',
}

/**
 * One entry per visual group, in left-to-right order. Adding a command here is
 * the only wiring it needs. Headings are NOT here — they are the left toolbox's
 * `ArticlerHeadingButtons`.
 */
const LAYOUT: CmdId[][] = [
  ['undo', 'redo'],
  ['bold', 'italic', 'underline', 'strike', 'code', 'superscript', 'subscript', 'highlight'],
  ['bulletList', 'orderedList', 'taskList', 'blockquote', 'codeBlock'],
  ['table', 'link', 'image'],
  ['callout', 'math', 'wikilink'],
  ['pageBreak'],
]

// ─── Keyboard-shortcut hints ────────────────────────────────────────────────
//
// Each toolbar button advertises its shortcut in the hover tooltip, so the
// Shortcut labels are rendered as plain text (e.g. "Cmd+Shift+B" / "Ctrl+Shift+B")
// via `formatShortcut` from `../../lib/shortcut`, kept consistent with the other
// viewers' menu bars.


/** Raw key + modifiers per command; absent = no shortcut to advertise. */
const SHORTCUT: Partial<Record<CmdId, { mod?: boolean; shift?: boolean; alt?: boolean; key: string }>> = {
  bold: { mod: true, key: 'B' },
  italic: { mod: true, key: 'I' },
  underline: { mod: true, key: 'U' },
  strike: { mod: true, key: 'D' },
  code: { mod: true, key: '`' },
  superscript: { mod: true, shift: true, key: '=' },
  subscript: { mod: true, key: '=' },
  highlight: { mod: true, shift: true, key: 'H' },
  h1: { mod: true, shift: true, key: '1' },
  h2: { mod: true, shift: true, key: '2' },
  h3: { mod: true, shift: true, key: '3' },
  h4: { mod: true, shift: true, key: '4' },
  h5: { mod: true, shift: true, key: '5' },
  h6: { mod: true, shift: true, key: '6' },
  bulletList: { mod: true, shift: true, key: '7' },
  orderedList: { mod: true, shift: true, key: '8' },
  taskList: { mod: true, shift: true, key: '9' },
  blockquote: { mod: true, shift: true, key: '.' },
  codeBlock: { mod: true, shift: true, key: '`' },
  table: { mod: true, key: 'T' },
  link: { mod: true, key: 'K' },
  math: { alt: true, key: '=' },
  pageBreak: { mod: true, key: 'Enter' },
  undo: { mod: true, key: 'Z' },
  redo: { mod: true, shift: true, key: 'Z' },
}

/** Compose the platform-correct hint, e.g. `Cmd+Shift+=` / `Ctrl+Shift+=`. */
function shortcutHint(cmd: CmdId): string | undefined {
  const s = SHORTCUT[cmd]
  return s ? formatShortcut(s) : undefined
}

/** Tooltip text = i18n label, optionally followed by the shortcut hint. */
function tooltip(cmd: CmdId, t: (k: string) => string): string {
  const hint = shortcutHint(cmd)
  const label = t(TITLE_KEY[cmd])
  return hint ? `${label} (${hint})` : label
}

// ─── Top-bar button ─────────────────────────────────────────────────────────

function BarButton({
  icon,
  title,
  active,
  disabled,
  onClick,
}: {
  icon: ReactNode
  title: string
  active?: boolean
  disabled?: boolean
  onClick?: () => void
}) {
  return (
    <button
      type="button"
      className={`ctt-art-tb-btn${active ? ' active' : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active}
      disabled={disabled}
      // Keep focus (and therefore the text selection) in the document.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {icon}
    </button>
  )
}

// ─── Left toolbox: merged Page/Source toggle ────────────────────────────────

export function ArticlerViewToggle({
  mode,
  onToggle,
}: {
  mode: ArticlerMode
  onToggle: () => void
}) {
  const t = useT()
  const isPage = mode === 'page'
  // The Ctrl+Tab shortcut is advertised in the tooltip and bound by the host
  // (`Articler.tsx`), so it works wherever the focus happens to sit.
  const label = `${isPage ? t('articler.toSource') : t('articler.toPage')} (Cmd/Ctrl+Tab)`
  return (
    <ToolButton
      icon={isPage ? <FileText size={18} /> : <Code size={18} />}
      title={label}
      active={!isPage}
      onClick={onToggle}
    />
  )
}

// ─── Left toolbox: H1–H6 ────────────────────────────────────────────────────

/** The heading commands, in level order — the same total-record vocabulary. */
const HEADINGS: CmdId[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']

/**
 * Heading level buttons for the LEFT toolbox, stacked under the view toggle.
 * They share the host subscription contract with the top bar (`useHostTick`)
 * because a click can move the caret into a different heading, and the active
 * level must follow it in both modes.
 */
export function ArticlerHeadingButtons({ host }: { host: ToolHost | null }) {
  const t = useT()
  useHostTick(host)
  return (
    <>
      <span className="ctt-art-tb-sep" aria-hidden />
      {HEADINGS.map((cmd) => {
        const Icon = ICON[cmd]
        return (
          <ToolButton
            key={cmd}
            icon={<Icon size={18} />}
            title={tooltip(cmd, t)}
            active={host ? host.isActive(cmd) : false}
            disabled={host ? !host.can(cmd) : true}
            // Same rule as the bar: clicking must not steal the selection.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => host?.run(cmd)}
          />
        )
      })}
    </>
  )
}

// ─── Top menu bar: every tool ───────────────────────────────────────────────

/**
 * Re-render whenever the host's document state moves (caret, selection, marks,
 * history). Subscribing is the host's job because only the host knows how to
 * listen — TipTap transactions vs a CodeMirror dispatch.
 */
/** Shared by every live-host consumer (the bar, the Properties cursor rows). */
export function useHostTick(host: ToolHost | null) {
  const [, force] = useState(0)
  useEffect(() => {
    if (!host) return
    return host.subscribe(() => force((n) => n + 1))
  }, [host])
}

export function ArticlerToolbar({ host }: { host: ToolHost | null }) {
  const t = useT()
  useHostTick(host)

  // Evaluated on every render — the tick above guarantees a render per state
  // change, and `can()` on a TipTap chain is not free enough to call twice.
  const state = new Map<CmdId, { active: boolean; enabled: boolean }>()
  for (const group of LAYOUT) {
    for (const cmd of group) {
      state.set(cmd, {
        active: host ? host.isActive(cmd) : false,
        enabled: host ? host.can(cmd) : false,
      })
    }
  }

  return (
    <>
      {LAYOUT.map((group, gi) => (
        <span key={gi} className="ctt-art-tb-group">
          {gi > 0 && <span className="ctt-art-tb-sep" />}
          {group.map((cmd) => {
            const Icon = ICON[cmd]
            const st = state.get(cmd)
            return (
              <BarButton
                key={cmd}
                icon={<Icon size={BAR_ICON} />}
                title={tooltip(cmd, t)}
                active={st?.active}
                disabled={!st?.enabled}
                onClick={() => host?.run(cmd)}
              />
            )
          })}
        </span>
      ))}
    </>
  )
}

// ─── Export format type ─────────────────────────────────────────────────────
// DOCX ships in this round; PDF is the immediate follow-up (#1167, round 2).
// The toolbar renders the shared `ExportButton` (the same upward-arrow control
// every viewer module uses — `Upload` from lucide, matching Canvas) instead of
// a bespoke menu.

export type ExportFormat = 'docx' | 'pdf'
