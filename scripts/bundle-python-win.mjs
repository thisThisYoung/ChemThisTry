// scripts/bundle-python-win.mjs
//
// Windows-only helper: build a self-contained Python runtime under
// resources/python so the packaged ChemThisTry installer needs NO user Python.
//
// Run on a WINDOWS build machine BEFORE `npm run dist:win`:
//     node scripts/bundle-python-win.mjs
//
// It will:
//   1. Download the official "embeddable" CPython 3.11.x (amd64) zip.
//   2. Extract it into resources/python and enable `import site`.
//   3. Bootstrap pip (via get-pip.py).
//   4. Stage the native cairo DLL set (cairo + its full dependency chain) from
//      MSYS2 next to python.exe, so cairosvg's EPS / vector-PDF / TIFF export
//      works without the user installing GTK. The embeddable Python does NOT
//      ship libcairo-2.dll, which cairosvg needs at runtime.
//   5. Install the scientific packages (rdkit-pypi, ase, scipy, cairosvg, pillow).
//   6. Smoke-test the imports.
//
// electron-builder.js then copies resources/python -> <app>/resources/python,
// and chemSidecar.ts resolves that path automatically (Windows branch).
//
// NOTE: only the x64 (amd64) runtime is built. rdkit-pypi and the MSYS2 cairo
// DLLs are amd64-only, so the Windows NSIS target is x64-only too.
//
// Requirements: Windows 10+, PowerShell, and internet access.
// This script is intentionally best-effort — verify the produced runtime on a
// real Windows host before shipping (step 6 prints an import smoke-test).

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createWriteStream } from 'node:fs'

const execFileP = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const outDir = path.join(root, 'resources', 'python')

