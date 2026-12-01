import { Fragment, useMemo } from 'react'
import katex from 'katex'
import 'katex/dist/katex.min.css'
import { LATEX_RE } from '../../lib/latex'

/**
 * Render a LaTeX string via KaTeX. On parse failure (or empty input) it falls
 * back to showing the raw text, so a partially-typed formula never blanks out.
 */
export function Latex({
  tex,
  displayMode = false,
  className,
}: {
  tex: string
  displayMode?: boolean
  className?: string
}) {
  const html = useMemo(() => {
    const t = (tex ?? '').trim()
    if (!t) return null
    try {
      return katex.renderToString(t, {
        throwOnError: false,
        displayMode,
        output: 'html',
        strict: false,
      })
    } catch {
      return null
    }
  }, [tex, displayMode])

  if (html == null) return <span className={className}>{tex}</span>
  return <span className={className} dangerouslySetInnerHTML={{ __html: html }} />
}

/**
 * Render a string that may MIX plain text and LaTeX. Segments wrapped in
 * `$...$` (inline) or `$$...$$` (display) are typeset by KaTeX; everything
 * else is shown as ordinary text. This lets one label carry both, e.g.
 * `浓度 ($\mu$M)` → text "浓度 (" + upright math "μM" + text ")".
 *
 * When the whole string is a single math segment (or has no delimiters), it
 * degrades gracefully to a plain `<Latex>` / `<span>` render — so `MixedTex`
 * is a safe drop-in replacement for the old per-field `<Latex>` usage.
 */
export function MixedTex({
  text,
  className,
}: {
  text: string
  className?: string
}) {
  const parts = useMemo(() => {
    const s = text ?? ''
    if (!s.includes('$')) return [{ kind: 'text' as const, value: s }]
    const split = s.split(/(\$\$[^$]+\$\$|\$[^$]+\$)/g)
    return split
      .filter((p) => p !== '')
      .map((p) => {
        if (p.startsWith('$$') && p.endsWith('$$')) {
          return { kind: 'math' as const, value: p.slice(2, -2), displayMode: true }
        }
        if (p.startsWith('$') && p.endsWith('$')) {
          return { kind: 'math' as const, value: p.slice(1, -1), displayMode: false }
        }
        return { kind: 'text' as const, value: p }
      })
  }, [text])

  // Single text segment → no need for fragment overhead.
  if (parts.length === 1 && parts[0].kind === 'text') {
    return <span className={className}>{parts[0].value}</span>
  }

  return (
    <span className={className}>
      {parts.map((p, i) =>
        p.kind === 'math' ? (
          <Latex key={i} tex={p.value} displayMode={p.displayMode} />
        ) : (
          <Fragment key={i}>{p.value}</Fragment>
        ),
      )}
    </span>
  )
}
