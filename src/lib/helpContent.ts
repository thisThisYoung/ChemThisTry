/**
 * Help documentation content — structured as sections with optional subsections.
 * Each section has an id, title, icon name (lucide), and content (markdown-like).
 *
 * The English `helpSections` array below is the canonical source of truth for
 * structure (ids, icons) and the English text. Translations for other languages
 * live in ./help/translations and are overlaid by `getHelpSections(lang)`.
 */
import type { Language } from '../i18n'
import { helpTranslations } from './help/translations'

export interface HelpSection {
  id: string
  title: string
  icon: string
  content: string
  subsections?: HelpSection[]
}

export const helpSections: HelpSection[] = [
  {
    id: 'getting-started',
    title: 'Getting Started',
    icon: 'rocket',
    content: `## Welcome to ChemThisTry

ChemThisTry is a cross-platform scientific graphing and molecular modelling application. It combines data analysis, 2D/3D graphing, chemical structure drawing, molecular 3D visualization, and publication-quality illustration — all in one workspace.

### The Five Document Types

Use the toolbar at the top to create new documents:

- **Sheet** — Tabular data entry and analysis (like Excel)
- **Graph** — 2D and 3D scientific charts from your data
- **Sketch** — 2D chemical structure drawing (powered by Ketcher)
- **Molecule** — 3D molecular visualization (powered by 3Dmol.js)
- **Canvas** — Publication-quality vector illustration (powered by Fabric.js)

### Quick Workflow Example

A typical workflow from raw data to publication figure:

1. Create a **Sheet**, import your CSV data
2. Use the Plot Console to create a **Graph** with the right chart type
3. Fine-tune axes, labels, curve fitting
4. Export the graph to **Canvas** for final layout
5. Draw molecular structures in the **Sketcher**, send to **Molecule** for 3D view
6. Combine graph + structure on the Canvas, add labels, export as PDF

### Workspace Layout

- **Top toolbar** — Create documents, undo/redo, open/save, theme toggle
- **Main area** — Tabbed panes (split with Cmd/Ctrl+\\) 
- **Right panel** — Context-sensitive Properties and Outliner
- **Bottom panel** — Console (Terminal + Agent tabs)
- **Status bar** — Project name, document count, Python status, save state`,
    subsections: [
      {
        id: 'keyboard-shortcuts',
        title: 'Keyboard Shortcuts',
        icon: 'keyboard',
        content: `### Global
| Shortcut | Action |
|---|---|
| Cmd/Ctrl+S | Save project |
| Cmd/Ctrl+Shift+S | Save as… |
| Cmd/Ctrl+O | Open project |
| Cmd/Ctrl+W | Close tab |
| Cmd/Ctrl+Z | Undo |
| Cmd/Ctrl+Shift+Z | Redo |
| Cmd/Ctrl+Shift+P | Command palette |
| Cmd/Ctrl+\\ | Split pane |
| Cmd/Ctrl+, | Preferences |
| Shift+Tab | Open the document switcher (thumbnail overview) and cycle through panes |
| F1 | Open Documentation |

### Sheet (DataViewer)
| Shortcut | Action |
|---|---|
| Arrow keys | Move the focused cell; from the body, ArrowUp/Down also climbs into the Title / Unit / Label header bands |
| Type a character | Start editing the selected cell (type-to-edit) |
| Enter / F2 | Start editing the focused cell; commit the edit |
| Tab | Move to the next cell |
| Double-click | Edit the cell |
| Cmd/Ctrl+C / X | Copy / cut the selection |
| Cmd/Ctrl+V | Paste |
| Cmd/Ctrl+F | Find |
| Cmd/Ctrl+H | Replace |
| Enter / Shift+Enter (find panel) | Next / previous match |
| Escape | Close menus and the find panel; leave edit mode |
| Delete / Backspace | Delete the box-selected rows (Excel-style, with confirm) |

### Graph (GraphViewer)
| Shortcut | Action |
|---|---|
| Cmd/Ctrl+E | Export the graph as PNG |
| Shift+A | Open the Add-shape menu at the cursor |
| Delete / Backspace | Delete the selected shape or annotation |
| Escape | Clear the selection |
| Text shape selected: Cmd/Ctrl+B / I / U | Bold / italic / underline |
| Cmd/Ctrl+= / Shift+= | Subscript / superscript |
| Cmd/Ctrl+L / E / R | Align the text left / centre / right |

### Sketcher
| Shortcut | Action |
|---|---|
| Shift+A | Open the radial tool wheel at the cursor |
| Space | Select the last-operated molecule fragment (press again to clear) |
| Escape | Deselect and switch back to the rectangle-select tool (a second press dismisses an open tool flyout first) |
| Atom label editing: Cmd/Ctrl+= / Shift+= | Subscript / superscript |
| Cmd/Ctrl+Z / Y (Ketcher) | Undo / redo |

Other tool keys are provided by the built-in chemistry editor (Ketcher).

### Canvas
| Shortcut | Action |
|---|---|
| V / A / H | Select / direct-select / pan tool |
| P / C / S / I | Pen / cut / curvature pen / eyedropper |
| Enter (pen / curvature) | Finish the path |
| Shift+A | Open the Add menu at the cursor; while the text-style Add menu is open, R E A P S L C T drop that primitive at the cursor |
| Shift+D | Duplicate the selection |
| Delete / Backspace | Delete the selected objects |
| Arrow keys | Nudge the selected object |
| Cmd/Ctrl+D | Duplicate |
| Cmd/Ctrl+G / Shift+G | Group / ungroup |
| Cmd/Ctrl+A | Select all |
| Cmd/Ctrl+E | Export as PNG (when no text object is selected) |
| Cmd/Ctrl+0 | Reset zoom to 100% |
| Cmd/Ctrl+= / - | Zoom in / out |
| Cmd/Ctrl+] (Shift+] ) | Bring forward (to front) |
| Cmd/Ctrl+[ (Shift+[ ) | Send backward (to back) |
| Cmd/Ctrl+Shift+Arrow | Align to edge (← left, → right, ↑ top, ↓ bottom) |
| Cmd/Ctrl+Shift+L / R / T / B | Align left / right / top / bottom |
| Cmd/Ctrl+Shift+M / C | Align horizontal / vertical centre |
| Cmd/Ctrl+Shift+H / V | Flip horizontal / vertical |
| Cmd/Ctrl+Shift+J | Distribute vertically |
| Cmd/Ctrl+Alt+H / V | Distribute horizontal / vertical |
| Text selected: Cmd/Ctrl+B / I / U | Bold / italic / underline |
| Cmd/Ctrl+= / Shift+= | Subscript / superscript |
| Cmd/Ctrl+L / E / R | Align the text left / centre / right |

### Article
| Shortcut | Action |
|---|---|
| Cmd/Ctrl+Shift+1…6 | Heading level 1–6 |
| Cmd/Ctrl+Shift+7 / 8 / 9 | Bullet / numbered / task list |
| Cmd/Ctrl+B / I / U / D | Bold / italic / underline / strikethrough |
| Cmd/Ctrl+\` | Inline code |
| Cmd/Ctrl+Shift+H | Highlight (==) |
| Cmd/Ctrl+= / Shift+= | Subscript / superscript |
| Cmd/Ctrl+> | Blockquote |
| Cmd/Ctrl+Shift+\` | Code block |
| Cmd/Ctrl+T | Insert a table skeleton |
| Cmd/Ctrl+Enter | Manual page break (---) |
| Cmd/Ctrl+K | Insert a link |
| Alt+= | Insert a math block |
| Cmd/Ctrl+Shift+C / V | Copy / paste as Markdown |
| Cmd/Ctrl+Z / Y | Undo / redo |

### Flow
| Shortcut | Action |
|---|---|
| Cmd/Ctrl+Shift+L / R / T / B | Align left / right / top / bottom |
| Cmd/Ctrl+Shift+M / C | Align horizontal / vertical centre |
| Cmd/Ctrl+Shift+H / V | Flip horizontal / vertical |
| Cmd/Ctrl+Shift+J | Distribute vertically |
| Cmd/Ctrl+Alt+H / V | Distribute horizontal / vertical |
| Cmd/Ctrl+Z / Shift+Z / Y | Undo / redo / redo |
| Cmd/Ctrl+D | Duplicate the selection |
| Cmd/Ctrl+C / V | Copy / paste |
| Cmd/Ctrl+F | Paste in front |
| Cmd/Ctrl+B | Paste in back |
| Escape | Cancel connecting; close menus |

### Moleculer (3D View)
| Shortcut | Action |
|---|---|
| Middle drag | Rotate |
| Shift+Middle / Right drag | Pan |
| Alt+Middle | Reset view |
| Scroll | Zoom |
| S | Select |
| D | Distance |
| A | Angle |
| W | Dihedral |
| Cmd/Ctrl+B | Open add-bond dialog |
| Cmd/Ctrl+E | Export as PNG |
| Esc | Disarm a selected fragment |

### Project Explorer (context menu)
| Shortcut | Action |
|---|---|
| F2 | Rename the selected (or right-clicked) document / folder |
| Cmd/Ctrl+W | Close the tab of the right-clicked (open) document |
| X | Delete the right-clicked document / folder |
| Cmd/Ctrl+C | Copy the right-clicked document / folder |
| Cmd/Ctrl+V | Paste into the right-clicked container |
| Cmd/Ctrl+Shift+C | Copy style (graph documents only) |
| Cmd/Ctrl+Shift+V | Paste style (graph documents only, when a style is held) |
| Cmd/Ctrl+A | Select all visible documents |`,
      },
      {
        id: 'project-files',
        title: 'Project Files',
        icon: 'folder-open',
        content: `### .ctt Project Format

Projects are saved as **.ctt** files, which are SQLite databases containing all your documents, datasets, graph configurations, molecular structures, and canvas objects. This means:

- All data is in one portable file
- Save/open is fast even for large projects
- The format is self-contained — no external dependencies

### Auto-Save

The app saves automatically when changes are made. The status bar shows "● Saved" when everything is persisted. You can also explicitly save with **File > Save**.

### Version Compatibility

The .ctt format includes schema versioning. Future versions of ChemThisTry will automatically migrate older project files. Backward compatibility with older versions is not guaranteed — always keep backups.

### File Size

Typical projects range from a few hundred KB to several MB. Very large datasets (100,000+ rows) or high-resolution canvas exports may increase file size. The SQLite engine handles large datasets efficiently.

### Sharing Projects

.ctt files are self-contained. Send the .ctt file to colleagues — they can open it with any ChemThisTry installation. Images embedded in the Canvas are stored inline. External image links are not supported.

### Project Explorer Behavior

- After you create or import a document, the Project Explorer selection automatically moves to the new document (expands its parent folder and scrolls it into view).
- Document and folder names are sanitized on rename — characters like / \\ : * ? " < > | and control characters are stripped, so names stay valid across platforms.`,
      },
    ],
  },
  {
    id: 'sheets',
    title: 'Sheets & Data',
    icon: 'table',
    content: `## Working with Data

The Sheet viewer is a powerful spreadsheet for scientific data. Each column has three header rows:

- **T (Title)** — Column name (e.g., "Concentration")
- **U (Unit)** — Measurement unit (e.g., "mol/L")
- **L (Label)** — Long descriptive label for plots (e.g., "Substrate Concentration")

Double-click any header field to edit it. The T/Σ toggle switches between plain text and LaTeX rendering.

### Importing Data

1. Click **Import Data** in the toolbar
2. Paste or select a file — supported formats: CSV, TSV, or custom-delimited text
3. Choose the delimiter (Comma, Tab, Semicolon, Space, Pipe, or Custom single character)
4. Set which row numbers contain titles, units, and labels (0 = none)
5. Adjust **Skip first N rows** to ignore header comments
6. The preview table updates live — verify your data looks correct
7. Click **Import** to load into the sheet

### Adding and Managing Columns

- **Add column** — Appends a new empty column
- **Add columns** — Type a count to add multiple columns at once
- **Add row / Add rows** — Extend the dataset vertically
- **Formula column** — Create a derived column from mathematical expressions
- **Statistics** — View and copy summary statistics for all numeric columns

### Formula Syntax

Reference columns by name. Available functions: \`sin\`, \`cos\`, \`sqrt\`, \`log\`, \`ln\`, \`exp\`, \`mean\`, \`sum\`, \`abs\`, \`if\`, \`min\`, \`max\`. Use standard operators: +, -, *, /, ^.

Columns containing spaces or special characters must be quoted in formulas: \`"Column A" * 2\`.

\`\`\`
# Examples:
A * 2 + B
sin(A) * exp(-B)
sqrt(A^2 + B^2)
mean("Time (s)", "Rate")
if(A > 0, A, 0)
ln(Concentration / Initial)
\`\`\`

### Column Statistics

Click **Statistics** for all numeric columns: count, mean, SD, SE, RSD%, minimum, maximum, median. Click **Copy CSV** to copy the results to clipboard.

### Data Tips

- Column names starting with "#" or "//" in data files are treated as comments
- Empty rows are automatically skipped
- Non-numeric cells in numeric columns are treated as missing (NaN)
- Use the formula column for unit conversions, normalization, or derived quantities`,
  },
  {
    id: 'graphing',
    title: 'Graphing',
    icon: 'line-chart',
    content: `## Creating Graphs

The **Plot Console** in the DataViewer toolbar (chart icon) creates publication-quality graphs from your sheet data.

### Basic Setup

1. Open a **Sheet** with data
2. Click the chart icon → the Plot Console opens in the right panel
3. Select the **Chart Type** (2D or 3D)
4. Choose the **X Axis** column (independent variable)
5. Select one or more **Y Axis** columns (dependent variables)
6. Click **Plot ▸ Graph** to generate

### Chart Types

#### 2D Charts
| Type | Best For |
|---|---|
| Scatter | Individual data points |
| Line | Continuous trends |
| Scatter+Line | Points with connecting lines |
| Step | Step-wise data (e.g., titration) |
| Bar / Stacked Bar | Categorical comparison |
| Area / Stacked Area | Cumulative quantities |
| Histogram | Frequency distribution |
| Box Plot | Statistical summary with outliers |
| Error Bar | Data with uncertainty |
| Pie / Funnel | Proportional composition |
| Bubble | Three-variable relationships |
| Bar (Categorical) | Mean ± error grouped by category |

#### 3D Charts
| Type | Best For |
|---|---|
| 3D Scatter | Three-variable point cloud |
| Surface | Height-map surface plots |
| Heatmap | Color-mapped 2D matrix |

### Axis Configuration

- **Log scale** — Toggle for axes with exponential data (all values must be > 0)
- **Dual Y axes** — Assign each series to the left or right axis (L/R toggle)
- **Error bars** — Select a column containing the error values for each series
- **Axis range** — Set manual min/max or leave blank for automatic fit

### Curve Fitting

Click **Fitting** to fit mathematical models using the Python sidecar (scipy). Available models:

- **Linear** — y = ax + b (with optional fixed slope/intercept)
- **Polynomial** — y = a + bx + cx² + … (choose order)
- **Exponential** — y = a·exp(bx) (decay or growth)
- **Gaussian** — y = a·exp(-((x-b)/c)²) (peak fitting)
- **Lorentzian** — y = a/((x-b)² + c)
- **Custom** — Any numpy expression using x and p0, p1, p2…

Fitted curves overlay the chart and are saved with the project. Click **Clear fit** to remove.

### Graph Properties Panel

Fine-tune appearance in the right panel:
- **Title**: Chart title with show/hide toggle
- **X/Y/Z Axis Labels**: Descriptive axis text
- **Legend**: Toggle visibility
- **Grid**: Toggle grid lines
- **Canvas Size** and **Position**: Control figure dimensions
- **Plot Size**: Control the data area within the figure
- **Series Appearance**: Per-series color, marker shape, line style, width, and chart type override
- **Series Y Offset**: Shift an individual series up or down along the Y axis (in axis units) to visually separate overlapping curves without altering the underlying data values`,
  },
  {
    id: 'molecule',
    title: 'Molecular Viewer',
    icon: 'box',
    content: `## 3D Molecular Visualization

The Molecule viewer (3Dmol.js) renders molecular and crystal structures in 3D.

### Supported Formats

| Format | Source | Notes |
|---|---|---|
| CIF | Crystallography | Unit cell + symmetry expansion |
| PDB | Protein Data Bank | Biological macromolecules |
| XYZ | Computational | Simple atom coordinates |
| MOL / SDF | Chemical | Small molecules with bonds |
| .mlcl | ChemThisTry | Scene + structure + view |

### Opening Structures

- Click **Open** → file dialog (CIF/PDB/XYZ/MOL/SDF/.mlcl)
- Drag and drop a file anywhere in the window to open it (CIF/PDB/XYZ/MOL/SDF/.mlcl for structures; CSV/TSV/TXT/DAT for data)
- From **Sketcher**: Export → Moleculer (generates 3D from 2D)
- From **File > Import Molecule**: Opens any supported format as a new tab

### Visualization Styles

- **Ball & Stick** — Spheres for atoms, cylinders for bonds
- **Spacefill** — Large spheres at van der Waals radii
- **Stick** — Thin cylinders, small atom caps
- **Line** — Wireframe (fastest rendering for large structures)

### Color Schemes

- **CPK** — Element-based (C=dark grey, H=white, O=red, N=blue, S=yellow, P=orange, etc.)
- **Uniform** — Single custom color for all atoms
- **Chain** — Per-chain/per-residue coloring for polymers and proteins

### Measurements

Use the left toolbar for quantitative analysis:

- **Select (S)** — Click atoms to highlight and inspect
- **Distance (D)** — Click 2 atoms, bond length in Å
- **Angle (A)** — Click 3 atoms, bond angle in degrees
- **Dihedral (W)** — Click 4 atoms, torsion angle in degrees
- **Add Hydrogen (+)** — Click an atom to saturate valency
- **Delete Atom (×)** — Click to remove
- **Element/Ring Fragments** — Build structures atom-by-atom

Measurements appear in the **Measurements** panel below the Outliner.

### Crystal Structures

For CIF files:

- The **unit cell** outline is drawn automatically
- **Expand** control creates supercells (1×1×1, 2×2×2, etc.)
- **Show boundary atoms** toggles periodic images
- **Show coordinate axes** — X=red, Y=green, Z=blue
- Atoms are grouped by **Wyckoff site** symmetry in the Outliner

### Display Options

- **Atom radius / Bond radius** — Scale visual sizes
- **Transparent background** — For overlay/compositing
- **Show atom labels** — Element symbols in 3D
- **Show atom indices** — Serial numbers in 3D
- **Spin** — Auto-rotate with adjustable speed

### Trajectories (Multi-Frame)

Open a multi-step file to get a frame timeline:
- **Gaussian** \`.out\` / \`.log\` (multi-step optimization) and \`.gjf\` (single frame)
- **VASP** \`XDATCAR\` (per ionic step) and \`POSCAR\` / \`CONTCAR\` (sniffed by name + content)
- **Multi-molecule SDF** (\`$$$$\` separated) loads as multiple frames

Use the frame slider to scrub, **Play** to animate, and adjust speed (0.2×–20×). The current frame and playback state persist with the project.

### Exporting

- **Export Image** — PNG at custom resolution with transparent background option
- **Export File** — One dialog for both the whole scene (.mlcl) and bare structures (PDB, CIF, XYZ, extXYZ, VASP, GEN, CFG; structure export requires the Python sidecar, ASE recommended)

### Python Sidecar

Some features require the Python sidecar with RDKit and ASE installed:
- 3D energy minimization (RDKit ETKDGv3 + MMFF/UFF)
- Structure export to PDB/CIF/XYZ/VASP formats (ASE)
- Vector format conversion (CairoSVG)

The status bar shows "Python: connected" when the sidecar is available. If not connected, 3D optimization, EPS/vector PDF export, and ASE-based structure export are disabled.

> **Windows**: the Python runtime is not bundled with the installer. Install Python 3.9+ with RDKit (see Troubleshooting → Windows) for these features to work.`,
  },
  {
    id: 'sketcher',
    title: '2D Sketcher',
    icon: 'hexagon',
    content: `## Chemical Structure Drawing

The Sketcher (powered by Ketcher) is a full-featured 2D chemical structure editor.

### Drawing Tools (Ketcher Toolbar)

- **Bonds** — Single, double, triple, aromatic, any, coordinate, up/down wedge
- **Atoms** — Quick-access elements (C, N, O, S, F, Cl, Br, I, P) plus periodic table
- **Templates** — Common rings (benzene, cyclohexane, cyclopentane, etc.)
- **Charges** — Positive, negative, radical
- **Stereochemistry** — Wedge/hash bonds, enhanced stereochemistry
- **Reactions** — Arrow, plus sign, reaction mapping
- **R-Groups** — Generic substituent markers
- **Text** — Atom labels and annotations

### SMILES Input

The SMILES field above the editor works both ways:

1. **Input**: Paste a SMILES string and click **Load** to generate the structure
2. **Output**: The field updates when you draw, showing the current SMILES

Supports standard SMILES notation including stereochemistry (@, @@), isotopes, and charges.

### Exporting

| Format | Use |
|---|---|
| PNG | Raster image (transparent background) |
| SVG | Vector graphics for editing |
| PDF | Document embedding |
| EPS | LaTeX / publication figures |

### Cross-Viewer Integration

- **→ Moleculer** — Sends the 2D structure to the 3D viewer. The Python sidecar performs ETKDGv3 3D embedding + MMFF/UFF force-field optimization for realistic geometry.
- **→ Canvas** — Places the structure as a linked vector object. Changes in the Sketcher automatically update the Canvas version.

### Multi-Molecule Selection

When your drawing contains multiple disconnected fragments:
1. Use the **Select/Lasso** tool to pick one fragment
2. Exporting sends only the selected fragment
3. This is useful for reaction schemes with multiple molecules on one canvas

### Rendering & Text

- **Render settings** — A draggable floating panel (top-right of the editor) controls how structures are drawn. Apply keeps the panel open; Show Hydrogen Labels is off by default.
- **Font size** — Structures render at 18 px by default; the font multi-select dropdown overrides Ketcher's hardcoded font so labels use your chosen typeface.
- **Atom Label** — Select a single atom and edit its label (custom element symbol) in a controlled input that writes back into the structure.
- **LaTeX text** — Text objects support LaTeX equations with live source editing and a rendered preview.
- **Structure operations** — Aromatize / de-aromatize / CIP / Check / Calculated values / Explicit-H all run through the structure service, with a custom results popup showing mass composition element-by-element.
- **Keyboard shortcuts** — Hover a bond and press 1–5 to change bond type (single/double/triple/wedge/dashed); hover an atom and press 0–9 to grow a substituent (7 = double-bonded oxygen); Space selects the last-edited fragment; V does a rectangular selection. Toolbar buttons show their shortcuts (Save ⌘S, Copy/Cut/Paste ⌘C/⌘X/⌘V, Undo ⌘Z, Redo ⌘⇧Z).

### Tips

- Press **Space** for the select/lasso tool (custom shortcut)
- Ketcher has its own keyboard shortcuts for bond/atom/template tools
- Use the Undo/Redo within Ketcher (not the app undo) for drawing changes`,
  },
  {
    id: 'canvas',
    title: 'Canvas Drawing',
    icon: 'layers',
    content: `## Publication-Quality Illustration

The Canvas viewer (Fabric.js) is a vector drawing workspace for creating publication figures.

### Drawing Tools

| Tool | Key | Description |
|---|---|---|
| Select | V | Move, resize, rotate objects |
| Direct Select | A | Edit path anchor points |
| Pen | P | Freehand path drawing |
| Line | — | Straight line between two points |
| Arc | — | Curved arc segment |
| Rectangle | — | Rectangle with corner radius |
| Ellipse | — | Ellipse or circle |
| Arrow | — | Arrow with configurable head |
| Polygon | — | Regular polygon (3–12 sides) |
| Star | — | Star shape (3–12 points) |
| Text | — | Add text with custom font size |
| Image | — | Import PNG, JPEG, SVG |

### Object Properties

Select any object to edit in the Properties panel:
- **Position** (X, Y) in pixels from the page origin
- **Size** (Width × Height) in pixels
- **Angle** rotation in degrees
- **Fill** color with opacity
- **Stroke** color with configurable width
- **Corner radius** (rectangles only)
- **Font size** (text objects only)

### Layer Management

The **Outliner** panel shows objects in z-order:

- **Drag** rows to reorder (changes stacking order)
- **Eye icon** — Toggle visibility
- **Lock icon** — Prevent accidental selection/movement
- **Double-click name** — Rename for organization
- **Group** (Cmd/Ctrl+G) — Combine into a single unit
- **Ungroup** (Cmd/Ctrl+Shift+G) — Break apart

### Alignment & Distribution

Select multiple objects, then use the toolbar buttons:
- **Align**: Left, Center, Right, Top, Middle, Bottom
- **Distribute**: Evenly space horizontally or vertically
- **Toggle** "⇲ Page" to align relative to the page instead of each other

### Right-Click Menu

Quick actions for selected objects:
- Group / Ungroup
- Flip Horizontal / Vertical
- Bring to Front / Send to Back / Bring Forward / Send Backward
- Distribute Horizontally / Vertically
- Duplicate / Cut / Delete
- Select All

### Page Setup

Click **Page** in the status bar:

- **Journal presets**: Nature, Science, ACS, RSC, custom sizes
- **Unit**: px, cm, mm
- **DPI**: Export resolution (72–600)
- **Width × Height**: Custom dimensions
- **Bleed**: Extra margin with crop marks for print
- **Grid**: Toggle display, snap-to-grid, nudge step size
- **Smart guides**: Alignment hints when moving objects

### Linked Objects

Objects from other viewers appear with a blue dashed border:
- Structures from the **Sketcher**
- Charts from the **GraphViewer**
- Double-click a linked object to open its source
- Right-click → **Update now** to refresh after source changes
- Right-click → **Unlink** to break the connection

### Advanced Editing

- **Real crop** — Cropping an image is now a true PPT-style crop: on **Done** the crop window is baked into the image (the bounding box shrinks to the cropped region), with rounded-corner retention, repeated cropping, one-click **Reset crop**, and full undo.
- **LaTeX text** — The text tool supports LaTeX equations with live source editing and a rendered preview.
- **Table tool** — The left toolbox **Add** menu has a **Table** item (key B) with configurable rows/columns; a table is a single editable textbox for easy isolation editing.
- **Rotation around reference point** — Rotation (numeric in Properties or the on-canvas handle) pivots around the active 9-point reference point, which rotates with the object.
- **Vertex editing** — Direct Select (A) edits anchor/control points; Shift multi-selects anchors across paths, marquee selects only anchors, and corner handles extend to polygons/stars.
- **Isolation mode** — Double-click any object (or a group) to enter isolation editing: outside objects become semi-transparent and unselectable while you edit the inside; an exit button returns you.

### Exporting

- **PNG** — Raster at current DPI
- **SVG** — Scalable vector, editable in Inkscape or any vector editor
- **PDF** — Print-ready with bleed/crop marks
- **EPS** — LaTeX-compatible vector (requires Python sidecar)

Linked blue borders are automatically removed during export.`,
  },
  {
    id: 'article',
    title: 'Article Writer',
    icon: 'file-text',
    content: `## Article Writer

Create structured documents — lab reports, papers, notes — that combine live text with embedded figures.

### Creating & Organizing

- **New article**: + → Article in the Project Explorer, or from the Start screen.
- Articles live in the project like any other document; organize them into folders and reorder freely.
- **Wiki links**: type [[ followed by a document name to link to another document in the same project. Renaming a document automatically rewrites links pointing to it.

### Writing

- Full Markdown editing: headings, bold / italic / underline / strikethrough, inline code, code blocks, block quotes, unordered / ordered / task lists, and ==highlight== for marked text.
- **Tables**: insert a table skeleton with Cmd/Ctrl+T.
- **Math**: type LaTeX expressions inline with Alt+= — rendered with the same engine as the rest of the app.
- **Page breaks**: press Cmd/Ctrl+Enter to start a new page (useful for print / PDF layout).
- **Images**: paste or drag images in; set a display width via the image title slot, e.g. w=480.

### Referencing Figures

Sheets, graphs, sketches, molecules and canvases created in the same project can be embedded in an article and stay linked to their source — edit the source and the article stays consistent. See the help section of each module for details.

### Export

- Export to Word (.docx) with citation-ready formatting, or print to PDF.
- Layout options (margins, fonts, line spacing) are available in the export dialog.

### Shortcuts

See Keyboard Shortcuts → Article for the full list: headings with Mod-Shift-1…6, link with Mod-K, math with Alt+=, page break with Mod-Enter, and Markdown-aware copy / paste with Mod-Shift-C / V.`,
  },
  {
    id: 'flow',
    title: 'Flow Editor',
    icon: 'workflow',
    content: `## Flow Editor

A diagram editor for workflows, pipelines and process maps — boxes (nodes) connected by lines (edges), drawn and routed automatically.

### Building Diagrams

- **New flow**: + → Flow in the Project Explorer.
- Double-click the canvas to create a node; drag from a node's edge anchor onto another node to connect them.
- Connections are **orthogonal** (right-angle) routes with anchors on each of the node's four sides — start dragging near a side to pick that anchor.
- Select a node or edge to edit its label, color and style in the properties panel.

### Organizing

- **Outliner panel**: a tree of every node and group — select, reorder and regroup without dragging anything on the canvas.
- Multi-select with a rubber band or Shift+click, then use **alignment / distribution / flip** actions to tidy the layout.
- **Bring to front / send to back** and paste-in-place keep layered diagrams manageable.

### Editing Tools

- Copy / paste / duplicate, undo / redo, delete — all standard.
- Drag nodes to move; the routing updates live as you rearrange.
- Zoom and pan with the usual gestures; see Keyboard Shortcuts → Flow for the full list.

### Shortcuts

See Keyboard Shortcuts → Flow: alignment (L / R / T / B / M / C), flips (H / V), copy / paste, z-order and more.`,
  },
  {
    id: 'agent',
    title: 'Agent',
    icon: 'bot',
    content: `## AI-Powered Assistance

The Agent panel at the bottom of the window provides an integrated assistant.

### Setup

1. Open **Edit > Preferences > AI**
2. Configure:
   - **API Endpoint** — Any OpenAI-compatible URL
   - **API Key** — Your authentication key
   - **Model** — e.g., gpt-4o-mini, gpt-4o, claude-3-opus (via compatible proxy)
   - **Temperature** — 0 = deterministic, 1 = creative
   - **Max Tokens** — Response length limit
   - **Include current page as context** — Off by default. When enabled, every message automatically attaches a screenshot of the document you are currently viewing (the active pane) plus a short summary of its data, so the assistant can see what you are looking at without you pasting a screenshot.
3. Switch to the **Agent** tab in the bottom panel

### Supported Providers

Any endpoint compatible with the OpenAI chat completions API:
- **OpenAI** — api.openai.com
- **Ollama** (local) — http://localhost:11434/v1
- **LM Studio** (local) — http://localhost:1234/v1
- **Groq** — api.groq.com/openai/v1
- **Together AI** — api.together.xyz/v1
- **Custom proxies** — Any compatible endpoint

### Capabilities

The assistant is configured as a chemistry expert. It can:
- Explain molecular structures and properties
- Help analyze spectroscopic and crystallographic data
- Suggest data processing and analysis approaches
- Debug and explain DataViewer formulas
- Recommend visualization types for your data
- Answer general and advanced chemistry questions
- Generate LaTeX equations
- Analyze images you attach (spectra, structures, plots) when using a vision-capable model

### Image Upload

- Click the **image button** (＋) in the composer to attach one or more images (screenshots, spectra, structures, plots).
- Images are downscaled in your browser (longest side ≤ 1568px, JPEG) before sending to keep token usage low.
- Works in both normal streaming chat and Agent mode.
- Requires a vision-capable model (e.g., gpt-4o).

### Current Page Context

- The **Include current page as context** option (Preferences > AI, off by default) lets the assistant see the document you are currently viewing.
- When enabled, every message you send automatically attaches a screenshot of the active viewer (graph, sheet, sketch, molecule, canvas, or flow) plus a short text summary of its data: sheets include column names, units, labels and a sample of rows; graphs include the title, chart type, axis titles, series and a summary of the underlying dataset; sketches and molecules include their structure text; canvases and flows include object or node counts.
- This is combined with any images you attach manually via the image button.
- If no document is open, nothing extra is sent, so there is no added cost when you are not looking at a document.

### Usage Tips

- **Enter** sends the message, **Shift+Enter** inserts a newline
- Responses stream in real-time — you can read as it generates
- Click **Stop** to interrupt a long response
- Click the **trash icon** to start a fresh conversation
- The conversation history is preserved during your session

### Privacy & Security

- Messages are sent only when you press Enter/Send
- The API key is stored locally in your browser's localStorage
- No data leaves your machine until you explicitly ask a question
- The API key is only sent to the endpoint you configure
- Conversation history is not stored between app restarts`,
  },
  {
    id: 'agent-bridge',
    title: 'External Agent Access',
    icon: 'plug',
    content: `## External Agent Access

Let agent software running on this machine (an AI assistant with MCP support) read and edit your open project — build sheets, plot graphs, run Python, create sketches — while you watch the app update in real time.

### Enabling

1. Open Edit > Preferences > General.
2. Turn on **Allow external agents to connect (MCP)**.
3. Optional: turn on **Agent read-only mode** to allow only read-shaped tools.

The bridge binds to 127.0.0.1 on a random port and publishes a token-protected discovery file. It is off by default and reachable only from this machine.

### Connecting an Agent

Point the agent's MCP client at the stdio proxy shipped with the app. In the agent's MCP configuration (JSON):

- {"command": "node", "args": ["/path/to/ChemThisTry/mcp/stdio.mjs"]}

Replace /path/to/ChemThisTry with your install location. The app must be running while the agent works; otherwise the agent receives a clear "not reachable" error with instructions.

### What Agents Can Do

- **Sheets** — create sheets, add columns, write cells, import data.
- **Graphs** — create charts from sheets, fit curves, restyle plots.
- **Sketcher & molecules** — add structures from SMILES / MOL text, read them back.
- **Canvas, articles, flows** — create documents and inspect content.
- **Python** — run code in the app's Python runtime (numpy, scipy, pandas, matplotlib preloaded). The graph() helper turns a DataFrame into a chart; captured matplotlib figures are returned as images.

### Read-Only Mode

- Only read-shaped tools are allowed (list / get / describe / read / open).
- Anything that modifies the project — including running Python — is rejected with a clear error. Useful when an agent should analyze but not touch your data.
- Takes effect immediately; no restart needed.

### Safety

- Off by default; enabling requires the explicit Preferences toggle.
- Loopback-only connection with a bearer token; the discovery file is readable by your user only.
- Every agent edit flips the document's "unsaved" flag — the app prompts to save on close, so agent edits are never silently lost.`,
  },
  {
    id: 'preferences',
    title: 'Preferences & Plugins',
    icon: 'settings',
    content: `## Preferences

Open via **Edit > Preferences** (Cmd/Ctrl+,).

### General Tab

- **Theme** — Light or Dark. Dark mode now applies a unified dark palette across all modules — including the Sketcher — so chemical structures stay clearly visible on a dark canvas.
- **Language** — 7 supported languages: English, 简体中文, 繁體中文, Français, Español, 日本語, Dansk

### AI Tab

Configure the Agent API connection: Endpoint URL, API Key, Model name, Temperature (0–2), and Max Tokens (64–16384). Changes take effect on the next message.

The AI tab also includes **Include current page as context** (off by default) — when enabled, every message attaches a screenshot of the active document plus a short data summary; see the Agent section for details.

### Plugins Tab

Extend ChemThisTry with third-party modules:

**Installing**: Click **Install Plugin…** to select a .js or .mjs file. The module must export either:
- A default export: \`{ id, name, activate }\` 
- Or named exports: \`activate\` with optional \`id\`, \`name\`

**Managing**: Toggle **Enabled/Disabled** to activate or deactivate. Click **Uninstall** to remove (built-in plugins cannot be removed).

**Persistence**: Installed plugins and their enabled state are saved locally and restored across sessions. Plugin files must remain at their original paths — moving or deleting the source file will cause the plugin to fail on reload.

**What Plugins Can Do**:
- Register **commands** (appear in the Command Palette)
- Add **menu items** to the native menu
- Create new **document type viewers**
- Add **export formats** for vectors and structures
- Access **project data**, **datasets**, and **workspace state**
- Use the **IPC bridge** for file system operations

See the \`src/plugins/api.d.ts\` type definitions for the full API.`,
  },
  {
    id: 'troubleshooting',
    title: 'Troubleshooting',
    icon: 'alert-circle',
    content: `## Common Issues

### Python Sidecar Not Connected

The status bar shows "Python: not connected". This means the Python sidecar process failed to start.

**Check**:
- Python 3.9+ is installed
- RDKit is installed
- For full functionality, also install: \`pip install ase scipy cairosvg\`
- If Python is in a non-standard location, set \`CHEMTHIS_PYTHON\` to its full path

### Windows: installing the Python sidecar

On Windows the app looks for \`python.exe\` (or the \`py\` launcher). The \`python3\` command does **not** exist by default, so the lookup skips it.

1. Install Python 3.9+ from python.org (tick **Add Python to PATH** during setup).
2. Open a terminal and install the scientific packages:
   \`\`\`powershell
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   > Note: on Windows the RDKit package is published as **\`rdkit-pypi\`**, not \`rdkit\`.
3. Restart ChemThisTry — the status bar should now show "Python: connected".

**Exit code 9009 ("system cannot find the file specified")**
This means the app could not locate any Python interpreter. Point it at your interpreter explicitly:
- Set \`CHEMTHIS_PYTHON\` to the full path of your \`python.exe\` (e.g. \`C:\Users\You\AppData\Local\Programs\Python\Python311\python.exe\`) and relaunch; or
- Rebuild the app — newer builds auto-detect \`python\` / \`py\` on Windows.

The Windows installer does **not** bundle a Python runtime, so you must install Python yourself for 3D optimization, ASE structure export, and EPS/vector PDF export to work.

### Linux: installing the Python sidecar

On Linux the app uses the \`python3\` command (standard on most distros; Arch-style systems may only expose it as \`python\`). Unlike Windows, we do **not** bundle a Python runtime, so it must be present on the system.

1. Make sure Python 3.9+ is installed: \`python3 --version\`.
2. Install the scientific packages — either via pip:
   \`\`\`bash
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   or, on Debian/Ubuntu, more conveniently via apt:
   \`\`\`bash
   sudo apt install python3-rdkit python3-scipy
   pip install cairosvg   # (cairosvg is not always packaged)
   \`\`\`
   > Note: on pip the RDKit package is **\`rdkit-pypi\`**, not \`rdkit\`.
3. Restart ChemThisTry — the status bar should show "Python: connected".

If the sidecar still won't start, set \`CHEMTHIS_PYTHON\` to the full path of your interpreter (e.g. \`/usr/bin/python3\` or a conda env's \`python\`) and relaunch.

### Molecule Export Not Working

ASE-based structure export (PDB, CIF, XYZ, VASP) requires the \`ase\` Python package. Install: \`pip install ase\`

### Canvas Performance

Large canvases with many objects may feel sluggish:
- Hide objects you're not actively editing (eye icon in Outliner)
- Group related objects to reduce DOM overhead
- Reduce canvas DPI if you don't need high resolution while editing

### Graph Not Displaying Data

Common causes:
- X or Y columns contain non-numeric values
- All Y values are the same (zero range for auto-scaling)
- Log scale with zero or negative values
- The graph type isn't compatible with your data (e.g., pie chart needs category data)

### Formula Column Errors

- Column names with spaces or special characters must be quoted: \`"My Column" * 2\`
- Check for typos in function names (\`sin\` not \`sine\`)
- Division by zero produces NaN cells
- Reference columns that don't exist yet (order matters — the referenced column must be to the left)

### Ketcher Not Loading

If the Sketcher shows "Loading Ketcher editor…" indefinitely:
- Wait up to 15 seconds — Ketcher downloads ~28 MB of assets on first load
- Check your internet connection (first load only)
- Clear the browser/Electron cache and reload

### Project File Won't Open

- .ctt files from much older versions may not be compatible
- Corrupted files: try opening with a SQLite browser to inspect
- Very large files may take longer to load — wait for the progress indicator`,
  },
  {
    id: 'about',
    title: 'About',
    icon: 'info',
    content: `## About ChemThisTry

ChemThisTry is a cross-platform scientific graphing and molecular-modelling application. It unifies data analysis, 2D/3D graphing, chemical-structure drawing, molecular 3D visualization, document writing, diagram editing, and publication-quality illustration in a single workspace.

### Version

**Current version:** {{VERSION}}

### Official Website & Source Code

- **GitHub:** [ChemThisTry on GitHub](https://github.com/thisThisYoung/ChemThisTry)
- **Repository:** https://github.com/thisThisYoung/ChemThisTry

### License

Released under the **Apache License 2.0**.

### Built With

- [Electron](https://www.electronjs.org) — desktop runtime
- [React](https://react.dev) — UI framework
- [ECharts](https://echarts.apache.org) — charting
- [RDKit](https://www.rdkit.org) — cheminformatics
- [3Dmol.js](https://3dmol.csb.pitt.edu) — molecular 3D visualization
- [Ketcher](https://github.com/epam/ketcher) — 2D structure editor
- [Tiptap](https://tiptap.dev) — rich-text document editing
- [React Flow](https://reactflow.dev) — diagram editing
- [Fabric.js](https://fabricjs.com) — vector illustration
- [CairoSVG](https://cairosvg.org) + Python (scipy / ASE) — vector export & computation

### Feedback & Contributions

Bug reports, feature requests, and pull requests are welcome on the GitHub repository above.`,
  },
]

