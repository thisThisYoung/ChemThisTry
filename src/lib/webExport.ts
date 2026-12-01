/**
 * Mobile-web / iOS file export helper.
 *
 * WKWebView (the web view inside the iOS app) and mobile Safari silently
 * ignore `a.download`, so the usual `anchor.click()` download pattern never
 * writes a file on iOS. Worse, Safari's popup blocker refuses `window.open()`
 * once the call is outside the user's tap gesture — and our vector exporters
 * do async work (canvg / svg2pdf / jsPDF) before they would open the result.
 * Even a synchronously pre-opened blank tab is frequently blocked by Safari
 * inside React's synthetic event handlers.
 *
 * Strategy (reliable on real iOS devices):
 *  - Desktop browser → `a.download` (direct download)
 *  - Mobile browser with `navigator.share` (HTTPS) → Web Share API
 *  - Mobile browser without share (HTTP) → render an **in-page full-screen
 *    preview overlay** showing the image/PDF. The user long-presses →
 *    "Save Image" / "Add to Photos". No popup, no permission needed.
 *  - **Capacitor / iOS app** → open the data URL directly in a new tab
 *    (the bridge serialises `navigator.share` args as JSON; binary File
 *    payloads trip `JSON.parse` with "The string did not match the expected
 *    pattern", so we skip share entirely).
 */

/** Heuristic: a touch-first device (phone / tablet), where `a.download` fails. */
export function isTouchWeb(): boolean {
  if (typeof window === 'undefined') return false
  return (
    (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
    'ontouchstart' in window
  )
}

/** True when running inside a native Capacitor shell (iOS/Android app). */
export function isCapacitor(): boolean {
  // Capacitor's WKWebView loads pages with protocol 'capacitor://'.
  // window.Capacitor may not be defined if the core runtime isn't imported
  // into the web bundle (it's injected by the native shell at a different
  // timing). The protocol is the most reliable signal.
  try {
    return typeof location !== 'undefined' && location.protocol === 'capacitor:'
  } catch {
    return false
  }
}

/**
 * True for the standalone web build (browser + Capacitor/iOS app), false for
 * the Electron desktop app. Set at build time via the `__CTT_WEB__` define in
 * vite.web.config.ts (`true`) / electron.vite.config.ts (`false`). Used to
 * hide features that only work on the desktop build (SVG/EPS/TIFF export).
 */
export const IS_WEB_BUILD: boolean = __CTT_WEB__

/**
 * Decode base64 the way Safari/WKWebView expect it: they throw
 * `InvalidCharacterError: The string did not match the expected pattern` from
 * `atob` when the input has whitespace/newlines, URL-safe chars (`-`/`_`), or a
 * length that isn't a multiple of 4. Normalize first, then decode.
 */
function safeAtob(b64: string): string {
  let s = String(b64)
    .replace(/\s+/g, '') // strip newlines / spaces some generators emit
    .replace(/-/g, '+') // URL-safe → standard
    .replace(/_/g, '/')
  while (s.length % 4) s += '='
  return atob(s)
}

/**
 * Decode a `data:<mime>;base64,<bytes>` URL into a Blob WITHOUT using `fetch`.
 */
function dataUrlToBlob(dataUrl: string): Blob {
  const comma = dataUrl.indexOf(',')
  if (comma < 0) throw new Error('Invalid data URL (missing comma)')
  const meta = dataUrl.slice(0, comma)
  const b64 = dataUrl.slice(comma + 1)
  const mime = /data:([^;]+)/i.exec(meta)?.[1] || 'application/octet-stream'
  const bin = safeAtob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: mime })
}

// ---------------------------------------------------------------------------
// In-page preview overlay (the reliable path for real phones over HTTP)
//
// We render the exported asset directly into the current page instead of
// opening a new tab — this sidesteps Safari's popup blocker entirely. The
// user long-presses the image to save it to Photos.
// ---------------------------------------------------------------------------

/** Parse an SVG data URL's intrinsic size (viewBox, else width/height). */
function svgIntrinsicSize(svgDataUrl: string): { w: number; h: number } {
  try {
    const isB64 = svgDataUrl.includes(';base64,')
    const comma = svgDataUrl.indexOf(',')
    const raw = isB64 ? safeAtob(svgDataUrl.slice(comma + 1)) : decodeURIComponent(svgDataUrl.slice(comma + 1))
    const vb = /viewBox\s*=\s*["']([\d.\s,+-]+)["']/i.exec(raw)
    if (vb) {
      const p = vb[1].split(/[\s,]+/).map(Number)
      if (p.length === 4 && p[2] > 0 && p[3] > 0) return { w: p[2], h: p[3] }
    }
    const wm = /<svg[^>]*\bwidth\s*=\s*["']?([\d.]+)/i.exec(raw)
    const hm = /<svg[^>]*\bheight\s*=\s*["']?([\d.]+)/i.exec(raw)
    if (wm && hm) return { w: parseFloat(wm[1]), h: parseFloat(hm[1]) }
  } catch {
    /* ignore */
  }
  return { w: 0, h: 0 }
}

/**
 * Rasterise an SVG data/blob URL to a PNG data URL at natural size (capped to
 * iOS-safe canvas limits). Long-pressing a raw <img src=svg> on iOS can save a
 * tiny/empty file, so we pre-rasterise for a reliable, full-resolution save.
 */
function svgToPngUrl(svgUrl: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const parsed = svgIntrinsicSize(svgUrl)
      const w = img.naturalWidth || parsed.w || 800
      const h = img.naturalHeight || parsed.h || 600
      const scale = Math.min(1, 4096 / Math.max(w, h))
      const cw = Math.max(1, Math.round(w * scale))
      const ch = Math.max(1, Math.round(h * scale))
      const c = document.createElement('canvas')
      c.width = cw
      c.height = ch
      const ctx = c.getContext('2d')
      if (!ctx) return reject(new Error('no 2d context'))
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, cw, ch)
      ctx.drawImage(img, 0, 0, cw, ch)
      try {
        resolve(c.toDataURL('image/png'))
      } catch (e) {
        reject(e as Error)
      }
    }
    img.onerror = () => reject(new Error('SVG load failed'))
    img.src = svgUrl
  })
}

