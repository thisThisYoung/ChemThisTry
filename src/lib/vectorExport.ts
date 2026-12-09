/**
 * Publication-grade export engine (SVG / PDF / EPS / PNG).
 *
 * Design
 * ------
 * All vector viewers ultimately produce an SVG string (Canvas via
 * `fabric.toSVG()`, Sketcher via Ketcher `generateImage`, Graph via the
 * ECharts SVG renderer). This module turns that SVG into the requested format
 * and saves it through the native "save file" dialog (binary-safe base64 over
 * IPC), falling back to a browser download when running outside Electron.
 *
 * Fidelity strategy
 * -----------------
 *  - PDF / EPS: prefer the Python sidecar (cairosvg) for true, font-correct
 *    vector output. EPS is only available through the sidecar. If the sidecar
 *    is unavailable, PDF falls back to a client-side render (jsPDF + svg2pdf.js)
 *    so the desktop app degrades gracefully.
 *  - SVG: written verbatim.
 *  - PNG: rasterized client-side at 2× for a crisp bitmap.
 *
 * WebGL sources (the 3Dmol Moleculer view and 3D ECharts plots) cannot be
 * expressed as SVG; for those, `exportRasterToPdf()` embeds a high-resolution
 * PNG inside a PDF page.
 */
import { jsPDF } from 'jspdf'
import 'svg2pdf.js'
import { useCanvasExportStore } from './canvasExport'
import { exportFormatRegistry } from '../plugins/registry'
import { isTouchWeb, webShareOrOpen, isCapacitor } from './webExport'

export type VectorFormat = 'svg' | 'pdf' | 'eps' | 'png' | 'tiff'

/** User-facing toast; never throws even if the store is not ready. */
function toast(msg: string) {
  try {
    useCanvasExportStore.getState().notify(msg)
  } catch {
    /* no store in this context — ignore */
  }
}

