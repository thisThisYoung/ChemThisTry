import re, os, json, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
LOCALES_DIR = os.path.join(SRC, "i18n", "locales")

LANGS = ["en", "zh-CN", "zh-TW", "fr", "es", "ja", "da"]

# ---------- 1. extract defined keys per locale ----------
def extract_locale_keys(path):
    keys = set()
    with open(path, encoding="utf-8") as f:
        text = f.read()
    # match top-level quoted keys:  'key':  or  "key":
    for m in re.finditer(r"""^\s*['"]([^'"]+)['"]\s*:\s""", text, re.M):
        keys.add(m.group(1))
    return keys

locale_keys = {}
for lang in LANGS:
    p = os.path.join(LOCALES_DIR, f"{lang}.ts")
    locale_keys[lang] = extract_locale_keys(p)

en_keys = locale_keys["en"]

# ---------- 2. extract used keys from source ----------
used_literal = set()
used_dynamic = set()   # t('a' + b) style — cannot resolve statically
file_hits = {}

src_files = []
for dp, dn, fn in os.walk(SRC):
    if os.path.normpath(os.path.join(dp)) == os.path.normpath(LOCALES_DIR):
        continue
    for name in fn:
        if name.endswith((".ts", ".tsx")):
            src_files.append(os.path.join(dp, name))

lit_re = re.compile(r"""\bt\(\s*(['"])([^'"]+)\1\s*\)""")
dyn_re = re.compile(r"""\bt\(\s*([^'"`][^)]*)\)""")  # t( not starting with quote => likely dynamic
tf_re = re.compile(r"""translateFor\(\s*\w+\s*,\s*(['"])([^'"]+)\1\s*\)""")

for fp in src_files:
    with open(fp, encoding="utf-8") as f:
        text = f.read()
    for m in lit_re.finditer(text):
        k = m.group(2)
        used_literal.add(k)
        file_hits.setdefault(k, set()).add(os.path.relpath(fp, ROOT))
    for m in tf_re.finditer(text):
        k = m.group(2)
        used_literal.add(k)
        file_hits.setdefault(k, set()).add(os.path.relpath(fp, ROOT))
    for m in dyn_re.finditer(text):
        expr = m.group(1)
        if "import" in expr or "export" in expr:
            continue
        used_dynamic.add(expr.strip())

# ---------- 3. compare ----------
print("=== LOCALE KEY COUNTS ===")
for lang in LANGS:
    print(f"  {lang}: {len(locale_keys[lang])} keys")

print("\n=== USED KEYS MISSING FROM A LOCALE (=> falls back to English when that lang active) ===")
missing_report = {}
for lang in LANGS:
    if lang == "en":
        continue
    miss = sorted(k for k in used_literal if k in en_keys and k not in locale_keys[lang])
    missing_report[lang] = miss
    if miss:
        print(f"\n-- {lang}: {len(miss)} used keys missing --")
        for k in miss:
            files = ", ".join(sorted(file_hits.get(k, []))[:3])
            print(f"   [ ] {k}   (used in: {files})")
    else:
        print(f"\n-- {lang}: complete (0 missing) --")

print("\n=== USED KEYS MISSING FROM en (=> shows raw key, not English) ===")
miss_en = sorted(k for k in used_literal if k not in en_keys)
if miss_en:
    for k in miss_en:
        print(f"   [!] {k}  (files: {', '.join(sorted(file_hits.get(k, []))[:3])})")
else:
    print("   none")

print("\n=== DEFINED IN SOME LOCALE BUT NEVER USED IN SOURCE (possible dead keys) ===")
all_used = used_literal
for lang in LANGS:
    dead = sorted(k for k in locale_keys[lang] if k not in all_used)
    if lang == "en":
        # en dead keys are definitely unused
        if dead:
            print(f"-- en: {len(dead)} unused keys (sample): {dead[:20]}")
    else:
        # only report if also missing from en usage consistently
        pass

print(f"\n=== SUMMARY ===")
print(f"used literal keys: {len(used_literal)}")
for lang in LANGS:
    if lang == "en":
        continue
    print(f"  {lang}: missing {len(missing_report[lang])}")

# dynamic keys note
print(f"\n=== DYNAMIC t() CALLS (manual review needed) ===")
for d in sorted(used_dynamic)[:60]:
    print(f"   ~ {d}")
print(f"   (total dynamic: {len(used_dynamic)})")
