import { serializeProject, loadProject, type ProjectFile } from '../store/persistence'
import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useStartStore } from './startStore'

/** Renderer-side mirror of the main process's current .ctt path. Used so the
 *  in-app rename can refresh the matching recent-list entry immediately. */
let currentProjectPath: string | null = null

export interface RecentProject {
  name: string
  path: string
  time: number
  /** Optional preview image (data URL) shown in the welcome screen. */
  thumbnail?: string
}

/**
 * Resolve the display name for a project. The app's project *title* defaults
 * to the placeholder "Untitled" (or is left blank) when the user never set one
 * in the new-project wizard — but the on-disk file almost always has a real
 * name (e.g. `My Experiment.ctt`). To avoid the recent list showing the
 * literal "untitled" for a perfectly-named file, fall back to the file's
 * basename whenever the title is still the default placeholder or empty.
 */
function deriveName(projectName: string, filePath: string): string {
  const trimmed = (projectName || '').trim()
  if (trimmed && trimmed.toLowerCase() !== 'untitled') return trimmed
  const base = (filePath || '')
    .split(/[/\\]/)
    .pop()
    ?.replace(/\.ctt$/i, '')
    ?.trim()
  return base || trimmed || 'Untitled'
}

function trackRecent(name: string, filePath: string, thumbnail?: string) {
  const key = 'chemthis.recentProjects'
  try {
    const all: RecentProject[] = JSON.parse(localStorage.getItem(key) || '[]')
    // Preserve a previously-captured thumbnail when re-tracking (e.g. on open)
    // without a fresh one.
    const prev = all.find((r) => r.path === filePath)?.thumbnail
    const filtered = all.filter((r) => r.path !== filePath)
    filtered.unshift({ name, path: filePath, time: Date.now(), thumbnail: thumbnail ?? prev })
    localStorage.setItem(key, JSON.stringify(filtered.slice(0, 10)))
  } catch { /* ignore */ }
}

/**
 * Update just the *name* of an existing recent entry (preserving its order,
 * timestamp and thumbnail) — used when the user renames the project in-app so
 * the recent list reflects the new title without bumping it to the top.
 */
function updateRecentName(filePath: string, name: string): void {
  const key = 'chemthis.recentProjects'
  try {
    const all = JSON.parse(localStorage.getItem(key) || '[]') as RecentProject[]
    const next = all.map((r) => (r.path === filePath ? { ...r, name } : r))
    localStorage.setItem(key, JSON.stringify(next))
  } catch { /* ignore */ }
}

/** Reset the renderer's notion of the active project path (called when a new
 *  project is created, mirroring the main process's `project:clear-path`). */
export function clearCurrentProjectPath(): void {
  currentProjectPath = null
}

/** Rename the active project in-app. Trims the input (and strips a stray
 *  trailing `.ctt`), ignores no-ops, updates the store title, and refreshes the
 *  matching recent entry when a path is known. The on-disk `.ctt` is rewritten
 *  on the next save (serializeProject reads the store title). */
export function renameProject(newName: string): void {
  const trimmed = (newName || '').trim().replace(/\.ctt$/i, '').trim()
  if (!trimmed) return
  const cur = useProjectStore.getState().projectName
  if (trimmed === cur) return
  useProjectStore.getState().setProjectName(trimmed)
  if (currentProjectPath) updateRecentName(currentProjectPath, trimmed)
}

/**
 * Best-effort snapshot of the active viewer's canvas, downscaled to a small
 * PNG data URL for use as a recent-project thumbnail. Returns null when there
 * is nothing renderable (e.g. a blank or sheet-only project).
 */
async function captureThumbnail(): Promise<string | undefined> {
  try {
    const canvas = document.querySelector('.viewer-main canvas') as HTMLCanvasElement | null
    if (!canvas || canvas.width === 0 || canvas.height === 0) return undefined
    const maxW = 240
    const scale = Math.min(1, maxW / canvas.width)
    const w = Math.max(1, Math.round(canvas.width * scale))
    const h = Math.max(1, Math.round(canvas.height * scale))
    const off = document.createElement('canvas')
    off.width = w
    off.height = h
    const ctx = off.getContext('2d')
    if (!ctx) return undefined
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, w, h)
    ctx.drawImage(canvas, 0, 0, w, h)
    return off.toDataURL('image/png')
  } catch {
    return undefined
  }
}

/** Read the list of recently-opened projects (most-recent first). */
export function getRecentProjects(): RecentProject[] {
  const key = 'chemthis.recentProjects'
  try {
    const all = JSON.parse(localStorage.getItem(key) || '[]') as RecentProject[]
    return Array.isArray(all) ? all : []
  } catch {
    return []
  }
}

/** Remove a single project from the recent list (e.g. after a failed open). */
export function removeRecentProject(filePath: string): void {
  const key = 'chemthis.recentProjects'
  try {
    const all = getRecentProjects().filter((r) => r.path !== filePath)
    localStorage.setItem(key, JSON.stringify(all))
  } catch { /* ignore */ }
}

/** Serialise the whole project and persist it. Pass `saveAs: true` to always
 *  prompt for a location (Save As); otherwise, if the project already has a
 *  `.ctt` path, it is overwritten in place without a dialog. */