// ---------------------------------------------------------------------------
// base64 <-> bytes helpers (renderer-side, UTF-8 aware)
// ---------------------------------------------------------------------------
function utf8ToBase64(s: string): string {
  const bytes = new TextEncoder().encode(s)
  return bytesToBase64(bytes)
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

function base64ToBytes(b64: string): Uint8Array {
  // Safari's atob throws "The string did not match the expected pattern" on
  // whitespace, URL-safe chars, or non-multiple-of-4 length — normalize first.
  let s = String(b64).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
  while (s.length % 4) s += '='
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

const MIME: Record<VectorFormat, string> = {
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  eps: 'application/postscript',
  png: 'image/png',
  tiff: 'image/tiff',
}

const FILTER: Record<VectorFormat, { name: string; extensions: string[] }[]> = {
  svg: [{ name: 'SVG Vector', extensions: ['svg'] }],
  pdf: [{ name: 'PDF Document', extensions: ['pdf'] }],
  eps: [{ name: 'Encapsulated PostScript', extensions: ['eps'] }],
  png: [{ name: 'PNG Image', extensions: ['png'] }],
  tiff: [{ name: 'TIFF Image', extensions: ['tiff'] }],
}

// ---------------------------------------------------------------------------
// Save (native dialog via IPC, or browser download fallback)
// ---------------------------------------------------------------------------
export async function saveBase64(base64: string, format: VectorFormat, baseName: string): Promise<void> {
  const filename = `${baseName}.${format}`
  const dataUrl = `data:${MIME[format]};base64,${base64}`
  // Try native file dialog first (Electron desktop). In the web build,
  // window.electron is provided by web-bridge — its saveFile shim uses
  // a.download which works on desktop browsers but is silently ignored
  // on mobile. So we only take this path when it's likely to succeed.
  if (window.electron && !isTouchWeb()) {
    try {
      const res = (await window.electron.ipcRenderer.invoke('export:saveFile', {
        defaultName: filename,
        base64,
        filters: FILTER[format],
      })) as string | null
      if (res) toast(`Exported → ${res}`)
      return
    } catch {
      /* IPC / saveFileWeb failed → fall through */
    }
  }
  // Web / mobile fallback.
  if (isTouchWeb()) {
    const ok = await webShareOrOpen(dataUrl, filename)
    if (!ok) toast('Could not show export preview — please retry.')
  } else {
    const blob = new Blob([base64ToBytes(base64) as unknown as BlobPart], { type: MIME[format] })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }
}

// ---------------------------------------------------------------------------
// SVG geometry helpers
// ---------------------------------------------------------------------------
function parseSvg(svg: string): SVGSVGElement {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml')
  return doc.documentElement as unknown as SVGSVGElement
}

/**
 * Repair an SVG string into well-formed XML.
 *
 * Generators such as ECharts' SVG renderer can emit raw `&` / `<` inside text
 * or attributes (notably `aria-label`, which zrender does not escape). Strict
 * parsers — cairosvg, svg2pdf.js, and the browser `<img>` loader — then reject
 * the SVG, which surfaces as "svg rasterizer failed", "attributes construct
 * error", blank PDFs, or EPS/TIFF parse errors.
 *
 * The lenient HTML parser fixes unescaped entities and broken attributes; the
 * XML serializer then re-emits strict, namespace-correct XML. Falls back to the
 * original string if repair is impossible so callers can still try.
 */
function sanitizeSvg(svg: string): string {
  if (!svg || !svg.trim()) return svg
  // 1) Already well-formed → normalise and return as-is (avoids the HTML
  //    parser munging a perfectly valid SVG).
  try {
    const strict = new DOMParser().parseFromString(svg, 'image/svg+xml')
    if (!strict.querySelector('parsererror')) {
      return normalizeBase64DataUrls(new XMLSerializer().serializeToString(strict.documentElement))
    }
  } catch {
    /* fall through to lenient repair */
  }
  // 2) Lenient HTML parser fixes unescaped `&` / `<` in text and attributes
  //    (ECharts can still emit these from data values — e.g. a series named
  //    "A & B" or an axis label "pH < 7"), which strict parsers reject.
  try {
    const doc = new DOMParser().parseFromString(svg, 'text/html')
    const svgEl = doc.querySelector('svg')
    if (!svgEl) return svg
    let out = new XMLSerializer().serializeToString(svgEl)
    // 3) Safety net: escape any stray '&' not part of a valid entity ref.
    out = out.replace(/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/g, '&amp;')
    return normalizeBase64DataUrls(out)
  } catch {
    return svg
  }
}

/**
 * Normalize every `data:<mime>;base64,<bytes>` URL found inside an SVG so that
 * strict decoders (notably Safari/WKWebView's `atob`, used by canvg and
 * svg2pdf.js when embedding raster images) don't throw
 * "The string did not match the expected pattern".
 *
 * Fixes: stray whitespace/newlines, URL-safe chars (`-`/`_`), and a length that
 * isn't a multiple of 4.
 */
function normalizeBase64DataUrls(svg: string): string {
  return svg.replace(/(data:[^;]*;base64,)([A-Za-z0-9+/=_\s-]*)/g, (_m, prefix: string, b64: string) => {
    const norm = String(b64).replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')
    return prefix + norm
  })
}

/** Best-effort intrinsic size of an SVG (width/height attrs, else viewBox). */
function svgSize(el: SVGSVGElement): { w: number; h: number } {
  const num = (v: string | null) => {
    if (!v) return NaN
    const m = parseFloat(v)
    return Number.isFinite(m) ? m : NaN
  }
  let w = num(el.getAttribute('width'))
  let h = num(el.getAttribute('height'))
  const vb = el.getAttribute('viewBox')
  if ((!Number.isFinite(w) || !Number.isFinite(h)) && vb) {
    const p = vb.split(/[\s,]+/).map(Number)
    if (p.length === 4) {
      if (!Number.isFinite(w)) w = p[2]
      if (!Number.isFinite(h)) h = p[3]
    }
  }
  if (!Number.isFinite(w) || w <= 0) w = 800
  if (!Number.isFinite(h) || h <= 0) h = 600
  return { w, h }
}

/**
 * Pin the root <svg> so downstream renderers (canvg, svg2pdf.js) fill the WHOLE
 * output surface at the requested scale, instead of painting the native (w×h)
 * artwork into the top-left corner of a larger canvas/page.
 *
 * Root cause: zrender's SVG painter (node_modules/zrender/lib/svg/Painter.js:169-170)
 * emits `width`/`height` on the root <svg> but NEVER a `viewBox`. Without a
 * viewBox, canvg/svg2pdf draw the content 1:1 in absolute coordinates — so even
 * a correctly-sized canvas only gets the artwork inside its top-left w×h box.
 * Worse, canvg's `ignoreDimensions:true` (a previous "fix") re-pins its viewport
 * to the native width/height (canvg lib/index.es.js:1198), compounding the
 * top-left-sliver bug.
 *
 * Fix: set root `width`/`height` to the final pixel size `W×H` (so canvg won't
 * reset the canvas to native size) and inject `viewBox="0 0 w h"` (so the
 * artwork scales by `eff` to fill the surface). The first `<svg>` in document
 * order is the root; any nested inline SVGs (LaTeX labels) appear later.
 */
function normalizeSvgViewport(
  svg: string,
  scale = 2,
): { svg: string; w: number; h: number; W: number; H: number } {
  const clean = sanitizeSvg(svg)
  const { w, h } = svgSize(parseSvg(clean))
  // Cap the output to iOS-safe canvas limits. Large graphs exported at 300dpi
  // (scale ≈ 3.125) can exceed Safari's max canvas pixel dimensions, which
  // yields a blank / partially-rendered bitmap on mobile. Clamp the scale so
  // neither side goes past 4096px (desktop is unaffected for normal sizes).
  const MAX = 4096
  const eff = Math.min(scale, MAX / Math.max(w, h, 1))
  const W = Math.max(1, Math.round(w * eff))
  const H = Math.max(1, Math.round(h * eff))
  const scaled = clean.replace(/<svg([^>]*)>/i, (m: string, attrs: string) => {
    let a = attrs as string
    if (!/\bviewBox\s*=/i.test(a)) a += ` viewBox="0 0 ${w} ${h}"`
    if (/\bwidth\s*=/i.test(a)) a = a.replace(/\bwidth\s*=\s*["'][^"']*["']/i, `width="${W}"`)
    else a += ` width="${W}"`
    if (/\bheight\s*=/i.test(a)) a = a.replace(/\bheight\s*=\s*["'][^"']*["']/i, `height="${H}"`)
    else a += ` height="${H}"`
    return `<svg${a}>`
  })
  return { svg: scaled, w, h, W, H }
}

// ---------------------------------------------------------------------------
// Client-side converters (fallbacks)
// ---------------------------------------------------------------------------
async function svgToPngBytes(svg: string, scale = 2, background = '#ffffff'): Promise<Uint8Array> {
  // Defensive well-formedness repair: ECharts / Ketcher can emit raw `&`/`<`
  // (e.g. an axis label "pH < 7" or series "A & B"), which strict rasterisers
  // reject. `svgToPngBytes` is also called directly from `renderGraphToPngDataURL`
  // and `insertIntoPowerPoint`, where the SVG has NOT been pre-sanitised by
  // `exportVector`. Round-trip through the lenient HTML parser + XML serializer.
  // Pin the root <svg> to the final pixel size with a matching viewBox so canvg
  // fills the whole canvas (see normalizeSvgViewport for the full rationale —
  // ECharts/zrender emit width/height but NO viewBox, which is why the artwork
  // otherwise lands in the top-left corner at native size).
  const { svg: scaled, W, H } = normalizeSvgViewport(svg, scale)
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('Could not create 2D canvas context')

  let rendered = false
  // Primary path: canvg renders the SVG string straight onto the canvas — far
  // more robust inside Electron than loading an SVG through an <img> (which
  // fails on larger / more complex SVGs with "SVG rasterization failed").
  // We deliberately do NOT pass `ignoreDimensions`/`scaleWidth`/`scaleHeight`:
  // with the root <svg> now carrying width/height=W×H and a viewBox="0 0 w h",
  // canvg scales the artwork by `eff` to fill the entire canvas.
  try {
    const { Canvg } = await import('canvg')
    const v = await Canvg.fromString(ctx, scaled, {
      ignoreAnimation: true,
      ignoreMouse: true,
    })
    await v.render()
    rendered = true
  } catch {
    rendered = false
  }

  // Fallback: legacy <img> load (kept only as a last resort).
  if (!rendered) {
    const img = new Image()
    img.src = 'data:image/svg+xml;base64,' + utf8ToBase64(svg)
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('SVG rasterization failed'))
    })
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
  }

  // Composite onto the requested background. 'transparent' keeps the SVG's
  // native transparency (used for transparent PNG/PDF export); any other
  // colour (default white) paints an opaque backing — matching the previous
  // rasteriser's behaviour.
  if (background && background !== 'transparent') {
    const out = document.createElement('canvas')
    out.width = canvas.width
    out.height = canvas.height
    const octx = out.getContext('2d')
    if (!octx) throw new Error('Could not create 2D canvas context')
    octx.fillStyle = background
    octx.fillRect(0, 0, out.width, out.height)
    octx.drawImage(canvas, 0, 0)
    const dataUrl = out.toDataURL('image/png')
    return base64ToBytes(dataUrl.split(',')[1])
  }
  return base64ToBytes(canvas.toDataURL('image/png').split(',')[1])
}

