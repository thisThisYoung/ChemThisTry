ChemThisTry v0.2.0 更新说明 · Release Notes（7 语言）

════════════════════════════════

【简体中文 zh-CN】

ChemThisTry v0.2.0 更新

新增：
- 外部 Agent 接入（MCP）：在偏好设置开启后，本机的 MCP 智能体可直接读写当前打开的工程——建表、绘图、生成结构式、操作画布 / 文章 / 流程图，并可运行应用内置 Python（numpy / scipy / pandas / matplotlib）。支持「只读模式」；连接仅限本机 + token 保护，默认关闭。
- 作图导出嵌入 dFIG 2.0：导出的 SVG / PNG / PDF 自带精确曲线数据，可被程序无损读回。
- 帮助中心：九组快捷键全量补齐；新增「文章写作」「流程图编辑器」「外部 Agent 接入」章节，7 语种同步。

修复：
- 编辑表格数据或重命名文档后直接关闭应用不再静默丢失——「未保存」提醒现在覆盖所有编辑。

其他：
- npm install 自动应用依赖补丁，源码构建与正式包完全一致。

════════════════════════════════

【繁體中文 zh-TW】

ChemThisTry v0.2.0 更新

新增：
- 外部 Agent 連線（MCP）：在偏好設定開啟後，本機的 MCP 智能體可直接讀寫目前開啟的專案——建表、繪圖、產生結構式、操作畫布 / 文章 / 流程圖，並可執行應用內建 Python（numpy / scipy / pandas / matplotlib）。支援「唯讀模式」；連線僅限本機 + token 保護，預設關閉。
- 繪圖匯出內嵌 dFIG 2.0：匯出的 SVG / PNG / PDF 自帶精確曲線資料，可被程式無損讀回。
- 說明中心：九組快捷鍵全量補齊；新增「文章撰寫」「流程圖編輯器」「外部 Agent 連線」章節，7 語種同步。

修復：
- 編輯表格資料或重新命名文件後直接關閉應用程式不再靜默遺失——「未儲存」提醒現在涵蓋所有編輯。

其他：
- npm install 自動套用相依補丁，原始碼建置與正式套件完全一致。

════════════════════════════════

【English en】

ChemThisTry v0.2.0 Update

Added:
- External agent access (MCP): once enabled in Preferences, MCP-capable agents on this machine can read and edit the open project — build sheets, plot graphs, create structures, drive canvas / articles / flows — and run the app's built-in Python (numpy / scipy / pandas / matplotlib). Read-only mode supported; loopback-only with token protection, off by default.
- dFIG 2.0 export embedding: exported SVG / PNG / PDF figures carry their exact curve data and can be read back losslessly by programs.
- Help center: all nine keyboard-shortcut groups completed; new "Article Writer", "Flow Editor" and "External Agent Access" sections, in 7 languages.

Fixed:
- Closing the app after editing sheet data or renaming documents no longer silently discards changes — the "unsaved" reminder now covers every edit.

Other:
- npm install applies dependency patches automatically; building from source now matches the packaged app exactly.

════════════════════════════════

【Français fr】

ChemThisTry v0.2.0 — Mise à jour

Ajouts :
- Accès des agents externes (MCP) : une fois activé dans les préférences, les agents MCP de cette machine peuvent lire et modifier le projet ouvert — créer des feuilles, tracer des graphiques, générer des structures, piloter canevas / articles / flux — et exécuter le Python intégré (numpy / scipy / pandas / matplotlib). Mode lecture seule pris en charge ; connexion locale uniquement avec jeton, désactivé par défaut.
- Export intégrant dFIG 2.0 : les figures SVG / PNG / PDF exportées transportent leurs données de courbes exactes, relisibles sans perte.
- Centre d'aide : les neuf groupes de raccourcis complétés ; nouvelles sections « Rédacteur d'articles », « Éditeur de flux » et « Accès des agents externes », en 7 langues.

