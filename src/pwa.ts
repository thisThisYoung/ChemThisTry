/**
 * Progressive Web App bootstrap — **web build only**.
 *
 * `installWebBridge()` sets `window.__CTT_IS_WEB__ = true` only in the browser;
 * the Electron desktop runtime never sets it, so this whole module is a safe
 * no-op there (no manifest link, no service-worker registration — an Electron
 * window does not need either, and registering a SW inside Electron would be
 * harmful).
 *
 * What it does on the web:
 *   1. Injects `<link rel="manifest">` + a theme-color `<meta>` into <head>
 *      (kept out of index.html so the Electron build never request 404s).
 *   2. Registers `sw.js` (copied verbatim from src/public by Vite) so the app
 *      is installable and works offline after the first visit.
 */

function isWeb(): boolean {
  return typeof window !== 'undefined' && (window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__ === true
}

function injectManifest(): void {
  const head = document.head
  if (!head) return
  const base = (import.meta.env.BASE_URL as string | undefined) ?? './'

  if (!document.querySelector('link[rel="manifest"]')) {
    const link = document.createElement('link')
    link.rel = 'manifest'
    link.href = base + 'manifest.webmanifest'
    head.appendChild(link)
  }
  if (!document.querySelector('meta[name="theme-color"]')) {
    const meta = document.createElement('meta')
    meta.name = 'theme-color'
    meta.content = '#0f172a'
    head.appendChild(meta)
  }
}

export function initPwa(): void {
  if (!isWeb()) return
  injectManifest()

  if (!('serviceWorker' in navigator)) return
  // ArkWeb $rawfile loads the bundle from a file://-like opaque origin where
  // service workers are unsupported and registration throws — skip there.
  if (typeof location !== 'undefined' && location.protocol === 'file:') return
  // Capacitor (iOS/Android) wraps the bundle in a native WebView where service
  // workers are unsupported/unreliable and add nothing — skip registration there.
  if ((window as unknown as { Capacitor?: unknown }).Capacitor) return
  // HarmonyOS ArkWeb served from the native loopback asset server
  // (http://127.0.0.1): SW registration WOULD succeed here, but sw.js is
  // cache-first with a fixed cache name, so a cached old bundle would shadow
  // every app update delivered through the store. The loopback server is
  // always fresh (Cache-Control: no-cache), so skip SW entirely on ArkWeb.
  if (typeof navigator !== 'undefined' && /ArkWeb/i.test(navigator.userAgent)) return
  // Register after load so it never competes with first paint / Pyodide fetch.
  const register = () => {
    const base = (import.meta.env.BASE_URL as string | undefined) ?? './'
    navigator.serviceWorker
      .register(base + 'sw.js')
      .catch((err) => console.warn('[PWA] service worker registration failed:', err))
  }
  if (document.readyState === 'complete') {
    register()
  } else {
    window.addEventListener('load', register, { once: true })
  }
}
