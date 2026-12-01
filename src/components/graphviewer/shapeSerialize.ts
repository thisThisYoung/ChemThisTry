/**
 * Pure, React-free serialiser for GraphViewer annotation shapes (rect / ellipse /
 * text / line / arrow). It mirrors `ShapeOverlay.renderShapeNode` exactly so the
 * exported figure matches what the user sees on screen — including rich-text
 * `tspan`s and arrowhead geometry — but emits an SVG string instead of JSX.
 *
 * Why this exists: `ShapeOverlay` is an independent `<svg>` overlay stacked on top
 * of the ECharts canvas, so none of the four export paths (PNG / SVG / PDF /
 * TIFF) ever contained the annotations. `graphRender.renderGraphToSVGString`
 * injects the output of `renderShapesToSvg` into the chart's own `<svg>` (same
 * plotW×plotH coordinate space) so every export format gains the shapes for free.
 *
 * It deliberately omits the interactive chrome: selection outline, drag handles,
 * the inline contentEditable editor, and the transparent fat hit-line used for
 * easy pointer selection — those are editor-only and must not appear in output.
 */
import type { GvShape } from '../../types'
import {
  dashArray,
  centerOf,
  arrowHeadGeometry,
} from './ShapeOverlay'
import { textRuns, renderFontSize, renderBaselineShift, ensureCharStyles } from './gvTextStyle'

/** XML-escape text content that goes inside SVG elements. */
function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Build one arrowhead's SVG markup from the shared geometry helper. */
function arrowToString(
  type: string,
  tipX: number,
  tipY: number,
  ang: number,
  size: number,
  color: string,
  strokeWidth: number,
): string {
  const g = arrowHeadGeometry(type, tipX, tipY, ang, size, strokeWidth)
  if (!g) return ''
  if (g.isCircle) {
    return g.open
      ? `<circle cx="${g.bx}" cy="${g.by}" r="${g.halfW}" fill="none" stroke="${color}" stroke-width="${g.sw}"/>`
      : `<circle cx="${g.bx}" cy="${g.by}" r="${g.halfW}" fill="${color}"/>`
  }
  if (g.isLine) {
    return `<polyline points="${g.lx},${g.ly} ${tipX},${tipY} ${g.rx},${g.ry}" fill="none" stroke="${color}" stroke-width="${g.sw}" stroke-linejoin="round" stroke-linecap="round"/>`
  }
  return `<polygon points="${g.points}" fill="${color}"/>`
}

function shapeToString(s: GvShape): string {
  if (s.visible === false) return ''
  const op = s.opacity ?? 1
  const a = s.angle ?? 0
  const da = dashArray(s.dash)
  const cap = s.lineCap ?? 'butt'
  const c = centerOf(s)
  const open = a
    ? `<g opacity="${op}" transform="rotate(${a} ${c.x} ${c.y})">`
    : `<g opacity="${op}">`

  if (s.type === 'rect') {
    const daAttr = da ? ` stroke-dasharray="${da}"` : ''
    return (
      `${open}<rect x="${s.x}" y="${s.y}" width="${s.w}" height="${s.h}" ` +
      `rx="${s.cornerRadius ?? 0}" ry="${s.cornerRadius ?? 0}" ` +
      `fill="${s.fill}" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"${daAttr} ` +
      `stroke-linecap="${cap}"/></g>`
    )
  }

  if (s.type === 'ellipse') {
    const daAttr = da ? ` stroke-dasharray="${da}"` : ''
    return (
      `${open}<ellipse cx="${s.x + s.w / 2}" cy="${s.y + s.h / 2}" ` +
      `rx="${Math.max(0.5, Math.abs(s.w) / 2)}" ry="${Math.max(0.5, Math.abs(s.h) / 2)}" ` +
      `fill="${s.fill}" stroke="${s.stroke}" stroke-width="${s.strokeWidth}"${daAttr} ` +
      `stroke-linecap="${cap}"/></g>`
    )
  }

  if (s.type === 'text') {
    const base = s.fontSize ?? 18
    const globalWeight = s.fontWeight ?? 'normal'
    const globalStyle = s.fontStyle ?? 'normal'
    const globalUnderline = s.underline ? 'underline' : undefined
    // textAlignX / textAlignAnchor are exported from ShapeOverlay and reused
    // here so centre/right alignment behaves identically to the on-screen render.
    const tx = s.align === 'center' ? s.x + s.w / 2 : s.align === 'right' ? s.x + s.w : s.x
    const anchor = s.align === 'center' ? 'middle' : s.align === 'right' ? 'end' : 'start'
    const text = s.text ?? ''
    const runs = text ? textRuns(text, ensureCharStyles(s)) : []
    const tspans = runs
      .map((r) => {
        const st = r.style
        const fs = renderFontSize(base, st)
        const shift = renderBaselineShift(st, base)
        const fw = st.fontWeight ?? globalWeight
        const fst = st.fontStyle ?? globalStyle
        const dec = st.underline ? 'underline' : globalUnderline ?? 'none'
        return (
          `<tspan font-size="${fs}" font-weight="${fw}" font-style="${fst}" ` +
          `text-decoration="${dec}" baseline-shift="${shift}">${esc(r.chars)}</tspan>`
        )
      })
      .join('')
    const inner = tspans || esc(text || 'Text')
    return (
      `${open}<text x="${tx}" y="${s.y + base}" font-size="${base}" ` +
      `fill="${s.fill}" font-family="sans-serif" text-anchor="${anchor}">${inner}</text></g>`
    )
  }

  // line / arrow
  const x2 = s.x + s.w
  const y2 = s.y + s.h
  const ang = Math.atan2(s.h, s.w)
  const daAttr = da ? ` stroke-dasharray="${da}"` : ''
  const headEnd =
    s.type === 'arrow'
      ? arrowToString(s.arrowType ?? 'triangle', x2, y2, ang, s.arrowEnd ?? 0, s.stroke, s.strokeWidth)
      : ''
  const headStart =
    s.type === 'arrow'
      ? arrowToString(s.arrowType ?? 'triangle', s.x, s.y, ang + Math.PI, s.arrowStart ?? 0, s.stroke, s.strokeWidth)
      : ''
  return (
    `${open}<line x1="${s.x}" y1="${s.y}" x2="${x2}" y2="${y2}" ` +
    `stroke="${s.stroke}" stroke-width="${s.strokeWidth}"${daAttr} ` +
    `stroke-linecap="${cap}"/>${headStart}${headEnd}</g>`
  )
}

/**
 * Serialise all annotation shapes to an SVG fragment (no wrapping `<svg>`).
 * `plotW` / `plotH` are the chart pixel dimensions the shapes were authored in
 * (the ECharts container size); the caller is responsible for any scale
 * transform needed to map them onto the export's coordinate space. Shapes are
 * emitted in z-order (array order), exactly as they appear on screen.
 */
export function renderShapesToSvg(shapes: GvShape[]): string {
  if (!shapes || shapes.length === 0) return ''
  return shapes.map(shapeToString).filter(Boolean).join('')
}