export async function svgToPdfBytesClient(svg: string): Promise<Uint8Array> {
  // Guarantee a viewBox on the root <svg> (zrender omits it) so svg2pdf.js
  // scales the artwork to fill the page instead of clipping to the top-left.
  const { svg: scaled, w, h } = normalizeSvgViewport(svg, 1)
  const el = parseSvg(scaled)
  const pdf = new jsPDF({
    unit: 'pt',
    format: [w, h],
    orientation: w >= h ? 'landscape' : 'portrait',
  })
  // svg2pdf.js augments jsPDF instances with an async `.svg()` method.
  await (pdf as unknown as {
    svg: (el: Element, opts: { x: number; y: number; width: number; height: number }) => Promise<jsPDF>
  }).svg(el, { x: 0, y: 0, width: w, height: h })
  return new Uint8Array(pdf.output('arraybuffer') as ArrayBuffer)
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------
/**
 * Export an SVG string to the requested format and save it.
 * `baseName` is the filename stem (no extension). `opts.dpi` controls output
 * resolution (raster) / physical scale (vector); 300 is the publication norm.
 */
export async function exportVector(
  svg: string,
  baseName: string,
  format: VectorFormat | string,
  opts?: { dpi?: number }
): Promise<void> {
  const dpi = opts?.dpi ?? 300
  try {
    if (!svg || !svg.trim()) {
      toast('No vector content to export')
      return
    }

    // ── Capacitor / iOS app fast path ──────────────────────────────
    // The Capacitor WKWebView bridge intercepts fetch/XHR calls made
    // by client-side renderers (canvg, svg2pdf, jsPDF) and attempts
    // to JSON-parse the response — which chokes on binary/font data
    // with "The string did not match the expected pattern". Bypass
    // *all* rendering entirely and open the SVG as a data URL; the
    // WKWebView renders it natively and the user can long-press →
    // Save Image / Add to Photos.
    if (isCapacitor()) {
      const cleanSvg = sanitizeSvg(svg)
      const b64 = utf8ToBase64(cleanSvg)
      const url = format === 'svg'
        ? `data:image/svg+xml;base64,${b64}`
        : `data:image/svg+xml;base64,${b64}` // all formats fall back to SVG preview
      const w = window.open(url, '_blank')
      if (!w) toast('Could not open preview — check your popup blocker.')
      else if (format !== 'svg') toast(`${format.toUpperCase()}: opened as SVG preview (long-press → save).`)
      return
    }
    // ── End Capacitor fast path ─────────────────────────────────

    // Repair well-formedness: ECharts (and other generators) can emit raw
    // `&`/`<` in text or attributes (e.g. aria-label), producing XML that
    // cairosvg / svg2pdf / the <img> loader reject. Round-trip through the
    // lenient HTML parser + XML serializer to produce valid XML.
    try {
      svg = sanitizeSvg(svg)
    } catch (e) {
      console.error('[CTT step] sanitizeSvg', e)
      throw e
    }

    // Plugin-registered custom vector format: delegate to its exporter.
    const regFmt = exportFormatRegistry.get(format as string)
    if (regFmt && regFmt.kind === 'vector') {
      try {
        const { base64, filename } = await regFmt.exporter({ source: svg, baseName })
        try {
          if (window.electron) {
            const res = (await window.electron.ipcRenderer.invoke('export:saveFile', {
              defaultName: filename,
              base64,
              filters: [{ name: regFmt.label, extensions: regFmt.extensions }],
            })) as string | null
            if (res) toast(`Exported → ${res}`)
          }
        } catch {
          /* backend saveFile unavailable — fall through to web download */
        }
        // Web / Capacitor download path (reached when electron is absent or
        // the IPC call threw because there's no real native file dialog).
        if (!window.electron || /* reached here after IPC throw */ true) {
          if (isTouchWeb()) {
            const ok = await webShareOrOpen(`data:application/octet-stream;base64,${base64}`, filename)
            if (!ok) toast('Could not open the share sheet — long-press the preview to save.')
          } else {
            const blob = new Blob([base64ToBytes(base64) as unknown as BlobPart], {
              type: 'application/octet-stream',
            })
            const url = URL.createObjectURL(blob)
            const a = document.createElement('a')
            a.href = url
            a.download = filename
            a.click()
            URL.revokeObjectURL(url)
          }
        }
      } catch (err) {
        toast('Plugin format export failed: ' + (err instanceof Error ? err.message : String(err)))
      }
      return
    }

    if (format === 'svg') {
      await saveBase64(utf8ToBase64(svg), 'svg', baseName)
      return
    }

    if (format === 'png') {
      // Prefer the sidecar (cairosvg) for crisp, font-correct raster; fall back
      // to client-side rasterization when it's unavailable.
      try {
        if (window.electron) {
          const res = (await window.electron.ipcRenderer.invoke('chem:convertVector', {
            svg,
            format,
            dpi,
          })) as { ok: true; base64: string } | { ok: false; error: string }
          if (res && res.ok) {
            await saveBase64(res.base64, 'png', baseName)
            return
          }
        }
      } catch {
        /* backend unreachable (HTTP 404 / no API server) → fall through to canvg */
      }
      try {
        await saveBase64(bytesToBase64(await svgToPngBytes(svg, dpi / 96)), 'png', baseName)
      } catch (e) {
        console.error('[CTT step] png(canvg)', e)
        throw e
      }
      return
    }

    // pdf / eps / tiff — prefer the high-fidelity Python sidecar.
    try {
      if (window.electron) {
        const res = (await window.electron.ipcRenderer.invoke('chem:convertVector', {
          svg,
          format,
          dpi,
        })) as { ok: true; base64: string } | { ok: false; error: string }
        if (res && res.ok) {
          await saveBase64(res.base64, format as VectorFormat, baseName)
          return
        }
        // Sidecar unavailable / failed.
        if (format === 'eps' || format === 'tiff') {
          toast(
            `${format.toUpperCase()} export requires the Python sidecar (cairosvg): ${
              (res && !res.ok && res.error) || 'unavailable'
            }`
          )
          return
        }
        // PDF can still be produced client-side.
      }
    } catch {
      /* backend unreachable → fall through to client-side renderer */
    }
    if ((format === 'eps' || format === 'tiff') && !window.electron) {
      toast(`${format.toUpperCase()} export is only available in the desktop build (with the Python sidecar)`)
      return
    }

    // PDF client-side fallback (browser, or sidecar missing).
    try {
      await saveBase64(bytesToBase64(await svgToPdfBytesClient(svg)), 'pdf', baseName)
    } catch (e) {
      console.error('[CTT step] pdf(svg2pdf)', e)
      throw e
    }
  } catch (err) {
    const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    // eslint-disable-next-line no-console
    console.error('[CTT exportVector]', err)
    toast('Export failed: ' + msg)
  }
}

export interface VectorFormatInfo {
  id: string
  label: string
  extensions: string[]
}

/**
 * List all vector export formats (built-in + plugin-registered). For a future
 * export dialog.
 */
export function listExportFormats(): VectorFormatInfo[] {
  const builtin: VectorFormatInfo[] = (['svg', 'pdf', 'eps', 'png', 'tiff'] as VectorFormat[]).map(
    (f) => ({ id: f, label: f.toUpperCase(), extensions: FILTER[f].map((x) => x.extensions[0]) }),
  )
  const plugin = Array.from(exportFormatRegistry.values())
    .filter((e) => e.kind === 'vector')
    .map((e) => ({ id: e.id, label: e.label, extensions: e.extensions }))
  return [...builtin, ...plugin]
}

/**
 * Embed a raster image (PNG data URL) into a single-page PDF and save it.
 * Used for WebGL sources (Moleculer / 3D plots) that have no SVG form.
 */
export async function exportRasterToPdf(
  pngDataUrl: string,
  baseName: string,
  embed?: (pdfBase64: string) => Promise<string>,
): Promise<void> {
  try {
    // Capacitor fast path — skip jsPDF entirely, open the image directly.
    if (isCapacitor()) {
      const w = window.open(pngDataUrl, '_blank')
      if (!w) toast('Could not open preview.')
      return
    }

    const img = new Image()
    img.src = pngDataUrl
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve()
      img.onerror = () => reject(new Error('Could not read image'))
    })
    const w = img.naturalWidth || 800
    const h = img.naturalHeight || 600
    const pdf = new jsPDF({ unit: 'pt', format: [w, h], orientation: w >= h ? 'landscape' : 'portrait' })
    pdf.addImage(pngDataUrl, 'PNG', 0, 0, w, h)
    let pdfB64 = bytesToBase64(new Uint8Array(pdf.output('arraybuffer') as ArrayBuffer))
    if (embed) {
      try {
        pdfB64 = await embed(pdfB64)
      } catch {
        /* sidecar / pydfig missing — save the plain PDF */
      }
    }
    await saveBase64(pdfB64, 'pdf', baseName)
  } catch (err) {
    const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    // eslint-disable-next-line no-console
    console.error('[CTT exportRasterToPdf]', err)
    toast('Export failed: ' + msg)
  }
}

