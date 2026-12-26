// Unified OS-file import router: given a list of File objects (from a drag
// gesture, a native open dialog or an <input type="file"> picker), decide by
// extension which module opens each one and perform the import. Previously
// this logic lived inline in App.tsx's drag-and-drop effect; extracting it
// lets the File ▸ Import… menu action (and the web build) reuse the exact
// same routing, so drag-and-drop and menu imports always agree.
//
// Routes (checked in this order, so earlier matchers win):
//   • image:    .png .jpg .jpeg .gif .bmp .webp .svg .tif .tiff → Canvas
//   • sketcher: .cdx .cdxml .smi .smiles .rxn .inchi .ket .cml   → Sketcher
//   • molecule: .cif .pdb .xyz .mol .mol2 .sdf .pqr .mlcl
//               .vesta .vasp .poscar .contcar .gjf (or bare POSCAR/CONTCAR)
//   • data:     .csv .tsv .tab .txt .dat .prn → DataViewer import dialog
//   • article:  .md .markdown → Articler
import { useProjectStore } from '../store/projectStore'
import { useWorkspaceStore } from '../store/workspaceStore'
import { useConsoleStore } from '../store/consoleStore'
import { useCanvasExportStore } from './canvasExport'
import { setPendingDropFiles } from './pendingDropImport'
import { setPendingSketchImport } from './sketcherDrop'
import { extractVestaStructure } from '../components/moleculer/symmetry'
import { normalizeMlclDoc } from './mlcl'
import { sanitizeDocName } from './sanitize'

export const MOLECULE_EXTS = ['.cif', '.pdb', '.xyz', '.mol', '.mol2', '.sdf', '.pqr', '.mlcl', '.vesta', '.vasp', '.poscar', '.contcar', '.gjf']
export const DATA_EXTS = ['.csv', '.tsv', '.tab', '.txt', '.dat', '.prn']
export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.svg', '.tif', '.tiff']
export const SKETCHER_EXTS = ['.cdx', '.cdxml', '.smi', '.smiles', '.rxn', '.inchi', '.ket', '.cml']
export const ARTICLE_EXTS = ['.md', '.markdown']

/** `accept` attribute for the web <input type="file"> picker (Import… on web). */
export const IMPORT_ACCEPT = [...IMAGE_EXTS, ...SKETCHER_EXTS, ...MOLECULE_EXTS, ...DATA_EXTS, ...ARTICLE_EXTS].join(',')

/**
 * Import OS files, routing each by extension to the owning module. Public so
 * both the App drag-and-drop handler and the File ▸ Import… menu action can
 * call it — one implementation, identical behavior everywhere.
 */
