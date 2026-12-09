/**
 * Round-trip the vendored pydfig package: SVG metadata and PNG dDat.
 * Uses the in-repo package via PYTHONPATH, so the sidecar venv is not required.
 */
import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const py = process.env.PYTHON_BIN || 'python3'
const script = `
import base64, sys
sys.path.insert(0, "python/pydfig")
from pydfig import build_payload, embed_in_svg, decode_svg, inject_png_ddat, decode_png

payload = build_payload(
    "line",
    curves=[{"x": [0, 1, 2], "y": [1, 2, 3], "label": "Y"}],
    axes={"x": {"label": "Time"}, "y": {"label": "Signal"}},
    caption="kinetics",
    provenance={"tool": "ChemThisTry"},
)
svg = embed_in_svg('<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>', payload)
got = decode_svg(svg)
assert got and got["format"] == "dFIG", got
assert got["curves"][0]["y"] == [1, 2, 3], got["curves"]
# 1x1 PNG
png = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
out = inject_png_ddat(png, payload)
back = decode_png(out)
assert back and back["caption"] == "kinetics", back
print("dfig round-trip ok", got["figure_type"])
`
const res = spawnSync(py, ['-c', script], { cwd: root, encoding: 'utf8' })
if (res.stdout) process.stdout.write(res.stdout)
if (res.stderr) process.stderr.write(res.stderr)
if (res.status !== 0) {
  console.error(res.error ? res.error.message : `python exited ${res.status}`)
  process.exit(res.status || 1)
}
