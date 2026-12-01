// Fetches a TRIMMED, offline Pyodide distribution into pyodide-dist/.
//
// Pyodide 0.27.x serves everything FLAT under its `full/` directory on the
// CDN (core + pyodide-lock.json + every wheel, no `packages/` subdir), and the
// runtime resolves wheels at `indexURL + <file_name>`. We mirror that exact
// flat layout locally so `indexURL = cttpy://app/` works identically offline.
//
// We download ONLY:
//   - the core runtime (pyodide.js, pyodide.asm.js, pyodide.asm.wasm,
//     python_stdlib.zip, pyodide-lock.json)
//   - the Python packages we actually use: numpy, scipy, pandas, matplotlib
//     plus their full transitive dependency closure (from pyodide-lock.json)
// keeping the bundle small (~100 MB) while remaining fully offline.
//
// Run automatically by the `predev` / `prebuild` npm hooks.
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const VERSION = 'v0.27.5'
const BASE = `https://cdn.jsdelivr.net/pyodide/${VERSION}/full`
// Only these top-level packages (and whatever they pull in) are fetched.
const NEEDED = ['numpy', 'scipy', 'pandas', 'matplotlib']
// Virtual deps satisfied by the interpreter itself — never a real wheel.
const SKIP = new Set(['python', 'pip'])

const root = process.cwd()
const dst = resolve(root, 'pyodide-dist')

async function getBuffer(url, retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'chemthistry-fetch-pyodide' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    } catch (e) {
      if (attempt === retries) throw e
      await new Promise((r) => setTimeout(r, 800 * attempt))
    }
  }
  throw new Error('unreachable')
}

async function download(url, outPath, retries = 3) {
  const buf = await getBuffer(url, retries)
  writeFileSync(outPath, buf)
  return buf.length
}

function sizeOf(dir) {
  let bytes = 0
  const walk = (p) => {
    for (const e of readdirSync(p, { withFileTypes: true })) {
      const fp = resolve(p, e.name)
      if (e.isDirectory()) walk(fp)
      else bytes += statSync(fp).size
    }
  }
  walk(dir)
  return bytes / 1024 / 1024
}

async function main() {
  mkdirSync(dst, { recursive: true })

  // 1) Core runtime files (flat, directly under BASE).
  //    Skip any that already exist with non-zero size so that `npm run dev`
  //    (which runs this via `predev`) is instant AND works fully offline
  //    after the first successful fetch. Delete pyodide-dist/ to force a refresh.
  const CORE = ['pyodide.js', 'pyodide.asm.js', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json']
  console.log('[fetch-pyodide] Checking core runtime…')
  for (const name of CORE) {
    const out = resolve(dst, name)
    if (existsSync(out) && statSync(out).size > 0) {
      console.log(`  core ${name} (cached, ${(statSync(out).size / 1024 / 1024).toFixed(1)} MB)`)
      continue
    }
    const n = await download(`${BASE}/${name}`, out)
    console.log(`  core ${name} (${(n / 1024 / 1024).toFixed(1)} MB)`)
  }

  // 2) Compute the package closure from pyodide-lock.json (now local).
  const lock = JSON.parse(readFileSync(resolve(dst, 'pyodide-lock.json'), 'utf8'))
  const packages = lock.packages || {}
  const wanted = new Set(NEEDED)
  const queue = [...NEEDED]
  while (queue.length) {
    const name = queue.pop()
    const pkg = packages[name]
    if (!pkg) {
      console.warn(`[fetch-pyodide] WARNING: ${name} not in pyodide-lock.json — skipped`)
      continue
    }
    for (const dep of pkg.depends || []) {
      const d = dep.split(/\s|>/)[0]
      if (!d || SKIP.has(d) || wanted.has(d)) continue
      wanted.add(d)
      queue.push(d)
    }
  }
  console.log(`[fetch-pyodide] ${wanted.size} packages needed: ${[...wanted].sort().join(', ')}`)

  // 3) Download each needed wheel, FLAT into pyodide-dist/ (matches CDN layout).
  const list = [...wanted]
  let done = 0
  let total = 0
  const CONCURRENCY = 6
  async function worker() {
    while (done < list.length) {
      const name = list[done++]
      const pkg = packages[name]
      if (!pkg || !pkg.file_name) continue
      const out = resolve(dst, pkg.file_name)
      if (existsSync(out) && statSync(out).size > 0) {
        total += statSync(out).size
        continue
      }
      const n = await download(`${BASE}/${pkg.file_name}`, out)
      total += n
      console.log(`  pkg  ${pkg.file_name} (${(n / 1024 / 1024).toFixed(1)} MB)`)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  console.log(
    `[fetch-pyodide] Done. pyodide-dist/ = ${sizeOf(dst).toFixed(0)} MB ` +
      `(core + ${wanted.size} packages). Offline + instant.`
  )
}

main().catch((e) => {
  console.error('[fetch-pyodide] FAILED:', e)
  process.exit(1)
})