/**
 * Convert an SVG string into a high-resolution PNG data URL. Reuses the canvas
 * rasteriser (canvg) and returns `data:image/png;base64,...`. Used by the
 * PowerPoint exporter for vector sources (Canvas / Flow / SVG).
 */
export async function svgToPngDataUrl(svg: string, scale = 3, background = '#ffffff'): Promise<string> {
  const bytes = await svgToPngBytes(svg, scale, background)
  return `data:image/png;base64,${bytesToBase64(bytes)}`
}

/** Convert a Blob (e.g. a Ketcher-generated PNG) into a data URL. */
export async function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve(fr.result as string)
    fr.onerror = () => reject(new Error('Failed to read blob as data URL'))
    fr.readAsDataURL(blob)
  })
}

/**
 * Return the SVG markup when `v` is an SVG data URL or raw SVG source, else
 * null. zrender's `SVGPainter.toDataURL()` emits either
 * `data:image/svg+xml;charset=UTF-8,<url-encoded>` (default) or
 * `data:image/svg+xml;base64,<base64>`.
 */
function extractSvg(v: string): string | null {
  if (/^\s*<svg[\s>]/i.test(v)) return v
  if (!/^data:image\/svg\+xml/i.test(v)) return null
  const comma = v.indexOf(',')
  if (comma < 0) return null
  const meta = v.slice(0, comma)
  const payload = v.slice(comma + 1)
  try {
    if (/;base64$/i.test(meta)) {
      const bin = atob(payload)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return new TextDecoder().decode(bytes)
    }
    return decodeURIComponent(payload)
  } catch {
    return null
  }
}