const PY_VERSION = '3.11.9'
const embedFile = `python-${PY_VERSION}-embed-amd64.zip`
const embedUrl = `https://www.python.org/ftp/python/${PY_VERSION}/${embedFile}`
const ps = (s) => s.replace(/'/g, "''")

// The MSYS2 cairo runtime set is resolved automatically at runtime from the
// mingw64 package database (see STAGE_CAIRO_PY): it walks %DEPENDS% to pull the
// FULL transitive closure of libcairo-2.dll, then drops interpreter/toolchain
// packages (python, tcl, tk, sqlite3, openssl, ...) so their DLLs never clobber
// the embeddable interpreter's python3.dll. Versions are never hard-coded, so
// package bumps can't 404 the download URLs.

// Python helper (run with the just-bootstrapped embedded interpreter) that:
//   - parses the MSYS2 mingw64 database,
//   - walks %DEPENDS% for the full cairo dependency closure (resolving
//     virtual packages like cc-libs via %PROVIDES%),
//   - drops interpreter/toolchain packages,
//   - downloads + extracts each package and copies every mingw64/bin/*.dll
//     next to python.exe (on the DLL search path).
// Backslashes are doubled (\\x..) so the JS template emits literal \x.. escapes.
const STAGE_CAIRO_PY = `
import sys, os, io, tarfile, lzma, urllib.request, subprocess

OUT = sys.argv[1]
MIRRORS = [
    "https://mirrors.tuna.tsinghua.edu.cn/msys2/mingw/mingw64/",
    "https://mirrors.ustc.edu.cn/msys2/mingw/mingw64/",
    "https://mirrors.aliyun.com/msys2/mingw/mingw64/",
    "https://mirrors.bfsu.edu.cn/msys2/mingw/mingw64/",
    "https://repo.msys2.org/mingw/mingw64/",
    "https://mirror.msys2.org/mingw/mingw64/",
]
ROOT = "mingw-w64-x86_64-cairo"
# gettext was split into gettext-runtime + libasprintf in newer MSYS2. cairo's
# dependency chain may still reference the old "mingw-w64-x86_64-gettext" name,
# which no longer exists as a single package. Pulling gettext-runtime explicitly
# guarantees libintl (libintl-8.dll) is staged regardless of the rename.
EXTRA_ROOTS = ["mingw-w64-x86_64-gettext-runtime"]
# Interpreter / toolchain packages whose DLLs we must NOT copy into the
# embeddable runtime: they would clobber python3.dll or drag in Tcl/Tk, etc.
EXCLUDE = {
    "mingw-w64-x86_64-python", "mingw-w64-x86_64-python-packaging",
    "mingw-w64-x86_64-tcl", "mingw-w64-x86_64-tk",
    "mingw-w64-x86_64-sqlite3", "mingw-w64-x86_64-openssl",
    "mingw-w64-x86_64-ncurses", "mingw-w64-x86_64-mpdecimal",
    "mingw-w64-x86_64-tzdata", "mingw-w64-x86_64-wineditline",
    "mingw-w64-x86_64-xz",
}
# Final filename guard: never copy these even if some package ships them.
BAD_DLL = ("python3", "python", "libpython", "tcl", "tk")

def dll_ok(name):
    b = name.lower()
    if not b.endswith(".dll"):
        return False
    for bad in BAD_DLL:
        if b.startswith(bad):
            return False
    return True

def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "ChemThisTry"})
    return urllib.request.urlopen(req, timeout=180).read()

def fetch_first(name):
    last = None
    for m in MIRRORS:
        try:
            return fetch(m + name)
        except Exception as e:
            last = e
    raise last

def decompress(raw):
    if raw[:4] == b'\\x28\\xb5\\x2f\\xfd':  # zstd
        try:
            import zstandard
        except ImportError:
            subprocess.run([sys.executable, "-m", "pip", "install",
                            "--no-warn-script-location", "zstandard"], check=True)
            import zstandard
        try:
            return zstandard.ZstdDecompressor().decompress(raw)
        except Exception:
            return zstandard.ZstdDecompressor().stream_reader(io.BytesIO(raw)).read()
    if raw[:5] == b'\\xfd\\x37\\x7a\\x58\\x5a':  # xz
        try:
            return lzma.decompress(raw)
        except Exception as e:
            raise RuntimeError("xz decompression unavailable in this Python (need lzma): " + str(e))
    return raw

def strip_ver(n):
    # drop version constraints like ">=8.6.18"
    for op in ("<=", ">=", "==", "!=", "<", ">", "="):
        i = n.find(op)
        if i >= 0:
            n = n[:i]
    return n.strip()

# ---- parse the database ----
db = None
for ext in (".tar.zst", ".tar.xz"):
    try:
        db = fetch_first("mingw64.db" + ext)
        break
    except Exception:
        pass
if db is None:
    raise RuntimeError("could not fetch the MSYS2 package database")

pkgs = {}         # name -> {filename, deps:list}
provided_by = {}  # provide string -> real pkg name
db_tar = tarfile.open(fileobj=io.BytesIO(decompress(db)))
for m in db_tar.getmembers():
    if not m.name.endswith("/desc"):
        continue
    f = db_tar.extractfile(m)
    if not f:
        continue
    lines = f.read().decode("utf-8", "replace").splitlines()
    name = filename = None
    deps = []
    provides = []
    section = None
    for line in lines:
        if line.startswith("%") and line.endswith("%"):
            section = line.strip("%")
            continue
        if line == "" or section is None:
            continue
        if section == "NAME": name = line
        elif section == "FILENAME": filename = line
        elif section == "DEPENDS": deps.append(line)
        elif section == "PROVIDES": provides.append(line)
    if name:
        pkgs[name] = {"filename": filename, "deps": deps}
        for p in provides:
            provided_by[p] = name
db_tar.close()

def resolve(n):
    if n in pkgs:
        return n
    return provided_by.get(n)

# ---- full transitive dependency closure of cairo ----
closure = set()
stack = [ROOT] + list(EXTRA_ROOTS)
while stack:
    n = stack.pop()
    if n in closure:
        continue
    closure.add(n)
    rec = pkgs.get(n)
    if not rec:
        print("WARNING: package not in database (skipped):", n)
        continue
    for d in rec["deps"]:
        dn = strip_ver(d)
        if not dn.startswith("mingw-w64-x86_64-"):
            continue
        r = resolve(dn)
        if r and r not in closure:
            stack.append(r)

# drop interpreter / toolchain packages we must not stage DLLs from
stage = [p for p in closure if p not in EXCLUDE]
print("cairo dependency closure:", len(closure), "packages; staging DLLs from", len(stage))

missing = [p for p in stage if not pkgs.get(p, {}).get("filename")]
if missing:
    raise RuntimeError("MSYS2 database missing package files: " + ", ".join(missing))

# ---- download + extract each package, copy mingw64/bin/*.dll next to python.exe ----
seen = set()
for name in stage:
    raw = fetch_first(pkgs[name]["filename"])
    pkg = tarfile.open(fileobj=io.BytesIO(decompress(raw)))
    for mem in pkg.getmembers():
        if mem.name.startswith("mingw64/bin/") and dll_ok(os.path.basename(mem.name)):
            base = os.path.basename(mem.name)
            if base in seen:
                continue
            seen.add(base)
            bf = pkg.extractfile(mem)
            if not bf:
                continue
            with open(os.path.join(OUT, base), "wb") as o:
                o.write(bf.read())
    pkg.close()

print("Staged", len(seen), "cairo-related DLLs into", OUT)
`

async function main() {
  if (process.platform !== 'win32') {
    console.error('This script must run on Windows (win32). Current platform:', process.platform)
    process.exit(1)
  }
  fs.mkdirSync(outDir, { recursive: true })

  const zipPath = path.join(outDir, embedFile)
  console.log(`[1/6] Downloading ${embedUrl}`)
  await download(embedUrl, zipPath)

  console.log(`[2/6] Extracting to ${outDir}`)
  await execFileP('powershell', [
    '-NoProfile', '-Command',
    `Expand-Archive -Force -Path '${ps(zipPath)}' -DestinationPath '${ps(outDir)}'`,
  ])
  fs.rmSync(zipPath, { force: true })

  // Enable site-packages so pip / get-pip works inside the embeddable runtime.
  const pthName = `python${PY_VERSION.split('.')[0]}${PY_VERSION.split('.')[1]}._pth`
  const pthPath = path.join(outDir, pthName)
  if (fs.existsSync(pthPath)) {
    const txt = fs.readFileSync(pthPath, 'utf8').replace(/^#\s*import site/m, 'import site')
    fs.writeFileSync(pthPath, txt)
    console.log(`[2/6] Enabled 'import site' in ${pthName}`)
  } else {
    console.warn(`[2/6] WARNING: ${pthName} not found; pip bootstrap may fail.`)
  }

  const py = path.join(outDir, 'python.exe')
  console.log('[3/6] Bootstrapping pip (get-pip.py)')
  const getPip = path.join(outDir, 'get-pip.py')
  await download('https://bootstrap.pypa.io/get-pip.py', getPip)
  await execFileP(py, [getPip], { stdio: 'inherit' })

  console.log('[4/6] Staging native cairo DLLs from MSYS2 (needed by cairosvg)')
  const stagePy = path.join(outDir, '_stage_cairo.py')
  fs.writeFileSync(stagePy, STAGE_CAIRO_PY)
  try {
    await execFileP(py, [stagePy, outDir], { stdio: 'inherit' })
  } finally {
    fs.rmSync(stagePy, { force: true })
  }

  console.log('[5/6] Installing scientific packages (rdkit-pypi ase scipy cairosvg pillow)')
  await execFileP(py, [
    '-m', 'pip', 'install', '--no-warn-script-location',
    'rdkit-pypi', 'ase', 'scipy', 'cairosvg', 'pillow',
  ], { stdio: 'inherit' })

  console.log('[6/6] Smoke-testing imports')
  await execFileP(py, [
    '-c',
    'import cairosvg, rdkit, scipy, ase, PIL; print("cairosvg+rdkit+scipy+ase+PIL OK")',
  ], { stdio: 'inherit' }).catch((e) => {
    console.warn('[6/6] WARNING: import smoke-test failed:', e.message)
  })

  console.log(`\nDone. Self-contained Python is at: ${outDir}`)
  console.log('Now run `npm run dist:win` — electron-builder will bundle it automatically.')
}

function download(url, dest) {
  return new Promise((resolve, reject) => {
    import('node:https').then(({ get }) => {
      const go = (u) => get(u, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return download(res.headers.location, dest).then(resolve, reject)
        }
        if (res.statusCode !== 200) {
          return reject(new Error(`Download failed: ${res.statusCode} ${u}`))
        }
        const file = createWriteStream(dest)
        res.pipe(file)
        file.on('finish', () => file.close(() => resolve()))
      }).on('error', reject)
      go(url)
    }).catch(reject)
  })
}

main().catch((e) => { console.error(e); process.exit(1) })