Corrections :
- Fermer l'application après avoir modifié des données de feuille ou renommé des documents ne perd plus silencieusement les changements — l'indicateur « non enregistré » couvre désormais toutes les modifications.

Autres :
- npm install applique automatiquement les correctifs de dépendances ; la compilation depuis les sources correspond exactement à l'application packagée.

════════════════════════════════

【Español es】

ChemThisTry v0.2.0 — Actualización

Añadidos:
- Acceso de agentes externos (MCP): al activarlo en Preferencias, los agentes MCP de esta máquina pueden leer y editar el proyecto abierto — crear hojas, trazar gráficas, generar estructuras, controlar lienzo / artículos / flujos — y ejecutar el Python integrado (numpy / scipy / pandas / matplotlib). Modo de solo lectura disponible; conexión solo local con token, desactivado por defecto.
- Exportación con dFIG 2.0 integrado: las figuras SVG / PNG / PDF exportadas llevan sus datos de curva exactos y pueden releerse sin pérdida.
- Centro de ayuda: los nueve grupos de atajos completados; nuevas secciones «Redactor de artículos», «Editor de flujos» y «Acceso de agentes externos», en 7 idiomas.

Correcciones:
- Cerrar la aplicación tras editar datos de hojas o renombrar documentos ya no descarta los cambios silenciosamente — el aviso «sin guardar» cubre ahora todas las ediciones.

Otros:
- npm install aplica los parches de dependencias automáticamente; compilar desde el código fuente coincide exactamente con la aplicación empaquetada.

════════════════════════════════

【日本語 ja】

ChemThisTry v0.2.0 アップデート

追加：
- 外部エージェント接続（MCP）：環境設定で有効にすると、このマシン上の MCP 対応エージェントが開いているプロジェクトを読み書きできます——シート作成、グラフ描画、構造式の生成、キャンバス / 記事 / フローの操作、さらにアプリ内蔵 Python（numpy / scipy / pandas / matplotlib）の実行も可能。読み取り専用モード対応。接続はローカルのみ + トークン保護、デフォルトはオフ。
- dFIG 2.0 埋め込み書き出し：書き出した SVG / PNG / PDF が正確な曲線データを保持し、プログラムからロスなしに読み戻せます。
- ヘルプセンター：9 グループのショートカットを完全収録。「記事エディタ」「フローエディタ」「外部エージェント接続」の各セクションを追加（7 言語対応）。

修正：
- シート編集やドキュメント名変更後にアプリを閉じても、変更が黙って失われることはありません——「未保存」通知がすべての編集をカバーします。

その他：
- npm install が依存パッチを自動適用。ソースからのビルドがパッケージ版と完全に一致します。

════════════════════════════════

【Dansk da】

ChemThisTry v0.2.0 — Opdatering

Tilføjet:
- Ekstern agentadgang (MCP): når den er slået til i Indstillinger, kan MCP-kompatible agenter på denne maskine læse og redigere det åbne projekt — bygge ark, tegne grafer, lave strukturtegninger, styre lærred / artikler / flows — og køre appens indbyggede Python (numpy / scipy / pandas / matplotlib). Skrivebeskyttet tilstand understøttes; kun loopback med token-beskyttelse, slået fra som standard.
- Eksport med indlejret dFIG 2.0: eksporterede SVG / PNG / PDF-figurer bærer deres nøjagtige kurvedata og kan læses tilbage tabsfrit.
- Hjælpecenter: alle ni genvejsgrupper fuldført; nye afsnit «Artikelforfatter», «Flow-editor» og «Ekstern agentadgang», på 7 sprog.

Rettet:
- At lukke appen efter redigering af arkdata eller omdøbning af dokumenter taber ikke længere ændringer i stilhed — «ugemt»-advarslen dækker nu alle redigeringer.

Andet:
- npm install anvender afhængighedsrettelser automatisk; bygning fra kildekode matcher den pakkede app præcis.

════════════════════════════════
