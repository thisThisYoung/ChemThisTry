// Lightweight LaTeX helpers shared by the Canvas text tool and the graph
// renderer.
//
// Rendering is done with **MathJax** (tex→svg component), which emits a TRUE
// VECTOR `<svg>` document (every glyph is a `<path>`), unlike KaTeX which only
// emits HTML built from web-font glyphs. A real `<svg>` data-URL survives both
// on-screen display AND PNG/SVG export as a crisp vector — no rasterization,
// no blur, infinitely scalable. The graph renderer draws 2D charts with the
// SVG renderer (all platforms: Electron / Web / HarmonyOS), where an SVG
// data-URL paints natively; the 3D (canvas) renderer still needs a PNG bitmap
// because Chromium's canvas `drawImage` silently drops SVG, so a PNG fallback
// is produced on demand only for that path.
//
// MathJax runs via the `liteAdaptor`, which needs NO DOM — it serializes the
// SVG to a string directly. That means this module works in SSR / thumbnail
// contexts too, not just the renderer process.

import { mathjax } from 'mathjax-full/js/mathjax.js'
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js'
import { TeX } from 'mathjax-full/js/input/tex.js'
import { SVG } from 'mathjax-full/js/output/svg.js'
import { liteAdaptor } from 'mathjax-full/js/adaptors/liteAdaptor.js'
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js'
import { arialMathFont } from './arialMathFont'

/**
 * MathJax reports every formula's size in `ex`. Its `ex` is the MATH FONT's
 * x-height — for the TeX fonts that is 442/1000 em, i.e. 1em = 2.262ex.
 * (Measured across many formulas: 441.6–442.1 units/ex, stable.)
 *
 * This used to be assumed to be ½em (`1em = 2ex`), which made every formula
 * render `0.5 / 0.442 ≈ 1.13×` too large — visible in GraphViewer as "the LaTeX
 * label is slightly bigger than the plain-text label beside it". With the
 * correct ratio the metrics line up exactly: `\text{A}` at 18px is 12.89px
 * tall, which is Arial's cap height (0.716em) at 18px.
 */
const MJX_EX_PER_EM = 0.442

/**
 * Font stack for the characters MathJax cannot typeset itself — chiefly CJK.
 *
 * MathJax ships NO Chinese glyphs, so it falls back to a `<text>` element whose
 * family is hard-coded to `serif`; Chinese would then render in the platform's
 * default SERIF face (Songti SC / SimSun) beside Arial-sans Latin. Since those
 * glyphs come from the RENDERER (browser / OS font lookup), this must be a
 * stack rather than one name: the first installed entry wins, and `sans-serif`
 * is the final fallback. Order = macOS / HarmonyOS / Windows / Linux.
 *
 * Single quotes are deliberate — the value is injected into a double-quoted SVG
 * attribute (`font-family="…"`), where `"` would terminate the attribute.
 */
const MATH_FALLBACK_FONT =
  "'PingFang SC','HarmonyOS Sans SC','Microsoft YaHei','Hiragino Sans GB','Noto Sans CJK SC','Source Han Sans SC','WenQuanYi Micro Hei',sans-serif"

/** Matches either a display block `$$...$$` or an inline `$...$` formula. */
export const LATEX_RE = /\$\$[^$]+\$\$|\$[^$]+\$/

/** True when the string contains a `$...$` / `$$...$$` math expression. */
export function isLatexText(s: string): boolean {
  return LATEX_RE.test(s)
}

/**
 * TeX characters that must be escaped inside `\text{}`.
 *
 * MathJax's TeX parser still honours markup inside text mode, so a plain-text
 * run dropped in raw gets mangled:
 *   `%`  starts a COMMENT — it silently swallows the rest of the label
 *        (`产率 50% ($\mu$M)` rendered as just `产率 50`, with NO error shown),
 *   `_` `^` demand a sub/superscript,
 *   `&` `#` are alignment / macro-parameter characters,
 *   `{` `}` group, and `\` starts a control sequence — all of which produce a
 *        `<merror>` box instead of the label.
 * `$` is escaped defensively: `toKatex` splits on `$…$` first, so a LONE `$`
 * left in a text run would otherwise flip the parser into math mode.
 */
