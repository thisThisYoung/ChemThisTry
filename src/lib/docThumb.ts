// Generate a small preview thumbnail of a live document viewer so the
// Win+Tab-style switcher (TabSwitcher) can show what each open document looks
// like — not just an icon.
//
// Only the ACTIVE tab's viewer is mounted (see Pane.tsx), so we capture the
// thumbnail while a doc is active and stash it in the workspace store keyed by
// docId. When the switcher opens, every open doc — including ones that are
// currently not mounted — reads its last captured thumbnail.
//
// Capture strategy (per viewer type):
//   * sheet (DataViewer): draw the raw dataset to a canvas directly. This
//     bypasses AG Grid entirely and avoids html2canvas's inability to parse
//     modern CSS color() functions.
//   * everything else: html2canvas on the whole content container → PNG. This
//     captures the ACTUAL rendered DOM with CSS + any visible <canvas> bitmaps,
//     so it covers styled SVG (Ketcher, React Flow), HTML overlays around an
//     ECharts canvas, and Fabric's canvas with its surrounding workspace.
//   * If html2canvas fails or returns empty, read the first visible 2D <canvas>
//     directly as a last resort (useful for WebGL viewers where the drawing
//     buffer was created with preserveDrawingBuffer).

// @ts-ignore – html2canvas ships no type declarations
import html2canvas from 'html2canvas'
import { useDatasetStore } from '../store/datasetStore'

const MAX_THUMB_W = 480

function canvasToThumb(canvas: HTMLCanvasElement): string | null {
  const w = canvas.width
  const h = canvas.height
  if (!w || !h) return null
  const scale = Math.min(1, MAX_THUMB_W / w)
  const tw = Math.max(1, Math.round(w * scale))
  const th = Math.max(1, Math.round(h * scale))
  const tmp = document.createElement('canvas')
  tmp.width = tw
  tmp.height = th
  const ctx = tmp.getContext('2d')
  if (!ctx) return null
  try {
    ctx.drawImage(canvas, 0, 0, tw, th)
  } catch {
    return null
  }
  // Reject fully-transparent frames (e.g. a WebGL canvas captured outside its
  // draw call) so we don't store a blank thumbnail.
  try {
    const data = ctx.getImageData(0, 0, tw, th).data
    let nonEmpty = false
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) { nonEmpty = true; break }
    }
    if (!nonEmpty) return null
  } catch {
    // Tainted canvas (cross-origin image): the data URL is still valid — keep.
  }
  try {
    return tmp.toDataURL('image/png')
  } catch {
    return null
  }
}

/** Resolve a CSS custom property to an actual rgb/rgba string so canvas can
 *  paint with it. Falls back to `fallback` when the variable is missing or
 *  cannot be resolved. */
function resolveColor(varName: string, fallback: string): string {
  const tmp = document.createElement('div')
  tmp.style.background = `var(${varName}, ${fallback})`
  tmp.style.position = 'fixed'
  tmp.style.opacity = '0'
  tmp.style.pointerEvents = 'none'
  document.body.appendChild(tmp)
  const resolved = getComputedStyle(tmp).backgroundColor
  document.body.removeChild(tmp)
  return resolved || fallback
}

/** Render a DataViewer/sheet preview directly from the raw dataset store.
 *  Completely avoids AG Grid DOM and html2canvas color-function errors.
 *  Shows the first 4 columns and 7 rows total: Title/Unit/Label header rows
 *  plus the first 4 data rows, matching the DataViewer header layout.
 *  Exported so the switcher can render previews for closed sheet docs without
 *  mounting the viewer. */
