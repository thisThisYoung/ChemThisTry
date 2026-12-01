import json, subprocess, sys, os
import numpy as np

VENV = os.path.expanduser("~/.chemthistry/python/envs/rdkit_sidecar/bin/python3")
SIDECAR = "out/main/chem_sidecar.py"

proc = subprocess.Popen([VENV, SIDECAR], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)

def call(req, timeout=30):
    proc.stdin.write(json.dumps(req) + "\n"); proc.stdin.flush()
    line = proc.stdout.readline()
    if not line:
        raise RuntimeError("sidecar closed stdout")
    env = json.loads(line)
    if not env.get("ok"):
        raise RuntimeError(f"sidecar error: {env.get('error')}")
    if "data" in env and isinstance(env["data"], str):
        return json.loads(env["data"])
    return env

def synth(model, truth, n=60, noise=0.01, xr=(0, 10)):
    rng = np.random.default_rng(42)
    x = np.linspace(*xr, n)
    y = model(x, *truth)
    y = y + rng.normal(0, noise * (np.max(y) - np.min(y)) + 1e-9, n)
    return x.tolist(), y.tolist()

results = []
def check(name, cond, detail=""):
    results.append((name, cond, detail))
    print(("PASS" if cond else "FAIL"), name, detail)

# 1. ping
r = call({"cmd": "ping"})
check("ping.scipy", r.get("scipy") is True, str(r))

# 2. linear free
x, y = synth(lambda x, m, b: m * x + b, [2.5, -1.0])
r = call({"cmd": "fit", "model": "linear", "x": x, "y": y})
prm = r["params"]
check("linear.r2", r["r2"] > 0.99, f"r2={r['r2']:.4f} params={prm}")

# 3. gaussian free
x, y = synth(lambda x, A, x0, sigma: A * np.exp(-(x - x0) ** 2 / (2 * sigma ** 2)), [3.0, 5.0, 1.2])
r = call({"cmd": "fit", "model": "gaussian", "x": x, "y": y})
prm = r["params"]
ok = abs(prm["A"] - 3.0) < 0.2 and abs(prm["x0"] - 5.0) < 0.2 and abs(prm["sigma"] - 1.2) < 0.15
check("gaussian.free", ok and r["r2"] > 0.98, f"r2={r['r2']:.4f} {prm}")

# 4. gaussian with FIXED A and BOUNDED sigma
r = call({"cmd": "fit", "model": "gaussian", "x": x, "y": y,
          "fix": {"A": 3.0}, "bounds": {"sigma": [0.5, 2.0]}})
prm = r["params"]
a_fixed = (prm["A"] == 3.0) and ("A" in r["fixedParams"])
bnd_ok = (0.5 <= prm["sigma"] <= 2.0)
check("gaussian.fix+bounds", a_fixed and bnd_ok and r["r2"] > 0.98,
      f"fixed={r['fixedParams']} r2={r['r2']:.4f} {prm}")

# 5. voigt
def voigt_model(x, A, x0, sigma, gamma):
    from scipy.special import voigt_profile
    return A * voigt_profile(x - x0, sigma, gamma)
x, y = synth(voigt_model, [2.0, 4.0, 0.4, 0.6])
r = call({"cmd": "fit", "model": "voigt", "x": x, "y": y})
prm = r["params"]
ok = abs(prm["A"] - 2.0) < 0.3 and abs(prm["x0"] - 4.0) < 0.3 and abs(prm["sigma"] - 0.4) < 0.2 and abs(prm["gamma"] - 0.6) < 0.3
check("voigt.free", ok and r["r2"] > 0.95, f"r2={r['r2']:.4f} {prm}")

# 6. gauss2 (double gaussian)
def gauss2(x, A1, x1, s1, A2, x2, s2):
    return A1 * np.exp(-(x - x1) ** 2 / (2 * s1 ** 2)) + A2 * np.exp(-(x - x2) ** 2 / (2 * s2 ** 2))
x, y = synth(gauss2, [2.0, 3.0, 0.5, 1.5, 7.0, 0.7], xr=(0, 10))
r = call({"cmd": "fit", "model": "gauss2", "x": x, "y": y})
prm = r["params"]
ok = abs(prm["A1"] - 2.0) < 0.4 and abs(prm["x1"] - 3.0) < 0.4 and abs(prm["A2"] - 1.5) < 0.4 and abs(prm["x2"] - 7.0) < 0.4
check("gauss2.free", ok and r["r2"] > 0.97, f"r2={r['r2']:.4f} {prm}")

# 7. custom expression
def cust(x, p0, p1, p2):
    return p0 * np.sin(p1 * x) + p2
x, y = synth(cust, [1.0, 0.8, 0.5], xr=(0, 6))
r = call({"cmd": "fit", "model": "custom", "custom": "p0*sin(p1*x)+p2",
          "x": x, "y": y, "p0": [1.0, 0.8, 0.5]})
prm = r["params"]
ok = abs(prm["p0"] - 1.0) < 0.1 and abs(prm["p1"] - 0.8) < 0.1 and abs(prm["p2"] - 0.5) < 0.1
check("custom.free", ok and r["r2"] > 0.99, f"r2={r['r2']:.4f} {prm}")

# 8. all-fixed edge case (should evaluate fixed curve gracefully, r2~1, no crash)
x8, y8 = synth(lambda x, A, x0, sigma: A * np.exp(-(x - x0) ** 2 / (2 * sigma ** 2)), [3.0, 5.0, 1.2], noise=0.0)
r = call({"cmd": "fit", "model": "gaussian", "x": x8, "y": y8,
          "fix": {"A": 3.0, "x0": 5.0, "sigma": 1.2}})
prm = r["params"]
ok = prm["A"] == 3.0 and prm["x0"] == 5.0 and prm["sigma"] == 1.2 and abs(r["r2"] - 1.0) < 1e-6
check("gaussian.allfixed", ok, f"fixed={r['fixedParams']} r2={r['r2']:.4f} {prm}")

# 9. FRONTEND-SHAPED payload: full-order p0 (one per param, in names order)
#    together with a fixed param and bounds. This is exactly what buildFitPayload
#    now emits; previously a shrunken p0 crashed the backend with an IndexError.
x9, y9 = synth(lambda x, A, x0, sigma: A * np.exp(-(x - x0) ** 2 / (2 * sigma ** 2)), [3.0, 5.0, 1.2])
r = call({"cmd": "fit", "model": "gaussian", "x": x9, "y": y9,
          "p0": [3.0, 5.0, 2.45], "fix": {"A": 3.0}, "bounds": {"sigma": [0.5, 2.0]}})
prm = r["params"]
ok = prm["A"] == 3.0 and ("A" in r["fixedParams"]) and 0.5 <= prm["sigma"] <= 2.0 and r["r2"] > 0.98
check("gaussian.frontend-shape", ok, f"fixed={r['fixedParams']} r2={r['r2']:.4f} {prm}")

proc.stdin.close()
try:
    proc.wait(timeout=5)
except Exception:
    proc.kill()

passed = sum(1 for _, c, _ in results if c)
print(f"\n=== {passed}/{len(results)} checks passed ===")
sys.exit(0 if passed == len(results) else 1)
