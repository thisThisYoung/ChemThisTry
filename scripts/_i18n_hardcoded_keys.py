import os

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src", "i18n", "locales")

def esc(v):
    v = v.replace("\\", "\\\\")
    return v.replace("'", "\\'")

# new keys -> translations in all 7 languages
NEW = {
 "moleculer.apply": {
   "en": "Apply", "zh-CN": "应用", "zh-TW": "套用", "fr": "Appliquer",
   "es": "Aplicar", "ja": "適用", "da": "Anvend"},
 "moleculer.cancel": {
   "en": "Cancel", "zh-CN": "取消", "zh-TW": "取消", "fr": "Annuler",
   "es": "Cancelar", "ja": "キャンセル", "da": "Annuller"},
 "moleculer.new": {
   "en": "New", "zh-CN": "新建", "zh-TW": "新建", "fr": "Nouveau",
   "es": "Nuevo", "ja": "新規", "da": "Ny"},
 "moleculer.delete": {
   "en": "Delete", "zh-CN": "删除", "zh-TW": "刪除", "fr": "Supprimer",
   "es": "Eliminar", "ja": "削除", "da": "Slet"},
 "moleculer.applyRebond": {
   "en": "Apply & Rebond", "zh-CN": "应用并重新成键", "zh-TW": "套用並重新成鍵",
   "fr": "Appliquer et re-lien", "es": "Aplicar y reenlazar", "ja": "適用して再結合", "da": "Anvend og genbind"},
 "moleculer.fullWindow": {
   "en": "Full Window", "zh-CN": "全窗口", "zh-TW": "全視窗", "fr": "Fenêtre complète",
   "es": "Ventana completa", "ja": "全ウィンドウ", "da": "Fuldt vindue"},
 "moleculer.moleculeOnly": {
   "en": "Molecule Only", "zh-CN": "仅分子", "zh-TW": "僅分子", "fr": "Molécule uniquement",
   "es": "Solo molécula", "ja": "分子のみ", "da": "Kun molekyle"},
 "moleculer.specifiedSize": {
   "en": "Specified Size", "zh-CN": "指定尺寸", "zh-TW": "指定尺寸", "fr": "Taille spécifiée",
   "es": "Tamaño especificado", "ja": "指定サイズ", "da": "Specificeret størrelse"},
 "moleculer.saveMlcl": {
   "en": "Save .mlcl", "zh-CN": "保存 .mlcl", "zh-TW": "儲存 .mlcl", "fr": "Enregistrer .mlcl",
   "es": "Guardar .mlcl", "ja": ".mlcl を保存", "da": "Gem .mlcl"},
 "moleculer.serializedScene": {
   "en": "Serialized scene (.mlcl)", "zh-CN": "序列化场景 (.mlcl)", "zh-TW": "序列化場景 (.mlcl)",
   "fr": "Scène sérialisée (.mlcl)", "es": "Escena serializada (.mlcl)", "ja": "シリアライズされたシーン (.mlcl)", "da": "Serialiseret scene (.mlcl)"},
 "moleculer.noAtoms": {
   "en": "No atoms.", "zh-CN": "无原子。", "zh-TW": "無原子。", "fr": "Pas d'atomes.",
   "es": "Sin átomos.", "ja": "原子なし。", "da": "Ingen atomer."},
 "moleculer.noBonds": {
   "en": "No bonds.", "zh-CN": "无键。", "zh-TW": "無鍵。", "fr": "Pas de liaisons.",
   "es": "Sin enlaces.", "ja": "結合なし。", "da": "Ingen bindinger."},
 "moleculer.noPolyhedra": {
   "en": "No polyhedra.", "zh-CN": "无多面体。", "zh-TW": "無多面體。", "fr": "Pas de polyèdres.",
   "es": "Sin poliedros.", "ja": "多面体なし。", "da": "Ingen polyedre."},
 "moleculer.ringFragments": {
   "en": "RING FRAGMENTS", "zh-CN": "环片段", "zh-TW": "環片段", "fr": "FRAGMENTS CYCLIQUES",
   "es": "FRAGMENTOS DE ANILLO", "ja": "環フラグメント", "da": "RINGFRAGMENTER"},
 "moleculer.no": {
   "en": "No.", "zh-CN": "编号", "zh-TW": "編號", "fr": "N°",
   "es": "N.º", "ja": "番号", "da": "Nr."},
 "moleculer.captureViewportHint": {
   "en": "Capture the current viewport as displayed", "zh-CN": "捕获当前视口显示内容", "zh-TW": "擷取目前視窗顯示內容",
   "fr": "Capture la vue actuelle telle qu'affichée", "es": "Captura la vista actual tal como se muestra",
   "ja": "現在のビューポートの表示内容をキャプチャ", "da": "Indfanger det aktuelle viewport som vist"},
 "moleculer.autoFitHint": {
   "en": "Auto-fit the molecule to the viewport", "zh-CN": "自动将分子适配到视口", "zh-TW": "自動將分子調整至視窗",
   "fr": "Ajuste automatiquement la molécule à la vue", "es": "Ajusta automáticamente la molécula a la vista",
   "ja": "分子をビューポートに自動フィット", "da": "Tilpasser automatisk molekylet til viewport"},
 "moleculer.noPreview": {
   "en": "No preview", "zh-CN": "无预览", "zh-TW": "無預覽", "fr": "Aucun aperçu",
   "es": "Sin vista previa", "ja": "プレビューなし", "da": "Ingen forhåndsvisning"},
 "moleculer.exportBoundary": {
   "en": "Exported image boundary", "zh-CN": "导出图像边界", "zh-TW": "匯出圖像邊界", "fr": "Limite de l'image exportée",
   "es": "Límite de la imagen exportada", "ja": "書き出し画像の境界", "da": "Eksporteret billedgrænse"},
 "moleculer.exportPreview": {
   "en": "export preview", "zh-CN": "导出预览", "zh-TW": "匯出預覽", "fr": "aperçu d'export",
   "es": "vista previa de exportación", "ja": "書き出しプレビュー", "da": "eksport forhåndsvisning"},
 "viewer.zoomOut": {
   "en": "Zoom out", "zh-CN": "缩小", "zh-TW": "縮小", "fr": "Dézoomer",
   "es": "Reducir", "ja": "縮小", "da": "Zoom ud"},
 "viewer.resetZoom": {
   "en": "Reset zoom to 100%", "zh-CN": "重置缩放为 100%", "zh-TW": "重設縮放為 100%", "fr": "Réinitialiser le zoom à 100%",
   "es": "Restablecer zoom al 100%", "ja": "ズームを 100% にリセット", "da": "Nulstil zoom til 100%"},
 "viewer.zoomIn": {
   "en": "Zoom in", "zh-CN": "放大", "zh-TW": "放大", "fr": "Zoomer",
   "es": "Acercar", "ja": "拡大", "da": "Zoom ind"},
 "viewer.fitToWindow": {
   "en": "Fit to window", "zh-CN": "适应窗口", "zh-TW": "適應視窗", "fr": "Ajuster à la fenêtre",
   "es": "Ajustar a la ventana", "ja": "ウィンドウに合わせる", "da": "Tilpas til vindue"},
 "viewer.dragToResize": {
   "en": "Drag to resize", "zh-CN": "拖动以调整大小", "zh-TW": "拖曳以調整大小", "fr": "Glisser pour redimensionner",
   "es": "Arrastrar para redimensionar", "ja": "ドラッグでサイズ変更", "da": "Træk for at ændre størrelse"},
 "viewer.collapsePanel": {
   "en": "Collapse panel", "zh-CN": "折叠面板", "zh-TW": "摺疊面板", "fr": "Réduire le panneau",
   "es": "Contraer panel", "ja": "パネルを折りたたむ", "da": "Skjul panel"},
 "viewer.expandPanel": {
   "en": "Expand panel", "zh-CN": "展开面板", "zh-TW": "展開面板", "fr": "Développer le panneau",
   "es": "Expandir panel", "ja": "パネルを展開", "da": "Vis panel"},
 "viewer.collapseToolbox": {
   "en": "Collapse toolbox", "zh-CN": "折叠工具箱", "zh-TW": "摺疊工具箱", "fr": "Réduire la boîte à outils",
   "es": "Contraer caja de herramientas", "ja": "ツールボックスを折りたたむ", "da": "Skjul værktøjskasse"},
 "viewer.expandToolbox": {
   "en": "Expand toolbox", "zh-CN": "展开工具箱", "zh-TW": "展開工具箱", "fr": "Développer la boîte à outils",
   "es": "Expandir caja de herramientas", "ja": "ツールボックスを展開", "da": "Vis værktøjskasse"},
 "viewer.dragToResizePanes": {
   "en": "Drag to resize panes", "zh-CN": "拖动以调整窗格大小", "zh-TW": "拖曳以調整窗格大小", "fr": "Glisser pour redimensionner les panneaux",
   "es": "Arrastrar para redimensionar los paneles", "ja": "ドラッグでペインのサイズ変更", "da": "Træk for at ændre størrelse på ruder"},
 "explorer.expandCollapseHint": {
   "en": "Click to expand / collapse · drag to move", "zh-CN": "点击展开 / 折叠 · 拖动以移动", "zh-TW": "點擊展開 / 摺疊 · 拖曳以移動",
   "fr": "Cliquez pour déplier / plier · glissez pour déplacer", "es": "Clic para expandir / contraer · arrastra para mover",
   "ja": "クリックで展開 / 折りたたみ · ドラッグで移動", "da": "Klik for at udvide / skjule · træk for at flytte"},
 "explorer.renameHint": {
   "en": "Double-click to rename", "zh-CN": "双击重命名", "zh-TW": "雙擊重新命名", "fr": "Double-cliquez pour renommer",
   "es": "Doble clic para renombrar", "ja": "ダブルクリックで名前変更", "da": "Dobbeltklik for at omdøbe"},
 "explorer.openHint": {
   "en": "Open — drag to move", "zh-CN": "打开 — 拖动以移动", "zh-TW": "開啟 — 拖曳以移動", "fr": "Ouvrir — glissez pour déplacer",
   "es": "Abrir — arrastra para mover", "ja": "開く — ドラッグで移動", "da": "Åbn — træk for at flytte"},
 "explorer.delete": {
   "en": "Delete", "zh-CN": "删除", "zh-TW": "刪除", "fr": "Supprimer",
   "es": "Eliminar", "ja": "削除", "da": "Slet"},
 "mobile.project": {
   "en": "Project", "zh-CN": "项目", "zh-TW": "專案", "fr": "Projet",
   "es": "Proyecto", "ja": "プロジェクト", "da": "Projekt"},
 "mobile.commands": {
   "en": "Commands", "zh-CN": "命令", "zh-TW": "命令", "fr": "Commandes",
   "es": "Comandos", "ja": "コマンド", "da": "Kommandoer"},
 "mobile.console": {
   "en": "Console", "zh-CN": "控制台", "zh-TW": "控制台", "fr": "Console",
   "es": "Consola", "ja": "コンソール", "da": "Konsol"},
 "mobile.preferences": {
   "en": "Preferences", "zh-CN": "首选项", "zh-TW": "偏好設定", "fr": "Préférences",
   "es": "Preferencias", "ja": "環境設定", "da": "Præferencer"},
 "mobile.help": {
   "en": "Help", "zh-CN": "帮助", "zh-TW": "說明", "fr": "Aide",
   "es": "Ayuda", "ja": "ヘルプ", "da": "Hjælp"},
 "common.close": {
   "en": "Close", "zh-CN": "关闭", "zh-TW": "關閉", "fr": "Fermer",
   "es": "Cerrar", "ja": "閉じる", "da": "Luk"},
 "common.splitPane": {
   "en": "Split pane", "zh-CN": "拆分窗格", "zh-TW": "分割窗格", "fr": "Diviser le volet",
   "es": "Dividir panel", "ja": "ペインを分割", "da": "Del rude"},
 "common.closePane": {
   "en": "Close pane", "zh-CN": "关闭窗格", "zh-TW": "關閉窗格", "fr": "Fermer le volet",
   "es": "Cerrar panel", "ja": "ペインを閉じる", "da": "Luk rude"},
 "common.dismiss": {
   "en": "Dismiss", "zh-CN": "忽略", "zh-TW": "忽略", "fr": "Ignorer",
   "es": "Descartar", "ja": "非表示", "da": "Afvis"},
 "common.selectRow": {
   "en": "Select row", "zh-CN": "选择行", "zh-TW": "選取列", "fr": "Sélectionner la ligne",
   "es": "Seleccionar fila", "ja": "行を選択", "da": "Vælg række"},
 "common.dragReorderRow": {
   "en": "Drag to reorder row", "zh-CN": "拖动以重排行", "zh-TW": "拖曳以重新排序列", "fr": "Glisser pour réordonner la ligne",
   "es": "Arrastrar para reordenar la fila", "ja": "ドラッグで行を並べ替え", "da": "Træk for at omrokere række"},
 "common.dataset": {
   "en": "Dataset", "zh-CN": "数据集", "zh-TW": "資料集", "fr": "Jeu de données",
   "es": "Conjunto de datos", "ja": "データセット", "da": "Dataset"},
 "common.quickColors": {
   "en": "Quick colors", "zh-CN": "快速颜色", "zh-TW": "快速顏色", "fr": "Couleurs rapides",
   "es": "Colores rápidos", "ja": "クイックカラー", "da": "Hurtige farver"},
 "common.agentMode": {
   "en": "Agent mode", "zh-CN": "智能体模式", "zh-TW": "智慧代理模式", "fr": "Mode agent",
   "es": "Modo agente", "ja": "エージェントモード", "da": "Agent-tilstand"},
}

LANGS = ["en", "zh-CN", "zh-TW", "fr", "es", "ja", "da"]

for lang in LANGS:
    fp = os.path.join(ROOT, f"{lang}.ts")
    text = open(fp, encoding="utf-8").read()
    existing = set()
    import re
    for m in re.finditer(r"""^\s*['"]([^'"]+)['"]\s*:\s""", text, re.M):
        existing.add(m.group(1))
    to_add = {k: v[lang] for k, v in NEW.items() if k not in existing}
    if not to_add:
        print(f"{lang}: nothing to add")
        continue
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
