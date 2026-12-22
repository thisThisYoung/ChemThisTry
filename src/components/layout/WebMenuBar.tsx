import { useEffect, useRef, useState } from 'react'
import { Minus, Square, X, ChevronRight } from 'lucide-react'
import { dispatchMenuAction } from '../../lib/menuActions'
import { useHistoryStore } from '../../store/historyStore'
import { useFocusStore } from '../../store/focusStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import { viewerActions } from '../../lib/viewerActions'
import { useT } from '../../i18n'
import { getCreatableDocTypes, menuContribs } from '../../plugins/registry'
import { isHarmonyPlatform } from '../../lib/huaweiAccount'
import logoMenu from '../../assets/ctt_logo.png'

// `logoMenu` is small enough (64×64, 3.4 KB) to fall under Vite's default
// assetsInlineLimit (4 KB), so it's emitted as a base64 data URI at build
// time — safe under the ArkWeb IIFE bundle (no `new URL()` fetch at runtime).

// Shape of the HarmonyOS native bridge injected by ArkWeb's javaScriptProxy
// in pages/Index.ets. Only present inside the HarmonyOS build.
interface HarmonyNativeBridge {
  closeWindow?: () => Promise<boolean>
  minimizeWindow?: () => Promise<boolean>
  toggleMaximizeWindow?: () => Promise<{ maximized: boolean }>
  startMoving?: () => Promise<boolean>
}

function getHarmonyBridge(): HarmonyNativeBridge | null {
  if (typeof window === 'undefined') return null
  const n = (window as unknown as { cttNative?: HarmonyNativeBridge }).cttNative
  return n ?? null
}

/**
 * Renderer-side horizontal menu bar (File / Edit / View / Window / Help /
 * Plugins) for the web and HarmonyOS builds, where the Electron native menu is
 * unavailable. It mirrors the native menu's structure and dispatches the same
 * commands through `dispatchMenuAction`.
 *
 * This is the **top** of a two-row chrome on HarmonyOS, paired with the
 * quick-action toolbar (`MenuBar`) directly beneath it — mirroring the desktop
 * app (native menu + toolbar). It therefore holds only the menu titles; the
 * quick "New" buttons, undo/redo, open/save, theme and language controls live
 * in `MenuBar` so they are not duplicated.
 *
 * Items that only make sense on the native desktop (window controls, developer
 * tools, browser zoom, the native open-file import) are automatically hidden on
 * the web / HarmonyOS build — they are gated behind `native`, which is true
 * only for the real Electron runtime (not the `web-bridge` shim that fakes
 * `window.electron` inside browsers and HarmonyOS's ArkWeb).
 */