const TEX_TEXT_ESCAPES: Record<string, string> = {
  '\\': '\\unicode{x5C}',
  '{': '\\{',
  '}': '\\}',
  '$': '\\$',
  '&': '\\&',
  '#': '\\#',
  '_': '\\_',
  '%': '\\%',
  '^': '\\unicode{x5E}',
  '~': '\\unicode{x7E}',
}

/**
 * Escape a plain-text run so it survives a `\text{}` wrapper.
 *
 * `^` and `~` go through `\unicode{}` because the obvious `\^{}` / `\~{}` are
 * TeX ACCENTS: they raise the mark above the baseline and inflate the image box
 * (measured 25px vs 13px at fontSize 18), which is wrong for a literal caret or
 * tilde in a chart label. Same for `\`, where `\backslash` and
 * `\textbackslash{}` both error out but `\unicode{x5C}` works.
 * (`\unicode` comes with MathJax's `AllPackages`, which `getMjDoc` loads.)
 */
function escapeTexText(s: string): string {
  return s.replace(/[\\{}$&#_%^~]/g, (c) => TEX_TEXT_ESCAPES[c] ?? c)
}

/**
 * Convert a (possibly mixed) label into a single TeX source string.
 * Segments wrapped in `$...$` / `$$...$$` become math; everything else is
 * escaped and wrapped in `\text{...}` so mixed labels like
 * `Concentration ($\mu$M)` render correctly (plain words stay upright, only the
 * math part is typeset).
 */
export function toKatex(label: string): string {
  const parts = label.split(/(\$\$[^$]+\$\$|\$[^$]+\$)/g)
  const mapped = parts.map((p) => {
    if (p.startsWith('$$') && p.endsWith('$$')) return p.slice(2, -2)
    if (p.startsWith('$') && p.endsWith('$')) return p.slice(1, -1)
    if (p.trim() === '') return ''
    return `\\text{${escapeTexText(p)}}`
  })
  return mapped.filter((s) => s !== '').join(' ')
}

export interface LatexRender {
  /** The raw MathJax SVG string (self-contained, includes xmlns). */
  svg: string
  /** SVG data-URL — the primary product; paints crisply as a vector in the
   *  ECharts SVG renderer and inside Fabric images. */
  dataURL: string
  /** Pixel width (already scaled by `fontSize`). */
  w: number
  /** Pixel height (already scaled by `fontSize`). */
  h: number
}

const _cache = new Map<string, LatexRender>()

// Overlay Arial (sans-serif) outlines onto the MathJax SVG font so rendered
// formulas use Arial instead of the built-in serif TeX font, while staying TRUE
// vector <path> glyphs. Called once after the OutputJax is created. For every
// codepoint Arial covers we replace that variant's char record `[h, d, w, {p}]`;
// codepoints Arial lacks keep their original (serif) glyph, and the
// large-operator / delimiter variants are intentionally left untouched.
function applyArialFont(font: any) {
  const variants = ['normal', 'italic', 'bold', 'bold-italic'] as const
  for (const v of variants) {
    const map = (arialMathFont as Record<string, Record<number, [number, number, number, { p: string }]>>)[v]
    if (!map) continue
    const chars = font?.variant?.[v]?.chars
    if (!chars) continue
    for (const key in map) {
      const n = Number(key)
      chars[n] = map[key]
    }
  }
  // `\mathit` is routed through MathJax's dedicated `-tex-mathit` variant (not
  // `italic`), so mirror the Arial italic glyphs there too; otherwise `\mathit`
  // would silently fall back to the serif italic face.
  const italicMap = (arialMathFont as Record<string, Record<number, [number, number, number, { p: string }]>>).italic
  const tmChars = font?.variant?.['-tex-mathit']?.chars
  if (italicMap && tmChars) {
    for (const key in italicMap) {
      tmChars[Number(key)] = italicMap[key]
    }
  }
}

// Lazily build the MathJax document (tex → svg) once per font variant and reuse.
// Keyed by `fontKey` so the Arial overlay (sans-serif) and the built-in
// Computer-Modern serif face coexist without rebuilding on every render.
const _mjDocs = new Map<string, any>()
function getMjDoc(fontKey: string = 'arial'): any {
  const cached = _mjDocs.get(fontKey)
  if (cached) return cached
  const adaptor = liteAdaptor()
  RegisterHTMLHandler(adaptor)
  const input = new TeX({ packages: AllPackages })
  const output = new SVG({ fontCache: 'local' })
  // 'arial' overlays Arial sans-serif outlines; any other key leaves MathJax's
  // built-in (Computer Modern serif) font intact so the user can choose a
  // classic serif formula style.
  if (fontKey === 'arial') applyArialFont(output.font)
  const doc = { doc: mathjax.document('', { InputJax: input, OutputJax: output }), adaptor }
  _mjDocs.set(fontKey, doc)
  return doc
}

/** Encode an SVG string as a data-URL safe for `<img src>` / ECharts image. */
function svgToDataUrl(svg: string): string {
  // Use the unescaped UTF-8 form; `encodeURIComponent` covers `#`, `"`, `<`,
  // `>` etc. that would otherwise break an attribute or the URL.
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
}

/**
 * Convert a MathJax `<svg>` string into a rotated version. We rotate the
 * CONTENT (via `transform` on the root) instead of relying on ECharts'
 * `graphic.image` `rotation`/`origin` — under the SVG renderer that
 * combination makes ECharts read the element's bounding box to compute the
 * rotation center, which is unavailable at paint time and yields
 * `matrix(0,1,-1,0,NaN,NaN)`, crashing the whole chart. Rotating the SVG here
 * keeps `graphic.image` a plain (un-rotated) placement and is renderer-safe.
 * width/height are swapped to match the rotated bounding box.
 */
function rotateSvg(svg: string, rad: number): string {
  if (!rad) return svg
  const vb = svg.match(/viewBox="([^"]+)"/)
  const wm = svg.match(/width="([\d.]+)ex"/)
  const hm = svg.match(/height="([\d.]+)ex"/)
  if (!vb || !wm || !hm) return svg
  const parts = vb[1].split(/\s+/).map(Number)
  const vbX = parts[0]
  const vbY = parts[1]
  const vbW = parts[2]
  const vbH = parts[3]
  const wEx = parseFloat(wm[1])
  const hEx = parseFloat(hm[1])
  // Rotation center = viewBox center.
  const cx = vbX + vbW / 2
  const cy = vbY + vbH / 2
  // Rotate the CONTENT group, NOT the root <svg>. A transform on the root
  // <svg> rotates the viewport too, so a 12×48 box becomes 48×12 visually
  // (and the formula ends up clipped against the original wide viewBox).
  // The MathJax output draws the formula into a single content group
  // `<g ... transform="scale(1,-1)">` (it flips y because math is y-up while
  // SVG is y-down). We prepend a rotate() to that group, so the flipped
  // content is then rotated about the viewBox centre.
  const deg = (rad * 180) / Math.PI
  let out = svg.replace(
    /transform="scale\(1,-1\)"/,
    `transform="rotate(${deg} ${cx} ${cy}) scale(1,-1)"`,
  )
  // Swap width/height (ex units) so the image box matches the rotated glyphs.
  out = out.replace(/width="[\d.]+ex"/, `width="${hEx}ex"`)
  out = out.replace(/height="[\d.]+ex"/, `height="${wEx}ex"`)
  // CRITICAL: replace the viewBox with the ROTATED content's bounding box.
  // MathJax's original viewBox is wide (vbW wide × vbH tall) because the
  // formula is drawn horizontally. After rotating the content by ±90° the
  // glyphs become tall (vbH wide × vbW tall), centred on the same (cx, cy).
  // If we keep the original wide viewBox the tall rotated content extends
  // far above and below the viewBox region, gets clipped, and the `<image>`
  // paints nothing even though its DOM bbox is non-zero. The rotated bbox
  // exactly fits the new viewBox below, and the rotate() centre (cx, cy) is
  // the same physical point (centre of the original viewBox === centre of
  // the new one), so the rotation stays correct.
  out = out.replace(
    /viewBox="[^"]+"/,
    `viewBox="${cx - vbH / 2} ${cy - vbW / 2} ${vbH} ${vbW}"`,
  )
  return out
}

