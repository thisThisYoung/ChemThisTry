import { useProjectStore } from './projectStore'
import { useDatasetStore } from './datasetStore'
import { useWorkspaceStore } from './workspaceStore'
import { setHistoryEnabled } from './historyStore'
import type { ProjectDoc } from '../types'
import { normalizeMlclDoc } from '../lib/mlcl'

export interface ProjectFile {
  version: 1
  projectName: string
  theme: 'light' | 'dark' | 'system'
  docs: ReturnType<typeof useProjectStore.getState>['docs']
  figures: ReturnType<typeof useProjectStore.getState>['figures']
  folders: ReturnType<typeof useProjectStore.getState>['folders']
  rootOrder: ReturnType<typeof useProjectStore.getState>['rootOrder']
  explorerSort: ReturnType<typeof useProjectStore.getState>['explorerSort']
  datasets: ReturnType<typeof useDatasetStore.getState>['datasets']
  panes: ReturnType<typeof useWorkspaceStore.getState>['panes']
  activePaneId: string
  viewports: ReturnType<typeof useWorkspaceStore.getState>['viewports']
}

/** Gather the full project state into a single serialisable object (.ctt). */
export function serializeProject(): ProjectFile {
  const p = useProjectStore.getState()
  const d = useDatasetStore.getState()
  const w = useWorkspaceStore.getState()
  return {
    version: 1,
    projectName: p.projectName,
    theme: p.theme,
    docs: p.docs,
    figures: p.figures,
    folders: p.folders,
    rootOrder: p.rootOrder,
    explorerSort: p.explorerSort,
    datasets: d.datasets,
    panes: w.panes,
    activePaneId: w.activePaneId,
    viewports: w.viewports,
  }
}

/** >0 while loadProject is bulk-swapping store state (dataset edits during
 *  rehydration must not mark docs dirty). */
let hydrating = 0

/** Rehydrate all stores from a parsed project file. */
export function loadProject(data: ProjectFile) {
  // Suppress the dataset→dirty subscription below while the whole project is
  // being swapped in: a bulk load looks like every dataset changed, and we
  // must not mark freshly-loaded docs as modified. try/finally keeps the
  // guard consistent even if rehydration throws midway.
  hydrating++
  try {
    setHistoryEnabled(false)
    // Legacy projects have no folder tree: treat every doc as living at the root
    // and appear in load order. Normalise `folderId` to null for safety.
    const legacyDocs = data.docs ?? {}
    const docs = Object.fromEntries(
      Object.entries(legacyDocs).map(([k, v]) => {
        const src = v as ProjectDoc
        const doc: ProjectDoc = { ...src, folderId: src.folderId ?? null, createdAt: src.createdAt ?? 0 }
        // Backward-compat: the document type was renamed `diagram` → `drawer` →
        // `flow` → `flowviewer`. The old `diagram` / `drawer` keys carried
        // draw.io (diagrams.net) XML. The Flow viewer is now a self-built React
        // Flow editor whose model is a JSON string `{nodes, edges}`; legacy
        // draw.io XML cannot be rendered and is treated as empty (parseFlow()
        // drops `<mxGraphModel` content). We still migrate the key across so the
        // field exists, but the XML is ignored.
        const raw = v as unknown as Record<string, unknown>
        if (raw.diagram != null && doc.flow == null) {
          doc.flow = raw.diagram as string
        }
        if (raw.drawer != null && doc.flow == null) {
          doc.flow = raw.drawer as string
        }
        // Backward-compat: remap any legacy `doc.type` (diagram / drawer / flow)
        // onto the current viewer type so old .ctt files still open in the
        // FlowViewer. Future saves persist the migrated value.
        if (doc.type === 'diagram' || doc.type === 'drawer' || doc.type === 'flow') {
          doc.type = 'flowviewer'
        }
        // Backward-compat: old .ctt projects stored `doc.molecule` as a flat
        // { text, format, view?, bonds? } object. Migrate to the canonical
        // .mlcl envelope so every loaded molecule doc has one shape.
        if (doc.type === 'molecule' && doc.molecule) {
          const mlcl = normalizeMlclDoc(doc.molecule as any)
          if (mlcl) doc.molecule = mlcl
        }
        return [k, doc]
      }),
    ) as Record<string, ProjectDoc>
    const folders = data.folders ?? {}
    const rootOrder =
      data.rootOrder ?? Object.keys(docs)
    useProjectStore.setState({
      projectName: data.projectName ?? 'Untitled',
      // 'system' is no longer offered in Preferences (see #937); coerce any
      // legacy stored value to 'light' so the segmented control always has a valid
      // active state and we never leave the theme in an unselectable value.
      theme: (data.theme === 'system' ? 'light' : data.theme) ?? 'light',
      docs,
      figures: data.figures ?? {},
      folders,
      rootOrder,
      // The freshly loaded project matches its on-disk file — drop any
      // structure-dirty flag left over from the previous project.
      structureDirty: false,
      explorerSort: data.explorerSort ?? { key: 'manual', dir: 'asc' },
    })
    useDatasetStore.setState({ datasets: data.datasets ?? {} })
    useWorkspaceStore.setState({
      panes: data.panes ?? [],
      activePaneId: data.activePaneId ?? '',
      viewports: data.viewports ?? {},
    })
    setHistoryEnabled(true)
  } finally {
    hydrating--
  }
}

// ── Sheet-data dirty wiring ──────────────────────────────────────────────
// Datasets live in datasetStore, but the close guard (App.tsx 'app:before-close')
// and the status-bar "Unsaved" indicator both key off `ProjectDoc.modified`.
// Sheet edits used to bypass the dirty flag entirely (datasetStore mutations
// never touched projectStore), so closing the app silently discarded grid
// edits. A sheet doc shares its id with its dataset (see addDoc), so any
// dataset mutation, addition or removal marks the owning doc dirty.
useDatasetStore.subscribe((state, prev) => {
  if (hydrating > 0) return
  const next = state.datasets
  const prevDs = prev.datasets
  if (next === prevDs) return
  const proj = useProjectStore.getState()
  // Changed or added datasets → mark the owning doc.
  for (const id of Object.keys(next)) {
    if (next[id] !== prevDs[id]) proj.markModified(id, true)
  }
  // Removed datasets → the owning doc lost content; still dirty.
  for (const id of Object.keys(prevDs)) {
    if (!(id in next)) proj.markModified(id, true)
  }
})
