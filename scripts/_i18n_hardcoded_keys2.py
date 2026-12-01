import os, re

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src", "i18n", "locales")

def esc(v):
    v = v.replace("\\", "\\\\")
    return v.replace("'", "\\'")

NEW = {
 "moleculer.exportSettings": {
   "en": "Export Settings", "zh-CN": "导出设置", "zh-TW": "匯出設定", "fr": "Paramètres d'export",
   "es": "Configuración de exportación", "ja": "書き出し設定", "da": "Eksportindstillinger"},
 "moleculer.preview": {
   "en": "Preview", "zh-CN": "预览", "zh-TW": "預覽", "fr": "Aperçu",
   "es": "Vista previa", "ja": "プレビュー", "da": "Forhåndsvisning"},
 "moleculer.padding": {
   "en": "Padding", "zh-CN": "边距", "zh-TW": "邊距", "fr": "Marge",
   "es": "Relleno", "ja": "パディング", "da": "Polstring"},
 "moleculer.exportToCanvas": {
   "en": "Export to Canvas", "zh-CN": "导出到画布", "zh-TW": "匯出到畫布", "fr": "Exporter vers le canevas",
   "es": "Exportar al lienzo", "ja": "キャンバスに書き出し", "da": "Eksporter til lærred"},
 "moleculer.bondSearchSettings": {
   "en": "Bond Search Settings", "zh-CN": "键搜索设置", "zh-TW": "鍵搜尋設定", "fr": "Paramètres de recherche de liaisons",
   "es": "Configuración de búsqueda de enlaces", "ja": "結合検索設定", "da": "Bindingssøgningsindstillinger"},
 "moleculer.clear": {
   "en": "Clear", "zh-CN": "清除", "zh-TW": "清除", "fr": "Effacer",
   "es": "Borrar", "ja": "クリア", "da": "Ryd"},
 "moleculer.currentViewport": {
   "en": "Current viewport (transparent background)", "zh-CN": "当前视口（透明背景）", "zh-TW": "目前視窗（透明背景）",
   "fr": "Vue actuelle (fond transparent)", "es": "Vista actual (fondo transparente)",
   "ja": "現在のビューポート（背景透過）", "da": "Aktuelt viewport (gennemsigtig baggrund)"},
 "moleculer.moleculeAutoFit": {
   "en": "Molecule auto-fit to bounding box", "zh-CN": "分子自动适配到边界框", "zh-TW": "分子自動調整至邊界框",
   "fr": "Molécule ajustée automatiquement à la boîte englobante", "es": "Molécula ajustada automáticamente al cuadro delimitador",
   "ja": "分子をバウンディングボックスに自動フィット", "da": "Molekyle tilpasset automatisk til begrænsningsboks"},
 "moleculer.autoFit": {
   "en": "auto-fit", "zh-CN": "自动适配", "zh-TW": "自動調整", "fr": "ajustement auto",
   "es": "ajuste automático", "ja": "自動フィット", "da": "auto-tilpas"},
}

LANGS = ["en", "zh-CN", "zh-TW", "fr", "es", "ja", "da"]
for lang in LANGS:
    fp = os.path.join(ROOT, f"{lang}.ts")
    text = open(fp, encoding="utf-8").read()
    existing = {m.group(1) for m in re.finditer(r"""^\s*['"]([^'"]+)['"]\s*:\s""", text, re.M)}
    to_add = {k: v[lang] for k, v in NEW.items() if k not in existing}
    if not to_add:
        print(f"{lang}: nothing to add"); continue
    marker = "\n} as const\n"
    idx = text.rfind(marker)
    if idx == -1:
        print(f"{lang}: marker not found"); continue
    seg = text[:idx].rstrip()
    if not seg.endswith(","): seg += ","
    seg += "\n"
    block = "".join(f"  '{k}': '{esc(v)}',\n" for k, v in to_add.items())
    text = seg + block + text[idx:]
    open(fp, "w", encoding="utf-8").write(text)
    print(f"{lang}: added {len(to_add)} keys")
