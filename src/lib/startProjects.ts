import type { DocType, MoleculeView } from '../types'
import { useProjectStore } from '../store/projectStore'
import { useDatasetStore } from '../store/datasetStore'
import { useWorkspaceStore, makePane } from '../store/workspaceStore'
import { setHistoryEnabled } from '../store/historyStore'
import { openProjectByPath, removeRecentProject, getRecentProjects, clearCurrentProjectPath } from './projectIO'
import { useStartStore } from './startStore'

export { getRecentProjects, removeRecentProject }

import { CRN_PDB } from './samplePdbs'

/** Clear the main process's remembered `.ctt` save path so the first Save
 *  after creating a new project prompts for a location instead of overwriting
 *  a previously-opened file. No-op on the web build. */
function clearProjectPath() {
  window.electron?.ipcRenderer?.invoke('project:clear-path').catch(() => {})
  // Also drop the renderer's mirror so an in-app rename of the new project
  // doesn't mistakenly refresh a stale recent entry from the previous file.
  clearCurrentProjectPath()
}

/** Reset every project store to a pristine empty state (no docs, datasets,
 *  open tabs). Used as the foundation for both blank and template projects. */
function resetStoresToEmpty() {
  const newPane = makePane()
  useProjectStore.setState({
    projectName: 'Untitled',
    docs: {},
    folders: {},
    rootOrder: [],
    explorerSort: { key: 'manual', dir: 'asc' },
  })
  useDatasetStore.setState({ datasets: {} })
  useWorkspaceStore.setState({ panes: [newPane], activePaneId: newPane.id })
}

/** Create a brand-new, completely empty project and close the start screen.
 *  Pass `name` to give the project a title up front. */
export function createBlankProject(name?: string) {
  setHistoryEnabled(false)
  resetStoresToEmpty()
  if (name && name.trim()) useProjectStore.getState().setProjectName(name.trim())
  useProjectStore.getState().clearAllModified()
  setHistoryEnabled(true)
  clearProjectPath()
  useStartStore.getState().hide()
}

/** Create a new project pre-seeded with a demo kinetics dataset + error-bar
 *  graph, then open the graph. Mirrors the old first-launch sample so users
 *  land in a populated, demonstrable project. Pass `name` to title it. */
export function createTemplateProject(name?: string) {
  setHistoryEnabled(false)
  resetStoresToEmpty()
  // Name the project so it doesn't read as "Untitled" until first save.
  useProjectStore.getState().setProjectName(name && name.trim() ? name.trim() : 'Template Project')

  const project = useProjectStore.getState()
  const ds = useDatasetStore.getState()

  // Seed the demo dataset + sheet.
  const sheetDoc = project.addDoc('sheet', 'Kinetics Example')
  ds.seedKinetics(sheetDoc.id)

  // Resolve the seeded columns by *name* to their stable *ids*. The GraphViewer
  // looks columns up by id (not name), so the graph binding must reference ids —
  // passing names here (the original bug) produced a blank graph because no
  // column id ever matched "Time"/"Signal"/"Error".
  const seededDs = useDatasetStore.getState().datasets[sheetDoc.id]
  const colId = (name: string) => seededDs?.columns.find((c) => c.name === name)?.id ?? name
  const timeId = colId('Time')
  const signalId = colId('Signal')
  const errorId = colId('Error')

  // Build an error-bar graph from the seeded columns.
  const graphDoc = project.addGraphFromSheet(
    sheetDoc.id,
    timeId,
    [signalId],
    'errorbar',
    { [signalId]: 'left' },
    { [signalId]: errorId },
  )

  useWorkspaceStore.getState().openDoc(graphDoc)
  project.clearAllModified()
  setHistoryEnabled(true)
  clearProjectPath()
  useStartStore.getState().hide()
}

/** Internal: build a brand-new project seeded with a single document of the
 *  given type, then open that document so it becomes the project's home page.
 *  Used by the Sketcher / Moleculer / Canvas / Flow template starters. The
 *  plugin-registered `flowviewer` type rides on the `AnyDocType` (string)
 *  overload of `addDoc` — the viewer resolves through the plugin registry. */
function createSeededDocProject(
  type: DocType | 'flowviewer',
  defaultName: string,
  name?: string,
) {
  setHistoryEnabled(false)
  resetStoresToEmpty()
  useProjectStore.getState().setProjectName(name && name.trim() ? name.trim() : defaultName)
  const project = useProjectStore.getState()
  const doc = project.addDoc(type)
  useWorkspaceStore.getState().openDoc(doc)
  project.clearAllModified()
  setHistoryEnabled(true)
  clearProjectPath()
  useStartStore.getState().hide()
}

/** Create a project seeded with a blank Sketcher document as the home page. */
export function createSketcherProject(name?: string) {
  createSeededDocProject('sketch', 'Sketcher Project', name)
}

/** Create a project seeded with a Moleculer document pre-loaded with the
 *  1CRN (crambin) sample protein, rendered in cartoon style so the user lands
 *  directly on a populated 3D protein view demonstrating secondary structure. */