export const importOsFiles = async (files: File[]): Promise<void> => {
  const p = useProjectStore.getState()
  const w = useWorkspaceStore.getState()
  // Data files (.csv/.tsv/…) are collected and routed to DataViewer's
  // import dialog after the loop (see routeDataFiles).
  const dataFiles: File[] = []
  for (const file of files) {
    const name = file.name
    const lower = name.toLowerCase()
    const base = lower.replace(/\.[^.]+$/, '')

    // Images: read as a data URL directly in the renderer (the drag
    // gesture is the user's explicit consent to open this file) and open
    // it in a Canvas via the existing export-queue mechanism. If the user
    // is currently focused on a Canvas, the picture is dropped INTO that
    // canvas; otherwise a fresh Canvas is created for it.
    if (IMAGE_EXTS.some((ext) => lower.endsWith(ext))) {
      try {
        // SVG is imported as vectors (kind 'svg') so Fabric's native SVG
        // parser handles viewBox/sizing; other images are read straight
        // through FileReader as a data URL.
        const isSvg = lower.endsWith('.svg')
        const payload = isSvg
          ? await file.text()
          : await new Promise<string>((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(reader.result as string)
              reader.onerror = () => reject(reader.error)
              reader.readAsDataURL(file)
            })
        // Is the active tab a Canvas? If so, import into it.
        const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
        const activeTab = activePane?.tabs.find((t) => t.id === activePane!.activeTabId)
        const activeDoc = activeTab ? p.docs[activeTab.docId] : undefined
        const exportStore = useCanvasExportStore.getState()
        exportStore.open(isSvg ? 'svg' : 'plot', payload)
        if (activeDoc && activeDoc.type === 'canvas') {
          exportStore.selectCanvas(activeDoc.id)
        } else {
          exportStore.createAndSelect()
        }
      } catch {
        useConsoleStore.getState().log(`[Import] Failed to read image: ${name}`)
      }
      continue
    }

    // Chemical-structure sketches: .cdx / SMILES / RXN / InChI / KET / CML.
    // Routed into the Sketcher (2D structure editor). If the user is focused
    // on a Sketcher tab, the structure is imported into that doc; otherwise a
    // fresh Sketcher doc is created for it.
    if (SKETCHER_EXTS.some((ext) => lower.endsWith(ext))) {
      try {
        const isCdx = lower.endsWith('.cdx')
        // Binary .cdx: read as a DataURL and strip the "data:…;base64,"
        // prefix to bare base64 — the exact form Ketcher's Open dialog expects.
        let content: string
        if (isCdx) {
          const dataUrl = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result as string)
            reader.onerror = () => reject(reader.error)
            reader.readAsDataURL(file)
          })
          content = dataUrl.slice(dataUrl.indexOf(',') + 1)
        } else {
          content = await file.text()
        }
        if (!content) continue
        const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
        const activeTab = activePane?.tabs.find((t) => t.id === activePane!.activeTabId)
        const activeDoc = activeTab ? p.docs[activeTab.docId] : undefined
        let targetDoc = activeDoc && activeDoc.type === 'sketch' ? activeDoc : null
        if (!targetDoc) {
          targetDoc = p.addDoc('sketch', sanitizeDocName(`Sketch - ${name}`))
          w.openDoc(targetDoc)
        }
        p.requestSelectDoc(targetDoc.id)
        setPendingSketchImport({ docId: targetDoc.id, content, fileName: name })
        useConsoleStore.getState().log(`[Import] Routed ${name} to Sketcher`)
      } catch {
        useConsoleStore.getState().log(`[Import] Failed to read structure file: ${name}`)
      }
      continue
    }

    // .mlcl is our canonical scene envelope (structure + complete view). Unpack
    // it into the same `doc.molecule` shape that Moleculer persists, so global
    // import and in-viewer File ▸ Open produce identical results.
    if (lower.endsWith('.mlcl')) {
      try {
        const content = await file.text()
        const mlcl = content ? normalizeMlclDoc(JSON.parse(content)) : undefined
        if (!mlcl) {
          useConsoleStore.getState().log(`[Import] Invalid .mlcl scene: ${name}`)
          continue
        }
        const doc = p.addDoc('molecule', sanitizeDocName(`Molecule - ${name}`))
        p.setMolecule(doc.id, mlcl)
        w.openDoc(doc)
        p.requestSelectDoc(doc.id)
        useConsoleStore.getState().log(`[Import] Routed ${name} to Moleculer (.mlcl scene)`)
      } catch {
        useConsoleStore.getState().log(`[Import] Invalid .mlcl scene: ${name}`)
      }
      continue
    }

    let format: string = moleculeFormat(lower, base)
    let text: string

    // .vesta is a ZIP archive (binary) — unzip and extract the embedded
    // POSCAR/CIF structure, then load that (format overrides to 'poscar'/'cif').
    let bonds: Array<{ i: number; j: number; order?: number }> | undefined
    if (format === 'vesta') {
      const buf = new Uint8Array(await file.arrayBuffer())
      const ex = extractVestaStructure(buf)
      if (!ex) {
        useConsoleStore.getState().log(`[Import] Could not extract a structure from crystal-structure file: ${name}`)
        continue
      }
      text = ex.text
      format = ex.format
      bonds = ex.bonds
    } else {
      text = await file.text()
      if (!text) continue
    }

    if (isMoleculeFile(lower)) {
      const doc = p.addDoc('molecule', sanitizeDocName(`Molecule - ${name}`))
      p.setMolecule(doc.id, { text, format, bonds })
      w.openDoc(doc)
      p.requestSelectDoc(doc.id)
      continue
    }
    if (DATA_EXTS.some((ext) => lower.endsWith(ext))) {
      dataFiles.push(file)
      continue
    }
    // Markdown articles (.md / .markdown): imported into the Articler
    // editor as a new `article` doc. The raw Markdown is stored in
    // `doc.mdText` (embedded in the .ctt project), exactly like any other
    // first-party document type.
    if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
      const text = await file.text()
      const base2 = name.replace(/\.(md|markdown)$/i, '')
      const doc = p.addDoc('article', sanitizeDocName(base2))
      p.setArticleText(doc.id, text)
      w.openDoc(doc)
      p.requestSelectDoc(doc.id)
      useConsoleStore.getState().log(`[Import] Imported ${name} as Article`)
      continue
    }
    useConsoleStore.getState().log(`[Import] Unsupported file type skipped: ${name}`)
  }

  // Data files: open DataViewer's import dialog (preview + delimiter
  // settings) instead of silently importing. The dialog lives inside
  // DataViewer, which is only mounted on a sheet tab — if the active tab
  // is not a sheet, create a target sheet named after the first file (a
  // single dropped file then imports straight into it; several files go
  // through the batch path and this mount sheet is cleaned up after).
  if (dataFiles.length > 0) {
    const activePane = w.panes.find((pn) => pn.id === w.activePaneId)
    const activeTab = activePane?.tabs.find((t) => t.id === activePane!.activeTabId)
    const activeDoc = activeTab ? p.docs[activeTab.docId] : undefined
    let tempDocId: string | undefined
    if (!activeDoc || activeDoc.type !== 'sheet') {
      const doc = p.addDoc('sheet', sanitizeDocName(`Data - ${dataFiles[0].name}`))
      w.openDoc(doc)
      p.requestSelectDoc(doc.id)
      tempDocId = doc.id
    }
    setPendingDropFiles(dataFiles, tempDocId)
    useConsoleStore.getState().log(`[Import] Routed ${dataFiles.length} data file(s) to the import dialog`)
  }
}

// A bare "POSCAR" / "CONTCAR" file has no extension, but is still a valid
// VASP structure — detect it by base name as well.
const moleculeFormat = (lower: string, base: string): string => {
  if (lower.endsWith('.cif')) return 'cif'
  if (lower.endsWith('.xyz')) return 'xyz'
  if (lower.endsWith('.mol') || lower.endsWith('.mol2')) return 'mol'
  if (lower.endsWith('.sdf')) return 'sdf'
  if (lower.endsWith('.pqr')) return 'pqr'
  if (lower.endsWith('.gjf')) return 'gjf'
  if (lower.endsWith('.vesta')) return 'vesta'
  if (lower.endsWith('.vasp') || lower.endsWith('.poscar') || lower.endsWith('.contcar')) return 'poscar'
  if (base === 'poscar' || base === 'contcar') return 'poscar'
  return 'pdb'
}
const isMoleculeFile = (lower: string): boolean => {
  if (MOLECULE_EXTS.some((ext) => lower.endsWith(ext))) return true
  const base = lower.replace(/\.[^.]+$/, '')
  return base === 'poscar' || base === 'contcar'
}
