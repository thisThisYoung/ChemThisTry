import { create } from 'zustand'
import type { DocType, GraphBinding, MoleculeView, MoleculePayload, ProjectDoc, ProjectFolder, ThemeMode, PlotConfig, ExplorerSort, ArticleLayout, CanvasNoteChunk } from '../types'
import { normalizeMlclDoc } from '../lib/mlcl'
import { useDatasetStore } from './datasetStore'
import type { Dataset } from './datasetStore'
import { useWorkspaceStore } from './workspaceStore'
import { history } from './historyStore'
import { translateFor, type Language } from '../i18n'

let counter = 0
const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`

/** Deep clone of a plain serialisable store object (no functions / class
 *  instances live in ProjectDoc or Dataset, so a JSON round-trip is safe and
 *  avoids pulling in a heavier structuredClone dependency). */
function deepClone<T>(obj: T): T {
  // JSON.stringify(undefined) yields `undefined` (not a string), and
  // JSON.parse(undefined) coerces it to the literal string "undefined", which
  // throws `SyntaxError: "undefined" is not valid JSON`. PlotConfig routinely
  // carries keys whose value is undefined (the GraphViewer render effect writes
  // `zCol: ... : undefined`, `xMin: ... : undefined`, …), so guard here —
  // otherwise copyStyle throws before it ever sets the clipboard.
  if (obj === undefined || obj === null) return obj as T
  return JSON.parse(JSON.stringify(obj)) as T
}

/** Localised "copy" suffix appended to a cloned document's name (e.g.
 *  "Graph 1 副本" / "Graph 1 copy"). Reads the active UI language from the same
 *  localStorage key the i18n provider uses, falling back to English. */
function copySuffix(): string {
  try {
    const lang = (localStorage.getItem('chemthis.language') as Language) || 'en'
    return translateFor(lang, 'common.copySuffix')
  } catch {
    return 'copy'
  }
}

/**
 * PlotConfig fields excluded from a "copy style" snapshot. These fall into two
 * groups the user asked to strip:
 *  - DATA BINDING: which dataset / columns / axis assignment the graph plots.
 *  - AXIS RANGE / BREAK / TICK: the zoom + gridline configuration (the right
 *    axis' own range/break/tick live inside `yAxisR` and are stripped
 *    separately, keeping only its label + log flag).
 * Everything else (titles, labels, legend, grid, log, layer visibility,
 * per-series styles, view control, dataZoom, fit overlay, stat, bar, plot
 * geometry, transparency, caption, theme) is copied as "style".
 */
const STYLE_EXCLUDE = new Set<keyof PlotConfig>([
  'datasetId',
  'xCol',
  'yCols',
  'seriesDatasets',
  'errorCols',
  'yAxisSide',
  'zCol',
  'dimension',
  'chartType',
  'xMin',
  'xMax',
  'yMin',
  'yMax',
  'zMin',
  'zMax',
  'xBreak',
  'yBreak',
  'xTickAnchor',
  'xTickStep',
  'yTickAnchor',
  'yTickStep',
])

/** Build a baseline PlotConfig from a graph's dataset binding. A graph created
 *  from the Plot Console only carries `binding` until it is first opened in the
 *  GraphViewer (which writes `plotConfig`). Baselining from the binding gives
 *  Paste Style a valid `datasetId`/`xCol`/`yCols`/`chartType` so the viewer
 *  applies the pasted style instead of re-seeding from binding and silently
 *  discarding it. */
function bindingToPlotConfig(b: GraphBinding): PlotConfig {
  const yCols = b.yCols ?? []
  const seriesStyles: Record<string, unknown> = {}
  // Key seriesStyles by the RAW column id — that is the format the renderer
  // (buildGraphOption) and the live GraphViewer's setSeriesStyle use. The
  // `s:`-prefixed form was only ever used by layerVis, not seriesStyles.
  for (const c of yCols) seriesStyles[c] = {}
  return {
    datasetId: b.datasetId,
    xCol: b.xCol,
    yCols,
    chartType: b.chartType,
    dimension: b.dimension ?? '2d',
    zCol: b.zCol,
    yAxisSide: b.yAxisSide,
    errorCols: b.errorCols,
    seriesDatasets: b.seriesDatasets,
    seriesStyles,
    title: '',
    xLabel: '',
    yLabel: '',
    zLabel: '',
    legend: true,
    grid: true,
    gridX: true,
    gridY: true,
    layerVis: {},
    xLog: b.xLog ?? false,
    yLog: b.yLog ?? false,
    zLog: b.zLog ?? false,
    yAxisR: b.yAxisR ? { label: b.yAxisR.label, log: b.yAxisR.log } : undefined,
  } as unknown as PlotConfig
}

/** Resolve the effective PlotConfig for a graph doc, baselining from its dataset
 *  binding when the viewer has not yet persisted one. Exported so the AI agent
 *  tool layer and other callers can safely merge partial patches without
 *  re-implementing the binding→PlotConfig baseline used by Copy/Paste Style. */
export function materializePlotConfig(doc: ProjectDoc): PlotConfig {
  return doc.plotConfig ?? (doc.binding ? bindingToPlotConfig(doc.binding) : ({} as PlotConfig))
}

/** Structural style fields carried by a graph's `binding` (chart type, columns,
 *  axis assignment, log flags, dual-axis label/log, axis ranges/breaks/ticks when
 *  set). Used by Copy Style as a fallback when the graph has no persisted
 *  `plotConfig` yet. Deliberately omits cosmetic fields (title, series colors,
 *  labels, legend, grid) so pasting a binding-only snapshot never blanks out the
 *  target's own cosmetics. */
function bindingStyleFields(b: GraphBinding): Partial<PlotConfig> {
  const pc: Record<string, unknown> = {
    datasetId: b.datasetId,
    xCol: b.xCol,
    yCols: b.yCols ?? [],
    chartType: b.chartType,
  }
  if (b.dimension) pc.dimension = b.dimension
  if (b.zCol) pc.zCol = b.zCol
  if (b.yAxisSide) pc.yAxisSide = b.yAxisSide
  if (b.errorCols) pc.errorCols = b.errorCols
  if (b.seriesDatasets) pc.seriesDatasets = b.seriesDatasets
  if (b.xLog != null) pc.xLog = b.xLog
  if (b.yLog != null) pc.yLog = b.yLog
  if (b.zLog != null) pc.zLog = b.zLog
  if (b.yAxisR) pc.yAxisR = { label: b.yAxisR.label, log: b.yAxisR.log }
  for (const k of [
    'xMin', 'xMax', 'yMin', 'yMax', 'zMin', 'zMax',
    'xBreak', 'yBreak', 'xTickAnchor', 'xTickStep', 'yTickAnchor', 'yTickStep',
  ] as const) {
    const bRec = b as unknown as Record<string, unknown>
    if (bRec[k] != null) pc[k] = bRec[k]
  }
  return pc as Partial<PlotConfig>
}

/** Snapshot of an explorer node (doc OR a whole folder subtree) held in the
 *  clipboard so it can be pasted as a clone elsewhere. */
type ClipboardPayload =
  | { kind: 'doc'; doc: ProjectDoc; dataset?: Dataset }
  | { kind: 'folder'; folder: ProjectFolder; children: ClipboardPayload[] }

interface ProjectState {
  projectName: string
  docs: Record<string, ProjectDoc>
  /** Figure blob registry for Articler images. Keyed by a short content hash;
   *  values are the image data URLs. Articles reference them via
   *  `attachment:<id>` in markdown so the source text stays short. Not a doc
   *  type — just stored bytes (no tab / explorer entry). */
  figures: Record<string, string>
  /** Folder tree. Keyed by folder id; each folder lists its ordered children. */
  folders: Record<string, ProjectFolder>
  /** Ordered ids of the top-level nodes (folders + docs) shown at the root. */
  rootOrder: string[]
  /** True when an explorer-structure change (folder add/rename/move/remove,
   *  drag-reorder, sort change, paste of a subtree) has not been saved yet.
   *  Unlike doc content changes, these never touch any doc's `modified` flag,
   *  so without this the close guard would silently quit and the whole folder
   *  tree would revert to the last saved state. Cleared by clearAllModified()
   *  after a successful save and by loadProject() when another project opens. */
  structureDirty: boolean
  theme: ThemeMode
  /** How the Project Explorer orders documents/folders. Persisted with the project. */
  explorerSort: ExplorerSort
  setExplorerSort: (sort: ExplorerSort) => void
  setProjectName: (name: string) => void
  setTheme: (theme: ThemeMode) => void
  /** Transient signal: when non-null, the Project Explorer should move its
   *  selection cursor onto this doc id. Set by any user-initiated "New" entry
   *  point (Explorer New menu, MenuBar quick-create bar, File > New); the
   *  Explorer consumes it in an effect and then clears it. */
  pendingSelectDocId: string | null
  requestSelectDoc: (id: string) => void
  clearPendingSelectDoc: () => void
  addDoc: (type: DocType | string, name?: string, folderId?: string | null) => ProjectDoc
  addGraphFromSheet: (
    datasetId: string,
    xCol: string,
    yCols: string[],
    chartType: GraphBinding['chartType'],
    yAxisSide?: Record<string, 'left' | 'right'>,
    errorCols?: Record<string, string>,
    dimension?: '2d' | '3d',
    zCol?: string,
    seriesDatasets?: Record<string, string>,
    xErrorCol?: string,
    labelCols?: Record<string, string>,
    folderId?: string | null,
  ) => ProjectDoc
  removeDoc: (id: string) => void
  renameDoc: (id: string, name: string) => void
  /** Create a folder inside `parentId` (null = root). Returns the new folder. */
  addFolder: (parentId: string | null, name?: string) => ProjectFolder
  /** Recursively delete a folder and everything inside it (sub-folders + docs). */
  removeFolder: (id: string) => void
  renameFolder: (id: string, name: string) => void
  /** Move a document into a folder (or to root when `folderId` is null). */
  setDocFolder: (docId: string, folderId: string | null) => void
  /** Move any node (folder or doc) into `targetFolderId` (null = root) at an
   *  optional position. Rejects moving a folder into itself or a descendant. */
  moveNode: (id: string, targetFolderId: string | null, index?: number) => void
  /** Rename many nodes at once (single undo step). `mapper(id, i)` returns the
   *  new name for the i-th id in `ids`; both docs and folders are supported. */
  renameNodes: (ids: string[], mapper: (id: string, index: number) => string) => void
  /** Move many nodes into `targetFolderId` (null = root) in one undo step.
   *  A node nested inside another moved node travels with its parent, and a
   *  folder is never moved into itself or one of its own descendants. */
  moveNodes: (ids: string[], targetFolderId: string | null) => void
  markModified: (id: string, modified: boolean) => void
  /** Mark every document as saved (modified = false) — called after a successful project save. */
  clearAllModified: () => void
  /** Persist a Sketcher molecule (MOLfile) without polluting Undo/Redo history. */
  setStructure: (id: string, structure: string) => void
  /** Persist the full-fidelity KET copy (retains text annotations / simple objects). */
  setStructureKet: (id: string, structureKet: string) => void
  /** Persist the Ketcher viewport state alongside the sketch structure. */
  setSketcherView: (id: string, view: string) => void
  /** Persist the full Sketcher settings-panel object (Ketcher options schema)
   *  so a user's drawing preferences survive a project save/open. */
  setSketcherSettings: (id: string, settings: Record<string, unknown>) => void
  /** Persist the Sketcher drawing-style mode (`default` | `acs1996`) so the
   *  chosen chemical-style rendering is restored on project reload. */
  setSketcherStyle: (id: string, style: 'default' | 'acs1996') => void
  /** Persist a Canvas's Fabric JSON (objects only) without polluting Undo/Redo history. */
  setCanvasContent: (id: string, content: string) => void
  /** Persist a 3D model (raw text + optional view state) for `molecule` docs. Pass skipHistory to avoid recording an undo step (e.g. when reloading from an already-historic snapshot). */
  setMolecule: (id: string, payload: MoleculePayload, skipHistory?: boolean) => void
  /** Persist the React Flow diagram model for `flow` docs (a JSON string
   *  `{nodes, edges}`). The Flow viewer pushes its own history entries on
   *  meaningful gestures, so like setSketcherView this only flips the dirty
   *  flag (it does not push to the global Undo/Redo stack). */
  setFlow: (id: string, model: string) => void
  /** Persist the free-form auxiliary note (image declaration / figure note)
   *  for any doc type. Surfaced in the viewer's "附加信息" (Extra Info) popover. */
  setDocNote: (id: string, note: string) => void
  /** Replace the whole `noteChunks` array of a `canvas` doc (inherited Extra
   *  Info blocks written by Export-to-Canvas, edited/deleted in the popover).
   *  Non-historic like setDocNote. Pass [] to clear all chunks. */
  setDocNoteChunks: (id: string, chunks: CanvasNoteChunk[]) => void
  /** Persist a Markdown article's raw source text (`mdText`) for `article` docs.
   *  Called by both editor modes (debounced while typing); does NOT push an
   *  Undo/Redo entry because the editors manage their own history. */
  setArticleText: (id: string, text: string) => void
  /** Store an image data URL and return its short content-addressed id.
   *  Articles reference it as `attachment:<id>` (see FIGURE_PREFIX /
   *  resolveFigureSrc). Identical bytes share one entry. */
  addFigure: (dataUrl: string) => string
  /** Persist a Markdown article's page geometry (`articleLayout`) for `article`
   *  docs (page size, margins, header/footer). Not historic. */
  setArticleLayout: (id: string, layout: ArticleLayout) => void
  /** Persist the full plot configuration of a `graph` doc (titles, log
   *  scales, curve-fit overlays, layer visibility) so the figure is restored
   *  exactly when the project is reloaded. Skips Undo/Redo history (like
   *  canvas content) because plot tweaks are frequent and not atomic. */
  setGraphPlot: (id: string, cfg: PlotConfig) => void
  /** Clipboard holding a snapshot of an explorer node (a doc, or a whole folder
   *  subtree) for copy/paste-as-clone in the Project Explorer. null = empty. */
  clipboard: ClipboardPayload | null
  /** Place `id` (a doc or folder) into the clipboard as a deep-cloned snapshot,
   *  including the underlying dataset when the node is a `sheet`. */
  copyDoc: (id: string) => void
  /** Paste the clipboard snapshot as a fresh clone next to / inside `folderId`
   *  (null = project root). Clones docs, datasets (for sheets) and recurses
   *  through any folder subtree, all in a single Undo/Redo step. */
  pasteDoc: (folderId?: string | null) => void
  /** Clipboard holding a graph "style" snapshot (PlotConfig minus data binding
   *  and axis range/break/tick). null = empty. */
  clipboardStyle: Partial<PlotConfig> | null
  /** Copy the visible style of graph `docId` (titles, labels, legend, grid,
   *  per-series styles, theme, geometry…) while dropping its data binding and
   *  axis range/break/tick, so it can be applied to another graph. */
  copyStyle: (docId: string) => void
  /** Apply the clipboard style snapshot onto graph `docId`, preserving that
   *  graph's own data binding and axis range/break/tick. Single undo step. */
  pasteStyle: (docId: string) => void
  docsByType: (type: DocType) => ProjectDoc[]
}

const SEED: Record<string, string> = {
  sheet: 'Sheet',
  graph: 'Graph',
  sketch: 'Sketch',
  molecule: 'Molecule',
  canvas: 'Canvas',
  flowviewer: 'Flow',
  article: 'Article',
  image: 'Image',
}

/** Short reference prefix used in article markdown for stored figures.
 *  `![alt](attachment:<id> "from=<docId>")` keeps the source text short while
 *  the bytes live in `ProjectState.figures`. resolveFigureSrc turns it back
 *  into a renderable data URL. */
export const FIGURE_PREFIX = 'attachment:'

/** Cheap, stable 32-bit hash (FNV-1a) used to content-address figure blobs so
 *  identical images share one entry in `figures`. */
function fnv1a(str: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/** Resolve an image src: `attachment:<id>` → the stored data URL.
 *  When the figure bytes are missing (not yet persisted, async/load race, or
 *  data loss) this returns an EMPTY string rather than leaking the raw
 *  `attachment:<id>` scheme into `<img>.src` — the browser cannot load that
 *  scheme and would otherwise surface a "failed to load image" error. The
 *  image NodeView subscribes to the store and repaints the moment the bytes
 *  arrive, so a transiently missing figure never shows a broken-image icon.
 *  Any non-attachment src (http(s) / data: / relative path) passes through. */
export function resolveFigureSrc(src: string | null | undefined): string {
  const s = src ?? ''
  if (s.startsWith(FIGURE_PREFIX)) {
    const id = s.slice(FIGURE_PREFIX.length)
    const data = useProjectStore.getState().figures[id]
    return data ?? ''
  }
  return s
}

/**
 * Rewrite every `[[oldName]]` wiki-link in `md` to `[[newName]]` (#1242).
 * Matching is case-insensitive on the target name, mirroring the live
 * resolution in `nodes/wikilink.ts`; the replacement preserves the new name's
 * exact casing. A literal `[[x]]` inside a fenced code block (` ``` `) is
 * inert and is skipped, so code samples never get renamed. The dialect has no
 * alias syntax, but we still guard by stopping at the first `]]` so only the
 * target segment is ever touched.
 */
