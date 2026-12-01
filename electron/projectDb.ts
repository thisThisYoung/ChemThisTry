/**
 * .ctt project persistence backed by SQLite (better-sqlite3), replacing the
 * previous single-blob JSON envelope.
 *
 * The project is stored in a small normalized schema so that large documents
 * and datasets are individual rows (enabling future incremental/partial saves
 * and cheaper diffs) rather than one monolithic JSON string:
 *
 *   meta(key TEXT PRIMARY KEY, value TEXT)     -- version / projectName / theme / activePaneId
 *   docs(id TEXT PRIMARY KEY, ord INTEGER, json TEXT)
 *   datasets(id TEXT PRIMARY KEY, ord INTEGER, json TEXT)
 *   panes(ord INTEGER PRIMARY KEY, json TEXT)
 *
 * Backwards compatibility: `.ctt` files written by the old JSON envelope (and
 * hand-authored `.json` files) are still openable — see readProject(), which
 * sniffs the SQLite magic header and falls back to JSON.parse otherwise.
 */
import Database from 'better-sqlite3'
import { readFileSync, existsSync, rmSync } from 'node:fs'

/** Shape of the in-memory project object exchanged with the renderer. */
export interface ProjectData {
  version: number
  projectName: string
  theme: 'light' | 'dark' | 'system'
  docs: Record<string, unknown>
  datasets: Record<string, unknown>
  panes: unknown[]
  activePaneId: string
}

const SQLITE_MAGIC = 'SQLite format 3\0'

/** True when the file on disk is a SQLite database (by magic header). */
function isSqliteFile(filePath: string): boolean {
  if (!existsSync(filePath)) return false
  try {
    const fd = readFileSync(filePath)
    return fd.subarray(0, 16).toString('binary') === SQLITE_MAGIC
  } catch {
    return false
  }
}

/** Serialize the whole project into a fresh SQLite database at `filePath`. */
export function writeProject(filePath: string, data: ProjectData): void {
  // Start from a clean file so stale rows from a previous save cannot linger.
  if (existsSync(filePath)) rmSync(filePath)

  const db = new Database(filePath)
  try {
    db.pragma('journal_mode = WAL')
    db.exec(`
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
      CREATE TABLE docs (id TEXT PRIMARY KEY, ord INTEGER, json TEXT);
      CREATE TABLE datasets (id TEXT PRIMARY KEY, ord INTEGER, json TEXT);
      CREATE TABLE panes (ord INTEGER PRIMARY KEY, json TEXT);
    `)

    const setMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)')
    const insDoc = db.prepare('INSERT INTO docs (id, ord, json) VALUES (?, ?, ?)')
    const insDs = db.prepare('INSERT INTO datasets (id, ord, json) VALUES (?, ?, ?)')
    const insPane = db.prepare('INSERT INTO panes (ord, json) VALUES (?, ?)')

    const tx = db.transaction((d: ProjectData) => {
      setMeta.run('version', String(d.version ?? 1))
      setMeta.run('projectName', d.projectName ?? 'Untitled')
      setMeta.run('theme', d.theme ?? 'system')
      setMeta.run('activePaneId', d.activePaneId ?? '')

      Object.entries(d.docs ?? {}).forEach(([id, doc], i) => {
        insDoc.run(id, i, JSON.stringify(doc))
      })
      Object.entries(d.datasets ?? {}).forEach(([id, ds], i) => {
        insDs.run(id, i, JSON.stringify(ds))
      })
      ;(d.panes ?? []).forEach((pane, i) => {
        insPane.run(i, JSON.stringify(pane))
      })
    })
    tx(data)
    // Collapse the WAL back into the main file so the .ctt is a single,
    // self-contained document that copies/moves cleanly.
    db.pragma('wal_checkpoint(TRUNCATE)')
  } finally {
    db.close()
  }
}

/** Read a project from disk — SQLite when possible, JSON envelope otherwise. */
export function readProject(filePath: string): ProjectData {
  if (!isSqliteFile(filePath)) {
    // Legacy JSON envelope (old .ctt) or a hand-authored .json project.
    const raw = readFileSync(filePath, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<ProjectData>
    return normalize(parsed)
  }

  const db = new Database(filePath, { readonly: true, fileMustExist: true })
  try {
    const meta = new Map<string, string>()
    for (const row of db.prepare('SELECT key, value FROM meta').all() as {
      key: string
      value: string
    }[]) {
      meta.set(row.key, row.value)
    }

    const docs: Record<string, unknown> = {}
    for (const row of db
      .prepare('SELECT id, json FROM docs ORDER BY ord')
      .all() as { id: string; json: string }[]) {
      docs[row.id] = JSON.parse(row.json)
    }

    const datasets: Record<string, unknown> = {}
    for (const row of db
      .prepare('SELECT id, json FROM datasets ORDER BY ord')
      .all() as { id: string; json: string }[]) {
      datasets[row.id] = JSON.parse(row.json)
    }

    const panes: unknown[] = (
      db.prepare('SELECT json FROM panes ORDER BY ord').all() as { json: string }[]
    ).map((r) => JSON.parse(r.json))

    return {
      version: Number(meta.get('version') ?? 1),
      projectName: meta.get('projectName') ?? 'Untitled',
      theme: (meta.get('theme') as ProjectData['theme']) ?? 'system',
      activePaneId: meta.get('activePaneId') ?? '',
      docs,
      datasets,
      panes,
    }
  } finally {
    db.close()
  }
}

/** Fill in defaults so a partial/legacy object becomes a valid ProjectData. */
function normalize(p: Partial<ProjectData>): ProjectData {
  return {
    version: Number(p.version ?? 1),
    projectName: p.projectName ?? 'Untitled',
    theme: (p.theme as ProjectData['theme']) ?? 'system',
    docs: p.docs ?? {},
    datasets: p.datasets ?? {},
    panes: p.panes ?? [],
    activePaneId: p.activePaneId ?? '',
  }
}
