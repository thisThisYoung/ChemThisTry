// Dansk (Danish) — den integrerede hjælpedokumentation.
// Nøglet på sektions-id (og undersektions-id). Markdown-strukturen bevares;
// kun naturligt sprog oversættes. Egennavne (Ketcher, 3Dmol.js, RDKit, CIF, PDB, SMILES osv.) forbliver på engelsk.

export const daHelp: Record<string, { title?: string; content?: string }> = {
  'getting-started': {
    title: 'Kom godt i gang',
    content: `## Velkommen til ChemThisTry

ChemThisTry er et tværplatform videnskabeligt grafik- og molekylemodelleringsprogram. Det kombinerer dataanalyse, 2D/3D-grafik, kemisk strukturtegning, molekylær 3D-visualisering og publikationsklar illustration — alt sammen i ét arbejdsområde.

### De fem dokumenttyper

Brug værktøjslinjen øverst til at oprette nye dokumenter:

- **Sheet** — Tabelbaseret dataindtastning og analyse (som Excel)
- **Graph** — 2D- og 3D-videnskabelige diagrammer ud fra dine data
- **Sketch** — 2D-kemisk strukturtegning (leveret af Ketcher)
- **Molecule** — Molekylær 3D-visualisering (leveret af 3Dmol.js)
- **Canvas** — Publikationsklar vektorillustration (leveret af Fabric.js)

### Eksempel på hurtigt workflow

Et typisk forløb fra rå data til publikationsfigur:

1. Opret et **Sheet** og importer dine CSV-data
2. Brug plot-konsollen (Plot Console) til at oprette et **Graph** med den rette diagramtype
3. Finindstil akser, etiketter, kurvetilpasning
4. Eksporter diagrammet til **Canvas** til det endelige layout
5. Tegn molekylestrukturer i **Sketcher**, send dem til **Molecule** til 3D-visning
6. Kombiner diagram + struktur på Canvas, tilføj etiketter, eksporter som PDF

### Arbejdsområdets layout

- **Øverste værktøjslinje** — Opret dokumenter, fortryd/gentag, åbn/gem, skift tema
- **Hovedområde** — Faneblads-paneler (opdelt med Cmd/Ctrl+\\)
- **Højre panel** — Kontekstfølsomme egenskaber og oversigt (Outliner)
- **Nederste panel** — Konsol (Terminal + Agent faner)
- **Statuslinje** — Projektnavn, dokumentantal, Python-status, gemmestatus`,
  },
  'keyboard-shortcuts': {
    title: 'Tastaturgenveje',
    content: `### Global
| Genvej | Handling |
|---|---|
| Cmd/Ctrl+S | Gem projekt |
| Cmd/Ctrl+Shift+S | Gem som… |
| Cmd/Ctrl+O | Åbn projekt |
| Cmd/Ctrl+W | Luk fane |
| Cmd/Ctrl+Z | Fortryd |
| Cmd/Ctrl+Shift+Z | Annullér fortryd |
| Cmd/Ctrl+Shift+P | Kommandopalette |
| Cmd/Ctrl+\ | Opdel rude |
| Cmd/Ctrl+, | Indstillinger |
| Shift+Tab | Åbn dokumentskifteren (miniatureoversigt) og skift mellem ruder |
| F1 | Åbn dokumentation |

### Ark (DataViewer)
| Genvej | Handling |
|---|---|
| Piletaster | Flyt den fokuserede celle; fra tabelkroppen går ↑/↓ også op i Titel / Enhed / Mærke-båndene |
| Skriv et tegn | Begynd at redigere den valgte celle (skriv-for-at-redigere) |
| Enter / F2 | Rediger den fokuserede celle; gem ændringen |
| Tab | Gå til næste celle |
| Dobbeltklik | Rediger cellen |
| Cmd/Ctrl+C / X | Kopiér / klip markeringen |
| Cmd/Ctrl+V | Sæt ind |
| Cmd/Ctrl+F | Søg |
| Cmd/Ctrl+H | Erstat |
| Enter / Shift+Enter (søgepanel) | Næste / forrige forekomst |
| Escape | Luk menuer og søgepanelet; afslut redigering |
| Delete / Backspace | Slet de markerede rækker (Excel-stil, med bekræftelse) |

### Graf (GraphViewer)
| Genvej | Handling |
|---|---|
| Cmd/Ctrl+E | Eksportér grafen som PNG |
| Shift+A | Åbn «Tilføj form»-menuen ved markøren |
| Delete / Backspace | Slet den valgte form eller annotation |
| Escape | Ryd markeringen |
| Tekstform valgt: Cmd/Ctrl+B / I / U | Fed / kursiv / understreg |
| Cmd/Ctrl+= / Shift+= | Sænket / hævet skrift |
| Cmd/Ctrl+L / E / R | Venstre / midt / højrejustér teksten |

### Sketcher
| Genvej | Handling |
|---|---|
| Shift+A | Åbn den radiale toolhjul ved markøren |
| Mellemrum | Vælg den sidst redigerede molekylefragment (tryk igen for at rydde) |
| Escape | Fravælg og skift tilbage til rektangelmarkering (et åbent værktøjsmenu lukkes først) |
| Redigering af atommærke: Cmd/Ctrl+= / Shift+= | Sænket / hævet skrift |
| Cmd/Ctrl+Z / Y (Ketcher) | Fortryd / annullér fortryd |

Øvrige værktøjstaster leveres af den indbyggede kemi-editor (Ketcher).

### Canvas
| Genvej | Handling |
|---|---|
| V / A / H | Vælg / direkte valg / panorér værktøj |
| P / C / S / I | Pen / klip / kurvepen / pipet |
| Enter (pen / kurvepen) | Afslut stien |
| Shift+A | Åbn Tilføj-menuen ved markøren; i tekststil-Tilføj-menuen placerer R E A P S L C T primitiven ved markøren |
| Shift+D | Duplikér markeringen |
| Delete / Backspace | Slet de valgte objekter |
| Piletaster | Flyt det valgte objekt en anelse |
| Cmd/Ctrl+D | Duplikér |
| Cmd/Ctrl+G / Shift+G | Gruppér / opdel gruppe |
| Cmd/Ctrl+A | Vælg alt |
| Cmd/Ctrl+E | Eksportér som PNG (uden tekstvalg) |
| Cmd/Ctrl+0 | Nulstil zoom til 100 % |
| Cmd/Ctrl+= / - | Zoom ind / ud |
| Cmd/Ctrl+] (Shift+] ) | Fremad (forrest) |
| Cmd/Ctrl+[ (Shift+[ ) | Bagud (bagest) |
| Cmd/Ctrl+Shift+piletaster | Justér til kant (← venstre, → højre, ↑ top, ↓ bund) |
| Cmd/Ctrl+Shift+L / R / T / B | Venstre / højre / top / bundjustér |
| Cmd/Ctrl+Shift+M / C | Vandret / lodret centrér |
| Cmd/Ctrl+Shift+H / V | Spejlvend vandret / lodret |
| Cmd/Ctrl+Shift+J | Fordel lodret |
| Cmd/Ctrl+Alt+H / V | Fordel vandret / lodret |
| Tekst valgt: Cmd/Ctrl+B / I / U | Fed / kursiv / understreg |
| Cmd/Ctrl+= / Shift+= | Sænket / hævet skrift |
| Cmd/Ctrl+L / E / R | Venstre / midt / højrejustér teksten |

### Artikel
| Genvej | Handling |
|---|---|
| Cmd/Ctrl+Shift+1…6 | Overskriftsniveau 1–6 |
| Cmd/Ctrl+Shift+7 / 8 / 9 | Punktopstilling / nummereret / opgaveliste |
| Cmd/Ctrl+B / I / U / D | Fed / kursiv / understreg / gennemstreg |
| Cmd/Ctrl+\` | Inline-kode |
| Cmd/Ctrl+Shift+H | Fremhæv (==) |
| Cmd/Ctrl+= / Shift+= | Sænket / hævet skrift |
| Cmd/Ctrl+> | Blokcitat |
| Cmd/Ctrl+Shift+\` | Kodeblok |
| Cmd/Ctrl+T | Indsæt tabelskeleton |
| Cmd/Ctrl+Enter | Manuelt sideskift (---) |
| Cmd/Ctrl+K | Indsæt link |
| Alt+= | Indsæt matematikblok |
| Cmd/Ctrl+Shift+C / V | Kopiér / indsæt som Markdown |
| Cmd/Ctrl+Z / Y | Fortryd / annullér fortryd |

### Flow
| Genvej | Handling |
|---|---|
| Cmd/Ctrl+Shift+L / R / T / B | Venstre / højre / top / bundjustér |
| Cmd/Ctrl+Shift+M / C | Vandret / lodret centrér |
| Cmd/Ctrl+Shift+H / V | Spejlvend vandret / lodret |
| Cmd/Ctrl+Shift+J | Fordel lodret |
| Cmd/Ctrl+Alt+H / V | Fordel vandret / lodret |
| Cmd/Ctrl+Z / Shift+Z / Y | Fortryd / annullér fortryd / annullér fortryd |
| Cmd/Ctrl+D | Duplikér markeringen |
| Cmd/Ctrl+C / V | Kopiér / sæt ind |
| Cmd/Ctrl+F | Sæt ind forrest |
| Cmd/Ctrl+B | Sæt ind bagest |
| Escape | Annullér forbindelse; luk menuer |`,
  },
  'project-files': {
    title: 'Projektfiler',
    content: `### .ctt-projektformat

Projekter gemmes som **.ctt**-filer — SQLite-databaser, der indeholder alle dine dokumenter, datasæt, grafkonfigurationer, molekylstrukturer og canvas-objekter. Det betyder:

- alle data ligger i én bærbar fil
- gemning / åbning er hurtig, selv for store projekter
- formatet er selvstændigt — ingen eksterne afhængigheder

### Autogemning

Appen gemmer automatisk, når der foretages ændringer. Når alt er gemt, viser statuslinjen "● Gemt". Du kan også gemme manuelt med **Filer > Gem**.

### Versionskompatibilitet

.ctt-formatet indeholder en skemaversion. Fremtidige versioner af ChemThisTry vil automatisk migrere ældre projektfiler. Bagudkompatibilitet er ikke garanteret — gem altid sikkerhedskopier.

### Filstørrelse

Typiske projekter spænder fra et par hundrede KB til flere MB. Meget store datasæt (100.000+ rækker) eller eksport i høj opløsning fra canvas kan gøre filen større. SQLite-motoren håndterer store datasæt effektivt.

### Deling af projekter

.ctt-filer er selvstændige. Send .ctt-filen til en kollega — den kan åbnes med enhver ChemThisTry-installation. Billeder, der er indlejret i canvas, gemmes inline. Eksterne billedlinks understøttes ikke.

### Projektexplorerens adfærd

- Når du opretter eller importerer et dokument, vælger projektexploreren det automatisk (udvider den overordnede mappe og scroller det ind i billedet).
- Dokument- og mappenavne renses ved omdøbning — tegn som / \\ : * ? " < > | og kontroltegn fjernes, så navnene forbliver gyldige på tværs af platforme.`,
  },

  'sheets': {
    title: 'Ark og data',
    content: `## Arbejd med data

Sheet-visningen er et kraftfuldt regneark til videnskabelige data. Hver kolonne har tre overskriftsrækker:

- **T (Titel)** — Kolonnenavn (f.eks. "Concentration")
- **U (Enhed)** — Måleenhed (f.eks. "mol/L")
- **L (Label)** — Lang beskrivende etiket til plots (f.eks. "Substrate Concentration")

Dobbeltklik på et overskriftsfelt for at redigere det. T/Σ-skifteren skifter mellem almindelig tekst og LaTeX-gengivelse.

### Importer data

1. Klik på **Importer data** i værktøjslinjen
2. Indsæt eller vælg en fil — understøttede formater: CSV, TSV eller tekst med brugerdefineret adskillelse
3. Vælg adskillelsen (komma, tabulator, semikolon, mellemrum, lodret streg eller ét brugerdefineret tegn)
4. Angiv rækkenumrene der indeholder titler, enheder og etiketter (0 = ingen)
5. Juster **Spring de første N rækker over** for at ignorere overskriftskommentarer
6. Forhåndsvisningstabellen opdateres live — kontrollér at dine data er korrekte
7. Klik på **Importer** for at indlæse i arket

### Tilføj og håndtér kolonner

- **Tilføj kolonne** — Tilføjer en ny tom kolonne
- **Tilføj kolonner** — Indtast et antal for at tilføje flere på én gang
- **Tilføj række / rækker** — Udvid datasættet lodret
- **Formelkolonne** — Opret en afledt kolonne ud fra matematiske udtryk
- **Statistik** — Vis og kopier opsummeringsstatistik for alle numeriske kolonner

### Formelsyntaks

Referer til kolonner ved navn. Tilgængelige funktioner: \`sin\`, \`cos\`, \`sqrt\`, \`log\`, \`ln\`, \`exp\`, \`mean\`, \`sum\`, \`abs\`, \`if\`, \`min\`, \`max\`. Standardoperatorer: +, -, *, /, ^.

Kolonnenavne med mellemrum eller specialtegn skal sættes i anførselstegn i formler: \`"Column A" * 2\`.

\`\`\`
# Eksempler:
A * 2 + B
sin(A) * exp(-B)
sqrt(A^2 + B^2)
mean("Time (s)", "Rate")
if(A > 0, A, 0)
ln(Concentration / Initial)
\`\`\`

### Kolonnestatistik

Klik på **Statistik** for alle numeriske kolonner: antal, middelværdi, SD, SE, RSD%, minimum, maksimum, median. Klik på **Kopier CSV** for at kopiere resultaterne til udklipsholderen.

### Datatips

- Kolonnenavne der begynder med "#" eller "//" i datafiler behandles som kommentarer
- Tomme rækker springes automatisk over
- Ikketal-celler i numeriske kolonner behandles som manglende (NaN)
- Brug formelkolonnen til enhedsomregning, normalisering eller afledte størrelser`,
  },
  'graphing': {
    title: 'Grafer',
    content: `## Opret grafer

**Plot-konsollen** (diagramikonet) i DataViewer-værktøjslinjen opretter publikationsklare diagrammer ud fra dine arkdata.

### Grundlæggende opsætning

1. Åbn et **Sheet** med data
2. Klik på diagramikonet → plot-konsollen åbner i højre panel
3. Vælg **Diagramtype** (2D eller 3D)
4. Vælg **X-akse**-kolonnen (uafhængig variabel)
5. Vælg en eller flere **Y-akse**-kolonner (afhængige variable)
6. Klik på **Plot ▸ Graph** for at generere

### Diagramtyper

#### 2D-diagrammer
| Type | Bedst til |
|---|---|
| Punkter | Enkelte datapunkter |
| Linje | Kontinuerte tendenser |
| Punkter+Linje | Punkter forbundet med linjer |
| Trin | Trinvise data (f.eks. titrering) |
| Søjle / Stablet søjle | Kategorisammenligning |
| Areal / Stablet areal | Akkumulerede mængder |
| Histogram | Frekvensfordeling |
| Boksplot | Statistisk opsummering med udliggere |
| Fejlstreg | Data med usikkerhed |
| Cirkel / Tragt | Procentvis sammensætning |
| Boble | Tre-variable relationer |
| Søjle (kategorisk) | Middel ± fejl grupperet efter kategori |

#### 3D-diagrammer
| Type | Bedst til |
|---|---|
| 3D-punkter | Punktsky med tre variable |
| Overflade | Højdekort-overfladeplot |
| Heatmap | Farvekortlagt 2D-matrix |

### Aksekonfiguration

- **Logaritmisk skala** — Til eksponentielle data (alle værdier skal være > 0)
- **Dobbelt Y-akse** — Tildel hver serie til venstre eller højre akse (V/H-skifter)
- **Fejlstænger** — Vælg en kolonne med fejlværdier for hver serie
- **Aksernes område** — Angiv manuelt min/max eller lad det være tomt til automatisk tilpasning

### Kurvetilpasning

Klik på **Tilpasning** for at tilpasse matematiske modeller via Python-sidecar (scipy). Tilgængelige modeller:

- **Lineær** — y = ax + b (valgfri fast hældning/skæring)
- **Polynomium** — y = a + bx + cx² + … (vælg orden)
- **Eksponentiel** — y = a·exp(bx) (aftagende eller voksende)
- **Gaussisk** — y = a·exp(-((x-b)/c)²) (top-tilpasning)
- **Lorentziansk** — y = a/((x-b)² + c)
- **Brugerdefineret** — Ethvert numpy-udtryk med x og p0, p1, p2…

Tilpassede kurver lægges over diagrammet og gemmes med projektet. Klik på **Ryd tilpasning** for at fjerne.

### Graph-egenskabspanel

Finindstil udseendet i højre panel:
- **Titel**: Diagramtitel med vis/skjul-skifter
- **X/Y/Z-akseetiketter**: Beskrivende aksetekst
- **Forklaring**: Synlighedsskifter
- **Gitter**: Skifter gitternet
- **Canvas-størrelse** og **Position**: Styrer figurdimensioner
- **Plot-størrelse**: Styrer dataområdet i figuren
- **Serieudseende**: Farve, markørform, linjetype, bredde og diagramtypenoverskrivning pr. serie
- **Serie-Y-forskydning**: flyt en enkelt serie op eller ned langs Y-aksen (i akse-enheder) for visuelt at adskille overlappende kurver uden at ændre de underliggende data`,
  },
  'molecule': {
    title: 'Molekylær fremviser',
    content: `## 3D-molekylær visualisering

Molecule-fremviseren (3Dmol.js) gengiver molekylære og krystallinske strukturer i 3D.

### Understøttede formater

| Format | Kilde | Bemærkninger |
|---|---|---|
| CIF | Krystallografi | Enhedscelle + symmetriudvidelse |
| PDB | Protein Data Bank | Biologiske makromolekyler |
| XYZ | Beregning | Simple atomkoordinater |
| MOL / SDF | Kemi | Små molekyler med bindinger |
| .mlcl | ChemThisTry | Scene + struktur + visning |

### Åbn strukturer

- Klik på **Åbn** → filedialog (CIF/PDB/XYZ/MOL/SDF/.mlcl)
- Træk og slip en fil på fremviseren
- Fra **Sketcher**: Eksporter → Moleculer (genererer 3D ud fra 2D)
- Fra **Filer > Importer molekyle**: Åbner ethvert understøttet format i en ny fane

### Visualiseringsstilarter

- **Kugle og pind** — Kugler for atomer, cylindre for bindinger
- **Rumfyldende** — Store kugler ved van der Waals-radier
- **Pind** — Tynde cylindre, små atomkapper
- **Linje** — Trådmodel (hurtigst for store strukturer)

### Farveskemaer

- **CPK** — Baseret på element (C=mørkegrå, H=hvid, O=rød, N=blå, S=gul, P=orange osv.)
- **Ensartet** — Én brugerdefineret farve for alle atomer
- **Kæde** — Farvning pr. kæde/rest for polymerer og proteiner

### Målinger

Brug værktøjslinjen til venstre til kvantitativ analyse:

- **Vælg (S)** — Klik på atomer for at fremhæve og inspicere
- **Afstand (D)** — Klik på 2 atomer, bindingslængde i Å
- **Vinkel (A)** — Klik på 3 atomer, bindingsvinkel i grader
- **Dihedral (W)** — Klik på 4 atomer, torsionsvinkel i grader
- **Tilføj hydrogen (+)** — Klik på et atom for at mætte valens
- **Slet atom (×)** — Klik for at fjerne
- **Element/Ringfragmenter** — Opbyg strukturer atom for atom

Målinger vises i **Målinger**-panelet under oversigten.

### Kristallinske strukturer

For CIF-filer:

- **Enhedscellens** omrids tegnes automatisk
- **Udvid**-kontrollen opretter superceller (1×1×1, 2×2×2 osv.)
- **Vis randatomer** skifter periodiske billeder
- **Vis koordinatakser** — X=rød, Y=grøn, Z=blå
- Atomer grupperes i oversigten efter **Wyckoff-position** (symmetri)

### Visningsmuligheder

- **Atomradius / Bindingsradius** — Skaler visuelle størrelser
- **Gennemsigtig baggrund** — Til overlægning/sammensætning
- **Vis atometiketter** — Elementsymboler i 3D
- **Vis atomindekser** — Serienumre i 3D
- **Spin** — Auto-rotation med justerbar hastighed

### Eksport

- **Eksporter billede** — PNG i brugerdefineret opløsning med gennemsigtig baggrund
- **Eksporter fil** — Én dialog til både hele scenen (.mlcl) og rene strukturer (PDB, CIF, XYZ, extXYZ, VASP, GEN, CFG; struktureksport kræver Python-sidecar, ASE anbefales)

### Python-sidecar

Nogle funktioner kræver Python-sidecar med RDKit og ASE installeret:
- 3D-energiminimering (RDKit ETKDGv3 + MMFF/UFF)
- Struktureksport til PDB/CIF/XYZ/VASP-formater (ASE)
- Vektorformatkonvertering (CairoSVG)

Statuslinjen viser "Python: connected" når sidecar'en er tilgængelig. Hvis den ikke er forbundet, er 3D-optimering, EPS/vektor-PDF-eksport og ASE-baseret struktureksport deaktiveret.

> **Windows**: Python-runtime er ikke inkluderet i installationsprogrammet. Installer Python 3.9+ med RDKit (se Fejlfinding → Windows) for at disse funktioner virker.`,
  },
  'sketcher': {
    title: '2D-strukturredigering',
    content: `## Kemisk strukturtegning

Sketcher (leveret af Ketcher) er en fuldt funktionel 2D-kemisk struktureditor.

### Tegneværktøjer (Ketcher-værktøjslinje)

- **Bindinger** — Enkelt, dobbelt, trippelt, aromatisk, enhver, koordination, op/ned-kile
- **Atomer** — Hurtige elementer (C, N, O, S, F, Cl, Br, I, P) plus periodesystemet
- **Skabeloner** — Almindelige ringe (benzen, cyclohexan, cyclopentan osv.)
- **Ladninger** — Positiv, negativ, radikal
- **Stereokemi** — Kile/gitter-bindinger, udvidet stereokemi
- **Reaktioner** — Pile, plus-tegn, reaktionskortlægning
- **R-grupper** — Generiske substituentmarkører
- **Tekst** — Atometiketter og annotationer

### SMILES-input

SMILES-feltet over editoren virker begge veje:

1. **Input**: Indsæt en SMILES-streng og klik på **Indlæs** for at generere strukturen
2. **Output**: Feltet opdateres når du tegner, og viser den aktuelle SMILES

Understøtter standard SMILES-notation inklusive stereokemi (@, @@), isotoper og ladninger.

### Eksport

| Format | Anvendelse |
|---|---|
| PNG | Rasterbillede (gennemsigtig baggrund) |
| SVG | Redigerbar vektorgrafik |
| PDF | Dokumentindlejring |
| EPS | LaTeX / publikationsfigurer |

### Tværfremviser-integration

- **→ Moleculer** — Sender 2D-strukturen til 3D-fremviseren. Python-sidecar'en udfører ETKDGv3 3D-indlejring + MMFF/UFF-kraftfeltsoptimering for realistisk geometri.
- **→ Canvas** — Placerer strukturen som et forbundet vektorobjekt. Ændringer i Sketcher opdaterer Canvas-versionen automatisk.

### Multi-molekylvalg

Når din tegning indeholder flere ikke-forbundne fragmenter:
1. Brug **Vælg/Lasso**-værktøjet til at vælge ét fragment
2. Eksport sender kun det valgte fragment
3. Dette er nyttigt for reaktionsskemaer med flere molekyler på et lærred

### Tips

- Tryk på **Mellemrum** for vælg/lasso-værktøjet (brugerdefineret genvej)
- Ketcher har sine egne tastaturgenveje for binding/atom/skabelon-værktøjer
- Brug fortryd/gentag inden i Ketcher (ikke appens fortryd) for tegneændringer`,
  },
  'canvas': {
    title: 'Canvas-tegning',
    content: `## Publikationsklar illustration

Canvas-fremviseren (Fabric.js) er et vektortegnearbejdsområde til at skabe publikationsfigurer.

### Tegneværktøjer

| Værktøj | Genvej | Beskrivelse |
|---|---|---|
| Vælg | V | Flyt, skaler, roter objekter |
| Direkte vælg | A | Rediger sti-ankerpunkter |
| Pen | P | Frihånds-stitegning |
| Linje | — | Lige linje mellem to punkter |
| Bue | — | Krummet buesegment |
| Rektangel | — | Rektangel med hjørneradius |
| Ellipse | — | Ellipse eller cirkel |
| Pile | — | Pil med konfigurerbart hoved |
| Polygon | — | Regulær polygon (3–12 sider) |
| Stjerne | — | Stjerneform (3–12 spidser) |
| Tekst | — | Tilføj tekst med brugerdefineret skriftstørrelse |
| Billede | — | Importer PNG, JPEG, SVG |

### Objektegenskaber

Vælg ethvert objekt for at redigere i egenskabspanelet:
- **Position** (X, Y) i pixels fra sideoprindelsen
- **Størrelse** (Bredde × Højde) i pixels
- **Vinkel** rotation i grader
- **Fyld** farve med uigennemsigtighed
- **Kant** farve med konfigurerbar bredde
- **Hjørneradius** (kun rektangler)
- **Skriftstørrelse** (kun tekstobjekter)

### Laghåndtering

**Outliner**-panelet viser objekter i z-rækkefølge:

- **Træk** rækker for at omrokere (ændrer stabelrækkefølge)
- **Øje-ikon** — Skifter synlighed
- **Låse-ikon** — Forhindrer utilsigtet valg/flytning
- **Dobbeltklik på navn** — Omdøb til organisering
- **Gruppér** (Cmd/Ctrl+G) — Kombiner til en enhed
- **Opløs gruppe** (Cmd/Ctrl+Shift+G) — Adskil

### Justering og fordeling

Vælg flere objekter og brug værktøjslinjeknapperne:
- **Juster**: Venstre, Center, Højre, Top, Midt, Bund
- **Fordel**: Jævnt mellemrum vandret eller lodret
- **Skift** "⇲ Side" for at justere i forhold til siden i stedet for hinanden

### Højreklik-menu

Hurtige handlinger for valgte objekter:
- Gruppér / Opløs gruppe
- Vend vandret / lodret
- Bring forrest / Send bagest / Flyt frem / Flyt tilbage
- Fordel vandret / lodret
- Dupliker / Klip / Slet
- Vælg alle

### Sideopsætning

Klik på **Side** i statuslinjen:

- **Tidsskrift-forvalg**: Nature, Science, ACS, RSC, brugerdefinerede størrelser
- **Enhed**: px, cm, mm
- **DPI**: Eksportopløsning (72–600)
- **Bredde × Højde**: Brugerdefinerede dimensioner
- **Trykfaldsmargen**: Ekstra margin med beskæringsmærker til tryk
- **Gitter**: Skifter visning, snap-til-gitter, trinstemp
- **Smartyhjælpelinjer**: Justeringstips ved flytning af objekter

### Forbundne objekter

Objekter fra andre fremvisere vises med en blå stiplet kant:
- Strukturer fra **Sketcher**
- Grafer fra **GraphViewer**
- Dobbeltklik på et forbundet objekt for at åbne dets kilde
- Højreklik → **Opdater nu** for at opfriske efter kildeændringer
- Højreklik → **Ophæv forbindelse** for at bryde forbindelsen

### Eksport

- **PNG** — Raster ved aktuel DPI
- **SVG** — Skalerbar vektor, redigerbar i Inkscape eller andre vektorprogrammer
- **PDF** — Trykklar med trykfald/beskæringsmærker
- **EPS** — LaTeX-kompatibel vektor (kræver Python-sidecar)

Forbundne blå kanter fjernes automatisk ved eksport.`,
  },
  'agent': {
    title: 'Agent',
    content: `## AI-drevet assistance

Agent-panelet nederst i vinduet leverer en integreret assistent.

### Opsætning

1. Åbn **Rediger > Indstillinger > AI**
2. Konfigurer:
   - **API-endepunkt** — Enhver OpenAI-kompatibel URL
   - **API-nøgle** — Din autentificeringsnøgle
   - **Model** — f.eks. gpt-4o-mini, gpt-4o, claude-3-opus (via kompatibel proxy)
   - **Temperatur** — 0 = deterministisk, 1 = kreativ
   - **Maks. tokens** — Svarlængdegrænse
3. Skift til **Agent**-fanen i bundpanelet

### Understøttede udbydere

Ethvert endepunkt kompatibelt med OpenAI chat completions API:
- **OpenAI** — api.openai.com
- **Ollama** (lokal) — http://localhost:11434/v1
- **LM Studio** (lokal) — http://localhost:1234/v1
- **Groq** — api.groq.com/openai/v1
- **Together AI** — api.together.xyz/v1
- **Brugerdefinerede proxies** — Ethvert kompatibelt endepunkt

### Egenskaber

Assistenten er konfigureret som en kemiekspert. Den kan:
- Forklare molekylære strukturer og egenskaber
- Hjælpe med at analysere spektroskopiske og krystallografiske data
- Foreslå databehandlings- og analysemetoder
- Fejlfinde og forklare DataViewer-formler
- Anbefale visualiseringstyper til dine data
- Besvare generelle og avancerede kemispørgsmål
- Generere LaTeX-ligninger
- Analysere billeder du vedhæfter (spektre, strukturer, plots) med en model med synsfunktioner

### Billedupload

- Klik på **billedknappen** (＋) i indtastningsfeltet for at vedhæfte et eller flere billeder (skærmbilleder, spektre, strukturer, plots).
- Billeder skaleres ned i din browser (længste side ≤ 1568px, JPEG) før afsendelse for at holde token-forbruget lavt.
- Virker både i normal streaming-chat og i Agent-tilstand.
- Kræver en model med synsfunktioner (f.eks. gpt-4o).

### Brugstips

- **Enter** sender beskeden, **Shift+Enter** indsætter linjeskift
- Svar streames i realtid — du kan læse mens de genereres
- Klik på **Stop** for at afbryde et langt svar
- Klik på **skraldespandsikonet** for at starte en frisk samtale
- Samtalen gemmes i din session

### Privatliv og sikkerhed

- Beskeder sendes kun når du trykker Enter/Send
- API-nøglen gemmes lokalt i din browsers localStorage
- Ingen data forlader din maskine før du eksplicit stiller et spørgsmål
- API-nøglen sendes kun til det endepunkt du konfigurerer
- Samtalen gemmes ikke mellem app-genstarter`,
  },
  'preferences': {
    title: 'Indstillinger og plugins',
    content: `## Indstillinger

Åbn via **Rediger > Indstillinger** (Cmd/Ctrl+,).

### Generelt-fane

- **Tema** — Lyst eller Mørkt. Mørk tilstand anvender nu en samlet mørk palette på tværs af alle moduler — inklusive struktureditoren — så kemiske strukturer forbliver tydeligt synlige på et mørkt lærred.
- **Sprog** — 7 understøttede sprog: English, 简体中文, 繁體中文, Français, Español, 日本語, Dansk

### AI-fane

Konfigurer Agent API-forbindelsen: Endepunkt-URL, API-nøgle, modelnavn, temperatur (0–2) og maks. tokens (64–16384). Ændringer træder i kraft ved næste besked.

### Plugins-fane

Udvid ChemThisTry med tredjepartsmoduler:

**Installation**: Klik på **Installér plugin…** for at vælge en .js- eller .mjs-fil. Modulet skal eksportere enten:
- Standardeksport: \`{ id, name, activate }\`
- Eller navngivne eksporter: \`activate\` med valgfri \`id\`, \`name\`

**Håndtering**: Skift **Aktiveret/Deaktiveret** for at aktivere eller deaktivere. Klik på **Afinstallér** for at fjerne (indbyggede plugins kan ikke fjernes).

**Vedvarende**: Installerede plugins og deres aktiverede tilstand gemmes lokalt og genoprettes på tværs af sessioner. Plugin-filer skal forblive på deres oprindelige stier — at flytte eller slette kildefilen vil få plugin'et til at fejle ved genindlæsning.

**Hvad plugins kan gøre**:
- Registrer **kommandoer** (vises i kommandopaletten)
- Tilføj **menupunkter** til den oprindelige menu
- Opret nye **dokumenttype-fremvisere**
- Tilføj **eksportformater** for vektorer og strukturer
- Tilgå **projektdata**, **datasæt** og **arbejdsområdestilstand**
- Bruge **IPC-broen** til filsystemoperationer

Se \`src/plugins/api.d.ts\` type definitioner for det fulde API.`,
  },
  'preferences-mobile': {
    title: 'Indstillinger',
    content: `## Indstillinger (mobil)

På telefonen åbnes Indstillinger fra menuen øverst til højre (tandhjulsikonet). Kun fire faner er tilgængelige:

- **Generelt** — Tema (Lyst / Mørkt / System) og Sprog (7 sprog)
- **Grafer** — Standard graftype, aksen og etiketternes skrifttyper, standard palette, standard for figur og gitter
- **Eksport** — Standardformat, DPI, margener, transparent baggrund, indlejrede skrifttyper
- **Om** — Version, licens og teknologistak

Fanerne **AI**, **Plugins** og **Tastaturgenveje** er kun til desktop og vises ikke på mobil.`,
  },
  'mobile-web': {
    title: 'Mobil og Web',
    content: `## ChemThisTry på din telefon

Mobilappen er den samme ChemThisTry bygget som en statisk webside — ingen installation er nødvendig. Åbn den i din telefons browser (på det samme Wi-Fi som din computer, eller via et hostet link).

### Hvad er anderledes på mobil
- Velkomstskærmen springes over — et **eksempelprojekt** (Kinetics Example) indlæses automatisk, så du straks kan udforske hvert modul.
- Den venstre **værktøjskasse ruller lodret** ; den øverste **værktøjslinje ruller vandret** — stryg for at nå alt på en lille skærm.
- Den øverste højre **dokument (?) knap** skifter denne hjælpepanels åbne/lukke tilstand.
- Indstillinger viser kun Generelt / Grafer / Eksport / Om (AI, Plugins og Genveje er kun til desktop).

### Funktioner der ikke er tilgængelige i web-versionen
Web-versionen starter ikke den lokale Python-sidecar, så disse funktioner er ikke tilgængelige på mobil:
- **Kurvefitting** (scipy) i GraphViewer
- **ASE-struktureksport** (PDB / CIF / XYZ / VASP) i Moleculer
- **EPS / vektor-PDF** eksport (CairoSVG)

Alt andet — dataindtegning, 2D-kemistrukturer, 3D-molekylær visning og vektor-canvas-illustration — virker som på desktop.`,
  },
  'troubleshooting': {
    title: 'Fejlfinding',
    content: `## Almindelige problemer

### Python-sidecar ikke forbundet

Statuslinjen viser "Python: not connected". Det betyder at Python-sidecar-processen ikke kunne starte.

**Tjek**:
- Python 3.9+ er installeret
- RDKit er installeret
- For fuld funktionalitet, installer også: \`pip install ase scipy cairosvg\`
- Hvis Python er på en ikke-standard placering, angiv \`CHEMTHIS_PYTHON\` med dens fulde sti

### Windows: installation af Python-sidecar'en

På Windows leder appen efter \`python.exe\` (eller \`py\`-starteren). Kommandoen \`python3\` findes **ikke** som standard, så opslaget springer den over.

1. Installer Python 3.9+ fra python.org (markér **Add Python to PATH** under installationen).
2. Åbn en terminal og installer de videnskabelige pakker:
   \`\`\`powershell
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   > Bemærk: på Windows udgives RDKit-pakken som **\`rdkit-pypi\`**, ikke \`rdkit\`.
3. Genstart ChemThisTry — statuslinjen bør nu vise "Python: connected".

**Afslutningskode 9009 ("systemet kan ikke finde den angivne fil")**
Det betyder, at appen ikke kunne finde en Python-fortolker. Angiv den eksplicit:
- Sæt \`CHEMTHIS_PYTHON\` til den fulde sti til din \`python.exe\` (f.eks. \`C:\\Users\\You\\AppData\\Local\\Programs\\Python\\Python311\\python.exe\`) og genstart; eller
- Genbyg appen — nyere versioner auto-registrerer \`python\` / \`py\` på Windows.

Windows-installationsprogrammet inkluderer **ikke** et Python-runtime, så du skal selv installere Python for at 3D-optimering, ASE-struktureksport og EPS/vektor-PDF-eksport virker.

### Linux: installation af Python-sidecar'en

På Linux bruger appen kommandoen \`python3\` (standard på de fleste distributioner; Arch-lignende systemer eksponerer den måske kun som \`python\`). I modsætning til Windows distribuerer vi **ikke** et indbygget Python-runtime, så det skal være til stede på systemet.

1. Kontrollér, at Python 3.9+ er installeret: \`python3 --version\`.
2. Installér de videnskabelige pakker — enten via pip:
   \`\`\`bash
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   eller, på Debian/Ubuntu, mere bekvemt via apt:
   \`\`\`bash
   sudo apt install python3-rdkit python3-scipy
   pip install cairosvg   # (cairosvg er ikke altid pakket)
   \`\`\`
   > Bemærk: på pip udgives RDKit-pakken som **\`rdkit-pypi\`**, ikke \`rdkit\`.
3. Genstart ChemThisTry — statuslinjen bør nu vise "Python: connected".

Hvis sidecar'en stadig ikke starter, så sæt \`CHEMTHIS_PYTHON\` til den fulde sti til din fortolker (f.eks. \`/usr/bin/python3\` eller en conda-envs \`python\`) og genstart.

### Molekyleksport virker ikke

ASE-baseret struktureksport (PDB, CIF, XYZ, VASP) kræver Python-pakken \`ase\`. Installer: \`pip install ase\`

### Canvas-ydelse

Store canvasser med mange objekter kan føles sløve:
- Skjul objekter du ikke redigerer (øje-ikonet i Outliner)
- Gruppér relaterede objekter for at reducere DOM-overhead
- Sænk canvas-DPI hvis du ikke behøver høj opløsning under redigering

### Grafen viser ikke data

Almindelige årsager:
- X- eller Y-kolonner indeholder ikke-numeriske værdier
- Alle Y-værdier er ens (nulområde til auto-skalering)
- Logaritmisk skala med nul eller negative værdier
- Graftypen er ikke kompatibel med dine data (f.eks. kræver cirkeldiagram kategoridata)

### Formelkolonnefejl

- Kolonnenavne med mellemrum eller specialtegn skal sættes i anførselstegn: \`"My Column" * 2\`
- Tjek stavefejl i funktionsnavne (\`sin\` ikke \`sine\`)
- Division med nul producerer NaN-celler
- Referer til kolonner der ikke findes endnu (rækkefølge betyder noget — den refererede kolonne skal være til venstre)

### Ketcher indlæses ikke

Hvis Sketcher viser "Loading Ketcher editor…" på ubestemt tid:
- Vent op til 15 sekunder — Ketcher downloader ~28 MB aktiver ved første indlæsning
- Tjek din internetforbindelse (kun første indlæsning)
- Ryd browser/Electron-cachen og genindlæs

### Projektfil åbnes ikke

- .ctt-filer fra meget ældre versioner er muligvis ikke kompatible
- Korrupte filer: prøv at åbne med en SQLite-browser for at inspicere
- Meget store filer kan tage længere tid at indlæse — vent på fremgangsindikatoren`,
  },
  'article': {
    title: 'Artikelforfatter',
    content: `## Artikelforfatter

Opret strukturerede dokumenter — laboratorierapporter, artikler, noter — der kombinerer fleksibel tekst med indlejrede figurer.

### Oprettelse og organisering

- **Ny artikel**: + → Artikel i projektoversigten eller fra startskærmen.
- Artikler lever i projektet som alle andre dokumenter; organisér dem i mapper og omarrangér frit.
- **Wiki-links**: skriv [[ efterfulgt af et dokumentnavn for at linke til et andet dokument i samme projekt. Omdøber du et dokument, omskrives links til det automatisk.

### Skrivning

- Fuld Markdown-redigering: overskrifter, fed / kursiv / understregning / gennemstregning, inline-kode, kodeblokke, citater, uordnede / ordnede / opgavelister og ==fremhævning==.
- **Tabeller**: indsæt et tabelskelet med Cmd/Ctrl+T.
- **Matematik**: skriv LaTeX-udtryk inline med Alt+= — renderet af samme motor som resten af appen.
- **Sideskift**: Cmd/Ctrl+Enter starter en ny side (nyttigt til udprintning / PDF).
- **Billeder**: indsæt eller træk billeder ind; sæt visningsbredden i billedets title-slot, f.eks. w=480.

### Henvisning af figurer

Ark, grafer, strukturtegninger, molekyler og lærred oprettet i samme projekt kan indlejres i en artikel og forbliver kædet til deres kilde. Se hjælpeafsnittet for hvert modul.

### Eksport

- Eksportér til Word (.docx) med litteratur-klar formatering, eller udskriv til PDF.
- Layoutindstillinger (margener, skrifttyper, linjeafstand) findes i eksportdialogen.

### Genveje

Se Genveje → Artikel: overskrifter Mod-Shift-1…6, link Mod-K, matematik Alt+=, sideskift Mod-Enter samt Markdown-bevidst kopiering / indsætning med Mod-Shift-C / V.`,
  },
  'flow': {
    title: 'Flow-editor',
    content: `## Flow-editor

Et diagramværktøj til workflows, pipelines og proceskort — bokse (knuder) forbundet med linjer (kanter) med automatisk ruteplanlægning.

### Byg et diagram

- **Nyt flow**: + → Flow i projektoversigten.
- Dobbeltklik på lærredet for at oprette en knude; træk fra en kants anker til en anden knude for at forbinde.
- Forbindelser er **ortogonale** (rette vinkler) med ankre på hver af knudens fire sider — begynd trækket tæt på en side for at vælge det anker.
- Vælg en knude eller kant for at redigere etiket, farve og stil i egenskabspanelet.

### Organisering

- **Outliner-panelet**: et træ over alle knuder og grupper — vælg, omarrangér og omgruppér uden at trække på lærredet.
- Multivælg med gummi-bånd eller Shift+klik og brug **justér / fordel / spejl**-handlinger.
- **Frem / tilbage i z-orden** og indsæt-på-sted holder lagdelte diagrammer pæne.

### Redigeringsværktøjer

- Kopiér / indsæt / duplikér, fortryd / genskab, slet — alt er standard.
- Træk knuder for at flytte; ruteningen opdateres live.
- Zoom og pan med de sædvanlige bevægelser; se Genveje → Flow.

### Genveje

Se Genveje → Flow: justering (L / R / T / B / M / C), spejling (H / V), kopiér / indsæt, z-orden med mere.`,
  },
  'agent-bridge': {
    title: 'Ekstern agentadgang',
    content: `## Ekstern agentadgang

Lad agentsoftware på denne maskine (en AI-assistent med MCP-understøttelse) læse og redigere dit åbne projekt — byg ark, tegn grafer, kør Python, lav strukturtegninger — mens du ser appen opdatere sig i realtid.

### Aktivering

1. Åbn Rediger > Indstillinger > Generelt.
2. Slå **Tillad eksterne agenters forbindelse (MCP)** til.
3. Valgfrit: slå **Agent skrivebeskyttet tilstand** til for kun at tillade læseformede værktøjer.

Broen binder til 127.0.0.1 på en vilkårlig port og udgiver en tokenbeskyttet opdagelsesfil. Slået fra som standard og kun tilgængelig fra denne maskine.

### Forbind en agent

Peg agentens MCP-klient på den stdio-proxy der følger med appen. I agentens MCP-konfiguration (JSON):

- {"command": "node", "args": ["/path/to/ChemThisTry/mcp/stdio.mjs"]}

Erstat /path/to/ChemThisTry med din installationsplacering. Appen skal køre, mens agenten arbejder; ellers får agenten en tydelig "ikke tilgængelig"-fejl med vejledning.

### Hvad agenter kan gøre

- **Ark** — opret ark, tilføj kolonner, skriv celler, importér data.
- **Grafer** — lav grafer fra ark, tilpas kurver, finpuds stilen.
- **Strukturtegninger & molekyler** — tilføj strukturer fra SMILES / MOL-tekst og læs dem tilbage.
- **Lærred, artikler, flows** — opret dokumenter og inspicer indhold.
- **Python** — kør kode i appens Python-runtime (numpy, scipy, pandas, matplotlib forudindlæst). graph()-hjælperen gør en DataFrame til en graf; indfangede matplotlib-figurer returneres som billeder.

### Skrivebeskyttet tilstand

- Kun læseformede værktøjer tilladt (list / get / describe / read / open).
- Alt der ændrer projektet — inklusive Python-kørsel — afvises med en tydelig fejl. Nyttigt når en agent skal analysere uden at røre dataene.
- Virker med det samme; ingen genstart nødvendig.

### Sikkerhed

- Slået fra som standard; kræver eksplicit tilvalg i Indstillinger.
- Kun loopback-forbindelse med Bearer-token; opdagelsesfilen kan kun læses af din bruger.
- Hver agent-redigering tænder dokumentets "ugemt"-mærke — appen beder om at gemme ved lukning, så agentredigeringer går aldrig tabt i stilhed.`,
  },
}