/**
 * Return the help sections for a given UI language, overlaying translated
 * titles/content onto the English template. Falls back to English for any
 * section or language that has no translation.
 *
 * When `isPhone` is true, a mobile-specific variant is returned instead:
 * the Agent section is omitted (the AI tab is hidden on the phone web
 * build), the Preferences section is replaced by a mobile variant that only
 * lists the four visible tabs (General / Graph / Export / About), the
 * desktop Keyboard Shortcuts subsection is dropped, and a "Mobile & Web"
 * section is added describing the phone experience and the web-build limits.
 */
export function getHelpSections(lang: Language, isPhone = false): HelpSection[] {
  if (isPhone) return getMobileHelpSections(lang)

  const t = helpTranslations[lang]
  if (!t) return helpSections
  const overlay = (sec: HelpSection): HelpSection => {
    const tt = t[sec.id]
    return {
      ...sec,
      title: tt?.title ?? sec.title,
      content: tt?.content ?? sec.content,
      subsections: sec.subsections?.map(overlay),
    }
  }
  return helpSections.map(overlay)
}

/**
 * HarmonyOS build variant of the help docs. The platform does not ship the AI
 * agent, so the dedicated `agent` section is dropped and any inline mention
 * of the Agent tab inside the Getting Started / Preferences sections is
 * stripped. Line matching is language-agnostic: "AI" is written the same way
 * (uppercase) across all 7 locales for our own feature, while third-party
 * provider names like "OpenAI" only appear inside the (already removed)
 * `agent` section, so they are never touched here.
 */