export async function saveProject(saveAs: boolean = false): Promise<void> {
  if (!window.electron) {
    console.warn('[ChemThisTry] Save requires the desktop runtime.')
    return
  }
  const data = serializeProject()
  // The project is now stored as SQLite in the main process; we send the
  // structured object (not a JSON string) so the DB layer can normalize it.
  // The second arg tells the main process whether to force the save dialog.
  const res = (await window.electron.ipcRenderer.invoke('project:save', data, saveAs)) as string | null
  if (res) {
    currentProjectPath = res
    // A successful save means the on-disk .ctt now matches every document,
    // so clear the per-doc "modified" flags. Otherwise the unsaved-changes
    // guard on close would keep firing even after saving.
    // Adopt the file's basename as the title when the user never set an
    // explicit one, so the title matches the filename everywhere (recent
    // list, status bar) instead of showing the "Untitled" placeholder.
    const storeName = useProjectStore.getState().projectName
    const finalName = deriveName(storeName, res)
    if (finalName !== storeName) {
      useProjectStore.getState().setProjectName(finalName)
    }
    useProjectStore.getState().clearAllModified()
    // Refresh the recent entry with a freshly captured preview thumbnail.
    const thumb = await captureThumbnail()
    trackRecent(finalName, res, thumb)
    console.log('[ChemThisTry] project saved →', res)
  }
}

type LoadResult =
  | { path: string; data: ProjectFile }
  | { path: string; error: string }
  | null

/**
 * Outcome of an open attempt, so the caller can drive the UI precisely:
 *   - 'cancelled' → the user dismissed the dialog (keep the start screen up)
 *   - 'error'     → the read/parse failed (surface the message, stay up)
 *   - 'loaded'    → the main process returned a valid project (dismiss screen)
 * We deliberately treat *any* valid payload as success — including a project
 * that happens to have zero docs/datasets yet (e.g. a saved blank project),
 * since the user explicitly chose to open that file.
 */
export type OpenOutcome =
  | { status: 'cancelled' }
  | { status: 'error'; error: string }
  | { status: 'loaded'; path: string }

/**
 * After a project is rehydrated, make sure at least one document is actually
 * open. A `.ctt` saved while only the start screen was visible (or handed to us
 * by the OS via file association) restores to empty panes, so every Pane shows
 * "no document open". If no pane has an open tab, auto-open the first doc so the
 * user lands on real content instead of a blank workspace. Projects that already
 * have open tabs are left untouched.
 */
function ensureOpenTab() {
  const w = useWorkspaceStore.getState()
  if (w.panes.some((p) => p.tabs.length > 0)) return
  if (w.panes.length === 0) {
    useWorkspaceStore.setState({ panes: [{ id: 'pane_main', tabs: [], activeTabId: null }], activePaneId: 'pane_main' })
  }
  const docs = useProjectStore.getState().docs
  const order = useProjectStore.getState().rootOrder
  const firstId = order.find((id) => docs[id]) ?? Object.keys(docs)[0]
  if (!firstId) return
  useWorkspaceStore.getState().openDoc(docs[firstId])
}

/** Rehydrate all stores from a project-load result and record it as recent. */
function applyProject(res: LoadResult): OpenOutcome {
  if (!res) return { status: 'cancelled' }
  if ('error' in res) {
    console.error('[ChemThisTry] failed to open project file', res.error)
    return { status: 'error', error: res.error }
  }
  try {
    loadProject(res.data)
    ensureOpenTab()
    currentProjectPath = res.path
    const name = deriveName(res.data.projectName, res.path)
    // Keep the in-app title in sync with the filename when no explicit title
    // was ever set, so the status bar matches the recent list.
    if (name !== res.data.projectName) {
      useProjectStore.getState().setProjectName(name)
    }
    trackRecent(name, res.path)
    console.log('[ChemThisTry] project loaded ←', res.path)
    return { status: 'loaded', path: res.path }
  } catch (err) {
    const msg = (err as Error)?.message ?? String(err)
    console.error('[ChemThisTry] failed to load project state', err)
    return { status: 'error', error: msg }
  }
}

/** Open a .ctt (SQLite) or legacy JSON project and rehydrate all stores.
 *  Resolves to an OpenOutcome so the caller can show errors / dismiss the
 *  start screen without inferring success from store emptiness. */
export async function openProject(): Promise<OpenOutcome> {
  if (!window.electron) {
    const msg = 'Open requires the desktop runtime.'
    console.warn('[ChemThisTry]', msg)
    return { status: 'error', error: msg }
  }
  const res = (await window.electron.ipcRenderer.invoke('project:load')) as LoadResult
  return applyProject(res)
}

/**
 * Open a `.ctt` at a specific path (used when the OS hands us a file via the
 * `project:open-path` IPC — e.g. double-clicking a `.ctt`, or dragging it onto
 * the dock — and by the welcome screen's "Open recent" list). Reuses the same
 * `project:load-path` channel the in-app file browser uses; the main process
 * marks the path's directory as trusted because the user explicitly chose it.
 */
export async function openProjectByPath(filePath: string): Promise<OpenOutcome> {
  if (!window.electron) {
    const msg = 'Open requires the desktop runtime.'
    console.warn('[ChemThisTry]', msg)
    return { status: 'error', error: msg }
  }
  const res = (await window.electron.ipcRenderer.invoke('project:load-path', filePath)) as LoadResult
  const outcome = applyProject(res)
  // A successful open by path must dismiss the cold-start welcome screen,
  // otherwise the loaded project sits behind the overlay and the user "sees
  // nothing". The menu path (StartScreen.handleOpenExisting) does the same;
  // centralising it here covers both the OS file-handoff listener and the
  // cold-start pull in App.tsx.
  if (outcome.status === 'loaded') useStartStore.getState().hide()
  return outcome
}

// Register the OS file-association listener once, so double-clicking a `.ctt`
// (or dropping it on the dock) opens it in the running app. The welcome-screen
// dismissal lives inside `openProjectByPath` (on success), so the listener only
// needs to forward the path.
if (window.electron) {
  window.electron.ipcRenderer.on('project:open-path', (_event: unknown, filePath: unknown) => {
    void openProjectByPath(String(filePath))
  })
}