function showPdfPreview(url: string): boolean {
  try {
    const overlay = document.createElement('div')
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.86);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'padding:16px;box-sizing:border-box;'
    const bar = document.createElement('div')
    bar.textContent = '点击右上角 ⋯ 用其他 App 打开 · 点击空白处关闭'
    bar.style.cssText =
      'color:#fff;font:14px/1.4 system-ui,-apple-system,sans-serif;text-align:center;margin-bottom:12px;max-width:92%;'
    const frame = document.createElement('iframe')
    frame.setAttribute('src', url)
    frame.style.cssText = 'width:100%;height:78%;border:0;background:#fff;'
    const close = () => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
    }
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close()
    })
    overlay.appendChild(bar)
    overlay.appendChild(frame)
    document.body.appendChild(overlay)
    return true
  } catch {
    return false
  }
}

function buildImageOverlay(url: string, filename: string): boolean {
  try {
    const overlay = document.createElement('div')
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.86);' +
      'display:flex;flex-direction:column;align-items:center;justify-content:center;' +
      'padding:16px;box-sizing:border-box;'
    const bar = document.createElement('div')
    bar.textContent = '长按图片即可保存到相册 · 点击空白处关闭'
    bar.style.cssText =
      'color:#fff;font:14px/1.4 system-ui,-apple-system,sans-serif;text-align:center;margin-bottom:12px;max-width:92%;'
    // Scrollable stage; the image keeps its NATURAL size (only constrained to
    // the viewport width) so the long-pressed save is the full-resolution
    // source — never a CSS-scaled / cropped view.
    const stage = document.createElement('div')
    stage.style.cssText =
      'flex:1 1 auto;min-height:0;width:100%;overflow:auto;' +
      'display:flex;align-items:center;justify-content:center;'
    const img = document.createElement('img')
    img.src = url
    img.alt = filename
    img.style.cssText = 'max-width:100%;height:auto;display:block;background:#fff;'
    stage.appendChild(img)
    const openBtn = document.createElement('button')
    openBtn.textContent = '无法保存？在 Safari 中打开'
    openBtn.style.cssText =
      'margin-top:12px;padding:10px 16px;border:0;border-radius:8px;background:#28b894;color:#fff;' +
      'font:14px/1 system-ui,sans-serif;cursor:pointer;'
    // A direct tap on this button is a user gesture, so window.open is NOT
    // blocked — opening in Safari gives the most reliable full-res save.
    openBtn.addEventListener('click', () => {
      window.open(url, '_blank')
    })
    const close = () => {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay)
    }
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close()
    })
    overlay.appendChild(bar)
    overlay.appendChild(stage)
    overlay.appendChild(openBtn)
    document.body.appendChild(overlay)
    return true
  } catch {
    return false
  }
}

/**
 * Show `url` (a `data:` or `blob:` URL) in a full-screen overlay so the user
 * can long-press to save. Returns true if the overlay was shown.
 */
export function showInAppPreview(url: string, filename: string): boolean {
  try {
    if (url.startsWith('data:application/pdf')) return showPdfPreview(url)
    // SVG → rasterise to PNG first (iOS long-press save of raw SVG is unreliable).
    const isSvg =
      url.startsWith('data:image/svg+xml') || (url.startsWith('blob:') && /\.svg$/i.test(filename))
    if (isSvg) {
      svgToPngUrl(url)
        .then((png) => buildImageOverlay(png, filename))
        .catch(() => buildImageOverlay(url, filename)) // fall back to raw SVG
      return true
    }
    return buildImageOverlay(url, filename)
  } catch {
    return false
  }
}

/**
 * Save a data-URL asset on mobile web / Capacitor.
 *
 * Returns true if something was presented to the user (share sheet / preview).
 */
export async function webShareOrOpen(dataUrl: string, filename: string): Promise<boolean> {
  const nav = navigator as any
  // Capacitor's JS→Native bridge serialises navigator.share args as JSON,
  // which chokes on binary File payloads ("did not match expected pattern").
  // Skip the share API entirely and open the URL directly — WKWebView can
  // render data URLs and the user can long-press to save.
  console.error(
    '[CTT share] isCapacitor=' + isCapacitor() + ' isTouch=' + isTouchWeb() + ' hasShare=' + !!nav.share,
  )
  if (isCapacitor()) {
    const w = window.open(dataUrl, '_blank')
    return !!w
  }
  // Touch device without the Web Share API (typical real phone over HTTP):
  // show an in-page preview so the user can long-press to save. This avoids
  // Safari's popup blocker completely and is 100% reliable.
  if (isTouchWeb() && !nav.share) {
    return showInAppPreview(dataUrl, filename)
  }
  // Try the Web Share API (needs a secure context + navigator.share).
  try {
    if (dataUrl.startsWith('data:') && nav.share && nav.canShare) {
      const file = new File([dataUrlToBlob(dataUrl)], filename)
      if (nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: filename })
        return true
      }
    }
  } catch (e) {
    const err = e as any
    if (err?.name === 'AbortError') return true // user dismissed the share sheet
  }
  // Last resort: open in a new tab (desktop, or as a fallback).
  const w = window.open(dataUrl, '_blank')
  return !!w
}