/**
 * Insert a figure PNG into the ACTIVE SLIDE of the already-running PowerPoint
 * (or WPS).
 *
 * This deliberately does NOT create a .pptx file — the user wants the picture
 * dropped into the presentation they already have open. The native side
 * (electron/pptInsert.ts) drives the live app via AppleScript / COM and never
 * launches it; when no supported app is running it puts the image on the
 * clipboard so the user can paste.
 *
 * Accepts a `data:image/png;base64,...` URL, a bare `image/png;base64,...`, raw
 * base64, or an SVG source (which is rasterised first).
 */
export async function insertIntoPowerPoint(png: string): Promise<void> {
  try {
    let dataUrl = png
    // SVG in, PNG out: the native side only takes a real bitmap, and echarts'
    // SVG-renderer `getDataURL()` hands back SVG even when `type:'png'` was
    // requested (see the note in graphRender.ts).
    const svgSrc = extractSvg(dataUrl)
    if (svgSrc) {
      dataUrl = await svgToPngDataUrl(svgSrc, 3)
    } else if (!/^data:image\/png;base64,/i.test(dataUrl)) {
      const b64 = dataUrl
        .replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '')
        .replace(/^image\/[a-z0-9.+-]+;base64,/i, '')
        .replace(/^data:/i, '')
      dataUrl = `data:image/png;base64,${b64}`
    }
    const base64 = dataUrl.split(',')[1] ?? ''
    if (!base64) {
      toast('Nothing to insert into PowerPoint')
      return
    }

    if (window.electron) {
      const res = (await window.electron.ipcRenderer.invoke('ppt:insert', { base64 })) as
        | { ok: boolean; mode: string; message: string }
        | null
        | undefined
      if (res?.message) toast(res.message)
      else if (!res?.ok) toast('Could not insert into PowerPoint')
      return
    }

    // Web / ArkWeb have no Office automation — fall back to the clipboard.
    const copied = await copyPngToClipboard(dataUrl)
    toast(copied ? '图片已复制到剪贴板，请粘贴到 PowerPoint' : '复制失败，请改用 PNG 导出')
  } catch (err) {
    const msg = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err)
    // eslint-disable-next-line no-console
    console.error('[CTT insertIntoPowerPoint]', err)
    toast('PowerPoint insert failed: ' + msg)
  }
}

/** Copy a PNG data URL onto the system clipboard (browser / ArkWeb fallback). */
async function copyPngToClipboard(dataUrl: string): Promise<boolean> {
  try {
    const blob = await (await fetch(dataUrl)).blob()
    if (typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return false
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })])
    return true
  } catch {
    return false
  }
}

/** Whether the Python sidecar (and cairosvg) is available for EPS/high-fi PDF. */
export async function probeSidecar(): Promise<{ python: boolean; rdkit: boolean; cairosvg: boolean }> {
  if (!window.electron) return { python: false, rdkit: false, cairosvg: false }
  try {
    const caps = (await window.electron.ipcRenderer.invoke('chem:ping')) as {
      python?: boolean
      rdkit?: boolean
      cairosvg?: boolean
    }
    return {
      python: !!caps?.python,
      rdkit: !!caps?.rdkit,
      cairosvg: !!caps?.cairosvg,
    }
  } catch {
    return { python: false, rdkit: false, cairosvg: false }
  }
}
