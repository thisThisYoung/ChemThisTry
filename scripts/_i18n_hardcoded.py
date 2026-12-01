import re, os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")

# skip locale files & node_modules
skip_dirs = {"locales", "node_modules", "dist-web", "out", "ios", "harmonyos", "website"}

files = []
for dp, dn, fn in os.walk(SRC):
    parts = set(os.path.relpath(dp, ROOT).split(os.sep))
    if parts & skip_dirs:
        continue
    for name in fn:
        if name.endswith(".tsx"):
            files.append(os.path.join(dp, name))

# attribute literals with English
attr_re = re.compile(r'(placeholder|title|aria-label|aria-placeholder|alt)\s*=\s*"(.*?)"')
# JSX text node: > TEXT <  where TEXT contains english words, no braces, no t(
text_re = re.compile(r""">([^<>{}]*[A-Za-z][A-Za-z' \-\.,!?]{1,})<""")

ENG_WORD = re.compile(r"[A-Za-z]{2,}")

hits = []
for fp in files:
    rel = os.path.relpath(fp, ROOT)
    with open(fp, encoding="utf-8") as f:
        lines = f.readlines()
    for i, line in enumerate(lines, 1):
        if "t(" in line or "//" in line or "*" in line:
            continue
        for m in attr_re.finditer(line):
            val = m.group(2)
            if ENG_WORD.search(val):
                hits.append((rel, i, f'ATTR {m.group(1)}="{val}"'))
        # only scan text nodes that look like real English (has a space or common verbs)
        for m in text_re.finditer(line):
            txt = m.group(1).strip()
            if not txt:
                continue
            # require at least one space (multi-word) OR a capitalized word to reduce noise
            if (" " in txt) or re.search(r"\b(The|Open|Close|Save|Edit|View|File|Help|New|Delete|Cancel|OK|Yes|No|Add|Remove|Apply|Settings|Language|Theme|Import|Export|Copy|Paste|Cut|Undo|Redo|Search|Filter|Sort|Loading|Error|Warning)\b", txt):
                # ignore pure punctuation/numbers
                if ENG_WORD.search(txt):
                    hits.append((rel, i, f'TEXT >{txt}<'))

print(f"Scanned {len(files)} .tsx files. Candidate hardcoded English strings: {len(hits)}\n")
for rel, i, s in hits[:120]:
    print(f"{rel}:{i}: {s}")
if len(hits) > 120:
    print(f"... (+{len(hits)-120} more)")