export function renderSheetThumb(docId: string): string | null {
  const ds = useDatasetStore.getState().datasets[docId]
  if (!ds || ds.columns.length === 0) return null

  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx) return null

  const dpr = Math.min(window.devicePixelRatio || 1, 2)

  // Compact preview: 4 columns, 3 header rows + 4 data rows.
  const maxCols = 4
  const dataRows = 4
  const cols = ds.columns.slice(0, maxCols)
  const rowCount = ds.columns.reduce((m, c) => Math.max(m, c.values.length), 0)
  const visibleDataRows = Math.min(dataRows, rowCount)
  if (visibleDataRows === 0 && cols.length === 0) return null

  // Theme-aware colours, resolved to rgb so canvas accepts them.
  const bg = resolveColor('--bg-secondary', '#f4f4f5')
  const surface = resolveColor('--bg-tertiary', '#ffffff')
  const text = resolveColor('--text-primary', '#18181b')
  const muted = resolveColor('--text-secondary', '#71717a')
  const accent = resolveColor('--accent', '#28b894')
  const border = resolveColor('--border-tertiary', '#e4e4e7')

  const padding = 8
  const headerH = 22
  const rowH = 22
  const indexW = 34

  // Compute natural column widths from header and cell text.
  const colWidths: number[] = []
  ctx.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif'
  for (const col of cols) {
    let w = ctx.measureText(col.name).width + padding * 2
    const meta = [col.unit || '', col.label || '']
    ctx.font = '11px ui-sans-serif, system-ui, -apple-system, sans-serif'
    for (const s of meta) {
      if (s) w = Math.max(w, ctx.measureText(s).width + padding * 2)
    }
    for (let r = 0; r < visibleDataRows; r++) {
      const v = col.values[r]
      const s = v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? '' : String(v)
      w = Math.max(w, ctx.measureText(s).width + padding * 2)
    }
    ctx.font = '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif'
    colWidths.push(Math.min(Math.max(Math.ceil(w), 56), 130))
  }

  const contentW = indexW + colWidths.reduce((a, b) => a + b, 0)
  const totalW = contentW + padding * 2
  const headerBlockH = headerH * 3
  const totalH = headerBlockH + visibleDataRows * rowH + padding * 2

  const scale = Math.min(1, MAX_THUMB_W / totalW)
  canvas.width = Math.max(1, Math.round(totalW * scale * dpr))
  canvas.height = Math.max(1, Math.round(totalH * scale * dpr))
  ctx.scale(scale * dpr, scale * dpr)

  // Outer background and surface.
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, totalW, totalH)
  ctx.fillStyle = surface
  ctx.fillRect(padding, padding, contentW, headerBlockH + visibleDataRows * rowH)

  // Grid lines use the border colour.
  ctx.strokeStyle = border
  ctx.lineWidth = 1

  // Header block: Title (name), Unit, Label rows.
  const headerRows: { label: string; key: keyof typeof cols[0] }[] = [
    { label: 'Title', key: 'name' },
    { label: 'Unit', key: 'unit' },
    { label: 'Label', key: 'label' },
  ]

  let x = padding
  const headerX = padding
  for (let hr = 0; hr < headerRows.length; hr++) {
    const y = padding + hr * headerH
    // Index corner cell.
    ctx.fillStyle = accent
    ctx.globalAlpha = 0.12
    ctx.fillRect(headerX, y, indexW, headerH)
    ctx.globalAlpha = 1
    ctx.strokeRect(headerX, y, indexW, headerH)
    ctx.fillStyle = muted
    ctx.font = '600 10px ui-sans-serif, system-ui, -apple-system, sans-serif'
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    ctx.fillText(headerRows[hr].label, headerX + 5, y + headerH / 2 + 1)

    x = headerX + indexW
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i]
      const w = colWidths[i]
      ctx.fillStyle = accent
      ctx.globalAlpha = 0.12
      ctx.fillRect(x, y, w, headerH)
      ctx.globalAlpha = 1
      ctx.strokeRect(x, y, w, headerH)
      ctx.fillStyle = text
      ctx.font = hr === 0 ? '600 11px ui-sans-serif, system-ui, -apple-system, sans-serif' : '11px ui-sans-serif, system-ui, -apple-system, sans-serif'
      const raw = col[headerRows[hr].key]
      const s = raw === undefined || raw === null ? '' : String(raw)
      ctx.fillText(s, x + padding, y + headerH / 2 + 1)
      x += w
    }
  }

  // Data rows.
  ctx.font = '11px ui-sans-serif, system-ui, -apple-system, sans-serif'
  for (let r = 0; r < visibleDataRows; r++) {
    const y = padding + headerBlockH + r * rowH
    x = padding

    // Row index cell.
    ctx.fillStyle = r % 2 === 0 ? surface : bg
    ctx.fillRect(x, y, indexW, rowH)
    ctx.strokeRect(x, y, indexW, rowH)
    ctx.fillStyle = muted
    ctx.fillText(String(r + 1), x + 5, y + rowH / 2 + 1)
    x += indexW

    for (let i = 0; i < cols.length; i++) {
      const col = cols[i]
      const w = colWidths[i]
      ctx.fillStyle = r % 2 === 0 ? surface : bg
      ctx.fillRect(x, y, w, rowH)
      ctx.strokeRect(x, y, w, rowH)

      const v = col.values[r]
      const s = v === undefined || (typeof v === 'number' && Number.isNaN(v)) ? '' : String(v)
      ctx.fillStyle = text
      ctx.fillText(s, x + padding, y + rowH / 2 + 1)
      x += w
    }
  }

  try {
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

/** Capture a preview data URL for the viewer DOM rooted at `container`, or null. */
export async function captureViewerThumb(
  container: HTMLElement | null,
  type: string,
  docId: string,
): Promise<string | null> {
  if (!container) return null

  // DataViewer: render raw dataset directly — never touch AG Grid or html2canvas.
  if (type === 'sheet') {
    try {
      const out = renderSheetThumb(docId)
      if (out) {
        if (process.env.NODE_ENV !== 'production') console.log('[thumb] sheet canvas ok', docId.slice(0, 8), '→', out.length, 'b')
        return out
      }
    } catch (err) {
      if (process.env.NODE_ENV !== 'production') {
        console.error('[thumb] sheet canvas threw', err instanceof Error ? err.message : err)
      }
    }
  }

  // 1) Full DOM rasterization for all other viewers.
  try {
    const cw = container.clientWidth || 320
    const ch = container.clientHeight || 240
    // Skip containers that haven't been laid out yet (e.g. a lazy-loaded
    // viewer that hasn't mounted — Suspense fallback with zero-size).
    if (cw < 50 && ch < 50) return null
    const scale = Math.min(1, MAX_THUMB_W / cw)
    const node = await html2canvas(container, {
      backgroundColor: null,
      scale,
      width: cw,
      // Cap height so a huge scrolled workspace doesn't produce a
      // 5000px-tall thumbnail.
      height: Math.min(ch, 2000),
      logging: false,
      useCORS: true,
    })
    const out = node.toDataURL('image/png')
    // html2canvas produces a tiny (~100 B) empty PNG when the element is
    // practically invisible; treat that the same as failure.
    if (out && out.length > 200) {
      if (process.env.NODE_ENV !== 'production') console.log('[thumb] html2canvas ok', cw, 'x', ch, '→', out.length, 'b')
      return out
    }
    if (process.env.NODE_ENV !== 'production') console.log('[thumb] html2canvas empty/too-small', cw, 'x', ch, 'outLen:', out?.length ?? 0)
  } catch (err) {
    if (process.env.NODE_ENV !== 'production') {
      console.error('[thumb] html2canvas threw', err instanceof Error ? err.message : err)
      if (err instanceof Error && err.stack) {
        console.error('[thumb] STACK:\n', err.stack)
      }
    }
    // html2canvas can throw on exotic CSS or detached nodes — fall through.
  }

  // 2) Bare 2D canvas read. Only relevant when html2canvas gave up (WebGL
  //    drawing-buffer, cross-origin canvas, invisible element). Useful for
  //    3Dmol when preserveDrawingBuffer is enabled and for Fabric/ECharts
  //    canvases that html2canvas couldn't process.
  const canvas = container.querySelector('canvas') as HTMLCanvasElement | null
  if (canvas && canvas.width > 0 && canvas.height > 0) {
    const url = canvasToThumb(canvas)
    if (url) return url
  }

  return null
}
