import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useFocusStore } from '../../store/focusStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import type { ProjectDoc, ProjectFolder, ExplorerSort } from '../../types'
import { useT } from '../../i18n'
import { getUserPrefs } from '../../lib/userPrefs'
import { useUiLayoutStore } from '../../store/uiLayoutStore'
import { useResizeDrag } from '../../lib/useResizeDrag'
import { useHelpStore } from '../../store/helpStore'
import { usePreferencesStore } from '../../store/preferencesStore'
import { docTypeIcon } from '../../lib/docIcons'
import { DOC_TYPE_COLOR } from '../../lib/docColors'
import { sanitizeFileName } from '../../lib/sanitize'
import RelGraphPanel from './RelGraphPanel'
import NewDocMenu from './NewDocMenu'
import { getCreatableDocTypes } from '../../plugins/registry'
import { getRegionAtPoint } from '../../store/regionStore'
import { useDeleteConfirmStore } from '../../store/deleteConfirmStore'
import { ChevronRight } from 'lucide-react'

// Per-type colour shown in the tree comes from the shared DOC_TYPE_COLOR map
// (see lib/docColors.ts) so it stays identical to the Relation Graph panel and
// the quick-create bar. The glyph itself comes from the shared DOC_TYPE_ICON map
// (lucide-react) so it is identical to the Welcome quick-create bar.

// Display order of built-in document types when sorting by "type".
// Plugin-registered types (unknown strings) sort after these.
const TYPE_ORDER = ['sheet', 'graph', 'sketch', 'molecule', 'canvas', 'flowviewer']

// The blank-area "New" submenu: one flat level, keyboard-driven.
// `NEW_SUBMENU_HOTKEY` opens the submenu (right-click → W); every entry below
// carries its own single-letter hotkey that works once the submenu is open.
// Wording uses the command-palette phrasing ("New Sheet", "New Flow", …) — the
// bare nouns (`menubar.sheet` etc.) belong to the menu bar / tabs. Plugin types
// missing from NEW_DOC_META fall back to the label the plugin registered.
const NEW_SUBMENU_HOTKEY = 'W'
const NEW_FOLDER_HOTKEY = 'F'
const NEW_DOC_META: Record<string, { key: string; hotkey?: string }> = {
  sheet: { key: 'palette.newSheet', hotkey: 'D' },
  graph: { key: 'palette.newGraph', hotkey: 'G' },
  sketch: { key: 'palette.newSketch', hotkey: 'S' },
  molecule: { key: 'palette.newMolecule', hotkey: 'M' },
  canvas: { key: 'palette.newCanvas', hotkey: 'C' },
  flowviewer: { key: 'palette.newFlow', hotkey: 'L' },
}

/** Reverse lookup: single-letter hotkey → document type (case-insensitive). */
function docTypeForHotkey(hotkey: string): string | null {
  const k = hotkey.toLowerCase()
  for (const [type, m] of Object.entries(NEW_DOC_META)) {
    if (m.hotkey && m.hotkey.toLowerCase() === k) return type
  }
  return null
}

// Keys offered in the sort popover (single button → reveals these options).
const SORT_KEYS: ExplorerSort['key'][] = ['manual', 'name', 'type', 'created']

type EditTarget = { id: string; kind: 'doc' | 'folder' } | null
type CtxTarget = { x: number; y: number; kind: 'doc' | 'folder' | 'blank'; id?: string } | null

// Platform-aware shortcut label helpers for the context-menu hints. Electron
// exposes `window.process.platform`; on web/HarmonyOS it is absent → fall back to
// Ctrl so the hints still read correctly.
const IS_MAC = (typeof window !== 'undefined' && (window as any).process?.platform === 'darwin') as boolean
const MOD = IS_MAC ? '⌘' : 'Ctrl'
function sc(key: string, shift = false): string {
  return IS_MAC ? `${MOD}${shift ? '⇧' : ''}${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`
}

// Characters illegal in filenames on common platforms. We reject the whole set
// (Windows forbids all of these; macOS/Linux only forbid `/` and NUL) so doc /
// folder names stay portable and safe to serialize. Also strips control chars.
// A context-menu row that renders its label on the left and an optional keyboard
// shortcut hint on the right (aligned via flex in the CSS).
//
// Submenus open on hover by default. Pass `submenuOpen` + `onSubmenuOpenChange`
// to control them from the outside (needed for the "New" hotkey W): while the
// submenu was opened by keyboard we ignore mouse-leave, so moving the pointer
// away does not yank it shut from under the user.
function CtxItem({
  label,
  shortcut,
  onClick,
  disabled,
  danger,
  submenu,
  submenuOpen,
  onSubmenuOpenChange,
}: {
  label: ReactNode
  shortcut?: string
  onClick?: () => void
  disabled?: boolean
  danger?: boolean
  submenu?: ReactNode
  submenuOpen?: boolean
  onSubmenuOpenChange?: (open: boolean) => void
}) {
  const [localOpen, setLocalOpen] = useState(false)
  const controlled = submenuOpen !== undefined
  const open = controlled ? !!submenuOpen : localOpen
  const setOpen = controlled ? (onSubmenuOpenChange ?? (() => {})) : setLocalOpen
  // Only let a *mouse* leave close the submenu.
  const viaMouse = useRef(false)
  const hasSub = !!submenu
  return (
    <div
      className="ctx-item-wrap"
      onMouseEnter={() => {
        if (!hasSub) return
        viaMouse.current = true
        setOpen(true)
      }}
      onMouseLeave={() => {
        if (!hasSub || !viaMouse.current) return
        viaMouse.current = false
        setOpen(false)
      }}
    >
      <button
        className={`ctx-item${danger ? ' ctx-danger' : ''}`}
        disabled={disabled}
        onClick={onClick}
      >
        <span className="ctx-label">{label}</span>
        {(shortcut || hasSub) && (
          <span className="ctx-trail">
            {shortcut && <span className="ctx-shortcut">{shortcut}</span>}
            {hasSub && <span className="ctx-chevron"><ChevronRight size={12} /></span>}
          </span>
        )}
      </button>
      {hasSub && open && <div className="ctx-submenu">{submenu}</div>}
    </div>
  )
}