export default function WebMenuBar() {
  const t = useT()
  // A viewer with a local undo stack (Sketcher → Ketcher, Canvas → Fabric)
  // enables the Edit ▸ Undo item even when project-wide history is empty.
  const activeViewer = useFocusStore((s) => s.activeViewer)
  const viewerUndo = activeViewer ? viewerActions.get(activeViewer)?.undo : undefined
  const viewerRedo = activeViewer ? viewerActions.get(activeViewer)?.redo : undefined
  const canUndo = useHistoryStore((s) => s.past.length > 0) || !!viewerUndo
  const canRedo = useHistoryStore((s) => s.future.length > 0) || !!viewerRedo

  const [openMenu, setOpenMenu] = useState<string | null>(null)
  const barRef = useRef<HTMLDivElement | null>(null)
  // HarmonyOS only: drive native close / minimize / maximize buttons + custom
  // drag region. On non-Harmony web builds these are no-ops (the bridge is
  // absent) and the buttons themselves are not rendered.
  const isHarmony = isHarmonyPlatform()
  const [maximized, setMaximized] = useState(false)
  // Drag state. `active` flips false the instant we hand off to the native
  // window manager so further mousemove/touchmove events (before the system
  // fully takes over) are ignored and don't double-fire startMoving().
  const dragRef = useRef<{ x: number; y: number; active: boolean } | null>(null)

  // `native` must mean the *real* Electron desktop runtime. `web-bridge.ts`
  // installs a fake `window.electron` so the same renderer code runs unchanged
  // in browsers and inside HarmonyOS's ArkWeb — but that shim does NOT provide
  // desktop-only features (cut/copy/paste, dev tools, browser zoom, native
  // open-file dialogs, the Window menu, …). Those menu items must stay hidden
  // on web / HarmonyOS. The reliable discriminator is the `__CTT_IS_WEB__`
  // marker the web bridge sets (true on the browser AND the HarmonyOS build,
  // false only on the real desktop, where installWebBridge() returns early
  // before setting it).
  const isWebLike =
    typeof window !== 'undefined' &&
    !!(window as unknown as { __CTT_IS_WEB__?: boolean }).__CTT_IS_WEB__
  const native =
    typeof window !== 'undefined' && !!(window as unknown as { electron?: unknown }).electron && !isWebLike
  // 手机版不提供拆分窗格（屏幕放不下两个并排文档）。
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)

  // Re-render once plugins register, so the Plugins menu populates.
  const [, force] = useState(0)
  useEffect(() => {
    const onReady = () => force((n) => n + 1)
    window.addEventListener('chemthis:plugins-ready', onReady)
    return () => window.removeEventListener('chemthis:plugins-ready', onReady)
  }, [])

  // Close on outside click / Escape.
  useEffect(() => {
    if (!openMenu) return
    const onDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) setOpenMenu(null)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [openMenu])

  // HarmonyOS custom drag region. The native title bar is hidden
  // (EntryAbility.setWindowDecorVisible(false)) and its default drag is
  // disabled (setWindowTitleMoveEnabled(false)), so the WebMenuBar is the
  // window's only drag handle. We attach window-level move/up listeners and
  // call the native startMoving() once the pointer has moved past a small
  // threshold — so plain clicks on a menu title or window-control button
  // still fire their own click handlers (no spurious 0px "jiggle").
  useEffect(() => {
    if (!isHarmony) return
    const DRAG_THRESHOLD = 3
    const tryStart = (clientX: number, clientY: number) => {
      const d = dragRef.current
      if (!d || !d.active) return
      if (Math.abs(clientX - d.x) + Math.abs(clientY - d.y) > DRAG_THRESHOLD) {
        d.active = false
        const n = getHarmonyBridge()
        try {
          void n?.startMoving?.()
        } catch {
          /* startMoving is best-effort; native drag is the only thing lost */
        }
      }
    }
    const onMouseMove = (e: MouseEvent) => tryStart(e.clientX, e.clientY)
    const onMouseUp = () => {
      if (dragRef.current) dragRef.current.active = false
    }
    const onTouchMove = (e: TouchEvent) => {
      if (dragRef.current?.active) e.preventDefault()
      const t = e.touches[0]
      if (t) tryStart(t.clientX, t.clientY)
    }
    const onTouchEnd = () => {
      if (dragRef.current) dragRef.current.active = false
    }
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('touchend', onTouchEnd)
    return () => {
      window.removeEventListener('mousemove', onMouseMove)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [isHarmony])

  // Localized doc-type labels for the New submenu.
  const newItems: MenuItem[] = getCreatableDocTypes().map((d) => {
    const key = d.type === 'flowviewer' ? 'menubar.flow' : `menubar.${d.type}`
    const lbl = t(key)
    return { kind: 'action', label: lbl === key ? d.label : lbl, action: `new:${d.type}` }
  })

  const menus: MenuDef[] = []

  // ── File ──
  const fileItems: MenuItem[] = [
    // Top-level "New Project…" — distinct from "New ▸ …" (which creates a
    // single document of a given type). Opens the project wizard mid-session.
    { kind: 'action', label: t('appmenu.newProject'), action: 'new-project' },
    { kind: 'separator' },
    { kind: 'submenu', label: t('appmenu.new'), items: newItems },
    { kind: 'separator' },
    { kind: 'action', label: t('menubar.openProject'), action: 'open' },
    // Import… works on every platform: desktop goes through the native
    // dialog, web/HarmonyOS through a hidden <input type="file"> — both run
    // the picked file(s) through the same extension router as drag-and-drop.
    { kind: 'action', label: t('menubar.import'), action: 'import-file' },
    { kind: 'action', label: t('menubar.extractData'), action: 'extract-data' },
  ]
  fileItems.push(
    { kind: 'separator' },
    { kind: 'action', label: t('menubar.saveProject'), action: 'save' },
    { kind: 'action', label: t('appmenu.saveAs'), action: 'saveAs' },
    { kind: 'separator' },
    { kind: 'action', label: t('appmenu.closeTab'), action: 'close-tab' },
  )
  menus.push({ id: 'file', title: t('appmenu.file'), items: fileItems })

  // ── Edit ──
  const editItems: MenuItem[] = [
    { kind: 'action', label: t('menubar.undo'), action: 'undo', disabled: !canUndo },
    { kind: 'action', label: t('menubar.redo'), action: 'redo', disabled: !canRedo },
  ]
  if (native) {
    editItems.push(
      { kind: 'separator' },
      { kind: 'action', label: 'Cut', action: 'cut' },
      { kind: 'action', label: 'Copy', action: 'copy' },
      { kind: 'action', label: 'Paste', action: 'paste' },
      { kind: 'action', label: 'Delete', action: 'delete' },
      { kind: 'separator' },
      { kind: 'action', label: 'Select All', action: 'selectAll' },
    )
  }
  editItems.push({ kind: 'separator' }, { kind: 'action', label: t('appmenu.preferences'), action: 'preferences' })
  menus.push({ id: 'edit', title: t('appmenu.edit'), items: editItems })

  // ── View ──
  const viewItems: MenuItem[] = [
    { kind: 'action', label: t('menubar.toggleTheme'), action: 'toggle-theme' },
    ...(!isPhoneWeb
      ? [{ kind: 'action' as const, label: t('menubar.splitPane'), action: 'split-pane' }]
      : []),
  ]
  if (native) {
    viewItems.push(
      { kind: 'separator' },
      { kind: 'action', label: 'Reload', action: 'reload' },
      { kind: 'action', label: 'Toggle Developer Tools', action: 'toggleDevTools' },
      { kind: 'separator' },
      { kind: 'action', label: 'Reset Zoom', action: 'resetZoom' },
      { kind: 'action', label: 'Zoom In', action: 'zoomIn' },
      { kind: 'action', label: 'Zoom Out', action: 'zoomOut' },
      { kind: 'separator' },
      { kind: 'action', label: 'Toggle Full Screen', action: 'togglefullscreen' },
    )
  }
  menus.push({ id: 'view', title: t('appmenu.view'), items: viewItems })

  // ── Window (native-only — all items are window controls) ──
  if (native) {
    menus.push({
      id: 'window',
      title: t('appmenu.window'),
      items: [
        { kind: 'action', label: 'Minimize', action: 'minimize' },
        { kind: 'action', label: 'Zoom', action: 'zoom-window' },
        { kind: 'action', label: 'Restore Window', action: 'restore-window' },
        { kind: 'separator' },
        { kind: 'action', label: 'Close Window', action: 'close-window' },
        { kind: 'action', label: 'Bring All to Front', action: 'bring-all-front' },
      ],
    })
  }

  // ── Help ──
  menus.push({
    id: 'help',
    title: t('appmenu.help'),
    items: [{ kind: 'action', label: t('appmenu.documentation'), action: 'help:show' }],
  })

  // ── Plugins (only when contributions exist) ──
  if (menuContribs.length > 0) {
    menus.push({
      id: 'plugins',
      title: t('appmenu.plugins'),
      items: menuContribs.map((c) => ({ kind: 'action', label: c.label, action: c.commandId })),
    })
  }

  const toggle = (id: string) => setOpenMenu((m) => (m === id ? null : id))

  const onBarMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    // Only left-button drags; right/middle still go to context menus etc.
    if (!isHarmony || e.button !== 0) return
    // Prevent focus / text selection on the bar; click handlers on children
    // (menu titles, window-control buttons) are unaffected because
    // preventDefault on mousedown does not suppress the synthetic click.
    e.preventDefault()
    dragRef.current = { x: e.clientX, y: e.clientY, active: true }
  }
  const onBarTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!isHarmony) return
    const t = e.touches[0]
    if (!t) return
    dragRef.current = { x: t.clientX, y: t.clientY, active: true }
  }

  const onMinimize = () => {
    void getHarmonyBridge()?.minimizeWindow?.()
  }
  const onToggleMaximize = async () => {
    try {
      const r = await getHarmonyBridge()?.toggleMaximizeWindow?.()
      if (r && typeof r.maximized === 'boolean') setMaximized(r.maximized)
    } catch {
      /* bridge handles its own error toasts */
    }
  }
  const onClose = () => {
    void getHarmonyBridge()?.closeWindow?.()
  }

  return (
    <div
      className="web-menubar"
      ref={barRef}
      onMouseDown={onBarMouseDown}
      onTouchStart={onBarTouchStart}
    >
      <img className="wm-logo" src={logoMenu} alt="ChemThisTry" />
      {menus.map((m) => (
        <div
          key={m.id}
          className={`wm-title${openMenu === m.id ? ' wm-open' : ''}`}
          onClick={() => toggle(m.id)}
          onMouseEnter={() => {
            if (openMenu) setOpenMenu(m.id)
          }}
        >
          {m.title}
          {openMenu === m.id && (
            <div className="web-menu">
              <MenuList items={m.items} onClose={() => setOpenMenu(null)} />
            </div>
          )}
        </div>
      ))}
      {isHarmony && (
        <div className="wm-winctrl">
          <button
            type="button"
            className="wm-winbtn"
            title={t('appmenu.minimize')}
            aria-label={t('appmenu.minimize')}
            onClick={onMinimize}
          >
            <Minus size={14} />
          </button>
          <button
            type="button"
            className="wm-winbtn"
            title={maximized ? t('appmenu.restore') : t('appmenu.maximize')}
            aria-label={maximized ? t('appmenu.restore') : t('appmenu.maximize')}
            onClick={onToggleMaximize}
          >
            <Square size={12} />
          </button>
          <button
            type="button"
            className="wm-winbtn wm-winbtn-close"
            title={t('appmenu.close')}
            aria-label={t('appmenu.close')}
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  )
}

// ── Menu data model ────────────────────────────────────────────────────────

type MenuItem =
  | { kind: 'action'; label: string; action: string; disabled?: boolean }
  | { kind: 'separator' }
  | { kind: 'submenu'; label: string; items: MenuItem[] }

interface MenuDef {
  id: string
  title: string
  items: MenuItem[]
}

function MenuList({ items, onClose }: { items: MenuItem[]; onClose: () => void }) {
  return (
    <>
      {items.map((it, i) => {
        if (it.kind === 'separator') return <div key={i} className="wm-sep" />
        if (it.kind === 'submenu') return <SubMenuItem key={i} item={it} onClose={onClose} />
        return (
          <div
            key={i}
            className={`wm-item${it.disabled ? ' wm-disabled' : ''}`}
            onClick={() => {
              if (!it.disabled) {
                dispatchMenuAction(it.action)
                onClose()
              }
            }}
          >
            <span>{it.label}</span>
          </div>
        )
      })}
    </>
  )
}

function SubMenuItem({
  item,
  onClose,
}: {
  item: Extract<MenuItem, { kind: 'submenu' }>
  onClose: () => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <div
      className="wm-item"
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onClick={() => setOpen((o) => !o)}
    >
      <span>{item.label}</span>
      <ChevronRight className="wm-caret" size={12} strokeWidth={2} aria-hidden />
      {open && (
        <div className="wm-flyout">
          <MenuList items={item.items} onClose={onClose} />
        </div>
      )}
    </div>
  )
}