export function createMoleculerProject(name?: string) {
  setHistoryEnabled(false)
  resetStoresToEmpty()
  useProjectStore.getState().setProjectName(name && name.trim() ? name.trim() : 'Moleculer Project')
  const project = useProjectStore.getState()
  const doc = project.addDoc('molecule', name && name.trim() ? name.trim() : 'Protein Example (1CRN)')
  const view: MoleculeView = {
    style: 'cartoon',
    atomScale: 0.3,
    bondRadius: 0.12,
    colorScheme: 'cpk',
    uniformColor: '#4f8cf7',
    showUnitCell: false,
    showAxes: false,
    spin: false,
    spinSpeed: 1,
    bgColor: '#ffffff',
    showAtoms: true,
    showBonds: true,
    showPolyhedra: false,
    showBoundaryAtoms: true,
    showAtomLabels: false,
    showAtomIndices: false,
    cellLineWidth: 2,
    bondVis: {},
    atomOverrides: {},
    surface: 'none',
    surfaceOpacity: 0.6,
    renderStyle: 'standard',
    outlineColor: '#000000',
    outlineWidth: 0.1,
    selected: [],
    selectedBonds: [],
    measurements: [],
  }
  project.setMolecule(doc.id, { text: CRN_PDB, format: 'pdb', view }, true)
  useWorkspaceStore.getState().openDoc(doc)
  project.clearAllModified()
  setHistoryEnabled(true)
  clearProjectPath()
  useStartStore.getState().hide()
}

/** Create a project seeded with a blank Canvas document as the home page. */
export function createCanvasProject(name?: string) {
  createSeededDocProject('canvas', 'Canvas Project', name)
}

/**
 * Demo article the `article` template seeds. Deliberately touches every
 * construct the Articler editor renders — headings H1–H6, inline marks, a GFM
 * table, list / task / quote blocks, math (block + inline), code, links and a
 * wiki link — so a fresh project doubles as a one-page feature tour.
 *
 * Each block sits in its own paragraph (blank line between blocks): Markdown
 * treats a single newline as a soft break inside one paragraph, so without the
 * separators the first save would collapse the tour into a wall of text and
 * the fenced code block and `$$` block math each need their own paragraph or
 * they degrade to inline.
 */
export const ARTICLE_TEMPLATE_MD = `# 一级标题

## 二级标题

### 三级标题

#### 四级标题

##### 五级标题

###### 六级标题

正文<sup>上标</sup><sub>下标</sub>**加粗***斜体*~~删除线~~<u>下划线</u>==高亮== \`行内代码\`$行内公式$

| 表头  |     |
| --- | --- |
| 表格  |     |

- 无序列表

1. 有序列表

- [ ] 待办事项

- [x] 完成事项

> 引用块

\`\`\`
代码块
\`\`\`

$$
公式块
$$

[外部链接](https://cn.bing.com/)

[[双链链接]]`

/** Create a project seeded with a blank Flow (diagram) document as the home
 *  page. Only offered by the start wizard while the FlowViewer plugin is
 *  enabled — the wizard greys the card out of the list otherwise. */
export function createFlowProject(name?: string) {
  createSeededDocProject('flowviewer', 'Flow Project', name)
}

/** Create a project seeded with an article document carrying the demo text
 *  above. Only offered while the Articler plugin is enabled. */
export function createArticleProject(name?: string) {
  setHistoryEnabled(false)
  resetStoresToEmpty()
  useProjectStore.getState().setProjectName(name && name.trim() ? name.trim() : 'Article Project')
  const project = useProjectStore.getState()
  const doc = project.addDoc('article', name && name.trim() ? name.trim() : '示例文章')
  project.setArticleText(doc.id, ARTICLE_TEMPLATE_MD)
  // Seed a second, empty article doc named exactly like the sample's
  // `[[双链链接]]` wiki link, so clicking that link navigates to it
  // (Obsidian-style, resolved by document name in WikiLink.resolveTarget).
  const linkDoc = project.addDoc('article', '双链链接')
  project.setArticleText(linkDoc.id, '')
  useWorkspaceStore.getState().openDoc(doc)
  project.clearAllModified()
  setHistoryEnabled(true)
  clearProjectPath()
  useStartStore.getState().hide()
}

/** Open a project from the recent list and close the start screen. On failure
 *  (e.g. the file was moved or deleted) the entry is dropped from recents. */
export async function openRecentProject(filePath: string): Promise<void> {
  const wasVisible = useStartStore.getState().visible
  const outcome = await openProjectByPath(filePath)
  if (outcome.status === 'loaded') {
    useStartStore.getState().hide()
    return
  }
  if (outcome.status === 'error') {
    removeRecentProject(filePath)
    if (wasVisible) throw new Error(outcome.error || `Failed to open ${filePath}`)
    return
  }
  // cancelled: keep the screen up, no error.
}

/** Query the main process: did the app launch directly into an opened file? */
export async function getStartupInfo(): Promise<{ openedFile: boolean }> {
  if (!window.electron) return { openedFile: false }
  try {
    return (await window.electron.ipcRenderer.invoke('app:startup-info')) as { openedFile: boolean }
  } catch {
    return { openedFile: false }
  }
}

/** Pull the `.ctt` path the OS handed us at launch (double-click / argv). The
 *  renderer calls this once mounted so the load is race-free; returns null when
 *  there is no pending path. Consuming it also clears the main-process queue. */
export async function takeOpenPath(): Promise<string | null> {
  if (!window.electron) return null
  try {
    const p = await window.electron.ipcRenderer.invoke('app:take-open-path')
    return typeof p === 'string' && p ? p : null
  } catch {
    return null
  }
}
