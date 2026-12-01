/**
 * Responsive layout state — drives the mobile (phone) adaptation.
 *
 * The app's heavy layout chrome (WorkspaceRoot, ProjectExplorer, ConsolePanel,
 * MainLayout) is built with React *inline* styles, which CSS media queries
 * cannot override. So instead of (or in addition to) pure CSS, we track a
 * single `isMobile` flag in a zustand store, set from a `matchMedia` listener,
 * and let those components switch to a phone-friendly layout in JS. CSS media
 * queries still handle the purely class-based shells (modals, viewer drawers,
 * typography) — see index.css `@media (max-width: 768px)`.
 *
 * `isTouch` is a softer hint used to enable touch pan/zoom on the Canvas and
 * Moleculer viewers.
 */

import { create } from 'zustand'
import { isHarmonyPlatform } from '../lib/huaweiAccount'

/** Below this viewport width the app switches to its mobile layout. */
export const MOBILE_BREAKPOINT = 768

interface ResponsiveState {
  isMobile: boolean
  isTouch: boolean
  /** True only in the web (browser) build (see detectWeb). */
  isWeb: boolean
  /**
   * Web build AND mobile viewport — the phone-web profile we tune separately.
   * Also true on HarmonyOS when the viewport is phone-sized (narrow), so a
   * HarmonyOS phone (e.g. Pura 90) gets the mobile layout instead of the
   * desktop chrome; wide HarmonyOS devices keep the desktop profile.
   */
  isPhoneWeb: boolean
  /** Replace both flags (called by the matchMedia listener). */
  setMatching: (isMobile: boolean, isTouch: boolean) => void
}

function detectTouch(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return (
    'ontouchstart' in window ||
    (typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0) ||
    window.matchMedia('(pointer: coarse)').matches
  )
}

/**
 * True only in the **web (browser) build**, never in the Electron desktop app,
 * and never on HarmonyOS. `web-bridge.ts` sets `window.__CTT_IS_WEB__ = true`
 * during browser startup; the Electron preload provides `window.electron` and
 * never sets this flag, so it stays `false` on the desktop. HarmonyOS runs the
 * very same web build inside ArkWeb (so it carries the flag too) but is a
 * desktop-class device and must behave like the desktop build — not the
 * phone-web profile — so we exclude it here, mirroring the detection in
 * `App.tsx`. Used to scope phone-only tweaks (layout tightening, feature
 * trimming) to the browser web build and keep Electron / HarmonyOS untouched.
 */
function detectWeb(): boolean {
  if (typeof window === 'undefined') return false
  if ((window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__ !== true) return false
  return !isHarmonyPlatform()
}

function detectMobile(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`).matches
}

export const useResponsiveStore = create<ResponsiveState>((set) => {
  const isWeb = detectWeb()
  const isMobile = detectMobile()
  return {
    isMobile,
    isTouch: detectTouch(),
    isWeb,
    // Narrow viewport on HarmonyOS is a phone too (Pura 90) — give it the
    // phone-web profile. Wide HarmonyOS (tablet/2in1) has isMobile=false, so
    // it keeps the desktop profile as before.
    isPhoneWeb: isMobile && (isWeb || isHarmonyPlatform()),
    // Recompute `isWeb` here too: the store module is imported (and this
    // initializer runs) before `installWebBridge()` sets `__CTT_IS_WEB__` at
    // app startup, so the initial value may be false until initResponsive()
    // calls update() → setMatching() once the flag is in place.
    setMatching: (isMobile, isTouch) => {
      const isWebNow = detectWeb()
      set({
        isMobile,
        isTouch,
        isWeb: isWebNow,
        isPhoneWeb: isMobile && (isWebNow || isHarmonyPlatform()),
      })
    },
  }
})

/** Wire up the matchMedia listener. Call once at app startup. Returns a disposer. */
export function initResponsive(): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const mq = window.matchMedia(`(max-width: ${MOBILE_BREAKPOINT}px)`)
  const update = () => useResponsiveStore.getState().setMatching(mq.matches, detectTouch())
  // Modern Safari + others.
  if (typeof mq.addEventListener === 'function') mq.addEventListener('change', update)
  else if (typeof mq.addListener === 'function') mq.addListener(update) // legacy Safari <14
  update()
  return () => {
    if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', update)
    else if (typeof mq.removeListener === 'function') mq.removeListener(update)
  }
}
