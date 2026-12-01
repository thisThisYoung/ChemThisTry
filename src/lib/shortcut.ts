/**
 * Shared keyboard-shortcut formatting for the horizontal menu bars.
 *
 * Every viewer (DataViewer / GraphViewer / Sketcher / Moleculer / Canvas /
 * FlowViewer / Articler) advertises its shortcuts in button `title`s. To keep
 * them consistent we render them as plain text joined by "+" and ALWAYS show
 * both the Mac and non-Mac modifier, so a single cross-platform build is
 * unambiguous on every OS, e.g.
 *
 *     { mod: true, shift: true, alt: true, key: 'B' }
 *       → "Cmd/Ctrl+Shift+Alt+B"
 *
 * This replaces the previous mix of glyph symbols (⌘ ⇧ ⌥), "Ctrl/⌘" slashes,
 * and missing separators with one rule: text labels, "+"-joined keys, and a
 * "Cmd/Ctrl" modifier that is correct on macOS/iOS as well as Windows/Linux.
 */

/**
 * Detect a macOS / iOS host. Kept as a general utility — shortcut labels no
 * longer branch on it because `formatShortcut` always prints "Cmd/Ctrl".
 */
export function isMacPlatform(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
  )
}

export interface ShortcutSpec {
  mod?: boolean
  shift?: boolean
  alt?: boolean
  key: string
}

/**
 * Render a shortcut as plain text joined by "+". The modifier key is always
 * shown as "Cmd/Ctrl" so the label is correct on every platform from one build.
 * Modifier order is fixed (mod, shift, alt).
 */
export function formatShortcut(spec: ShortcutSpec): string {
  const parts: string[] = []
  if (spec.mod) parts.push('Cmd/Ctrl')
  if (spec.shift) parts.push('Shift')
  if (spec.alt) parts.push('Alt')
  parts.push(spec.key)
  return parts.join('+')
}
