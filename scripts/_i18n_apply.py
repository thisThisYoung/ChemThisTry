import json, os

ROOT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "src", "i18n", "locales")

def esc(v):
    v = v.replace("\\", "\\\\")
    return v.replace("'", "\\'")

# ---------- translations ----------
trans = {
"zh-TW": {
"canvas.lineCap":"端點樣式","canvas.lineCapButt":"平頭（稜角）","canvas.lineCapRound":"圓頭（圓滑）","canvas.lineCapSquare":"方頭","canvas.position":"位置","canvas.size":"尺寸",
"dataviewer.confirmFilterBody":"此操作將永久刪除符合「所有條件」的列（資料狀態，無法一鍵復原），但您可以使用全域 Ctrl+Z 復原。是否繼續？",
"dataviewer.confirmMissingBody":"此操作將永久刪除含有缺失值的列（資料狀態，無法一鍵復原），但您可以使用全域 Ctrl+Z 復原。是否繼續？",
"dataviewer.filter":"篩選","dataviewer.filterAddRule":"新增規則","dataviewer.filterApply":"套用篩選","dataviewer.filterRemoveRule":"移除規則","dataviewer.filterValue":"數值",
"dataviewer.missing":"缺失值","dataviewer.missingAllCols":"所有欄位","dataviewer.missingApply":"套用","dataviewer.missingDeleteRow":"刪除整列","dataviewer.missingFillFixed":"填入固定值",
"dataviewer.missingFillMean":"填入平均值","dataviewer.missingFillMedian":"填入中位數","dataviewer.missingFixedValue":"固定值","dataviewer.missingInterpolate":"線性內插",
"dataviewer.missingMode":"眾數","dataviewer.missingScope":"範圍","dataviewer.noRowsMatched":"沒有符合條件的列","dataviewer.sort":"排序","dataviewer.sortApply":"套用排序",
"dataviewer.sortAsc":"遞增","dataviewer.sortColumn":"排序列","dataviewer.sortDesc":"遞減",
"flow.addAnchor":"新增錨點","flow.alignBottom":"對齊底部","flow.alignHCenter":"水平置中","flow.alignLeft":"靠左對齊","flow.alignRight":"靠右對齊","flow.alignTop":"對齊頂部","flow.alignVCenter":"垂直置中",
"flow.anchors":"錨點","flow.clear":"清除","flow.connectors":"連接線","flow.container":"容器","flow.dblClickRename":"雙擊重新命名","flow.delete":"刪除","flow.deleteAnchor":"刪除錨點",
"flow.distributeH":"水平均分","flow.distributeV":"垂直均分","flow.dragConnectPoint":"拖曳移動點","flow.dragToConnect":"拖曳連接","flow.dragToReorder":"拖曳重新排序","flow.exportDrawio":"匯出 .drawio",
"flow.geometry":"幾何","flow.group":"群組","flow.hidden":"隱藏","flow.importDrawio":"匯入 .drawio","flow.locked":"切換鎖定","flow.noShapes":"尚無圖形","flow.position":"位置","flow.properties":"屬性",
"flow.quickCreate":"快速建立","flow.richTextFormat":"格式","flow.selectConnector":"選取連接線","flow.shapes":"圖形","flow.size":"尺寸","flow.style.arrow":"箭頭","flow.style.bold":"粗體",
"flow.style.dashed":"虛線","flow.style.edge":"連接線","flow.style.fill":"填滿","flow.style.fontSize":"字型大小","flow.style.italic":"斜體","flow.style.label":"標籤","flow.style.node":"節點",
"flow.style.nodeStyle":"節點樣式","flow.style.path":"路徑","flow.style.shape":"圖形","flow.style.stroke":"框線","flow.style.strokeWidth":"框線寬度","flow.style.textColor":"文字顏色",
"flow.styleHint":"選取單一圖形或連接線以編輯其樣式。","flow.table":"表格","flow.tableCol":"列","flow.tableRow":"行","flow.templates":"範本","flow.ungroup":"取消群組","flow.unlocked":"已解除鎖定","flow.visible":"切換可見性",
"general.invertWheel":"反轉滾輪方向","general.invertWheelHint":"在數值輸入（寬/高、位置、角度…）上反轉滑鼠/觸控板滾輪方向。若向上滾動會使數值增加而非減少，請開啟此項。",
"graph.axisColor":"座標軸顏色","graph.dragToReorder":"拖曳重新排序圖層","graph.fontDefault":"預設字型","graph.fontSize":"字型大小","graph.gridColor":"網格顏色","graph.locked":"已鎖定","graph.rename":"重新命名",
"graph.theme":"主題","graph.themeCustom":"自訂…","graph.titleColor":"標題顏色","graph.titleSize":"標題大小","graph.tplBuiltin":"內建","graph.tplMine":"我的範本","graph.unlocked":"已解除鎖定",
"moleculer.density":"電荷密度","moleculer.density.color":"顏色","moleculer.density.isoval":"等值","moleculer.density.load":"載入密度","moleculer.density.negative":"負等值面","moleculer.density.opacity":"不透明度","moleculer.density.remove":"移除密度",
"moleculer.trajectory":"軌跡","moleculer.trajectory.frame":"影格","moleculer.trajectory.loop":"循環","moleculer.trajectory.pause":"暫停","moleculer.trajectory.play":"播放","moleculer.trajectory.speed":"速度",
"sketcher.importError":"匯入失敗","sketcher.style":"樣式","sketcher.styleAcs1996":"ACS 1996","sketcher.styleDefault":"預設",
},
"fr": {
"canvas.lineCap":"Extrémité","canvas.lineCapButt":"Plat (net)","canvas.lineCapRound":"Rond (lisse)","canvas.lineCapSquare":"Carré","canvas.position":"Position","canvas.size":"Taille",
"dataviewer.confirmFilterBody":"Cela supprime définitivement les lignes qui satisfont TOUTES les conditions (état des données, non annulable en un clic), mais vous pouvez annuler avec Ctrl+Z global. Continuer ?",
"dataviewer.confirmMissingBody":"Cela supprime définitivement les lignes contenant une valeur manquante (état des données, non annulable en un clic), mais vous pouvez annuler avec Ctrl+Z global. Continuer ?",
"dataviewer.filter":"Filtrer","dataviewer.filterAddRule":"Ajouter une règle","dataviewer.filterApply":"Appliquer le filtre","dataviewer.filterRemoveRule":"Supprimer la règle","dataviewer.filterValue":"Valeur",
"dataviewer.missing":"Valeurs manquantes","dataviewer.missingAllCols":"Toutes les colonnes","dataviewer.missingApply":"Appliquer","dataviewer.missingDeleteRow":"Supprimer la ligne entière","dataviewer.missingFillFixed":"Remplir avec une valeur fixe",
"dataviewer.missingFillMean":"Remplir avec la moyenne","dataviewer.missingFillMedian":"Remplir avec la médiane","dataviewer.missingFixedValue":"Valeur fixe","dataviewer.missingInterpolate":"Interpolation linéaire",
"dataviewer.missingMode":"Mode","dataviewer.missingScope":"Portée","dataviewer.noRowsMatched":"Aucune ligne ne correspond aux conditions","dataviewer.sort":"Trier","dataviewer.sortApply":"Appliquer le tri",
"dataviewer.sortAsc":"Croissant","dataviewer.sortColumn":"Colonne de tri","dataviewer.sortDesc":"Décroissant",
"flow.addAnchor":"Ajouter un point d'ancrage","flow.alignBottom":"Aligner en bas","flow.alignHCenter":"Centrer horizontalement","flow.alignLeft":"Aligner à gauche","flow.alignRight":"Aligner à droite","flow.alignTop":"Aligner en haut","flow.alignVCenter":"Centrer verticalement",
"flow.anchors":"Points d'ancrage","flow.clear":"Effacer","flow.connectors":"Connecteurs","flow.container":"Conteneur","flow.dblClickRename":"Double-cliquer pour renommer","flow.delete":"Supprimer","flow.deleteAnchor":"Supprimer le point d'ancrage",
"flow.distributeH":"Distribuer horizontalement","flow.distributeV":"Distribuer verticalement","flow.dragConnectPoint":"Glisser pour déplacer le point","flow.dragToConnect":"Glisser pour connecter","flow.dragToReorder":"Glisser pour réordonner","flow.exportDrawio":"Exporter .drawio",
"flow.geometry":"Géométrie","flow.group":"Grouper","flow.hidden":"Masqué","flow.importDrawio":"Importer .drawio","flow.locked":"Verrouiller/Basculer","flow.noShapes":"Aucune forme pour l'instant","flow.position":"Position","flow.properties":"Propriétés",
"flow.quickCreate":"Création rapide","flow.richTextFormat":"Format","flow.selectConnector":"Sélectionner le connecteur","flow.shapes":"Formes","flow.size":"Taille","flow.style.arrow":"Flèche","flow.style.bold":"Gras",
"flow.style.dashed":"Traitillé","flow.style.edge":"Connecteur","flow.style.fill":"Remplissage","flow.style.fontSize":"Taille de police","flow.style.italic":"Italique","flow.style.label":"Étiquette","flow.style.node":"Nœud",
"flow.style.nodeStyle":"Style de nœud","flow.style.path":"Chemin","flow.style.shape":"Forme","flow.style.stroke":"Bordure","flow.style.strokeWidth":"Épaisseur de bordure","flow.style.textColor":"Couleur du texte",
"flow.styleHint":"Sélectionnez une seule forme ou un connecteur pour modifier son style.","flow.table":"Tableau","flow.tableCol":"Col.","flow.tableRow":"Lig.","flow.templates":"Modèles","flow.ungroup":"Dégrouper","flow.unlocked":"Déverrouillé","flow.visible":"Basculer la visibilité",
"general.invertWheel":"Inverser le sens de la molette","general.invertWheelHint":"Inverse la direction de la molette de la souris/du pavé tactile sur les champs numériques (L/H, position, angle…). Activez cette option si le défilement vers le haut augmente une valeur au lieu de la diminuer.",
"graph.axisColor":"Couleur des axes","graph.dragToReorder":"Glisser pour réordonner les calques","graph.fontDefault":"Police par défaut","graph.fontSize":"Taille de police","graph.gridColor":"Couleur de la grille","graph.locked":"Verrouillé","graph.rename":"Renommer",
"graph.theme":"Thème","graph.themeCustom":"Personnalisé…","graph.titleColor":"Couleur du titre","graph.titleSize":"Taille du titre","graph.tplBuiltin":"Intégrés","graph.tplMine":"Mes modèles","graph.unlocked":"Déverrouillé",
"moleculer.density":"Densité de charge","moleculer.density.color":"Couleur","moleculer.density.isoval":"Isovaleur","moleculer.density.load":"Charger la densité","moleculer.density.negative":"Surface iso négative","moleculer.density.opacity":"Opacité","moleculer.density.remove":"Retirer la densité",
"moleculer.trajectory":"Trajectoire","moleculer.trajectory.frame":"Image","moleculer.trajectory.loop":"Boucle","moleculer.trajectory.pause":"Pause","moleculer.trajectory.play":"Lecture","moleculer.trajectory.speed":"Vitesse",
"sketcher.importError":"Échec de l'import","sketcher.style":"Style","sketcher.styleAcs1996":"ACS 1996","sketcher.styleDefault":"Par défaut",
},
"es": {
"canvas.lineCap":"Estilo de extremo","canvas.lineCapButt":"Plano (agudo)","canvas.lineCapRound":"Redondo (suave)","canvas.lineCapSquare":"Cuadrado","canvas.position":"Posición","canvas.size":"Tamaño",
"dataviewer.confirmFilterBody":"Esto elimina permanentemente las filas que cumplen TODAS las condiciones (estado de datos, no se puede deshacer con un clic), pero puedes deshacerlo con Ctrl+Z global. ¿Continuar?",
"dataviewer.confirmMissingBody":"Esto elimina permanentemente las filas que contienen un valor faltante (estado de datos, no se puede deshacer con un clic), pero puedes deshacerlo con Ctrl+Z global. ¿Continuar?",
"dataviewer.filter":"Filtrar","dataviewer.filterAddRule":"Añadir regla","dataviewer.filterApply":"Aplicar filtro","dataviewer.filterRemoveRule":"Eliminar regla","dataviewer.filterValue":"Valor",
"dataviewer.missing":"Valores faltantes","dataviewer.missingAllCols":"Todas las columnas","dataviewer.missingApply":"Aplicar","dataviewer.missingDeleteRow":"Eliminar la fila completa","dataviewer.missingFillFixed":"Rellenar con valor fijo",
"dataviewer.missingFillMean":"Rellenar con la media","dataviewer.missingFillMedian":"Rellenar con la mediana","dataviewer.missingFixedValue":"Valor fijo","dataviewer.missingInterpolate":"Interpolación lineal",
"dataviewer.missingMode":"Moda","dataviewer.missingScope":"Ámbito","dataviewer.noRowsMatched":"Ninguna fila coincide con las condiciones","dataviewer.sort":"Ordenar","dataviewer.sortApply":"Aplicar orden",
"dataviewer.sortAsc":"Ascendente","dataviewer.sortColumn":"Columna de orden","dataviewer.sortDesc":"Descendente",
"flow.addAnchor":"Añadir ancla","flow.alignBottom":"Alinear abajo","flow.alignHCenter":"Centrar horizontalmente","flow.alignLeft":"Alinear a la izquierda","flow.alignRight":"Alinear a la derecha","flow.alignTop":"Alinear arriba","flow.alignVCenter":"Centrar verticalmente",
"flow.anchors":"Anclas","flow.clear":"Borrar","flow.connectors":"Conectores","flow.container":"Contenedor","flow.dblClickRename":"Doble clic para renombrar","flow.delete":"Eliminar","flow.deleteAnchor":"Eliminar ancla",
"flow.distributeH":"Distribuir horizontalmente","flow.distributeV":"Distribuir verticalmente","flow.dragConnectPoint":"Arrastrar para mover el punto","flow.dragToConnect":"Arrastrar para conectar","flow.dragToReorder":"Arrastrar para reordenar","flow.exportDrawio":"Exportar .drawio",
"flow.geometry":"Geometría","flow.group":"Agrupar","flow.hidden":"Oculto","flow.importDrawio":"Importar .drawio","flow.locked":"Alternar bloqueo","flow.noShapes":"Aún no hay formas","flow.position":"Posición","flow.properties":"Propiedades",
"flow.quickCreate":"Creación rápida","flow.richTextFormat":"Formato","flow.selectConnector":"Seleccionar conector","flow.shapes":"Formas","flow.size":"Tamaño","flow.style.arrow":"Flecha","flow.style.bold":"Negrita",
"flow.style.dashed":"Discontinuo","flow.style.edge":"Conector","flow.style.fill":"Relleno","flow.style.fontSize":"Tamaño de fuente","flow.style.italic":"Cursiva","flow.style.label":"Etiqueta","flow.style.node":"Nodo",
"flow.style.nodeStyle":"Estilo de nodo","flow.style.path":"Ruta","flow.style.shape":"Forma","flow.style.stroke":"Borde","flow.style.strokeWidth":"Grosor de borde","flow.style.textColor":"Color de texto",
"flow.styleHint":"Selecciona una sola forma o conector para editar su estilo.","flow.table":"Tabla","flow.tableCol":"Col.","flow.tableRow":"Fil.","flow.templates":"Plantillas","flow.ungroup":"Desagrupar","flow.unlocked":"Desbloqueado","flow.visible":"Alternar visibilidad",
"general.invertWheel":"Invertir dirección de la rueda","general.invertWheelHint":"Invierte la dirección de la rueda del ratón/trackpad en los campos numéricos (ancho/alto, posición, ángulo…). Activa esto si al desplazar hacia arriba aumenta un valor en lugar de disminuirlo.",
"graph.axisColor":"Color de ejes","graph.dragToReorder":"Arrastrar para reordenar capas","graph.fontDefault":"Fuente predeterminada","graph.fontSize":"Tamaño de fuente","graph.gridColor":"Color de cuadrícula","graph.locked":"Bloqueado","graph.rename":"Renombrar",
"graph.theme":"Tema","graph.themeCustom":"Personalizado…","graph.titleColor":"Color del título","graph.titleSize":"Tamaño del título","graph.tplBuiltin":"Integradas","graph.tplMine":"Mis plantillas","graph.unlocked":"Desbloqueado",
"moleculer.density":"Densidad de carga","moleculer.density.color":"Color","moleculer.density.isoval":"Isovalor","moleculer.density.load":"Cargar densidad","moleculer.density.negative":"Superficie iso negativa","moleculer.density.opacity":"Opacidad","moleculer.density.remove":"Eliminar densidad",
"moleculer.trajectory":"Trayectoria","moleculer.trajectory.frame":"Fotograma","moleculer.trajectory.loop":"Bucle","moleculer.trajectory.pause":"Pausa","moleculer.trajectory.play":"Reproducir","moleculer.trajectory.speed":"Velocidad",
"sketcher.importError":"Error de importación","sketcher.style":"Estilo","sketcher.styleAcs1996":"ACS 1996","sketcher.styleDefault":"Predeterminado",
},
"ja": {
"canvas.lineCap":"線端のスタイル","canvas.lineCapButt":"平ら（鋭角）","canvas.lineCapRound":"丸み（滑らか）","canvas.lineCapSquare":"四角","canvas.position":"位置","canvas.size":"サイズ",
"dataviewer.confirmFilterBody":"これは「すべての条件」を満たす行を完全に削除します（データ状態、ワンクリックでは元に戻せません）。ただし、グローバルな Ctrl+Z で元に戻せます。続行しますか？",
"dataviewer.confirmMissingBody":"これは欠損値を含む行を完全に削除します（データ状態、ワンクリックでは元に戻せません）。ただし、グローバルな Ctrl+Z で元に戻せます。続行しますか？",
"dataviewer.filter":"フィルター","dataviewer.filterAddRule":"ルールを追加","dataviewer.filterApply":"フィルターを適用","dataviewer.filterRemoveRule":"ルールを削除","dataviewer.filterValue":"値",
"dataviewer.missing":"欠損値","dataviewer.missingAllCols":"すべての列","dataviewer.missingApply":"適用","dataviewer.missingDeleteRow":"行全体を削除","dataviewer.missingFillFixed":"固定値で埋める",
"dataviewer.missingFillMean":"平均値で埋める","dataviewer.missingFillMedian":"中央値で埋める","dataviewer.missingFixedValue":"固定値","dataviewer.missingInterpolate":"線形補間","dataviewer.missingMode":"最頻値","dataviewer.missingScope":"範囲",
"dataviewer.noRowsMatched":"条件に一致する行がありません","dataviewer.sort":"並べ替え","dataviewer.sortApply":"並べ替えを適用","dataviewer.sortAsc":"昇順","dataviewer.sortColumn":"並べ替え列","dataviewer.sortDesc":"降順",
"flow.addAnchor":"アンカーを追加","flow.alignBottom":"下揃え","flow.alignHCenter":"水平中央揃え","flow.alignLeft":"左揃え","flow.alignRight":"右揃え","flow.alignTop":"上揃え","flow.alignVCenter":"垂直中央揃え",
"flow.anchors":"アンカー","flow.clear":"クリア","flow.connectors":"コネクター","flow.container":"コンテナ","flow.dblClickRename":"ダブルクリックで名前変更","flow.delete":"削除","flow.deleteAnchor":"アンカーを削除",
"flow.distributeH":"水平に整列","flow.distributeV":"垂直に整列","flow.dragConnectPoint":"ドラッグで点を移動","flow.dragToConnect":"ドラッグで接続","flow.dragToReorder":"ドラッグで並べ替え","flow.exportDrawio":".drawio を書き出し",
"flow.geometry":"幾何","flow.group":"グループ化","flow.hidden":"非表示","flow.importDrawio":".drawio を読み込み","flow.locked":"ロック切替","flow.noShapes":"図形はまだありません","flow.position":"位置","flow.properties":"プロパティ",
"flow.quickCreate":"クイック作成","flow.richTextFormat":"書式","flow.selectConnector":"コネクターを選択","flow.shapes":"図形","flow.size":"サイズ","flow.style.arrow":"矢印","flow.style.bold":"太字","flow.style.dashed":"破線","flow.style.edge":"コネクター",
"flow.style.fill":"塗りつぶし","flow.style.fontSize":"フォントサイズ","flow.style.italic":"斜体","flow.style.label":"ラベル","flow.style.node":"ノード","flow.style.nodeStyle":"ノードのスタイル","flow.style.path":"パス","flow.style.shape":"図形","flow.style.stroke":"枠線","flow.style.strokeWidth":"枠線の太さ","flow.style.textColor":"文字色",
"flow.styleHint":"スタイルを編集するには単一の図形またはコネクターを選択してください。","flow.table":"表","flow.tableCol":"列","flow.tableRow":"行","flow.templates":"テンプレート","flow.ungroup":"グループ解除","flow.unlocked":"ロック解除","flow.visible":"表示切替",
"general.invertWheel":"ホイール方向を反転","general.invertWheelHint":"数値入力（幅/高さ、位置、角度…）のマウス/トラックパッドのホイール方向を反転します。上にスクロールすると値が減るのではなく増える場合は有効にしてください。",
"graph.axisColor":"軸の色","graph.dragToReorder":"ドラッグでレイヤーを並べ替え","graph.fontDefault":"既定のフォント","graph.fontSize":"フォントサイズ","graph.gridColor":"グリッドの色","graph.locked":"ロック中","graph.rename":"名前変更",
"graph.theme":"テーマ","graph.themeCustom":"カスタム…","graph.titleColor":"タイトルの色","graph.titleSize":"タイトルのサイズ","graph.tplBuiltin":"組み込み","graph.tplMine":"マイテンプレート","graph.unlocked":"ロック解除",
"moleculer.density":"電荷密度","moleculer.density.color":"色","moleculer.density.isoval":"等值面値","moleculer.density.load":"密度を読み込み","moleculer.density.negative":"負の等值面","moleculer.density.opacity":"不透明度","moleculer.density.remove":"密度を削除",
"moleculer.trajectory":"軌跡","moleculer.trajectory.frame":"フレーム","moleculer.trajectory.loop":"ループ","moleculer.trajectory.pause":"一時停止","moleculer.trajectory.play":"再生","moleculer.trajectory.speed":"速度",
"sketcher.importError":"読み込み失敗","sketcher.style":"スタイル","sketcher.styleAcs1996":"ACS 1996","sketcher.styleDefault":"既定",
},
"da": {
"canvas.lineCap":"Linjeafslutning","canvas.lineCapButt":"Flad (skarp)","canvas.lineCapRound":"Rund (blød)","canvas.lineCapSquare":"Firkantet","canvas.position":"Position","canvas.size":"Størrelse",
"dataviewer.confirmFilterBody":"Dette sletter permanent rækker, der opfylder ALLE betingelser (datatilstand, kan ikke fortrydes med ét klik), men du kan fortryde med global Ctrl+Z. Fortsæt?",
"dataviewer.confirmMissingBody":"Dette sletter permanent rækker, der indeholder en manglende værdi (datatilstand, kan ikke fortrydes med ét klik), men du kan fortryde med global Ctrl+Z. Fortsæt?",
"dataviewer.filter":"Filtrer","dataviewer.filterAddRule":"Tilføj regel","dataviewer.filterApply":"Anvend filter","dataviewer.filterRemoveRule":"Fjern regel","dataviewer.filterValue":"Værdi",
"dataviewer.missing":"Manglende værdier","dataviewer.missingAllCols":"Alle kolonner","dataviewer.missingApply":"Anvend","dataviewer.missingDeleteRow":"Slet hele rækken","dataviewer.missingFillFixed":"Udfyld med fast værdi",
"dataviewer.missingFillMean":"Udfyld med middelværdi","dataviewer.missingFillMedian":"Udfyld med median","dataviewer.missingFixedValue":"Fast værdi","dataviewer.missingInterpolate":"Lineær interpolation","dataviewer.missingMode":"Typetal","dataviewer.missingScope":"Område",
"dataviewer.noRowsMatched":"Ingen rækker matcher betingelserne","dataviewer.sort":"Sorter","dataviewer.sortApply":"Anvend sortering","dataviewer.sortAsc":"Stigende","dataviewer.sortColumn":"Sorteringskolonne","dataviewer.sortDesc":"Faldende",
"flow.addAnchor":"Tilføj anchor","flow.alignBottom":"Juster til bunden","flow.alignHCenter":"Centrer vandret","flow.alignLeft":"Juster til venstre","flow.alignRight":"Juster til højre","flow.alignTop":"Juster til toppen","flow.alignVCenter":"Centrer lodret",
"flow.anchors":"Ancrepunkter","flow.clear":"Ryd","flow.connectors":"Forbindelser","flow.container":"Container","flow.dblClickRename":"Dobbeltklik for at omdøbe","flow.delete":"Slet","flow.deleteAnchor":"Slet anchor",
"flow.distributeH":"Fordel vandret","flow.distributeV":"Fordel lodret","flow.dragConnectPoint":"Træk for at flytte punkt","flow.dragToConnect":"Træk for at forbinde","flow.dragToReorder":"Træk for at omrokere","flow.exportDrawio":"Eksporter .drawio",
"flow.geometry":"Geometri","flow.group":"Grupper","flow.hidden":"Skjult","flow.importDrawio":"Importer .drawio","flow.locked":"Skift lås","flow.noShapes":"Ingen figurer endnu","flow.position":"Position","flow.properties":"Egenskaber",
"flow.quickCreate":"Hurtig oprettelse","flow.richTextFormat":"Format","flow.selectConnector":"Vælg forbindelse","flow.shapes":"Figurer","flow.size":"Størrelse","flow.style.arrow":"Pil","flow.style.bold":"Fed","flow.style.dashed":"Stiplet","flow.style.edge":"Forbindelse",
"flow.style.fill":"Udfyldning","flow.style.fontSize":"Skriftstørrelse","flow.style.italic":"Kursiv","flow.style.label":"Etiket","flow.style.node":"Node","flow.style.nodeStyle":"Nodestil","flow.style.path":"Sti","flow.style.shape":"Figur","flow.style.stroke":"Kant","flow.style.strokeWidth":"Kantbredde","flow.style.textColor":"Tekstfarve",
"flow.styleHint":"Vælg en enkelt figur eller forbindelse for at redigere dens stil.","flow.table":"Tabel","flow.tableCol":"Kol.","flow.tableRow":"Ræk.","flow.templates":"Skabeloner","flow.ungroup":"Opløs gruppe","flow.unlocked":"Låst op","flow.visible":"Skift synlighed",
"general.invertWheel":"Omvend scroll-retning","general.invertWheelHint":"Vender retningen af mus/trackpad-rullen i numeriske felter (B/H, position, vinkel…). Slå det til, hvis rulning opad øger en værdi i stedet for at formindske den.",
"graph.axisColor":"Aksefarve","graph.dragToReorder":"Træk for at omrokere lag","graph.fontDefault":"Standardskrift","graph.fontSize":"Skriftstørrelse","graph.gridColor":"Gitterfarve","graph.locked":"Låst","graph.rename":"Omdøb",
"graph.theme":"Tema","graph.themeCustom":"Tilpasset…","graph.titleColor":"Titel farve","graph.titleSize":"Titelstørrelse","graph.tplBuiltin":"Indbygget","graph.tplMine":"Mine skabeloner","graph.unlocked":"Låst op",
"moleculer.density":"Ladningsdensitet","moleculer.density.color":"Farve","moleculer.density.isoval":"Isoværdi","moleculer.density.load":"Indlæs densitet","moleculer.density.negative":"Negativ isooverflade","moleculer.density.opacity":"Uigennemsigtighed","moleculer.density.remove":"Fjern densitet",
"moleculer.trajectory":"Bane","moleculer.trajectory.frame":"Frame","moleculer.trajectory.loop":"Loop","moleculer.trajectory.pause":"Pause","moleculer.trajectory.play":"Afspil","moleculer.trajectory.speed":"Hastighed",
"sketcher.importError":"Import mislykkedes","sketcher.style":"Stil","sketcher.styleAcs1996":"ACS 1996","sketcher.styleDefault":"Standard",
},
}

for lang, d in trans.items():
    fp = os.path.join(ROOT, f"{lang}.ts")
    with open(fp, encoding="utf-8") as f:
        text = f.read()
    # guard against double-apply
    existing = set()
    for m in __import__("re").finditer(r"""^\s*['"]([^'"]+)['"]\s*:\s""", text, __import__("re").M):
        existing.add(m.group(1))
    to_add = {k: v for k, v in d.items() if k not in existing}
    if not to_add:
        print(f"{lang}: nothing to add (already complete)")
        continue
    marker = "\n} as const\n"
    idx = text.rfind(marker)
    if idx == -1:
        print(f"{lang}: closing marker not found!")
        continue
    block = "".join(f"  '{k}': '{esc(v)}',\n" for k, v in to_add.items())
    seg = text[:idx].rstrip()
    if not seg.endswith(","):
        seg += ","
    seg += "\n"
    text = seg + block + text[idx:]
    with open(fp, "w", encoding="utf-8") as f:
        f.write(text)
    print(f"{lang}: added {len(to_add)} keys")