/**
 * Render a LaTeX source string to a TRUE VECTOR SVG (MathJax tex→svg). Returns
 * null only when the source is genuinely unparseable, so callers can fall back
 * to plain text. Result is cached by (tex, color, fontSize, displayMode,
 * rotateRad) to avoid re-running MathJax on identical input.
 *
 * `rotateRad` (default 0) pre-rotates the SVG by that many radians for vertical
 * axis labels — see `rotateSvg` for why this is done at the SVG level rather
 * than via ECharts' `graphic.image` rotation (which crashes the SVG renderer).
 * The returned w/h are already swapped to match the rotated box.
 *
 * Color is applied via the SVG `color` attribute so MathJax' `currentColor`
 * glyph fills resolve to it (no per-path recoloring needed).
 *
 * `fontKey` (default 'arial') selects the formula typeface: 'arial' overlays
 * Arial sans-serif outlines; any other value keeps MathJax's built-in Computer
 * Modern serif font (see getMjDoc).
 */
export async function latexToImage(
  tex: string,
  color: string,
  fontSize: number,
  displayMode = true,
  rotateRad = 0,
  fontKey: string = 'arial',
): Promise<LatexRender | null> {
  const key = `${tex} ${color} ${fontSize} ${displayMode} ${rotateRad} ${fontKey}`
  const hit = _cache.get(key)
  if (hit) return hit
  try {
    const { doc, adaptor } = getMjDoc(fontKey)
    const node = doc.convert(tex, { display: displayMode })
    let svg: string = adaptor.innerHTML(node)
    // Inject the requested color as an attribute so `currentColor` glyphs
    // resolve to it (MathJax emits `fill="currentColor"` by default). The actual
    // font is Arial — baked in as vector <path> outlines via `applyArialFont`.
    svg = svg.replace('<svg ', `<svg color="${color}" `)
    // Drop the default `style="vertical-align:..."` MathJax adds — it is
    // meaningless once we control placement via width/height ourselves and
    // would otherwise be a stray inline style on the root.
    svg = svg.replace(/style="vertical-align:[^"]*"/, '')
    // MathJax has NO CJK glyphs (its fonts are Latin/Greek/maths-symbol outline
    // sets). Anything it cannot typeset — Chinese above all — is emitted as a
    // `<text>` fallback carrying a HARD-CODED `font-family="serif"` (from
    // MathJax's `OPTIONS.merrorFont: 'serif'`, which cannot be overridden:
    // `merrorFont` and `mtextInheritFont` have no effect, and `mtextFont` would
    // turn ALL `\text{}` — Latin included — into live text, losing the vector
    // outlines). That left Chinese in the platform's default SERIF face
    // (Songti SC / SimSun) next to Arial-sans Latin. Repoint the fallback at a
    // sans-serif CJK stack instead.
    //
    // NOTE: these glyphs are drawn by the RENDERER (browser / OS), not by
    // MathJax, so the value must be a fallback STACK — whatever the machine has
    // installed wins, and `sans-serif` is the last resort. Values are
    // single-quoted so they survive inside the double-quoted SVG attribute.
    svg = svg.replace(/font-family="serif"/g, `font-family="${MATH_FALLBACK_FONT}"`)
    if (rotateRad) svg = rotateSvg(svg, rotateRad)
    // MathJax reports size in `ex`. Its `ex` is the MATH FONT's x-height, which
    // for the TeX fonts is 442/1000 em — NOT the ½em this code used to assume.
    // See MJX_EX_PER_EM.
    const wm = svg.match(/width="([\d.]+)ex"/)
    const hm = svg.match(/height="([\d.]+)ex"/)
    const wEx = wm ? parseFloat(wm[1]) : 0
    const hEx = hm ? parseFloat(hm[1]) : 0
    // When rotated, `rotateSvg` has already swapped the SVG root width/height
    // attributes (and the viewBox) so the SVG's intrinsic display box is the
    // ROTATED bounding box (e.g. 12 wide × 48 tall for a y-axis label).
    // Therefore w/h read from the post-rotate attributes ARE the rotated
    // display dimensions — do NOT swap again (an earlier version did and
    // that double-swap reported the un-rotated 48×12, making ECharts place
    // the rotated image in a wrong-aspect, clipped box).
    const w = Math.max(1, Math.round(wEx * fontSize * MJX_EX_PER_EM))
    const h = Math.max(1, Math.round(hEx * fontSize * MJX_EX_PER_EM))
    // CRITICAL: rewrite the root <svg> width/height from `ex` to concrete `px`.
    // When this SVG is used as an `<image href="data:image/svg+xml,...">`
    // inside ECharts' SVG renderer (axis names, title, legend images), the
    // nested image has NO font-size context, so `ex` units resolve to an
    // undefined intrinsic size and the browser renders it as 0×0 — i.e. the
    // LaTeX vanishes. Giving the root explicit pixel dimensions makes the
    // data-URL a concrete-sized image that paints reliably everywhere. The
    // viewBox is left intact, so scaling stays correct.
    svg = svg.replace(/width="[\d.]+ex"/, `width="${w}px"`)
    svg = svg.replace(/height="[\d.]+ex"/, `height="${h}px"`)
    const res: LatexRender = { svg, dataURL: svgToDataUrl(svg), w, h }
    _cache.set(key, res)
    return res
  } catch {
    return null
  }
}