export function renameWikilinks(md: string, oldName: string, newName: string): string {
  if (!oldName || !newName || oldName === newName) return md
  const oldKey = oldName.trim().toLowerCase()
  if (!oldKey) return md
  const lines = md.split('\n')
  let inFence = false
  const out: string[] = []
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence
      out.push(line)
      continue
    }
    out.push(inFence ? line : rewriteWikilinksInLine(line, oldKey, newName))
  }
  return out.join('\n')
}

/** Replace `[[oldKey]]` occurrences (case-insensitive) within a single line. */
function rewriteWikilinksInLine(line: string, oldKey: string, newName: string): string {
  const re = /\[\[([^\]]*?)\]\]/g
  let result = ''
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(line)) !== null) {
    const inner = m[1]
    const target = inner.split('|')[0].trim()
    result += line.slice(last, m.index)
    if (target.toLowerCase() === oldKey) {
      // Preserve an optional alias (target|label) if a future dialect adds it.
      const alias = inner.includes('|') ? '|' + inner.slice(inner.indexOf('|') + 1) : ''
      result += `[[${newName}${alias}]]`
    } else {
      result += m[0]
    }
    last = m.index + m[0].length
  }
  result += line.slice(last)
  return result
}

export const useProjectStore = create<ProjectState>((set, get) => ({
  projectName: 'Untitled',
  docs: {},
  figures: {},
  folders: {},
  rootOrder: [],
  structureDirty: false,
  theme: 'light',
  explorerSort: { key: 'manual', dir: 'asc' },
  setExplorerSort: (sort) => set({ explorerSort: sort, structureDirty: true }),
  setProjectName: (name) => set({ projectName: name }),
  setTheme: (theme) => {
    set({ theme })
    const root = document.documentElement
    if (theme === 'system') {
      root.removeAttribute('data-theme')
    } else {
      root.setAttribute('data-theme', theme)
    }
    window.electron?.ipcRenderer?.send('theme:changed', theme)
  },
  pendingSelectDocId: null,
  requestSelectDoc: (id) => set({ pendingSelectDocId: id }),
  clearPendingSelectDoc: () => set({ pendingSelectDocId: null }),
  addDoc: (type, name, folderId) => {
    history.push()
    const existing = Object.values(get().docs).filter((d) => d.type === type).length
    const id = uid(type)
    const doc: ProjectDoc = {
      id,
      type,
      name: name ?? `${SEED[type as DocType] ?? 'Document'} ${existing + 1}`,
      modified: false,
      createdAt: Date.now(),
      folderId: folderId ?? null,
    }
    // A Sheet owns a dataset with the same id, so the grid and the plot
    // can share one source of truth.
    if (type === 'sheet') {
      useDatasetStore.getState().createDataset(id, doc.name)
    }
    set((s) => {
      const docs = { ...s.docs, [id]: doc }
      // Register the new doc in its container's ordered child list.
      let rootOrder = s.rootOrder
      let folders = s.folders
      if (doc.folderId && s.folders[doc.folderId]) {
        folders = {
          ...s.folders,
          [doc.folderId]: { ...s.folders[doc.folderId], childOrder: [...s.folders[doc.folderId].childOrder, id] },
        }
      } else {
        rootOrder = [...s.rootOrder, id]
      }
      return { docs, rootOrder, folders }
    })
    return doc
  },
  addGraphFromSheet: (datasetId, xCol, yCols, chartType, yAxisSide, errorCols, dimension, zCol, seriesDatasets, xErrorCol, labelCols, folderId) => {
    history.push()
    const existing = Object.values(get().docs).filter((d) => d.type === 'graph').length
    const dsName = (useDatasetStore.getState().datasets[datasetId]?.name ?? 'Data').replace(/[\\/:*?"<>|\x00-\x1f]/g, '')
    const id = uid('graph')
    const doc: ProjectDoc = {
      id,
      type: 'graph',
      name: `Graph ${existing + 1} - ${dsName}`,
      modified: false,
      createdAt: Date.now(),
      folderId: folderId ?? null,
      binding: { datasetId, xCol, yCols, chartType, yAxisSide, errorCols, dimension, zCol, seriesDatasets, xErrorCol, labelCols },
    }
    set((s) => {
      const docs = { ...s.docs, [id]: doc }
      let rootOrder = s.rootOrder
      let folders = s.folders
      if (doc.folderId && s.folders[doc.folderId]) {
        folders = {
          ...s.folders,
          [doc.folderId]: { ...s.folders[doc.folderId], childOrder: [...s.folders[doc.folderId].childOrder, id] },
        }
      } else {
        rootOrder = [...s.rootOrder, id]
      }
      return { docs, rootOrder, folders }
    })
    return doc
  },
  removeDoc: (id) => {
    history.push()
    const doc = get().docs[id]
    if (!doc) return
    const idsToRemove = [id]
    // A Sheet owns a dataset (same id) and may have graphs bound to it.
    // Remove the dataset and cascade-delete the bound graphs so we don't
    // leave broken/orphaned plots behind.
    if (doc.type === 'sheet') {
      useDatasetStore.getState().removeDataset(id)
      Object.values(get().docs).forEach((d) => {
        if (d.type === 'graph' && d.binding?.datasetId === id) idsToRemove.push(d.id)
      })
    }
    set((s) => {
      const next = { ...s.docs }
      idsToRemove.forEach((rid) => delete next[rid])
      // Also drop the removed docs from any container's ordered child list.
      const rootOrder = s.rootOrder.filter((x) => !idsToRemove.includes(x))
      const folders = { ...s.folders }
      for (const fid of Object.keys(folders)) {
        const co = folders[fid].childOrder
        if (co.some((x) => idsToRemove.includes(x))) {
          folders[fid] = { ...folders[fid], childOrder: co.filter((x) => !idsToRemove.includes(x)) }
        }
      }
      return { docs: next, rootOrder, folders }
    })
    // Close any open editor tabs referencing the removed docs.
    idsToRemove.forEach((rid) => useWorkspaceStore.getState().closeDoc(rid))
  },
  addFolder: (parentId, name) => {
    history.push()
    const id = uid('folder')
    const folder: ProjectFolder = { id, name: name ?? 'Folder', parentId, childOrder: [] }
    set((s) => {
      const folders = { ...s.folders, [id]: folder }
      let rootOrder = s.rootOrder
      let foldersNext = folders
      if (parentId && folders[parentId]) {
        foldersNext = {
          ...folders,
          [parentId]: { ...folders[parentId], childOrder: [...folders[parentId].childOrder, id] },
        }
      } else {
        rootOrder = [...s.rootOrder, id]
      }
      return { folders: foldersNext, rootOrder, structureDirty: true }
    })
    return get().folders[id]
  },
  removeFolder: (id) => {
    const folder = get().folders[id]
    if (!folder) return
    history.push()
    // Walk the subtree to collect every descendant folder + doc id.
    const folderIds = new Set<string>([id])
    const docIds: string[] = []
    const stack = [id]
    while (stack.length) {
      const cur = stack.pop() as string
      const f = get().folders[cur]
      if (!f) continue
      for (const child of f.childOrder) {
        if (get().folders[child]) {
          folderIds.add(child)
          stack.push(child)
        } else if (get().docs[child]) {
          docIds.push(child)
        }
      }
    }
    // Remove docs (cascades datasets / bound graphs / open tabs).
    docIds.forEach((did) => get().removeDoc(did))
    set((s) => {
      const folders = { ...s.folders }
      folderIds.forEach((fid) => delete folders[fid])
      const rootOrder = s.rootOrder.filter((x) => x !== id && !folderIds.has(x))
      // Strip the removed folder (and any removed descendant) from parents.
      for (const fid of Object.keys(folders)) {
        const co = folders[fid].childOrder
        if (co.some((x) => folderIds.has(x))) {
          folders[fid] = { ...folders[fid], childOrder: co.filter((x) => !folderIds.has(x)) }
        }
      }
      return { folders, rootOrder, structureDirty: true }
    })
  },
  renameFolder: (id, name) =>
    set((s) => (s.folders[id] ? { folders: { ...s.folders, [id]: { ...s.folders[id], name } }, structureDirty: true } : {})),
  setDocFolder: (docId, folderId) =>
    set((s) => {
      const doc = s.docs[docId]
      if (!doc) return {}
      const target = folderId ? s.folders[folderId] : null
      if (folderId && !target) return {}
      // Remove from the doc's current container.
      const rootOrder = s.rootOrder.filter((x) => x !== docId)
      const folders = { ...s.folders }
      for (const fid of Object.keys(folders)) {
        if (folders[fid].childOrder.includes(docId)) {
          folders[fid] = { ...folders[fid], childOrder: folders[fid].childOrder.filter((x) => x !== docId) }
        }
      }
      // Add to the target container.
      let rootOrder2 = rootOrder
      let folders2 = folders
      if (target) {
        folders2 = {
          ...folders,
          [folderId as string]: { ...folders[folderId as string], childOrder: [...folders[folderId as string].childOrder, docId] },
        }
      } else {
        rootOrder2 = [...rootOrder, docId]
      }
      return {
        docs: { ...s.docs, [docId]: { ...doc, folderId: folderId } },
        folders: folders2,
        rootOrder: rootOrder2,
        structureDirty: true,
      }
    }),
  moveNode: (id, targetFolderId, index) =>
    set((s) => {
      // A folder can't be moved into itself or one of its own descendants.
      if (s.folders[id]) {
        if (targetFolderId === id) return {}
        let cur = targetFolderId ? s.folders[targetFolderId] : null
        const seen = new Set<string>()
        while (cur) {
          if (cur.id === id) return {}
          if (seen.has(cur.id)) break
          seen.add(cur.id)
          cur = cur.parentId ? s.folders[cur.parentId] : null
        }
      }
      // Remove from current container.
      const rootOrder = s.rootOrder.filter((x) => x !== id)
      const folders = { ...s.folders }
      for (const fid of Object.keys(folders)) {
        if (folders[fid].childOrder.includes(id)) {
          folders[fid] = { ...folders[fid], childOrder: folders[fid].childOrder.filter((x) => x !== id) }
        }
      }
      // Insert into the target container at the requested position (append if omitted).
      let rootOrder2 = rootOrder
      let folders2 = folders
      if (targetFolderId && s.folders[targetFolderId]) {
        // Use the already-filtered `folders` (id removed) so an intra-folder
        // reorder doesn't leave a duplicate id behind.
        const arr = [...folders[targetFolderId].childOrder]
        const idx = index == null ? arr.length : Math.max(0, Math.min(index, arr.length))
        arr.splice(idx, 0, id)
        folders2 = { ...folders, [targetFolderId]: { ...folders[targetFolderId], childOrder: arr } }
      } else {
        const arr = [...rootOrder]
        const idx = index == null ? arr.length : Math.max(0, Math.min(index, arr.length))
        arr.splice(idx, 0, id)
        rootOrder2 = arr
      }
      // Keep a doc's folderId in sync with its container.
      const docs = s.docs[id] ? { ...s.docs, [id]: { ...s.docs[id], folderId: targetFolderId } } : s.docs
      const folders3 = s.folders[id]
        ? { ...folders2, [id]: { ...folders2[id], parentId: targetFolderId } }
        : folders2

      return { rootOrder: rootOrder2, folders: folders3, docs, structureDirty: true }
    }),
  renameDoc: (id, name) => {
    history.push()
    set((s) => {
      const old = s.docs[id]
      const oldName = old?.name ?? ''
      const docs = { ...s.docs }
      // Rename the doc itself. `name` is persisted in the serialized docs, so
      // an unsaved rename is real data loss — flip the dirty flag like any
      // other content edit.
      if (old) docs[id] = { ...old, name, modified: true }
      // A wiki-link resolves by document NAME, so any article that referenced
      // the old name must point at the new one too (#1242). Scan every article
      // (including the renamed doc's own `mdText`) and rewrite `[[oldName]]`.
      // Fenced code blocks are skipped by `renameWikilinks`; the case-insensitive
      // `includes` guard avoids a full walk when nothing references the name
      // under any casing.
      if (oldName) {
        const needle = `[[${oldName.toLowerCase()}`
        for (const key of Object.keys(docs)) {
          const d = docs[key]
          if (
            d.type === 'article' &&
            typeof d.mdText === 'string' &&
            d.mdText.toLowerCase().includes(needle)
          ) {
            docs[key] = { ...d, mdText: renameWikilinks(d.mdText, oldName, name), modified: true }
          }
        }
      }
      return { docs }
    })
  },
  renameNodes: (ids, mapper) => {
    if (!ids.length) return
    history.push()
    set((s) => {
      const docs = { ...s.docs }
      const folders = { ...s.folders }
      ids.forEach((id, i) => {
        const name = mapper(id, i).trim()
        if (!name) return
        if (docs[id]) docs[id] = { ...docs[id], name }
        else if (folders[id]) folders[id] = { ...folders[id], name }
      })
      return { docs, folders, structureDirty: true }
    })
  },
  moveNodes: (ids, targetFolderId) => {
    if (!ids.length) return
    history.push()
    set((s) => {
      const sel = new Set(ids)
      // A node nested inside another selected node should travel with its
      // parent rather than being moved independently, so only move the roots.
      const isInsideSelected = (id: string): boolean => {
        let cur = s.folders[id]?.parentId ?? (s.docs[id]?.folderId ?? null)
        const seen = new Set<string>()
        while (cur) {
          if (sel.has(cur)) return true
          if (seen.has(cur)) break
          seen.add(cur)
          cur = s.folders[cur]?.parentId ?? (s.docs[cur]?.folderId ?? null)
        }
        return false
      }
      const roots = ids.filter((id) => !isInsideSelected(id))
      if (!roots.length) return {}
      // Guard: a folder can't move into itself or one of its descendants.
      const invalidTarget = (id: string): boolean => {
        if (!s.folders[id]) return false
        if (targetFolderId === id) return true
        let cur = targetFolderId ? s.folders[targetFolderId] : null
        const seen = new Set<string>()
        while (cur) {
          if (cur.id === id) return true
          if (seen.has(cur.id)) break
          seen.add(cur.id)
          cur = cur.parentId ? s.folders[cur.parentId] : null
        }
        return false
      }
      // Detach every root from its current container.
      let rootOrder = s.rootOrder.filter((x) => !roots.includes(x))
      const folders = { ...s.folders }
      for (const fid of Object.keys(folders)) {
        if (folders[fid].childOrder.some((x) => roots.includes(x))) {
          folders[fid] = { ...folders[fid], childOrder: folders[fid].childOrder.filter((x) => !roots.includes(x)) }
        }
      }
      const docs = { ...s.docs }
      for (const id of roots) {
        if (invalidTarget(id)) continue
        if (targetFolderId && s.folders[targetFolderId]) {
          folders[targetFolderId] = {
            ...folders[targetFolderId],
            childOrder: [...folders[targetFolderId].childOrder, id],
          }
          if (folders[id]) folders[id] = { ...folders[id], parentId: targetFolderId }
          else if (docs[id]) docs[id] = { ...docs[id], folderId: targetFolderId }
        } else {
          rootOrder = [...rootOrder, id]
          if (folders[id]) folders[id] = { ...folders[id], parentId: null }
          else if (docs[id]) docs[id] = { ...docs[id], folderId: null }
        }
      }
      return { rootOrder, folders, docs, structureDirty: true }
    })
  },
  markModified: (id, modified) =>
    set((s) => {
      // Existence guard: the dataset→dirty subscription in persistence.ts may
      // fire for a dataset whose doc was never registered (addDoc('sheet')
      // creates the dataset before the doc enters the store). Without the
      // guard the spread would fabricate an empty `{ modified }` doc shell.
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, modified } } }
    }),
  clearAllModified: () =>
    set((s) => {
      const next = { ...s.docs }
      for (const id of Object.keys(next)) {
        if (next[id].modified) next[id] = { ...next[id], modified: false }
      }
      return { docs: next, structureDirty: false }
    }),
  setStructure: (id, structure) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, structure, modified: true } } }
    }),
  setStructureKet: (id, structureKet) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, structureKet, modified: true } } }
    }),
  setSketcherView: (id, sketcherView) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, sketcherView, modified: true } } }
    }),
  setSketcherSettings: (id, sketcherSettings) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, sketcherSettings, modified: true } } }
    }),
  setSketcherStyle: (id, sketcherStyle) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, sketcherStyle, modified: true } } }
    }),
  setCanvasContent: (id, content) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      // Only flip the dirty flag when the content actually changed. The canvas
      // autosave fires on every edit AND on teardown (when the canvas unmounts
      // during app close); without this guard it re-marks the doc dirty right
      // after a save, causing a spurious "Unsaved changes?" prompt on close.
      const changed = doc.content !== content
      return {
        docs: { ...s.docs, [id]: { ...doc, content, modified: changed ? true : doc.modified } },
      }
    }),
  setMolecule: (id, payload, skipHistory = false) => {
    const mlcl = normalizeMlclDoc(payload)
    if (!mlcl) return
    if (!skipHistory) history.push()
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, molecule: mlcl, modified: true } } }
    })
  },
  setFlow: (id, model) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      // Only flip the dirty flag when the model actually changed (the Flow
      // viewer persists on every edit); this never pushes a history entry
      // because the viewer pushes its own entries on meaningful gestures.
      const changed = doc.flow !== model
      return {
        docs: { ...s.docs, [id]: { ...doc, flow: model, modified: changed ? true : doc.modified } },
      }
    }),
  setDocNote: (id, note) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      const changed = doc.note !== note
      return {
        docs: { ...s.docs, [id]: { ...doc, note, modified: changed ? true : doc.modified } },
      }
    }),
  setDocNoteChunks: (id, chunks) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      const prev = doc.noteChunks ?? []
      const changed =
        prev.length !== chunks.length || prev.some((c, i) => c !== chunks[i])
      if (!changed) return {}
      return {
        docs: {
          ...s.docs,
          [id]: { ...doc, noteChunks: chunks, modified: true },
        },
      }
    }),
  setGraphPlot: (id, cfg) => {
    history.push()
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, plotConfig: cfg, modified: true } } }
    })
  },
  setArticleText: (id, text) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      const changed = doc.mdText !== text
      return {
        docs: { ...s.docs, [id]: { ...doc, mdText: text, modified: changed ? true : doc.modified } },
      }
    }),
  addFigure: (dataUrl) => {
    const id = `fig_${fnv1a(dataUrl).toString(36)}`
    set((s) => (s.figures[id] ? {} : { figures: { ...s.figures, [id]: dataUrl } }))
    return id
  },
  setArticleLayout: (id, layout) =>
    set((s) => {
      const doc = s.docs[id]
      if (!doc) return {}
      return { docs: { ...s.docs, [id]: { ...doc, articleLayout: layout, modified: true } } }
    }),
  docsByType: (type) => Object.values(get().docs).filter((d) => d.type === type),
  clipboard: null,
  clipboardStyle: null,
  copyDoc: (id) => {
    const st = get()
    const build = (nid: string): ClipboardPayload | null => {
      if (st.folders[nid]) {
        const f = st.folders[nid]
        return { kind: 'folder', folder: deepClone(f), children: f.childOrder.map((c) => build(c)).filter(Boolean) as ClipboardPayload[] }
      }
      const d = st.docs[nid]
      if (!d) return null
      const dataset = d.type === 'sheet' ? deepClone(useDatasetStore.getState().datasets[nid]) : undefined
      return { kind: 'doc', doc: deepClone(d), dataset }
    }
    set({ clipboard: build(id) })
  },
  pasteDoc: (folderId) => {
    const st = get()
    const clip = st.clipboard
    if (!clip) return
    const suffix = copySuffix()
    history.push()
    const newDocs: Record<string, ProjectDoc> = {}
    const newFolders: Record<string, ProjectFolder> = {}
    const newDatasets: Record<string, Dataset> = {}
    // (parentId, childId) pairs so we can re-link containers after remapping ids.
    const links: Array<{ parentId: string | null; childId: string }> = []

    const materialize = (payload: ClipboardPayload, parentId: string | null): string => {
      if (payload.kind === 'doc') {
        const newId = uid(payload.doc.type)
        const newDoc: ProjectDoc = {
          ...deepClone(payload.doc),
          id: newId,
          name: `${payload.doc.name} ${suffix}`,
          createdAt: Date.now(),
          folderId: parentId,
          modified: false,
        }
        newDocs[newId] = newDoc
        if (payload.doc.type === 'sheet' && payload.dataset) {
          newDatasets[newId] = { ...deepClone(payload.dataset), id: newId, name: newDoc.name }
        }
        links.push({ parentId, childId: newId })
        return newId
      }
      const newFolderId = uid('folder')
      newFolders[newFolderId] = {
        ...deepClone(payload.folder),
        id: newFolderId,
        parentId,
        childOrder: [],
      }
      links.push({ parentId, childId: newFolderId })
      payload.children.forEach((c) => materialize(c, newFolderId))
      return newFolderId
    }
    materialize(clip, folderId ?? null)

    // Rebuild each new folder's ordered child list from the remapped links.
    for (const fid of Object.keys(newFolders)) {
      newFolders[fid].childOrder = links.filter((l) => l.parentId === fid).map((l) => l.childId)
    }
    const rootChildren = links.filter((l) => l.parentId === null).map((l) => l.childId)

    const folders = { ...st.folders, ...newFolders }
    let rootOrder = st.rootOrder
    if (folderId && folders[folderId]) {
      folders[folderId] = { ...folders[folderId], childOrder: [...folders[folderId].childOrder, ...rootChildren] }
    } else {
      rootOrder = [...st.rootOrder, ...rootChildren]
    }
    set({ docs: { ...st.docs, ...newDocs }, folders, rootOrder, structureDirty: true })
    if (Object.keys(newDatasets).length) {
      useDatasetStore.setState((s) => ({ datasets: { ...s.datasets, ...newDatasets } }))
    }
  },
  copyStyle: (docId) => {
    const doc = get().docs[docId]
    // Prefer the persisted plot config (written by the GraphViewer on render).
    // Fall back to the graph's dataset binding so Copy Style also works on graphs
    // that were never opened in the GraphViewer (they only carry `binding`, no
    // `plotConfig`). Either way the clipboard always gets a non-null snapshot, so
    // the Paste Style button is never stuck disabled.
    // Fall back to `{}` (never undefined) so Copy Style ALWAYS produces a
    // non-null clipboard. A freshly created graph (New > Graph) carries neither
    // `plotConfig` nor `binding` — bailing out there left `clipboardStyle` null
    // and the Paste Style button permanently disabled.
    const pc: Partial<PlotConfig> =
      doc?.plotConfig ?? (doc?.binding ? bindingStyleFields(doc.binding) : {})
    // Series-level style / assignment maps are keyed by the SOURCE graph's
    // column ids. To make "copy style" useful across graphs with different
    // columns, snapshot them as ORDERED arrays (in the source's yCols order)
    // and reapply them to the TARGET's series by position in pasteStyle.
    const order = (pc.yCols ?? []) as string[]
    const out: Record<string, unknown> = {}
    for (const key of Object.keys(pc) as (keyof PlotConfig)[]) {
      if (STYLE_EXCLUDE.has(key)) continue
      // These three are remapped by order below, not copied verbatim.
      if (key === 'seriesStyles' || key === 'yAxisSide' || key === 'errorCols') continue
      const val = (pc as any)[key]
      // Skip keys the source never really set. Copying an explicit `undefined`
      // would overwrite the target's own value with nothing on paste.
      if (val === undefined) continue
      ;(out as any)[key] = deepClone(val)
    }
    // Strip the right-axis range/break/tick but keep its label + log flag.
    if (out.yAxisR) {
      const { min, max, break: brk, tickAnchor, tickStep, ...rest } = out.yAxisR as Record<string, unknown>
      ;(out as any).yAxisR = rest
    }
    // Only snap the per-series style when the source actually carries one
    // (a binding-only fallback has none, and forcing {} here would otherwise
    // wipe the target's existing series colors on paste).
    if (pc.seriesStyles) {
      // The live GraphViewer + buildGraphOption key seriesStyles by the RAW
      // column id (`col1`), NOT `s:col1` (that prefix is only used by layerVis).
      // bindingToPlotConfig historically seeded them as `s:col1`, so accept both
      // spellings when snapping to stay robust across graphs.
      const rawS = pc.seriesStyles as Record<string, unknown> | undefined
      ;(out as any).seriesStylesByOrder = order.map((cid) =>
        deepClone((rawS?.[`s:${cid}`] ?? rawS?.[cid] ?? {}) as Record<string, unknown>),
      )
    }
    ;(out as any).yAxisSideByOrder = order.map((cid) => (pc.yAxisSide as Record<string, string> | undefined)?.[cid])
    ;(out as any).errorColsByOrder = order.map((cid) => (pc.errorCols as Record<string, string> | undefined)?.[cid])
    set({ clipboardStyle: out as Partial<PlotConfig> })
  },
  pasteStyle: (docId) => {
    const st = get()
    const clip = st.clipboardStyle as Record<string, unknown> | null
    if (!clip) return
    const doc = st.docs[docId]
    if (!doc) return
    const current =
      doc.plotConfig ?? (doc.binding ? bindingToPlotConfig(doc.binding) : ({} as PlotConfig))
    // Target series order — the column ids we map the ordered style snapshot onto.
    const targetOrder = (
      current.yCols ??
      (doc.binding?.yCols as string[] | undefined) ??
      []
    ) as string[]
    const merged: Record<string, unknown> = { ...(current as unknown as Record<string, unknown>) }
    for (const [k, v] of Object.entries(clip)) {
      if (k === 'yAxisR') {
        merged.yAxisR = { ...(current.yAxisR ?? {}), ...(v as object) }
      } else if (k === 'seriesStylesByOrder') {
        // Re-apply by the RAW column id — that is what the renderer (buildGraphOption)
        // and the GraphViewer's live seriesStyles use as the key. MERGE into the
        // target's existing seriesStyles so extra target series are not wiped, and
        // skip empty `{}` source entries (a default series) so we never reset a
        // target series that the source did not actually customize.
        const base = { ...(merged.seriesStyles as Record<string, unknown> | undefined) } as Record<string, unknown>
        ;(v as unknown[]).forEach((style, i) => {
          if (targetOrder[i] && style && Object.keys(style as object).length > 0) {
            base[targetOrder[i]] = style
          }
        })
        merged.seriesStyles = base
      } else if (k === 'yAxisSideByOrder') {
        const base = { ...(merged.yAxisSide as Record<string, string> | undefined) } as Record<string, string>
        ;(v as unknown[]).forEach((side, i) => {
          if (targetOrder[i] && side != null) base[targetOrder[i]] = side as string
        })
        merged.yAxisSide = base
      } else if (k === 'errorColsByOrder') {
        const base = { ...(merged.errorCols as Record<string, string> | undefined) } as Record<string, string>
        ;(v as unknown[]).forEach((ec, i) => {
          if (targetOrder[i] && ec != null) base[targetOrder[i]] = ec as string
        })
        merged.errorCols = base
      } else if (k.endsWith('ByOrder')) {
        // ignore any unexpected order-key (safety net)
      } else {
        ;(merged as any)[k] = v
      }
    }
    // Defensive: never let the snapshot overwrite data binding or axis range.
    STYLE_EXCLUDE.forEach((k) => {
      ;(merged as any)[k] = (current as any)[k]
    })
    get().setGraphPlot(docId, merged as unknown as PlotConfig)
  },
}))
