#!/usr/bin/env bash
# Set up the Python sidecar environment for ChemThisTry.
#
# ChemThisTry uses a native-Python sidecar for three things the in-browser
# RDKit.js MinimalLib cannot do:
#   1. Real 3D embedding + MMFF/UFF geometry optimization (rdkit)
#   2. High-fidelity SVG → EPS / vector-PDF export (cairosvg)
#   3. Nonlinear curve fitting / least-squares (scipy + numpy)
#   4. Self-describing figure export (pydfig: dFIG metadata in SVG / PNG / PDF)
#
# The Electron main process auto-discovers the interpreter in this order
# (see electron/chemSidecar.ts → pythonExecutable()):
#   1. $CHEMTHIS_PYTHON
#   2. ~/.chemthistry/python/envs/rdkit_sidecar/bin/python3   ← created here
#   3. a python bundled in the packaged app's resources
#   4. `python3` on PATH
#
# This script creates venv #2 and installs the dependencies. It is fully
# optional: without it, 3D optimization, EPS/vector export and curve fitting
# are disabled but the rest of the app works. Re-running is safe (idempotent).
set -euo pipefail

VENV_DIR="${CHEMTHIS_VENV:-$HOME/.chemthistry/python/envs/rdkit_sidecar}"
PYTHON_BIN="${PYTHON_BIN:-python3}"

echo "ChemThisTry sidecar setup"
echo "  interpreter : $PYTHON_BIN ($($PYTHON_BIN --version 2>&1))"
echo "  venv        : $VENV_DIR"

if [ ! -x "$VENV_DIR/bin/python3" ]; then
  echo "==> Creating virtual environment…"
  mkdir -p "$(dirname "$VENV_DIR")"
  "$PYTHON_BIN" -m venv "$VENV_DIR"
else
  echo "==> Reusing existing virtual environment."
fi

echo "==> Upgrading pip…"
"$VENV_DIR/bin/python3" -m pip install --upgrade pip >/dev/null

echo "==> Installing rdkit + cairosvg + scipy + pydfig (this can take a minute)…"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
"$VENV_DIR/bin/python3" -m pip install rdkit cairosvg scipy "$ROOT/python/pydfig"

echo "==> Verifying capabilities:"
"$VENV_DIR/bin/python3" - <<'PY'
import importlib
for mod in ("rdkit", "cairosvg", "scipy", "numpy", "pydfig"):
    try:
        importlib.import_module(mod)
        print(f"   [ok]   {mod}")
    except Exception as e:  # noqa: BLE001
        print(f"   [FAIL] {mod}: {e}")
PY

echo
echo "Done. ChemThisTry will pick up this environment automatically."
echo "If you use a custom interpreter instead, export CHEMTHIS_PYTHON=/path/to/python3"