/**
 * Rasterize a `LatexRender` to a PNG data-URL — ONLY needed by the 3D (canvas)
 * renderer, because Chromium's canvas `drawImage` silently discards SVG data
 * URLs. Requires a DOM (Electron / Web / HarmonyOS renderer); returns null when
 * unavailable so the caller can fall back to plain text. NOT used by 2D charts
 * or the Canvas tool, which consume the vector `dataURL` directly.
 */
export async function latexToPng(r: LatexRender): Promise<string | null> {
  if (typeof document === 'undefined') return null
  return new Promise<string | null>((resolve) => {
    const img = new Image()
    img.onload = () => {
      const c = document.createElement('canvas')
      c.width = Math.max(1, Math.round(r.w))
      c.height = Math.max(1, Math.round(r.h))
      const ctx = c.getContext('2d')
      if (!ctx) return resolve(null)
      ctx.drawImage(img, 0, 0, c.width, c.height)
      try {
        resolve(c.toDataURL('image/png'))
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = r.dataURL
  })
}

/** True when the (trimmed) string is a single inline `$...$` formula. */
export function isInlineLatex(s: string): boolean {
  const t = s.trim()
  return /^\$[^$]+\$$/.test(t)
}

/**
 * Prepare a FORMULA-TOOL source string for KaTeX. The source is pure LaTeX
 * math — NOT a mixed text label — so it must NOT be wrapped in `\text{}` by
 * `toKatex`. A leading/trailing `$...$` or `$$...$$` is stripped; otherwise
 * the string is passed through as math unchanged.
 *
 * `displayMode` is true for bare math and `$$...$$` (display block) and false
 * for a single inline `$...$`.
 */
export function formulaToTex(raw: string): { tex: string; displayMode: boolean } {
  const t = raw.trim()
  if (/^\$\$[^$]+\$\$$/.test(t)) return { tex: t.slice(2, -2), displayMode: true }
  if (/^\$[^$]+\$$/.test(t)) return { tex: t.slice(1, -1), displayMode: false }
  return { tex: raw, displayMode: true }
}
