/**
 * Articler — external-link following for the page mode.
 *
 * The paper is a contenteditable, so the browser's native `<a>` navigation is
 * suppressed, and TipTap's Link extension runs with `openOnClick: false`
 * (its click handler would fight everyday text editing). Without help, a
 * click on an external link in the page view does nothing. This helper is
 * wired into the page editors' `editorProps.handleClick` and follows plain
 * http(s) links in a new context; non-http targets (relative fragments,
 * `mailto:`, `javascript:`) are left alone.
 *
 * Kept dependency-free so the headless verification
 * (`scripts/verify_articler_page_links.mjs`) can exercise it directly.
 */

/** Anchor click → open in a new context. Returns true when consumed. */
export function followExternalLink(event: {
  target: EventTarget | null
  button: number
}): boolean {
  const target = event.target as HTMLElement | null
  const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!anchor || event.button !== 0) return false
  const href = anchor.getAttribute('href') || ''
  if (!/^https?:\/\//i.test(href)) return false
  window.open(href, '_blank', 'noopener,noreferrer')
  return true
}
