/**
 * Native (Electron) application-menu localisation bridge.
 *
 * ── Why this exists ────────────────────────────────────────────────────────
 * The desktop app's menu bar — macOS's system menu bar, or the in-window bar
 * on Windows / Linux — is built in the MAIN process (`electron/main.ts`).
 * Main cannot see the renderer's i18n context, and it cannot read the user's
 * UI language either: the language is persisted in `localStorage`
 * (`chemthis.language`), which only the renderer can access. Electron's own
 * `role:`-based labels are resolved from the *OS* locale, so they too ignore
 * the in-app language picker.
 *
 * The result was a permanently English File / Edit / View / Window / Help /
 * Plugins bar, no matter what language the user selected in Preferences.
 *
 * ── How it works ───────────────────────────────────────────────────────────
 * Same pattern as the existing plugin-menu bridge (`menu:contribs`,
 * `menu:doc-types`): the renderer resolves every native-menu label for the
 * active language and pushes the whole record to main over `menu:labels`.
 * Main stores it in `menuLabels` and rebuilds the application menu. Main keeps
 * an English literal as the fallback for every key, so the menu is complete
 * even before the renderer has booted (and if the IPC never arrives at all).
 *
 * Pushed:
 *   • once on mount (I18nProvider effect), and
 *   • on every language change (same effect, keyed on `t`),
 *   • plus whenever plugins reload the menu (`rebuildNativeMenus`).
 *
 * This module deliberately imports NOTHING from `../i18n` at runtime — the
 * translator is injected by the caller. That keeps `i18n → nativeMenuLabels`
 * a one-way dependency, so there is no import cycle (which in this codebase
 * has bitten us before with ES module namespaces being frozen).
 */

/** Signature of the i18n lookup function we accept (`useT()` / `translateFor` curried). */
export type MenuTranslator = (key: string) => string

/**
 * Every i18n key the native menu needs. Reuses the existing `appmenu.*` /
 * `menubar.*` / `shortcut.*` keys wherever the wording is identical to the
 * renderer's WebMenuBar, so there is a single translation per concept.
 */
export const NATIVE_MENU_KEYS: readonly string[] = [
  // ── Menu titles ──
  'appmenu.file',
  'appmenu.edit',
  'appmenu.view',
  'appmenu.window',
  'appmenu.help',
  'appmenu.plugins',

  // ── File ──
  'appmenu.new',
  'appmenu.newProject',
  // File ▸ New ▸ <document type>. These double as the main process's fallback
  // lookup for the doc-type labels it receives over 'menu:doc-types', so the
  // New submenu re-localises on a language change without waiting for plugins
  // to push again.
  'menubar.sheet',
  'menubar.graph',
  'menubar.sketch',
  'menubar.molecule',
  'menubar.canvas',
  'menubar.flow',
  'menubar.openProject',
  'menubar.import',
  'appmenu.importMolecule',
  'menubar.saveProject',
  'appmenu.saveAs',
  'appmenu.closeTab',
  'appmenu.exit',

  // ── Edit ──
  'menubar.undo',
  'menubar.redo',
  'appmenu.cut',
  'appmenu.copy',
  'appmenu.paste',
  'appmenu.delete',
  'appmenu.selectAll',
  'appmenu.preferences',

  // ── View ──
  'menubar.toggleTheme',
  'menubar.splitPane',
  'appmenu.reload',
  'appmenu.devTools',
  'appmenu.resetZoom',
  'appmenu.zoomIn',
  'appmenu.zoomOut',
  'appmenu.fullScreen',

  // ── Window ──
  'appmenu.minimize',
  'appmenu.zoomWindow',
  'appmenu.maximize',
  'appmenu.restoreWindow',
  'appmenu.closeWindow',
  'appmenu.bringAllFront',
  'appmenu.close',

  // ── Help / About ──
  'appmenu.documentation',
  'appmenu.about',
  'appmenu.tagline',

  // ── macOS application menu ──
  'appmenu.services',
  'appmenu.hide',
  'appmenu.hideOthers',
  'appmenu.unhide',
  'appmenu.quit',
]

/**
 * Resolve every native-menu label for the given translator.
 * Keys missing from the active locale fall back to English, then to the key
 * itself (`translateFor` / `useT` already implement that cascade).
 */
export function buildNativeMenuLabels(t: MenuTranslator): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of NATIVE_MENU_KEYS) out[k] = t(k)
  return out
}

/**
 * Push the active language's menu labels to the Electron main process, which
 * stores them and rebuilds the application menu.
 *
 * Safe/no-op everywhere else: on the web and HarmonyOS builds `window.electron`
 * is either absent or a `web-bridge` shim whose `send` merely emits a local
 * event, so this costs nothing and needs no platform guard at the call site.
 */
export function pushNativeMenuLabels(t: MenuTranslator): void {
  try {
    const ipc = typeof window !== 'undefined' ? window.electron?.ipcRenderer : undefined
    if (!ipc?.send) return
    ipc.send('menu:labels', buildNativeMenuLabels(t))
  } catch {
    /* main process not reachable (web / HarmonyOS) — nothing to localise */
  }
}