export default function ProjectExplorer() {
  const t = useT()
  const isMobile = useResponsiveStore((s) => s.isMobile)
  const isPhoneWeb = useResponsiveStore((s) => s.isPhoneWeb)
  const docs = useProjectStore((s) => s.docs)
  const folders = useProjectStore((s) => s.folders)
  const rootOrder = useProjectStore((s) => s.rootOrder)
  const explorerSort = useProjectStore((s) => s.explorerSort)
  const setExplorerSort = useProjectStore((s) => s.setExplorerSort)
  const addFolder = useProjectStore((s) => s.addFolder)
  const removeDoc = useProjectStore((s) => s.removeDoc)
  const removeFolder = useProjectStore((s) => s.removeFolder)
  const renameDoc = useProjectStore((s) => s.renameDoc)
  const renameFolder = useProjectStore((s) => s.renameFolder)
  const renameNodes = useProjectStore((s) => s.renameNodes)
  const moveNode = useProjectStore((s) => s.moveNode)
  const moveNodes = useProjectStore((s) => s.moveNodes)
  const clipboard = useProjectStore((s) => s.clipboard)
  const clipboardStyle = useProjectStore((s) => s.clipboardStyle)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const closeDoc = useWorkspaceStore((s) => s.closeDoc)
  const panes = useWorkspaceStore((s) => s.panes)

  const [editing, setEditing] = useState<EditTarget>(null)
  const [draft, setDraft] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const [ctx, setCtx] = useState<CtxTarget>(null)
  // Whether the blank-area "New" submenu is open. Lifted out of CtxItem so the
  // W hotkey (and the per-entry hotkeys) can drive it from the keydown handler.
  const [newSubOpen, setNewSubOpen] = useState(false)
  // "Move to folder" popover (opened by the M shortcut when a selection exists).
  const [moveMenu, setMoveMenu] = useState<{ x: number; y: number } | null>(null)
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null)
  // Multi-selection of tree rows (docs + folders) for batch rename / move.
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const anchorRef = useRef<string | null>(null)
  // Ctrl/Cmd+F2 batch-rename dialog state.
  const [batchRename, setBatchRename] = useState<{ ids: string[] } | null>(null)
  const [baseName, setBaseName] = useState('')
  const [startNum, setStartNum] = useState(1)
  const dragSrcRef = useRef<{ id: string } | null>(null)
  const [dropFolderId, setDropFolderId] = useState<string | null>(null)
  /** Drop highlight for the synthetic non-collapsible "Main" root container. */
  const [dropMain, setDropMain] = useState(false)
  const [sortMenu, setSortMenu] = useState(false)
  const sortBtnRef = useRef<HTMLButtonElement>(null)
  const [sortPopPos, setSortPopPos] = useState<{ left: number; top: number } | null>(null)
  // Toggles the sort popover and anchors it to the sort button via its viewport
  // rect (position:fixed). Mirrors the ctx menu so it isn't clipped by the
  // bottombar's overflow on mobile.
  const toggleSortMenu = (e: React.MouseEvent) => {
    e.stopPropagation()
    const next = !sortMenu
    if (next) {
      const btn = sortBtnRef.current
      if (btn) {
        const r = btn.getBoundingClientRect()
        setSortPopPos({ left: r.left, top: r.bottom + 4 })
      }
    } else {
      setSortPopPos(null)
    }
    setSortMenu(next)
  }
  // Keep the popover glued to the button while open (window scroll/resize).
  useEffect(() => {
    if (!sortMenu) return
    const update = () => {
      const btn = sortBtnRef.current
      if (!btn) return
      const r = btn.getBoundingClientRect()
      setSortPopPos({ left: r.left, top: r.bottom + 4 })
    }
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
    }
  }, [sortMenu])
  const [revealId, setRevealId] = useState<string | null>(null)
  const revealTimer = useRef<number | null>(null)
  // Cursor position for the Shift+A "New document" menu. null = menu closed.
  const [newDocMenu, setNewDocMenu] = useState<{ x: number; y: number; folderId?: string | null } | null>(null)
  // Keyboard-navigation cursor (single highlighted row). Arrow keys move it and
  // Enter opens the underlying doc / toggles the folder. Reuses the `.selected`
  // highlight so it reads like the active selection.
  const [activeId, setActiveId] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // Rubber-band (marquee) selection overlay rect + the clip box (the tree's own
  // viewport rect, captured at drag start) so the visual never bleeds outside
  // the Project Explorer even though the overlay is position:fixed.
  const [marquee, setMarquee] = useState<{ left: number; top: number; width: number; height: number; clip: DOMRect } | null>(null)
  const marqueeRef = useRef<{ startX: number; startY: number; additive: boolean; base: Set<string>; clip: DOMRect } | null>(null)

  const activeFolder = activeFolderId && folders[activeFolderId] ? activeFolderId : null

  // ── Helpers ──
  const containerOf = (id: string): string | null => {
    for (const f of Object.values(folders)) if (f.childOrder.includes(id)) return f.id
    return null
  }
  const isDocOpen = (docId: string) => panes.some((p) => p.tabs.some((tab) => tab.docId === docId))

  // Whether manual drag-reorder is active (disabled when an auto-sort is on).
  const manual = explorerSort.key === 'manual'
  // True only when every folder is currently expanded (drives the collapse/expand-all button label).
  const allExpanded = Object.keys(folders).length > 0 && Object.keys(folders).every((id) => !collapsed.has(id))

  /**
   * Reorder a container's `childOrder` for display. Folders are always pinned
   * above documents; within each group the chosen sort key applies. For
   * `manual`, the stored order is respected (drag-reorder enabled) and the
   * direction toggle is ignored. Other keys use locale-aware comparison.
   */
  const sortChildren = (childOrder: string[]): string[] => {
    const { key, dir } = explorerSort
    const sign = dir === 'desc' ? -1 : 1
    const folderIds: string[] = []
    const docIds: string[] = []
    for (const cid of childOrder) {
      if (folders[cid]) folderIds.push(cid)
      else if (docs[cid]) docIds.push(cid)
    }
    // Folders: manual → stored order; otherwise alphabetical by name.
    const sortedFolders =
      key === 'manual'
        ? folderIds
        : [...folderIds].sort((a, b) => sign * folders[a].name.localeCompare(folders[b].name, undefined, { numeric: true, sensitivity: 'base' }))
    let sortedDocs: string[]
    if (key === 'manual') {
      sortedDocs = docIds
    } else if (key === 'name') {
      sortedDocs = [...docIds].sort((a, b) => sign * docs[a].name.localeCompare(docs[b].name, undefined, { numeric: true, sensitivity: 'base' }))
    } else if (key === 'type') {
      sortedDocs = [...docIds].sort((a, b) => {
        const ia = TYPE_ORDER.indexOf(docs[a].type)
        const ib = TYPE_ORDER.indexOf(docs[b].type)
        const ra = ia === -1 ? TYPE_ORDER.length : ia
        const rb = ib === -1 ? TYPE_ORDER.length : ib
        if (ra !== rb) return sign * (ra - rb)
        return sign * docs[a].name.localeCompare(docs[b].name, undefined, { numeric: true, sensitivity: 'base' })
      })
    } else {
      // created
      sortedDocs = [...docIds].sort((a, b) => sign * ((docs[a].createdAt ?? 0) - (docs[b].createdAt ?? 0)))
    }
    return [...sortedFolders, ...sortedDocs]
  }

  /**
   * Bake the current on-screen order into the stored order and switch to
   * "manual" sort. Called when the user drags while an auto-sort is active so
   * drag-reorder works from any sort mode without the list visibly jumping
   * (the manual baseline is exactly what was on screen).
   */
  const ensureManualOrder = () => {
    if (manual) return
    const st = useProjectStore.getState()
    const nextFolders = { ...st.folders }
    for (const fid of Object.keys(nextFolders)) {
      nextFolders[fid] = { ...nextFolders[fid], childOrder: sortChildren(nextFolders[fid].childOrder) }
    }
    useProjectStore.setState({ rootOrder: sortChildren(st.rootOrder), folders: nextFolders, structureDirty: true })
    setExplorerSort({ key: 'manual', dir: 'asc' })
  }

  const startRename = (kind: 'doc' | 'folder', id: string, name: string) => {
    setEditing({ id, kind })
    setDraft(name)
    setCtx(null)
  }
  const commitRename = () => {
    if (!editing) return
    const name = sanitizeFileName(draft.trim())
    if (name) {
      if (editing.kind === 'doc') renameDoc(editing.id, name)
      else renameFolder(editing.id, name)
    }
    setEditing(null)
  }

  /** Flat, display-ordered list of every visible node id (folders + docs),
   *  respecting the current sort and skipping the children of collapsed
   *  folders. Used to compute range selections and batch-rename order. */
  const flattenVisible = (): string[] => {
    const out: string[] = []
    const walk = (ids: string[]) => {
      for (const id of sortChildren(ids)) {
        out.push(id)
        const f = folders[id]
        if (f && !collapsed.has(id)) walk(f.childOrder)
      }
    }
    walk(rootOrder)
    return out
  }

  /** Click handler implementing plain / Ctrl-Cmd / Shift selection on a row. */
  const handleSelect = (id: string, e: React.MouseEvent) => {
    if (e.ctrlKey || e.metaKey) {
      setSelected((s) => {
        const n = new Set(s)
        if (n.has(id)) n.delete(id)
        else n.add(id)
        return n
      })
      anchorRef.current = id
    } else if (e.shiftKey && anchorRef.current) {
      const flat = flattenVisible()
      const a = flat.indexOf(anchorRef.current)
      const b = flat.indexOf(id)
      if (a !== -1 && b !== -1) {
        const [lo, hi] = a < b ? [a, b] : [b, a]
        setSelected(new Set(flat.slice(lo, hi + 1)))
      }
    } else {
      setSelected(new Set([id]))
      anchorRef.current = id
    }
    // Keep the keyboard cursor in sync with the click and focus the tree so that
    // subsequent arrow-key navigation works without an extra click.
    setActiveId(id)
    if (!editing) listRef.current?.focus()
  }

  /** Scroll the row for `id` into view within the tree list. */
  const scrollNodeIntoView = (id: string) => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }

  /** Move the tree cursor / selection to a freshly created document: select it,
   *  set the keyboard cursor, expand its parent folder if any, and scroll it into
   *  view. Wired to the Project Explorer's own "New document" menu so the cursor
   *  follows the document that was just created. */
  const selectDocInTree = (docId: string) => {
    const doc = useProjectStore.getState().docs[docId]
    if (!doc) return
    const fid = doc.folderId
    if (fid) {
      setCollapsed((s) => {
        const n = new Set(s)
        n.delete(fid)
        return n
      })
      setActiveFolderId(fid)
    }
    setSelected(new Set([docId]))
    setActiveId(docId)
    anchorRef.current = docId
    requestAnimationFrame(() => scrollNodeIntoView(docId))
  }

  /** Rubber-band (marquee) selection: press the left mouse button on empty space
   *  in the tree and drag to draw a selection rectangle. Every visible row whose
   *  box intersects the rectangle is selected. Plain drag replaces the selection;
   *  Ctrl/Cmd+drag adds to it. A click (no drag) on empty space clears the
   *  selection. A drag that starts on a row is ignored so row clicks and native
   *  drag-reorder keep working. Listeners live on `window` for the duration of
   *  the drag so the gesture keeps tracking even when the pointer leaves the
   *  panel. */
  const onListMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || editing) return
    const targetEl = e.target as HTMLElement
    if (targetEl.closest('.explorer-row') || targetEl.closest('.explorer-rename')) return
    const list = listRef.current
    if (!list) return
    e.preventDefault()
    const additive = e.ctrlKey || e.metaKey
    const clip = list.getBoundingClientRect()
    const m = {
      startX: e.clientX,
      startY: e.clientY,
      additive,
      base: additive ? new Set(selected) : new Set<string>(),
      clip,
    }
    marqueeRef.current = m
    setMarquee({ left: e.clientX, top: e.clientY, width: 0, height: 0, clip })
    const onMove = (ev: MouseEvent) => {
      const mm = marqueeRef.current
      if (!mm) return
      const left = Math.min(mm.startX, ev.clientX)
      const top = Math.min(mm.startY, ev.clientY)
      const right = Math.max(mm.startX, ev.clientX)
      const bottom = Math.max(mm.startY, ev.clientY)
      setMarquee({ left, top, width: right - left, height: bottom - top, clip: mm.clip })
      const ids: string[] = []
      list.querySelectorAll<HTMLElement>('[data-node-id]').forEach((el) => {
        const r = el.getBoundingClientRect()
        if (r.right > left && r.left < right && r.bottom > top && r.top < bottom) {
          const id = el.getAttribute('data-node-id')
          if (id) ids.push(id)
        }
      })
      setSelected(new Set([...mm.base, ...ids]))
      if (ids.length) {
        setActiveId(ids[ids.length - 1])
        anchorRef.current = ids[ids.length - 1]
      }
    }
    const onUp = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
      marqueeRef.current = null
      setMarquee(null)
      const moved = Math.abs(ev.clientX - m.startX) > 3 || Math.abs(ev.clientY - m.startY) > 3
      // A click on empty space (no drag) clears the selection unless we were
      // adding (Ctrl/Cmd held), in which case the previous selection is kept.
      if (!moved && !m.additive) {
        setSelected(new Set())
        setActiveId(null)
      }
      // Refocus the tree so arrow-key navigation resumes after the marquee.
      listRef.current?.focus()
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  // Any user-initiated "New" entry point (Explorer New menu, MenuBar quick-create
  // bar, File > New) stashes the new doc id in projectStore.pendingSelectDocId.
  // Consume it here to move the tree cursor onto that doc, then clear the signal.
  const pendingSelectDocId = useProjectStore((s) => s.pendingSelectDocId)
  useEffect(() => {
    if (pendingSelectDocId) {
      selectDocInTree(pendingSelectDocId)
      useProjectStore.getState().clearPendingSelectDoc()
    }
  }, [pendingSelectDocId])

  /** Arrow-key / Enter navigation over the visible tree rows.
   *  Fires only while focus is inside the explorer tree (the list container is
   *  focusable and owns this handler). Interactive children (inputs, buttons)
   *  keep their native behaviour. */
  const handleTreeKeyDown = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement | null)?.tagName
    if (tag === 'INPUT' || tag === 'TEXTAREA') return
    if ((tag === 'BUTTON' || tag === 'A') && (e.key === 'Enter' || e.key === ' ')) return
    const flat = flattenVisible()
    if (flat.length === 0) return
    const isFolder = (id: string) => !!folders[id]
    const isCollapsed = (id: string) => collapsed.has(id)
    const cur = activeId ?? (selected.size === 1 ? [...selected][0] : null)
    const idx = cur ? flat.indexOf(cur) : -1
    const moveTo = (id: string) => {
      setActiveId(id)
      setSelected(new Set([id]))
      anchorRef.current = id
      scrollNodeIntoView(id)
    }
    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault()
        moveTo(flat[Math.min(flat.length - 1, idx < 0 ? 0 : idx + 1)])
        break
      case 'ArrowUp':
        e.preventDefault()
        moveTo(flat[Math.max(0, idx < 0 ? 0 : idx - 1)])
        break
      case 'Home':
        e.preventDefault()
        moveTo(flat[0])
        break
      case 'End':
        e.preventDefault()
        moveTo(flat[flat.length - 1])
        break
      case 'ArrowRight':
        e.preventDefault()
        if (cur && isFolder(cur) && isCollapsed(cur)) {
          setCollapsed((s) => {
            const n = new Set(s)
            n.delete(cur)
            return n
          })
        } else if (cur && isFolder(cur) && !isCollapsed(cur)) {
          const child = sortChildren(folders[cur].childOrder)[0]
          if (child) moveTo(child)
        }
        break
      case 'ArrowLeft':
        e.preventDefault()
        if (cur && isFolder(cur) && !isCollapsed(cur)) {
          setCollapsed((s) => new Set(s).add(cur))
        } else if (cur) {
          const parent = containerOf(cur)
          if (parent && parent !== cur) moveTo(parent)
        }
        break
      case 'Enter': {
        e.preventDefault()
        const id = activeId ?? (selected.size === 1 ? [...selected][0] : null)
        if (!id) return
        if (isFolder(id)) {
          setCollapsed((s) => {
            const n = new Set(s)
            if (n.has(id)) n.delete(id)
            else n.add(id)
            return n
          })
        } else if (docs[id]) {
          openDoc(docs[id])
        }
        break
      }
    }
  }

  /** Open the batch-rename dialog for the current ordered selection. */
  const openBatchRename = () => {
    const ids = flattenVisible().filter((id) => selected.has(id))
    if (ids.length < 1) return
    const first = ids[0]
    const nm = docs[first]?.name ?? folders[first]?.name ?? ''
    // Seed the base name by stripping a trailing number from the first item.
    const base = nm.replace(/\s*\d+\s*$/, '').trim() || nm || 'Item'
    setBaseName(base)
    setStartNum(1)
    setBatchRename({ ids })
  }

  const confirmBatchRename = () => {
    if (!batchRename) return
    const base = sanitizeFileName(baseName.trim()) || 'Item'
    const start = Number.isFinite(startNum) ? Math.max(0, Math.floor(startNum)) : 1
    renameNodes(batchRename.ids, (_id, i) => `${base} ${start + i}`)
    setBatchRename(null)
    setSelected(new Set())
  }

  const handleDeleteDoc = (doc: ProjectDoc) => {
    setCtx(null)
    if (getUserPrefs().skipDeleteConfirm) {
      removeDoc(doc.id)
      return
    }
    useDeleteConfirmStore.getState().request({
      title: t('confirm.deleteTitle'),
      message: `${t('confirm.deleteBody')}\n\n${doc.name}`,
      onConfirm: () => removeDoc(doc.id),
    })
  }
  const handleDeleteFolder = (folder: ProjectFolder) => {
    setCtx(null)
    useDeleteConfirmStore.getState().request({
      title: t('confirm.deleteFolderTitle'),
      message: `${t('confirm.deleteFolderBody')}\n\n${folder.name}`,
      onConfirm: () => {
        removeFolder(folder.id)
        if (activeFolder === folder.id) setActiveFolderId(null)
      },
    })
  }

  /** Select every currently-visible tree node (folders + docs) — mirrors the
   *  focus-aware "Select All" routed from Cmd/Ctrl+A. */
  const selectAllVisible = () => {
    setCtx(null)
    setSelected(new Set(flattenVisible()))
  }

  /** Copy the right-clicked node (doc or folder subtree) into the clipboard. */
  const handleCopy = (id: string) => {
    setCtx(null)
    useProjectStore.getState().copyDoc(id)
  }

  /** Paste the clipboard as a clone into the right-clicked container. */
  const handlePaste = (targetFolderId: string | null) => {
    setCtx(null)
    useProjectStore.getState().pasteDoc(targetFolderId)
  }

  /** Create a new document of `type` inside the active folder (blank-area
   *  "New" submenu), then open it and move the PE cursor to it. */
  const createDocInActive = (type: string) => {
    setCtx(null)
    const doc = useProjectStore.getState().addDoc(type, undefined, activeFolder ?? undefined)
    useWorkspaceStore.getState().openDoc(doc)
    useProjectStore.getState().requestSelectDoc(doc.id)
  }

  /** Create a new folder inside the active folder and move the PE cursor to it. */
  const createFolderInActive = () => {
    setCtx(null)
    const folder = useProjectStore.getState().addFolder(activeFolder ?? null)
    useProjectStore.getState().requestSelectDoc(folder.id)
  }

  /** Label for a flat "New <type>" entry. Falls back to the plugin-registered
   *  label when no i18n key is mapped (t() returns the key itself on a miss). */
  const newDocLabel = (type: string, fallback: string) => {
    const m = NEW_DOC_META[type]
    if (!m) return fallback
    const lbl = t(m.key)
    return lbl === m.key ? fallback : lbl
  }

  /** Hotkey hint for a flat "New <type>" entry (`undefined` → none shown). */
  const newDocHotkey = (type: string): string | undefined => NEW_DOC_META[type]?.hotkey

  // A freshly opened menu always starts with the "New" submenu closed.
  useEffect(() => {
    if (!ctx) setNewSubOpen(false)
  }, [ctx])

  // Keep the latest action callbacks / live state reachable from the keydown
  // handler without re-registering the window listener on every render.
  const peActions = useRef({
    startRename,
    closeDoc,
    isDocOpen,
    handleDeleteDoc,
    handleDeleteFolder,
    handleCopy,
    handlePaste,
    selectAllVisible,
    activeFolder,
    clipboardStyle,
    // blank-area "New" submenu
    newSubOpen,
    setNewSubOpen,
    createDocInActive,
    createFolderInActive,
  })
  peActions.current = {
    startRename,
    closeDoc,
    isDocOpen,
    handleDeleteDoc,
    handleDeleteFolder,
    handleCopy,
    handlePaste,
    selectAllVisible,
    activeFolder,
    clipboardStyle,
    newSubOpen,
    setNewSubOpen,
    createDocInActive,
    createFolderInActive,
  }

  // Keyboard shortcuts for the open context menu. Registered on `window` in the
  // CAPTURE phase so it fires before App.tsx's global capture-phase handler; we
  // then stopImmediatePropagation() on handled keys so X / Cmd+A / Cmd+W are not
  // also acted on by the global (region-routed) handlers. The listener only
  // exists while `ctx` is open, so the shortcuts are scoped to the menu.
  useEffect(() => {
    if (!ctx) return
    const onKey = (e: KeyboardEvent) => {
      const a = peActions.current
      const mod = e.metaKey || e.ctrlKey
      const shift = e.shiftKey
      const key = e.key.toLowerCase()
      const target = ctx
      const stop = () => {
        e.preventDefault()
        e.stopImmediatePropagation()
      }
      // F2 — rename (doc / folder)
      if (e.key === 'F2') {
        if (target.kind === 'doc' && target.id) {
          const d = useProjectStore.getState().docs[target.id]
          if (d) { stop(); a.startRename('doc', d.id, d.name) }
        } else if (target.kind === 'folder' && target.id) {
          const f = useProjectStore.getState().folders[target.id]
          if (f) { stop(); a.startRename('folder', f.id, f.name) }
        }
        return
      }
      // Escape — dismiss the menu
      if (e.key === 'Escape') { stop(); setCtx(null); return }
      // ── Blank-area "New" submenu hotkeys ──────────────────────────────
      // W toggles the submenu; once it is open, F = folder and
      // D/G/S/M/C/L create the corresponding document. All are bare keys
      // (no modifier) so they never collide with Cmd+C / Cmd+V / Cmd+W above.
      if (target.kind === 'blank' && !mod && !shift) {
        if (key === NEW_SUBMENU_HOTKEY.toLowerCase()) {
          stop(); a.setNewSubOpen(!a.newSubOpen)
          return
        }
        if (a.newSubOpen) {
          if (key === NEW_FOLDER_HOTKEY.toLowerCase()) {
            stop(); a.createFolderInActive()
            return
          }
          const type = docTypeForHotkey(key)
          if (type) { stop(); a.createDocInActive(type); return }
        }
      }
      // Cmd/Ctrl+W — close the tab of the right-clicked (open) doc
      if (mod && !shift && key === 'w') {
        if (target.kind === 'doc' && target.id && a.isDocOpen(target.id)) {
          stop(); a.closeDoc(target.id)
        }
        return
      }
      // X — delete the right-clicked doc / folder (no modifier)
      if (!mod && !shift && key === 'x') {
        if (target.kind === 'doc' && target.id) {
          const d = useProjectStore.getState().docs[target.id]
          if (d) { stop(); a.handleDeleteDoc(d) }
        } else if (target.kind === 'folder' && target.id) {
          const f = useProjectStore.getState().folders[target.id]
          if (f) { stop(); a.handleDeleteFolder(f) }
        }
        return
      }
      // Cmd/Ctrl+C — copy the right-clicked doc / folder
      if (mod && !shift && key === 'c') {
        if ((target.kind === 'doc' || target.kind === 'folder') && target.id) {
          stop(); a.handleCopy(target.id)
        }
        return
      }
      // Cmd/Ctrl+V — paste into the right-clicked container
      if (mod && !shift && key === 'v') {
        if (target.kind === 'doc' && target.id) {
          stop(); a.handlePaste(useProjectStore.getState().docs[target.id]?.folderId ?? null)
        } else if (target.kind === 'folder' && target.id) {
          stop(); a.handlePaste(target.id)
        } else if (target.kind === 'blank') {
          stop(); a.handlePaste(a.activeFolder)
        }
        return
      }
      // Cmd/Ctrl+Shift+C — copy style (graph docs only)
      if (mod && shift && key === 'c') {
        if (target.kind === 'doc' && target.id) {
          const d = useProjectStore.getState().docs[target.id]
          if (d?.type === 'graph') { stop(); useProjectStore.getState().copyStyle(target.id) }
        }
        return
      }
      // Cmd/Ctrl+Shift+V — paste style (graph docs only, when a style is held)
      if (mod && shift && key === 'v') {
        if (target.kind === 'doc' && target.id) {
          const d = useProjectStore.getState().docs[target.id]
          if (d?.type === 'graph' && a.clipboardStyle) { stop(); useProjectStore.getState().pasteStyle(target.id) }
        }
        return
      }
      // Cmd/Ctrl+A — select all visible docs
      if (mod && !shift && key === 'a') {
        stop(); a.selectAllVisible()
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true } as EventListenerOptions)
  }, [ctx])

  /** The doc id of the currently focused editor tab (across all panes). */
  const getActiveDocId = (): string | null => {
    const w = useWorkspaceStore.getState()
    const pane = w.panes.find((p) => p.id === w.activePaneId) ?? w.panes[0]
    if (!pane) return null
    const tab = pane.tabs.find((t) => t.id === pane.activeTabId)
    return tab?.docId ?? null
  }

  /** Reveal the open document in the tree: expand its ancestor folders, mark it
   *  as the active folder, flash a highlight, and scroll it into view. */
  const handleShowCurrent = () => {
    const wid = getActiveDocId()
    if (!wid || !docs[wid]) return
    const folderId = docs[wid].folderId
    setCollapsed((s) => {
      const n = new Set(s)
      let cur = folderId ? folders[folderId] : null
      while (cur) {
        n.delete(cur.id)
        cur = cur.parentId ? folders[cur.parentId] : null
      }
      return n
    })
    if (folderId) setActiveFolderId(folderId)
    setRevealId(wid)
    if (revealTimer.current) window.clearTimeout(revealTimer.current)
    revealTimer.current = window.setTimeout(() => setRevealId(null), 1500)
  }

  /** Toggle every folder between fully expanded and fully collapsed. */
  const handleToggleAll = () => {
    const ids = Object.keys(folders)
    if (ids.length === 0) return
    setCollapsed((s) => {
      const allExpanded = ids.every((id) => !s.has(id))
      return allExpanded ? new Set(ids) : new Set<string>()
    })
  }

  // Focus the rename input when an inline rename begins.
  useEffect(() => {
    if (editing && renameInputRef.current) {
      renameInputRef.current.focus()
      renameInputRef.current.select()
    }
  }, [editing])

  // Close the context menu on any outside click.
  useEffect(() => {
    if (!ctx) return
    const close = () => {
      setCtx(null)
    }
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [ctx])

  // Close the sort popover on any outside click.
  useEffect(() => {
    if (!sortMenu) return
    const close = () => setSortMenu(false)
    window.addEventListener('click', close)
    return () => window.removeEventListener('click', close)
  }, [sortMenu])

  // After "show current file" reveals a doc, scroll its row into view (runs
  // after the ancestor folders have been expanded and the row mounted).
  useEffect(() => {
    if (!revealId) return
    const el = document.querySelector(`[data-doc-id="${revealId}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [revealId])

  // Shift+A inside the Project Explorer (or its nested Relation Graph panel)
  // opens a "New document" menu anchored at the cursor. The canvas viewer owns
  // Shift+A for its own "Add" menu, so we only act when the cursor is currently
  // over the explorer or the relation graph (hit-tested against the live cursor
  // position, not the last clicked region), and bail out otherwise so it never
  // collides with the canvas shortcut.
  // KeyboardEvent has no cursor coords, so we remember the last pointer position
  // from a mousemove listener for both the region hit-test and the menu anchor.
  const pointerRef = useRef({ x: 0, y: 0 })
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY }
    }
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.metaKey || e.ctrlKey) return
      if (e.key !== 'A' && e.key !== 'a') return
      // Route on the region under the *cursor right now*, so hovering the
      // explorer (without clicking) after working in the canvas resolves here
      // instead of wrongly staying 'canvas'.
      const r = getRegionAtPoint(pointerRef.current.x, pointerRef.current.y)
      if (r !== 'projectExplorer' && r !== 'relGraph') return
      e.preventDefault()
      setNewDocMenu({ x: pointerRef.current.x, y: pointerRef.current.y })
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  // Ctrl/Cmd+F2 → batch rename the current selection; M → move the selection
  // into the active folder (root if none). Both are routed on the region under
  // the cursor so they never collide with canvas / viewer shortcuts, and are
  // ignored while typing in an input or while a rename field is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ae = document.activeElement as HTMLElement | null
      const typing = !!ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)
      if (typing) return
      if (editing) return
      // F2 — rename the single selected node (doc or folder). Mirrors the
      // right-click-menu F2 but works without opening the menu first. Fires only
      // when keyboard focus is within the Project Explorer tree (listRef), so it
      // never collides with the canvas Outliner's own F2 (Canvas.tsx) when focus
      // is there. Selection-driven, per "在选中文档的时候按F2".
      if (e.key === 'F2' && !e.ctrlKey && !e.metaKey) {
        if (selected.size === 1 && listRef.current?.contains(e.target as Node | null)) {
          const id = [...selected][0]
          const st = useProjectStore.getState()
          const d = st.docs[id]
          const f = st.folders[id]
          if (d) { e.preventDefault(); startRename('doc', d.id, d.name); return }
          if (f) { e.preventDefault(); startRename('folder', f.id, f.name); return }
        }
        return
      }

      const inExplorer = (() => {
        const r = getRegionAtPoint(pointerRef.current.x, pointerRef.current.y)
        return r === 'projectExplorer' || r === 'relGraph'
      })()
      if (!inExplorer) return

      // Ctrl/Cmd+F2 — batched rename of the selection.
      if ((e.ctrlKey || e.metaKey) && e.key === 'F2') {
        if (selected.size >= 1) {
          e.preventDefault()
          openBatchRename()
        }
        return
      }

      // M — open the "Move to folder" picker for the current selection. The
      // picker lists every valid destination (folders that aren't part of the
      // selection or its descendants), plus "Out of all folders" (→ root) and
      // "New folder" (create one, then drop the selection into it).
      if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'm' || e.key === 'M')) {
        if (ctx) return
        if (selected.size >= 1) {
          e.preventDefault()
          const list = listRef.current
          const firstSel = [...selected][0]
          const row = firstSel ? list?.querySelector<HTMLElement>(`[data-node-id="${firstSel}"]`) : null
          const rect = row ? row.getBoundingClientRect() : list?.getBoundingClientRect()
          if (rect) {
            const x = Math.min(rect.left + 8, window.innerWidth - 260)
            const y = Math.min(rect.bottom + 4, window.innerHeight - 320)
            setMoveMenu({ x, y })
          }
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selected, activeFolder, editing, ctx])

  // Escape dismisses the "Move to folder" picker.
  useEffect(() => {
    if (!moveMenu) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        setMoveMenu(null)
      }
    }
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true } as EventListenerOptions)
  }, [moveMenu])

  // X — delete the current Project Explorer selection with a cursor popup.
  useEffect(() => {
    const onDelete = () => {
      if (editing) return
      if (batchRename) return
      if (selected.size === 0) return
      const ids = [...selected]
      if (getUserPrefs().skipDeleteConfirm) {
        const st = useProjectStore.getState()
        for (const id of ids) {
          if (st.docs[id]) st.removeDoc(id)
          else if (st.folders[id]) {
            st.removeFolder(id)
            if (activeFolder === id) setActiveFolderId(null)
          }
        }
        setSelected(new Set())
        return
      }
      const names = ids
        .map((id) => docs[id]?.name ?? folders[id]?.name ?? '')
        .filter(Boolean)
      const title = t('confirm.deleteTitle')
      const message =
        names.length === 1
          ? `${t('confirm.deleteBody')}\n\n${names[0]}`
          : t('confirm.deleteItemsBody').replace('{count}', String(names.length))
      useDeleteConfirmStore.getState().request({
        title,
        message,
        onConfirm: () => {
          const st = useProjectStore.getState()
          for (const id of ids) {
            if (st.docs[id]) st.removeDoc(id)
            else if (st.folders[id]) {
              st.removeFolder(id)
              if (activeFolder === id) setActiveFolderId(null)
            }
          }
          setSelected(new Set())
        },
      })
    }
    window.addEventListener('ctt:delete-explorer-selected', onDelete)
    // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx): select every
    // visible node in the tree — folders and documents alike.
    const onSelectAll = () => setSelected(new Set(flattenVisible()))
    window.addEventListener('ctt:select-all-explorer', onSelectAll)
    return () => {
      window.removeEventListener('ctt:delete-explorer-selected', onDelete)
      window.removeEventListener('ctt:select-all-explorer', onSelectAll)
    }
  }, [selected, activeFolder, editing, batchRename, docs, folders, t])

  // ── Recursive tree rendering ──
  const renderNode = (nodeId: string, depth: number): React.ReactNode => {
    const folder = folders[nodeId]
    if (folder) return renderFolder(folder, depth)
    const doc = docs[nodeId]
    if (doc) return renderDoc(doc, depth)
    return null
  }

  const renderFolder = (folder: ProjectFolder, depth: number) => {
    const open = !collapsed.has(folder.id)
    const isActive = activeFolder === folder.id
    const isDrop = dropFolderId === folder.id
    return (
      <div key={folder.id}>
        <div
          data-node-id={folder.id}
          className={`explorer-row${isActive ? ' active' : ''}${isDrop ? ' drop' : ''}${(selected.has(folder.id) || activeId === folder.id) ? ' selected' : ''}`}
          style={{ paddingLeft: 6 + depth * 12, fontWeight: 600, color: 'var(--text-primary)' }}
          draggable={editing?.id !== folder.id}
          onDragStart={(e) => {
            dragSrcRef.current = { id: folder.id }
            e.dataTransfer.effectAllowed = 'move'
          }}
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dragSrcRef.current?.id !== folder.id) setDropFolderId(folder.id)
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDropFolderId(null)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDropFolderId(null)
            if (dragSrcRef.current) {
              ensureManualOrder()
              // Dragging a row that belongs to a multi-selection moves the whole
              // marquee selection into the target folder; a lone drag moves only
              // the dragged node. moveNodes() guards against cycles and keeps
              // nested nodes travelling with their parent.
              const srcId = dragSrcRef.current.id
              if (selected.size > 1 && selected.has(srcId)) {
                moveNodes([...selected], folder.id)
              } else {
                moveNode(srcId, folder.id)
              }
            }
            dragSrcRef.current = null
          }}
          onDragEnd={() => {
            dragSrcRef.current = null
            setDropFolderId(null)
          }}
          onClick={(e) => {
            e.stopPropagation()
            handleSelect(folder.id, e)
            if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
              setActiveFolderId(isActive ? null : folder.id)
              setCollapsed((s) => {
                const n = new Set(s)
                if (n.has(folder.id)) n.delete(folder.id)
                else n.add(folder.id)
                return n
              })
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault()
            e.stopPropagation()
            setCtx({ x: e.clientX, y: e.clientY, kind: 'folder', id: folder.id })
          }}
          title={t('explorer.expandCollapseHint')}
        >
          <span
            style={{
              width: 16,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
              color: 'var(--text-secondary)',
            }}
          >
            <svg
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{
                transform: open ? 'rotate(90deg)' : 'rotate(0deg)',
                transition: 'transform 0.15s ease',
              }}
            >
              <path d="M9 6l6 6-6 6" />
            </svg>
          </span>
          {editing?.id === folder.id ? (
            <input
              ref={renameInputRef}
              className="explorer-rename"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              onBlur={commitRename}
              onKeyDown={(e) => {
                // Return focus to the tree container so arrow-key navigation
                // keeps working after the input unmounts (otherwise focus
                // falls to <body> and the keyboard cursor goes dead).
                if (e.key === 'Enter') { commitRename(); listRef.current?.focus() }
                else if (e.key === 'Escape') { setEditing(null); listRef.current?.focus() }
              }}
              style={{ flex: 1, minWidth: 0 }}
            />
          ) : (
            <span
              className="fill"
              style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
              onDoubleClick={(e) => {
                e.stopPropagation()
                startRename('folder', folder.id, folder.name)
              }}
              title={t('explorer.renameHint')}
            >
              {folder.name}
            </span>
          )}
          <button
            className="explorer-iconbtn"
            title={t('explorer.newSubfolder')}
            onClick={(e) => {
              e.stopPropagation()
              const child = addFolder(folder.id)
              setActiveFolderId(child.id)
              setCollapsed((s) => {
                const n = new Set(s)
                n.delete(folder.id)
                return n
              })
              startRename('folder', child.id, child.name)
            }}
          >
            ＋
          </button>
        </div>
        {open && sortChildren(folder.childOrder).map((cid) => renderNode(cid, depth + 1))}
      </div>
    )
  }

  const renderDoc = (doc: ProjectDoc, depth: number) => {
    return (
      <div
        key={doc.id}
        data-doc-id={doc.id}
        data-node-id={doc.id}
        className={`explorer-row${revealId === doc.id ? ' reveal' : ''}${(selected.has(doc.id) || activeId === doc.id) ? ' selected' : ''}`}
        style={{ paddingLeft: 6 + depth * 12 }}
        draggable={editing?.id !== doc.id}
        onDragStart={(e) => {
          dragSrcRef.current = { id: doc.id }
          e.dataTransfer.effectAllowed = 'move'
        }}
        onDragOver={(e) => {
          e.preventDefault()
          e.dataTransfer.dropEffect = 'move'
        }}
        onDrop={(e) => {
          e.preventDefault()
          if (dragSrcRef.current) {
            const container = containerOf(doc.id)
            // Compute the drop index from the visible order (matches the manual
            // baseline produced by ensureManualOrder), then reorder.
            const displayArr = container ? sortChildren(folders[container].childOrder) : sortChildren(rootOrder)
            const idx = displayArr.indexOf(doc.id)
            ensureManualOrder()
            moveNode(dragSrcRef.current.id, container, idx)
          }
          dragSrcRef.current = null
        }}
        onDragEnd={() => {
          dragSrcRef.current = null
        }}
        onClick={(e) => {
          if (e.detail === 2) return
          handleSelect(doc.id, e)
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey) openDoc(doc)
        }}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setCtx({ x: e.clientX, y: e.clientY, kind: 'doc', id: doc.id })
        }}
        title={t('explorer.openHint')}
      >
        {(() => {
          const TypeIcon = docTypeIcon(doc.type)
          return (
            <TypeIcon
              size={14}
              strokeWidth={2}
              color={DOC_TYPE_COLOR[doc.type] ?? 'var(--text-tertiary)'}
              style={{ flexShrink: 0 }}
              aria-hidden="true"
            >
              <title>{t(`menubar.${doc.type === 'flowviewer' ? 'flow' : doc.type}`)}</title>
            </TypeIcon>
          )
        })()}
        {editing?.id === doc.id ? (
          <input
            ref={renameInputRef}
            className="explorer-rename"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onBlur={commitRename}
            onKeyDown={(e) => {
              // Same focus-return as the folder rename input above: without it
              // arrow-key navigation dies after the input unmounts.
              if (e.key === 'Enter') { commitRename(); listRef.current?.focus() }
              else if (e.key === 'Escape') { setEditing(null); listRef.current?.focus() }
            }}
            style={{ flex: 1, minWidth: 0 }}
          />
        ) : (
          <span
            className="fill"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
            onDoubleClick={(e) => {
              e.stopPropagation()
              startRename('doc', doc.id, doc.name)
            }}
            title={t('explorer.renameHint')}
          >
            {doc.name}
          </span>
        )}
        {doc.modified && editing?.id !== doc.id && (
          <span style={{ color: 'var(--warning)', fontSize: 10 }}>●</span>
        )}
        <button
          className="explorer-iconbtn"
          title={t('explorer.delete')}
          onClick={(e) => {
            e.stopPropagation()
            handleDeleteDoc(doc)
          }}
        >
          ✕
        </button>
      </div>
    )
  }

  // ── Synthetic non-collapsible "Main" root folder ──
  // Every doc / folder at the true root (rootOrder) is rendered *inside* this
  // always-expanded, never-collapsible container, so the tree always has a single
  // visible root that holds the whole project. Dropping onto the Main header moves
  // the dragged node (or the whole marquee selection) to the real root. Main is
  // purely visual — it has no data-node-id and is not a real folder in the store,
  // so existing .ctt files keep their rootOrder untouched (backward-compatible).
  const renderMain = () => {
    const isDrop = dropMain
    return (
      <div key="__main_root__">
        <div
          className={`explorer-row explorer-main-row${isDrop ? ' drop' : ''}`}
          style={{ paddingLeft: 6, fontWeight: 700, color: 'var(--text-primary)', cursor: 'default' }}
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
            if (dragSrcRef.current) setDropMain(true)
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setDropMain(false)
          }}
          onDrop={(e) => {
            e.preventDefault()
            setDropMain(false)
            if (dragSrcRef.current) {
              ensureManualOrder()
              const srcId = dragSrcRef.current.id
              // Main == the real root. A multi-selection drag moves the whole
              // marquee; a lone drag moves just the dragged node.
              if (selected.size > 1 && selected.has(srcId)) {
                moveNodes([...selected], null)
              } else {
                moveNode(srcId, null)
              }
            }
            dragSrcRef.current = null
          }}
          title={t('explorer.mainRootHint')}
        >
          <span style={{ width: 14, display: 'inline-block', flexShrink: 0, color: 'var(--text-tertiary)' }}>
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
            </svg>
          </span>
          <span
            className="fill"
            style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
          >
            {t('explorer.mainRoot')}
          </span>
        </div>
        {sortChildren(rootOrder).map((id) => renderNode(id, 0))}
        {rootOrder.length === 0 && (
          <div style={{ padding: '4px 8px 4px 8px', fontSize: 12, color: 'var(--text-tertiary)' }}>
            {t('explorer.empty')}
          </div>
        )}
      </div>
    )
  }

  // Shared "move to folder" target list. Used by BOTH the M-shortcut picker
  // and the right-click "Move" submenu so the two stay identical: a folder
  // list (each entry = move into that folder), then "Move to Main", then
  // "New folder" (creates a folder at root then moves the selection into it).
  const renderMoveTargets = (targetIds: string[], onDone: () => void) => {
    const invalid = new Set<string>()
    const collect = (id: string) => {
      const f = folders[id]
      if (!f) return
      for (const c of f.childOrder) {
        invalid.add(c)
        collect(c)
      }
    }
    for (const id of targetIds) {
      if (folders[id]) {
        invalid.add(id)
        collect(id)
      }
    }
    const rows: { id: string; name: string; depth: number }[] = []
    const walk = (ids: string[], depth: number) => {
      for (const id of sortChildren(ids)) {
        if (invalid.has(id)) continue
        const f = folders[id]
        if (!f) continue
        rows.push({ id, name: f.name, depth })
        walk(f.childOrder, depth + 1)
      }
    }
    walk(rootOrder, 0)
    return (
      <>
        {rows.map((r) => (
          <button
            key={r.id}
            className="ctx-item"
            onClick={() => {
              moveNodes(targetIds, r.id)
              onDone()
            }}
          >
            <span style={{ paddingLeft: r.depth * 12 }}>{r.name || t('explorer.untitledFolder')}</span>
          </button>
        ))}
        <div className="ctx-sep" />
        <button
          className="ctx-item"
          onClick={() => {
            moveNodes(targetIds, null)
            onDone()
          }}
        >
          {t('canvas.moveToBackground')}
        </button>
        <button
          className="ctx-item"
          onClick={() => {
            const f = addFolder(null)
            if (f) moveNodes(targetIds, f.id)
            onDone()
          }}
        >
          {t('canvas.newFolder')}
        </button>
      </>
    )
  }

  // ── Explorer width resize (kept from before) ──
  const explorerWidth = useUiLayoutStore((s) => s.projectExplorerWidth)
  const setExplorerWidth = useUiLayoutStore((s) => s.setProjectExplorerWidth)
  const commitLayout = useUiLayoutStore((s) => s.commit)
  const explorerStartRef = useRef(explorerWidth)
  const onExplorerResizeDown = useResizeDrag({
    axis: 'x',
    onStart: () => {
      explorerStartRef.current = useUiLayoutStore.getState().projectExplorerWidth
    },
    onDelta: (d) => setExplorerWidth(explorerStartRef.current + d),
    onEnd: () => commitLayout(),
  })

  return (
    <div
      data-region="projectExplorer"
      onMouseEnter={() => useFocusStore.getState().setActiveViewer(null)}
      style={{
        width: isMobile ? '100%' : explorerWidth,
        height: '100%',
        borderRight: isMobile ? 'none' : '0.5px solid var(--border-tertiary)',
        background: 'var(--bg-secondary)',
        display: 'flex',
        flexDirection: 'column',
        userSelect: 'none',
        position: 'relative',
      }}
    >
      {!isMobile && (
        <div
          className="resize-handle right"
          onMouseDown={onExplorerResizeDown}
          title={t('viewer.dragToResize')}
        />
      )}
      <div className="explorer-header">
        <span className="explorer-title">{t('explorer.title')}</span>
      </div>

      {/* Action bar (Obsidian-style icon buttons) — placed at the top, above the document tree */}
      <div className="explorer-bottombar">
        <button
          ref={sortBtnRef}
          className="explorer-actionbtn"
          title={t('explorer.sort')}
          onClick={toggleSortMenu}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 6h12M3 12h9M3 18h6" />
            <path d="M17 8l3-3-3-3" />
            <path d="M20 5v14" />
          </svg>
        </button>
        <button className="explorer-actionbtn" title={t('explorer.showCurrent')} onClick={(e) => { e.stopPropagation(); handleShowCurrent() }}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          </svg>
        </button>
        <button
          className="explorer-actionbtn"
          title={allExpanded ? t('explorer.collapseAll') : t('explorer.expandAll')}
          onClick={(e) => { e.stopPropagation(); handleToggleAll() }}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            {allExpanded ? (
              <path d="M9 11l-4 4 4 4M15 4l4 4-4 4" />
            ) : (
              <path d="M4 9l4-4 4 4M20 15l-4 4-4-4" />
            )}
          </svg>
        </button>
        <button
          className="explorer-actionbtn"
          title={t('explorer.newFolder')}
          onClick={() => {
            const f = addFolder(activeFolder)
            setActiveFolderId(f.id)
            startRename('folder', f.id, f.name)
          }}
        >
          <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
            <line x1="12" y1="10" x2="12" y2="16" />
            <line x1="9" y1="13" x2="15" y2="13" />
          </svg>
        </button>
        <button className="explorer-actionbtn" title={t('explorer.documentation')} onClick={(e) => { e.stopPropagation(); useHelpStore.getState().setOpen(true) }}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
            <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
          </svg>
        </button>
        <button className="explorer-actionbtn" title={t('explorer.preferences')} onClick={(e) => { e.stopPropagation(); usePreferencesStore.getState().setOpen(true) }}>
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>

      {/* Sort popover — anchored to the sort button via fixed viewport coords
          (mirrors the ctx menu). position:fixed avoids clipping by the
          bottombar's overflow on mobile. */}
      {sortMenu && sortPopPos && (
        <div
          className="explorer-sort-pop"
          style={{ position: 'fixed', left: sortPopPos.left, top: sortPopPos.top, zIndex: 1100 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="explorer-sort-pop-title">{t('explorer.sortBy')}</div>
          {SORT_KEYS.map((k) => (
            <button
              key={k}
              className={`explorer-sort-opt${explorerSort.key === k ? ' active' : ''}`}
              onClick={() => {
                setExplorerSort({ ...explorerSort, key: k })
                setSortMenu(false)
              }}
            >
              <span>{t('explorer.sort' + k.charAt(0).toUpperCase() + k.slice(1))}</span>
              {explorerSort.key === k && <span className="explorer-sort-check">✓</span>}
            </button>
          ))}
          <div className="explorer-sort-sep" />
          <div className={`explorer-sort-dirrow${explorerSort.key === 'manual' ? ' disabled' : ''}`}>
            <span className="explorer-sort-dirlabel">{t('explorer.sortOrder')}</span>
            <div className="explorer-sort-dirbtns">
              <button
                className={`explorer-sort-dirbtn${explorerSort.dir === 'asc' ? ' on' : ''}`}
                title={t('explorer.sortAsc')}
                onClick={() => setExplorerSort({ ...explorerSort, dir: 'asc' })}
              >
                ↑
              </button>
              <button
                className={`explorer-sort-dirbtn${explorerSort.dir === 'desc' ? ' on' : ''}`}
                title={t('explorer.sortDesc')}
                onClick={() => setExplorerSort({ ...explorerSort, dir: 'desc' })}
              >
                ↓
              </button>
            </div>
          </div>
        </div>
      )}

      <div
        ref={listRef}
        tabIndex={0}
        onKeyDown={handleTreeKeyDown}
        onMouseDown={onListMouseDown}
        onContextMenu={(e) => {
          // Row handlers call stopPropagation, so reaching here means the empty
          // area (padding / space below the last row) was right-clicked.
          e.preventDefault()
          setCtx({ x: e.clientX, y: e.clientY, kind: 'blank' })
        }}
        className="scroll fill"
        style={{ padding: '0 6px 8px', outline: 'none' }}
      >
        {renderMain()}
        {/* Rubber-band selection rectangle. Rendered inside the scroll container
            but clipped to the tree's own viewport rect so it never bleeds over
            neighbouring panels. pointer-events:none so it never eats input. */}
        {marquee &&
          (() => {
            const clip = marquee.clip
            const dispLeft = Math.max(marquee.left, clip.left)
            const dispTop = Math.max(marquee.top, clip.top)
            const dispRight = Math.min(marquee.left + marquee.width, clip.right)
            const dispBottom = Math.min(marquee.top + marquee.height, clip.bottom)
            const w = Math.max(0, dispRight - dispLeft)
            const h = Math.max(0, dispBottom - dispTop)
            if (w === 0 && h === 0) return null
            return (
              <div
                style={{
                  position: 'fixed',
                  left: dispLeft,
                  top: dispTop,
                  width: w,
                  height: h,
                  background: 'rgba(40,184,148,0.15)',
                  border: '1px solid rgba(40,184,148,0.8)',
                  pointerEvents: 'none',
                  zIndex: 60,
                }}
              />
            )
          })()}
      </div>

      {/* Relationship graph (Obsidian-style network of doc links).
          Hidden on the phone-web profile to keep the explorer lean. */}
      {!isPhoneWeb && <RelGraphPanel />}

      {/* Selection status / shortcut hint footer removed at user request:
          neither the idle multi-select hint nor the on-selection helper is
          shown below the relationship graph. */}

      {/* Context menu (doc / folder / blank area) */}
      {ctx && (
        <div className="ctx-menu" style={{ left: ctx.x, top: ctx.y }} onClick={(e) => e.stopPropagation()}>
          {ctx.kind === 'doc' && ctx.id && (() => {
            const id = ctx.id
            const d = docs[id]
            // Right-clicking a node that is part of a multi-selection moves the
            // whole selection, exactly like the M-shortcut picker.
            const targetIds = selected.has(id) && selected.size > 0 ? [...selected] : [id]
            return (
              <>
                <CtxItem
                  label={t('explorer.renameDoc')}
                  shortcut="F2"
                  onClick={() => { setCtx(null); if (d) startRename('doc', d.id, d.name) }}
                />
                {isDocOpen(id) && (
                  <CtxItem
                    label={t('explorer.closeTab')}
                    shortcut={sc('W')}
                    onClick={() => { setCtx(null); closeDoc(id) }}
                  />
                )}
                <CtxItem
                  label={t('explorer.move')}
                  submenu={renderMoveTargets(targetIds, () => setCtx(null))}
                />
                <div className="ctx-sep" />
                <CtxItem
                  label={t('common.delete')}
                  shortcut="X"
                  danger
                  onClick={() => { setCtx(null); if (d) handleDeleteDoc(d) }}
                />
                <div className="ctx-sep" />
                <CtxItem label={t('explorer.copy')} shortcut={sc('C')} onClick={() => handleCopy(id)} />
                <CtxItem
                  label={t('explorer.paste')}
                  shortcut={sc('V')}
                  disabled={!clipboard}
                  onClick={() => handlePaste(d?.folderId ?? null)}
                />
                {d?.type === 'graph' && (
                  <>
                    <div className="ctx-sep" />
                    <CtxItem
                      label={t('graph.copyStyle')}
                      shortcut={sc('C', true)}
                      onClick={() => { setCtx(null); useProjectStore.getState().copyStyle(id) }}
                    />
                    <CtxItem
                      label={t('graph.pasteStyle')}
                      shortcut={sc('V', true)}
                      disabled={!clipboardStyle}
                      onClick={() => { setCtx(null); useProjectStore.getState().pasteStyle(id) }}
                    />
                  </>
                )}
                <div className="ctx-sep" />
                <CtxItem label={t('explorer.selectAll')} shortcut={sc('A')} onClick={selectAllVisible} />
              </>
            )
          })()}
          {ctx.kind === 'folder' && ctx.id && (() => {
            const id = ctx.id
            const f = folders[id]
            return (
              <>
                <CtxItem
                  label={t('explorer.renameFolder')}
                  shortcut="F2"
                  onClick={() => { setCtx(null); if (f) startRename('folder', f.id, f.name) }}
                />
                <CtxItem
                  label={t('explorer.newSubfolder')}
                  onClick={() => {
                    if (!f) return
                    const child = addFolder(f.id)
                    setActiveFolderId(child.id)
                    setCollapsed((s) => {
                      const n = new Set(s)
                      n.delete(f.id)
                      return n
                    })
                    setCtx(null)
                    startRename('folder', child.id, child.name)
                  }}
                />
                <div className="ctx-sep" />
                <CtxItem
                  label={t('explorer.deleteFolder')}
                  shortcut="X"
                  danger
                  onClick={() => { setCtx(null); if (f) handleDeleteFolder(f) }}
                />
                <div className="ctx-sep" />
                <CtxItem label={t('explorer.copy')} shortcut={sc('C')} onClick={() => handleCopy(id)} />
                <CtxItem
                  label={t('explorer.paste')}
                  shortcut={sc('V')}
                  disabled={!clipboard}
                  onClick={() => handlePaste(id)}
                />
                <div className="ctx-sep" />
                <CtxItem label={t('explorer.selectAll')} shortcut={sc('A')} onClick={selectAllVisible} />
              </>
            )
          })()}
          {ctx.kind === 'blank' && (
            <>
              {/* New ▸ { New Folder, New Sheet, New Graph, New Sketch,
                  New Molecule, New Canvas, New Flow } — a single flat level,
                  driven by hotkeys: W opens it, F = folder, D/G/S/M/C = doc
                  types. Every entry creates inside the active folder, then the
                  PE cursor follows the freshly created node. */}
              <CtxItem
                label={t('explorer.new')}
                shortcut={NEW_SUBMENU_HOTKEY}
                submenuOpen={newSubOpen}
                onSubmenuOpenChange={setNewSubOpen}
                onClick={() => setNewSubOpen((v) => !v)}
                submenu={(
                  <>
                    <CtxItem
                      label={t('explorer.newFolder')}
                      shortcut={NEW_FOLDER_HOTKEY}
                      onClick={createFolderInActive}
                    />
                    <div className="ctx-sep" />
                    {getCreatableDocTypes().map(({ type, label }) => (
                      <CtxItem
                        key={type}
                        label={newDocLabel(type, label)}
                        shortcut={newDocHotkey(type)}
                        onClick={() => createDocInActive(type)}
                      />
                    ))}
                  </>
                )}
              />
              <div className="ctx-sep" />
              <CtxItem label={t('explorer.selectAll')} shortcut={sc('A')} onClick={selectAllVisible} />
              <CtxItem
                label={t('explorer.paste')}
                shortcut={sc('V')}
                disabled={!clipboard}
                onClick={() => handlePaste(activeFolder)}
              />
            </>
          )}
        </div>
      )}

      {/* "Move to folder" picker (M shortcut on a multi/single selection). */}
      {moveMenu && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
            onMouseDown={() => setMoveMenu(null)}
            onContextMenu={(e) => {
              e.preventDefault()
              setMoveMenu(null)
            }}
          />
          <div
            className="ctx-menu"
            style={{ left: moveMenu.x, top: moveMenu.y, maxHeight: 320, overflowY: 'auto' }}
          >
            <div
              className="ctx-label"
              style={{ fontSize: 10, fontWeight: 700, color: 'var(--text-tertiary)', padding: '4px 10px 2px' }}
            >
              {t('canvas.moveTo')}
            </div>
            {renderMoveTargets([...selected], () => setMoveMenu(null))}
          </div>
        </>
      )}
      {/* Batch-rename dialog (Ctrl/Cmd+F2 on a multi-selection) */}
      {batchRename && (
        <div
          className="modal-overlay"
          style={{ zIndex: 1200 }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setBatchRename(null)
          }}
        >
          <div className="modal-panel" style={{ width: 360 }}>
            <div className="modal-title">{t('explorer.batchRename')}</div>
            <div className="modal-sub">{t('explorer.batchRenameHint')}</div>
            <div style={{ padding: '4px 14px 0' }}>
              <label className="pref-switch" style={{ padding: '4px 0', display: 'block' }}>
                <span style={{ display: 'block', marginBottom: 4, color: 'var(--text-secondary)' }}>{t('explorer.batchRenameBase')}</span>
                <input
                  autoFocus
                  className="explorer-rename"
                  value={baseName}
                  onChange={(e) => setBaseName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') confirmBatchRename()
                    else if (e.key === 'Escape') setBatchRename(null)
                  }}
                  style={{ width: '100%', boxSizing: 'border-box' }}
                />
              </label>
              <label className="pref-switch" style={{ padding: '8px 0', display: 'block' }}>
                <span style={{ display: 'block', marginBottom: 4, color: 'var(--text-secondary)' }}>{t('explorer.batchRenameStart')}</span>
                <input
                  type="number"
                  className="explorer-rename"
                  value={startNum}
                  min={0}
                  onChange={(e) => setStartNum(parseInt(e.target.value, 10) || 0)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') confirmBatchRename()
                    else if (e.key === 'Escape') setBatchRename(null)
                  }}
                  style={{ width: '100%', boxSizing: 'border-box' }}
                />
              </label>
              <div style={{ margin: '4px 0 8px', color: 'var(--text-secondary)', fontSize: 12 }}>
                {t('explorer.batchRenamePreview')}
              </div>
              <div
                className="scroll"
                style={{
                  maxHeight: 160,
                  border: '0.5px solid var(--border-tertiary)',
                  borderRadius: 'var(--radius-sm)',
                  padding: '4px 8px',
                  fontSize: 12,
                }}
              >
                {batchRename.ids.map((id, i) => {
                  const nm = `${sanitizeFileName(baseName.trim()) || 'Item'} ${Math.max(0, Math.floor(Number.isFinite(startNum) ? startNum : 1)) + i}`
                  return (
                    <div
                      key={id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '2px 0',
                        color: 'var(--text-primary)',
                      }}
                    >
                      <span style={{ color: 'var(--text-tertiary)', width: 18, flexShrink: 0, display: 'inline-flex', alignItems: 'center' }}>
                        {folders[id] ? <ChevronRight size={12} /> : '·'}
                      </span>
                      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{nm}</span>
                    </div>
                  )
                })}
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '10px 14px 14px' }}>
              <button className="btn btn-ghost" onClick={() => setBatchRename(null)}>
                {t('common.cancel')}
              </button>
              <button className="btn btn-primary" onClick={confirmBatchRename}>
                {t('explorer.batchRenameApply')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Shift+A "New document" menu (covers Project Explorer + Relation Graph) */}
      {newDocMenu && (
        <NewDocMenu x={newDocMenu.x} y={newDocMenu.y} folderId={newDocMenu.folderId} onClose={() => setNewDocMenu(null)} />
      )}
    </div>
  )
}
