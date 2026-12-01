import re, os, json

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
LOCALES_DIR = os.path.join(ROOT, "src", "i18n", "locales")
LANGS = ["en", "zh-CN", "zh-TW", "fr", "es", "ja", "da"]

def extract(path):
    keys = {}
    with open(path, encoding="utf-8") as f:
        text = f.read()
    for m in re.finditer(r"""^\s*['"]([^'"]+)['"]\s*:\s*(['"])(.*?)\2\s*,?$""", text, re.M):
        keys[m.group(1)] = m.group(3)
    return keys

loc = {l: extract(os.path.join(LOCALES_DIR, f"{l}.ts")) for l in LANGS}
en = loc["en"]

# used literal keys from prior run — recompute quickly
SRC = os.path.join(ROOT, "src")
used = set()
for dp, dn, fn in os.walk(SRC):
    if os.path.normpath(dp).endswith("locales"):
        continue
    for name in fn:
        if name.endswith((".ts", ".tsx")):
            with open(os.path.join(dp, name), encoding="utf-8") as f:
                t = f.read()
            for m in re.finditer(r"""\b(?:t|translateFor)\(\s*['"]([^'"]+)['"]""", t):
                used.add(m.group(1))

out = {}
for lang in ["zh-TW", "fr", "es", "ja", "da"]:
    miss = sorted(k for k in used if k in en and k not in loc[lang])
    out[lang] = {k: en[k] for k in miss}

with open(os.path.join(ROOT, "scripts", "_i18n_missing.json"), "w", encoding="utf-8") as f:
    json.dump(out, f, ensure_ascii=False, indent=2)

print("missing counts:", {l: len(out[l]) for l in out})
print("total distinct keys:", len(set().union(*[set(out[l]) for l in out])))
# show a few en values
for k in list(out["fr"])[:8]:
    print(f"  {k} = {en[k]!r}")