export function getHarmonyHelpSections(lang: Language): HelpSection[] {
  const all = getHelpSections(lang, false)
  const stripAiLines = (content: string): string =>
    content
      .split('\n')
      .filter((line) => !/\bAI\b/.test(line))
      .join('\n')
  const clean = (sec: HelpSection): HelpSection => ({
    ...sec,
    content: sec.id === 'getting-started' || sec.id === 'preferences' ? stripAiLines(sec.content) : sec.content,
    subsections: sec.subsections?.map(clean),
  })
  // 'agent-bridge' is also dropped: the external-agent bridge lives in the
  // Electron main process (electron/agentServer.ts) and has no ArkWeb equivalent.
  return all.filter((s) => s.id !== 'agent' && s.id !== 'agent-bridge').map(clean)
}

/**
 * Mobile/phone-specific help: a curated subset of `helpSections` plus a
 * dedicated "Mobile & Web" section. New section ids (`preferences-mobile`,
 * `mobile-web`) have no translation entries, so they always render their
 * English content (consistent with the existing translation fallback).
 */
function getMobileHelpSections(lang: Language): HelpSection[] {
  const t = helpTranslations[lang]

  const gettingStarted = helpSections.find((s) => s.id === 'getting-started')!
  const gettingStartedMobile: HelpSection = {
    ...gettingStarted,
    subsections: gettingStarted.subsections?.filter((sub) => sub.id !== 'keyboard-shortcuts'),
  }

  const preferencesMobile: HelpSection = {
    id: 'preferences-mobile',
    title: 'Preferences',
    icon: 'settings',
    content: `## Preferences (Mobile)

On phones, open Preferences from the top-right menu (the gear icon). Only four tabs are available:

- **General** — Theme (Light / Dark / System) and Language (7 languages)
- **Graph** — Default chart type, axis & label fonts, default palette, legend & grid defaults
- **Export** — Default format, DPI, margins, transparent background, embedded fonts
- **About** — Version, license, and tech stack

The **AI**, **Plugins**, and **Keyboard Shortcuts** tabs are desktop-only and do not appear on mobile.`,
  }

  const mobileWeb: HelpSection = {
    id: 'mobile-web',
    title: 'Mobile & Web',
    icon: 'smartphone',
    content: `## ChemThisTry on Your Phone

The mobile app is the same ChemThisTry built as a static web page — no installation required. Open it in your phone's browser (over the same Wi-Fi as your computer, or via a hosted link).

### What's Different on Mobile
- The welcome screen is skipped — an **example project** (Kinetics Example) loads automatically so you can explore every module immediately.
- The left **toolbox scrolls vertically**; the top **toolbar scrolls horizontally** — swipe to reach everything on a small screen.
- The top-right **document (?) button** toggles this help panel open and closed.
- Preferences shows only General / Graph / Export / About (AI, Plugins, and Shortcuts are desktop-only).

### What's Not Available on the Web Build
The web build does not launch the native Python sidecar, so these features are unavailable on mobile:
- **Curve fitting** (scipy) in GraphViewer
- **ASE structure export** (PDB / CIF / XYZ / VASP) in Moleculer
- **EPS / vector PDF** export (CairoSVG)

Everything else — data plotting, 2D chemical structures, 3D molecular viewing, and vector canvas illustration — works the same as on the desktop.`,
  }

  const keepIds = ['sheets', 'graphing', 'molecule', 'sketcher', 'canvas', 'troubleshooting', 'about']
  const sections: HelpSection[] = [
    gettingStartedMobile,
    ...helpSections.filter((s) => keepIds.includes(s.id)),
    preferencesMobile,
    mobileWeb,
  ]

  const overlay = (sec: HelpSection): HelpSection => {
    const tt = t?.[sec.id]
    return {
      ...sec,
      title: tt?.title ?? sec.title,
      content: tt?.content ?? sec.content,
      subsections: sec.subsections?.map(overlay),
    }
  }
  return sections.map(overlay)
}
