/**
 * Built-in ActionTracker plugin (first-party, always present).
 *
 * Records keyboard and mouse actions and shows them in a **floating overlay**
 * shaped after Blender's "Screencast Keys" tracker: a short, self-expiring
 * history plus a live hold read-out, with no window chrome of any kind.
 *
 * ── Why a floating overlay and not a viewer ────────────────────────────────
 * The plugin API's only UI extension point is `registerViewer` (a new document
 * type). A document, however, occupies a work-area tab: it is visible only
 * while it is the active tab, which defeats the purpose of an activity
 * read-out. `registerViewer` was therefore deliberately NOT used — the plugin
 * mounts its own DOM node instead (see `hud.ts`), trading a little plumbing for
 * the one behaviour that matters here.
 *
 * ── Surface ────────────────────────────────────────────────────────────────
 * The overlay shows the moment the plugin is activated (no toggle needed):
 * the remaining two are commands, because the overlay itself must stay
 * chrome-free:
 *   • `actiontracker:togglePause` — freeze the read-out (Blender: stop display)
 *   • `actiontracker:clear`       — drop the history now
 * Both also appear in the native menu's View section.
 *
 * Records live in memory only: hiding the overlay discards them. Only its
 * screen position is persisted, since that is a UI preference rather than
 * recorded data.
 */
import type { PluginAPI, PluginManifest } from '../types'
import { getCurrentLanguage, translateFor } from '../../i18n'
import { ActionTracker } from './tracker'
import { ActionTrackerHud, type HudLabels } from './hud'
import type { AtTranslator } from './format'

/** i18n key namespace for this plugin. */
const PK = 'actiontracker.'
const PAUSE_ID = 'actiontracker:togglePause'
const CLEAR_ID = 'actiontracker:clear'

export function activateActionTrackerPlugin(api: PluginAPI): PluginManifest {
  // Re-read the live language on every call, so a language switch re-labels
  // everything — including rows that are already on screen.
  const t: AtTranslator = (key: string) => translateFor(getCurrentLanguage(), PK + key)

  let tracker: ActionTracker | null = null
  let hud: ActionTrackerHud | null = null

  const labels = (): HudLabels => ({ paused: t('paused') })

  /** Lazily build the recorder + overlay on first use. */
  function ensure(): { tracker: ActionTracker; hud: ActionTrackerHud } {
    if (!tracker) tracker = new ActionTracker()
    if (!hud) {
      const h = new ActionTrackerHud(tracker, labels, t)
      hud = h
      // The overlay's own clicks and drags are user input too — but recording
      // them would fill the read-out with the act of reading the read-out.
      tracker.setIgnore((node) => h.isHudNode(node))
    }
    return { tracker, hud }
  }

  const togglePause = (): void => {
    const tr = ensure().tracker
    tr.setPaused(!tr.isPaused)
    // The command title and menu label spell out the next action, so they have
    // to be re-registered when the state flips.
    relabel()
  }

  const clearHistory = (): void => {
    // The overlay prunes its own DOM in response to the change event.
    ensure().tracker.clear()
  }

  function registerContribs(): void {
    const paused = tracker?.isPaused ?? false
    api.registerCommand({
      id: PAUSE_ID,
      title: paused ? t('resume') : t('pause'),
      palette: true,
      run: togglePause,
    })
    api.registerCommand({ id: CLEAR_ID, title: t('cmdClear'), palette: true, run: clearHistory })
    api.addMenuItem({
      menu: 'View',
      label: `ActionTracker: ${paused ? t('resume') : t('pause')}`,
      commandId: PAUSE_ID,
      separatorBefore: true,
    })
    api.addMenuItem({ menu: 'View', label: `ActionTracker: ${t('cmdClear')}`, commandId: CLEAR_ID })
  }

  /** Remove this plugin's own entries from the shared contribution list. */
  function dropOwnMenuItems(): void {
    const items = api.registry.menuItems
    const mine = new Set([PAUSE_ID, CLEAR_ID])
    for (let i = items.length - 1; i >= 0; i--) {
      if (mine.has(items[i].commandId)) items.splice(i, 1)
    }
  }

  /**
   * Re-publish the host's whole contribution list to the main process.
   *
   * `addMenuItem` dedupes on (commandId, menu, **label**), so re-registering
   * with a different label would otherwise append a duplicate — the previous
   * entry has to be removed first (see `dropOwnMenuItems`). Main only ever
   * learns about contributions through the `menu:contribs` channel, which is
   * normally sent by the host, so we send it ourselves after relabelling.
   */
  function pushMenus(): void {
    api.ipc.send(
      'menu:contribs',
      api.registry.menuItems.map((c) => ({
        menu: c.menu,
        label: c.label,
        commandId: c.commandId,
        accelerator: c.accelerator,
        separatorBefore: c.separatorBefore,
      })),
    )
  }

  /** Re-resolve every user-visible string: overlay chrome, commands, menus. */
  function relabel(): void {
    hud?.refresh()
    manifest.description = t('desc')
    dropOwnMenuItems()
    registerContribs()
    pushMenus()
  }

  const manifest: PluginManifest = {
    id: 'actiontracker',
    name: 'ActionTracker',
    version: '1.0.0',
    description: t('desc'),
    activate() {
      registerContribs()
      // Show immediately on activation — the overlay is the plugin's only
      // surface, so there is no "hidden" state the user needs to opt into.
      ensure().hud.show()
      // The host dispatches this from its i18n effect (see src/i18n/index.tsx),
      // which is the only place that knows the language changed.
      window.addEventListener('chemthis:language-changed', relabel)
    },
    deactivate() {
      window.removeEventListener('chemthis:language-changed', relabel)
      hud?.unmount()
      hud = null
      tracker = null
    },
  }

  manifest.activate(api)
  return manifest
}
