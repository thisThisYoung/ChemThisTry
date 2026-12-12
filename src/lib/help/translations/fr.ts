// Français (French) — documentation d'aide intégrée à l'application.
// Clé par id de section (et id de sous-section). La structure Markdown est préservée ;
// seuls les textes en langage naturel sont traduits. Les noms propres
// (Ketcher, 3Dmol.js, RDKit, CIF, PDB, SMILES, etc.) restent en anglais.

export const frHelp: Record<string, { title?: string; content?: string }> = {
  'getting-started': {
    title: 'Premiers pas',
    content: `## Bienvenue dans ChemThisTry

ChemThisTry est une application multiplateforme de graphisme scientifique et de modélisation moléculaire. Elle réunit l'analyse de données, le tracé 2D/3D, le dessin de structures chimiques, la visualisation moléculaire 3D et l'illustration de qualité publication — le tout dans un même espace de travail.

### Les cinq types de documents

Utilisez la barre d'outils supérieure pour créer de nouveaux documents :

- **Sheet** — Saisie et analyse de données tabulaires (comme Excel)
- **Graph** — Graphiques scientifiques 2D et 3D à partir de vos données
- **Sketch** — Dessin de structures chimiques 2D (propulsé par Ketcher)
- **Molecule** — Visualisation moléculaire 3D (propulsée par 3Dmol.js)
- **Canvas** — Illustration vectorielle de qualité publication (propulsée par Fabric.js)

### Exemple de flux de travail rapide

Un flux de travail type, des données brutes à la figure de publication :

1. Créez un **Sheet** et importez vos données CSV
2. Utilisez la console de tracé (Plot Console) pour créer un **Graph** avec le bon type de graphique
3. Affinez les axes, les libellés, l'ajustement de courbe
4. Exportez le graphique vers le **Canvas** pour la mise en page finale
5. Dessinez des structures moléculaires dans le **Sketcher**, envoyez-les au **Molecule** pour la vue 3D
6. Combinez graphique + structure sur le Canvas, ajoutez des annotations, exportez en PDF

### Disposition de l'espace de travail

- **Barre d'outils supérieure** — Créer des documents, annuler/rétablir, ouvrir/enregistrer, basculer le thème
- **Zone principale** — Volets à onglets (scindés avec Cmd/Ctrl+\\)
- **Panneau droit** — Propriétés et plan (Outliner) contextuels
- **Panneau inférieur** — Console (onglets Terminal + Agent)
- **Barre d'état** — Nom du projet, nombre de documents, état Python, état d'enregistrement`,
  },
  'keyboard-shortcuts': {
    title: 'Raccourcis clavier',
    content: `### Global
| Raccourci | Action |
|---|---|
| Cmd/Ctrl+S | Enregistrer le projet |
| Cmd/Ctrl+Shift+S | Enregistrer sous… |
| Cmd/Ctrl+O | Ouvrir un projet |
| Cmd/Ctrl+W | Fermer l'onglet |
| Cmd/Ctrl+Z | Annuler |
| Cmd/Ctrl+Shift+Z | Rétablir |
| Cmd/Ctrl+Shift+P | Palette de commandes |
| Cmd/Ctrl+\ | Diviser le volet |
| Cmd/Ctrl+, | Préférences |
| Shift+Tab | Ouvrir le sélecteur de documents (aperçu miniatures) et circuler entre les volets |
| F1 | Ouvrir la documentation |

### Feuille (DataViewer)
| Raccourci | Action |
|---|---|
| Flèches | Déplacer la cellule focalisée ; depuis le corps, ↑/↓ remonte aussi dans les bandes d'en-tête Title / Unit / Label |
| Saisir un caractère | Commencer à éditer la cellule sélectionnée (saisie directe) |
| Entrée / F2 | Éditer la cellule courante ; valider la saisie |
| Tab | Passer à la cellule suivante |
| Double-clic | Éditer la cellule |
| Cmd/Ctrl+C / X | Copier / couper la sélection |
| Cmd/Ctrl+V | Coller |
| Cmd/Ctrl+F | Rechercher |
| Cmd/Ctrl+H | Remplacer |
| Entrée / Maj+Entrée (panneau de recherche) | Occurrence suivante / précédente |
| Échap | Fermer les menus et le panneau de recherche ; quitter l'édition |
| Suppr / Retour arrière | Supprimer les lignes de la sélection rectangulaire (à la Excel, avec confirmation) |

### Graphique (GraphViewer)
| Raccourci | Action |
|---|---|
| Cmd/Ctrl+E | Exporter le graphique en PNG |
| Maj+A | Ouvrir le menu « Ajouter une forme » au curseur |
| Suppr / Retour arrière | Supprimer la forme ou l'annotation sélectionnée |
| Échap | Effacer la sélection |
| Forme de texte sélectionnée : Cmd/Ctrl+B / I / U | Gras / italique / souligné |
| Cmd/Ctrl+= / Maj+= | Indice / exposant |
| Cmd/Ctrl+L / E / R | Aligner le texte à gauche / au centre / à droite |

### Sketcher
| Raccourci | Action |
|---|---|
| Maj+A | Ouvrir la molette d'outils radiale au curseur |
| Espace | Sélectionner la dernière molécule manipulée (represser pour effacer) |
| Échap | Désélectionner et revenir à l'outil de sélection rectangulaire (un second appui ferme d'abord le menu d'outils ouvert) |
| Édition d'étiquette d'atome : Cmd/Ctrl+= / Maj+= | Indice / exposant |
| Cmd/Ctrl+Z / Y (Ketcher) | Annuler / rétablir |

Les autres touches d'outils sont fournies par l'éditeur chimique intégré (Ketcher).

### Canevas (Canvas)
| Raccourci | Action |
|---|---|
| V / A / H | Outil sélection / sélection directe / panoramique |
| P / C / S / I | Crayon / découpe / crayon de courbure / pipette |
| Entrée (crayon / courbure) | Terminer le tracé |
| Maj+A | Ouvrir le menu Ajout au curseur ; menu Ajout en mode texte ouvert, R E A P S L C T déposent la primitive au curseur |
| Maj+D | Dupliquer la sélection |
| Suppr / Retour arrière | Supprimer les objets sélectionnés |
| Flèches | Déplacer finement l'objet sélectionné |
| Cmd/Ctrl+D | Dupliquer |
| Cmd/Ctrl+G / Maj+G | Grouper / dé grouper |
| Cmd/Ctrl+A | Tout sélectionner |
| Cmd/Ctrl+E | Exporter en PNG (si aucun texte sélectionné) |
| Cmd/Ctrl+0 | Réinitialiser le zoom à 100 % |
| Cmd/Ctrl+= / - | Zoom avant / arrière |
| Cmd/Ctrl+] (Maj+] ) | Avancer (premier plan) |
| Cmd/Ctrl+[ (Maj+[ ) | Reculer (arrière-plan) |
| Cmd/Ctrl+Maj+Flèches | Aligner sur le bord (← gauche, → droite, ↑ haut, ↓ bas) |
| Cmd/Ctrl+Maj+L / R / T / B | Aligner à gauche / droite / en haut / en bas |
| Cmd/Ctrl+Maj+M / C | Centrer horizontalement / verticalement |
| Cmd/Ctrl+Maj+H / V | Retourner horizontalement / verticalement |
| Cmd/Ctrl+Maj+J | Distribuer verticalement |
| Cmd/Ctrl+Alt+H / V | Distribuer horizontalement / verticalement |
| Texte sélectionné : Cmd/Ctrl+B / I / U | Gras / italique / souligné |
| Cmd/Ctrl+= / Maj+= | Indice / exposant |
| Cmd/Ctrl+L / E / R | Aligner le texte à gauche / au centre / à droite |

### Article
| Raccourci | Action |
|---|---|
| Cmd/Ctrl+Maj+1…6 | Titre de niveau 1 à 6 |
| Cmd/Ctrl+Maj+7 / 8 / 9 | Liste à puces / numérotée / de tâches |
| Cmd/Ctrl+B / I / U / D | Gras / italique / souligné / barré |
| Cmd/Ctrl+\` | Code en ligne |
| Cmd/Ctrl+Maj+H | Surlignage (==) |
| Cmd/Ctrl+= / Maj+= | Indice / exposant |
| Cmd/Ctrl+> | Citation |
| Cmd/Ctrl+Maj+\` | Bloc de code |
| Cmd/Ctrl+T | Insérer un squelette de tableau |
| Cmd/Ctrl+Entrée | Saut de page manuel (---) |
| Cmd/Ctrl+K | Insérer un lien |
| Alt+= | Insérer un bloc mathématique |
| Cmd/Ctrl+Maj+C / V | Copier / coller en Markdown |
| Cmd/Ctrl+Z / Y | Annuler / rétablir |

### Flow
| Raccourci | Action |
|---|---|
| Cmd/Ctrl+Maj+L / R / T / B | Aligner à gauche / droite / en haut / en bas |
| Cmd/Ctrl+Maj+M / C | Centrer horizontalement / verticalement |
| Cmd/Ctrl+Maj+H / V | Retourner horizontalement / verticalement |
| Cmd/Ctrl+Maj+J | Distribuer verticalement |
| Cmd/Ctrl+Alt+H / V | Distribuer horizontalement / verticalement |
| Cmd/Ctrl+Z / Maj+Z / Y | Annuler / rétablir / rétablir |
| Cmd/Ctrl+D | Dupliquer la sélection |
| Cmd/Ctrl+C / V | Copier / coller |
| Cmd/Ctrl+F | Coller au premier plan |
| Cmd/Ctrl+B | Coller à l'arrière-plan |
| Échap | Annuler la connexion ; fermer les menus |`,
  },
  'project-files': {
    title: 'Fichiers de projet',
    content: `### Format de projet .ctt

Les projets sont enregistrés sous forme de fichiers **.ctt** — des bases de données SQLite contenant tous vos documents, jeux de données, configurations de graphiques, structures moléculaires et objets du canevas. Cela signifie :

- toutes les données tiennent dans un seul fichier portable ;
- l'enregistrement et l'ouverture restent rapides même pour de gros projets ;
- le format est autonome — aucune dépendance externe.

### Enregistrement automatique

L'application enregistre automatiquement à chaque modification. Lorsque tout est persisté, la barre d'état affiche « ● Enregistré ». Vous pouvez aussi enregistrer manuellement via **Fichier > Enregistrer**.

### Compatibilité des versions

Le format .ctt inclut un numéro de schéma. Les versions futures de ChemThisTry migreront automatiquement les anciens fichiers de projet. La compatibilité descendante n'est pas garantie — conservez toujours des sauvegardes.

### Taille des fichiers

Un projet typique pèse de quelques centaines de Ko à quelques Mo. De très grands jeux de données (100 000 lignes et plus) ou des exports haute résolution du canevas peuvent augmenter la taille. Le moteur SQLite gère efficacement les grands ensembles de données.

### Partage de projets

Les fichiers .ctt sont autonomes : envoyez le fichier à un collègue, il pourra l'ouvrir avec n'importe quelle installation de ChemThisTry. Les images intégrées au canevas sont stockées en ligne (inline) ; les liens d'images externes ne sont pas pris en charge.

### Comportement de l'explorateur de projet

- Après la création ou l'importation d'un document, l'explorateur de projet sélectionne automatiquement le nouveau document (dossier parent déplié et défilement jusqu'à lui).
- Les noms de documents et de dossiers sont nettoyés au renommage — les caractères comme / \\ : * ? " < > | et les caractères de contrôle sont retirés afin que les noms restent valides sur toutes les plateformes.`,
  },

  'sheets': {
    title: 'Feuilles et données',
    content: `## Travailler avec les données

Le visualiseur Sheet est un puissant tableur pour les données scientifiques. Chaque colonne possède trois lignes d'en-tête :

- **T (Titre)** — Nom de la colonne (ex. « Concentration »)
- **U (Unité)** — Unité de mesure (ex. « mol/L »)
- **L (Libellé)** — Libellé descriptif long pour les graphiques (ex. « Concentration du substrat »)

Double-cliquez sur n'importe quel champ d'en-tête pour le modifier. La bascule T/Σ commute entre texte brut et rendu LaTeX.

### Importation de données

1. Cliquez sur **Importer les données** dans la barre d'outils
2. Collez ou sélectionnez un fichier — formats pris en charge : CSV, TSV ou texte à délimiteur personnalisé
3. Choisissez le délimiteur (virgule, tabulation, point-virgule, espace, barre verticale ou caractère unique personnalisé)
4. Indiquez les numéros de ligne contenant titres, unités et libellés (0 = aucun)
5. Ajustez **Ignorer les N premières lignes** pour sauter les commentaires d'en-tête
6. L'aperçu se met à jour en direct — vérifiez que vos données sont correctes
7. Cliquez sur **Importer** pour charger dans la feuille

### Ajout et gestion de colonnes

- **Ajouter une colonne** — Ajoute une nouvelle colonne vide
- **Ajouter des colonnes** — Saisissez un nombre pour en ajouter plusieurs d'un coup
- **Ajouter une ligne / des lignes** — Étendre le jeu de données verticalement
- **Colonne formule** — Crée une colonne dérivée à partir d'expressions mathématiques
- **Statistiques** — Affiche et copie les statistiques récapitulatives de toutes les colonnes numériques

### Syntaxe des formules

Référencez les colonnes par leur nom. Fonctions disponibles : \`sin\`, \`cos\`, \`sqrt\`, \`log\`, \`ln\`, \`exp\`, \`mean\`, \`sum\`, \`abs\`, \`if\`, \`min\`, \`max\`. Opérateurs standards : +, -, *, /, ^.

Les noms de colonnes contenant des espaces ou des caractères spéciaux doivent être entre guillemets dans les formules : \`"Column A" * 2\`.

\`\`\`
# Exemples :
A * 2 + B
sin(A) * exp(-B)
sqrt(A^2 + B^2)
mean("Time (s)", "Rate")
if(A > 0, A, 0)
ln(Concentration / Initial)
\`\`\`

### Statistiques par colonne

Cliquez sur **Statistiques** pour toutes les colonnes numériques : nombre, moyenne, écart-type, erreur standard, RSD%, minimum, maximum, médiane. Cliquez sur **Copier CSV** pour copier les résultats dans le presse-papiers.

### Astuces sur les données

- Les noms de colonnes commençant par « # » ou « // » dans les fichiers de données sont traités comme des commentaires
- Les lignes vides sont automatiquement ignorées
- Les cellules non numériques dans les colonnes numériques sont traitées comme manquantes (NaN)
- Utilisez la colonne formule pour les conversions d'unités, la normalisation ou les grandeurs dérivées`,
  },
  'graphing': {
    title: 'Tracé de graphiques',
    content: `## Création de graphiques

La **console de tracé** (icône de graphique) dans la barre d'outils du DataViewer crée des graphiques de qualité publication à partir des données de votre feuille.

### Configuration de base

1. Ouvrez une **Sheet** contenant des données
2. Cliquez sur l'icône de graphique → la console de tracé s'ouvre dans le panneau droit
3. Sélectionnez le **Type de graphique** (2D ou 3D)
4. Choisissez la colonne de l'**axe X** (variable indépendante)
5. Sélectionnez une ou plusieurs colonnes de l'**axe Y** (variables dépendantes)
6. Cliquez sur **Tracer ▸ Graph** pour générer

### Types de graphiques

#### Graphiques 2D
| Type | Idéal pour |
|---|---|
| Nuage de points | Points de données individuels |
| Ligne | Tendances continues |
| Nuage + ligne | Points reliés par des lignes |
| En escalier | Données par paliers (ex. titrage) |
| Barres / Barres empilées | Comparaison catégorielle |
| Aire / Aire empilée | Quantités cumulées |
| Histogramme | Distribution de fréquences |
| Boîte à moustaches | Résumé statistique avec valeurs aberrantes |
| Barres d'erreur | Données avec incertitude |
| Camembert / Entonnoir | Composition proportionnelle |
| Bulles | Relations à trois variables |
| Barres (catégoriel) | Moyenne ± erreur groupée par catégorie |

#### Graphiques 3D
| Type | Idéal pour |
|---|---|
| Nuage de points 3D | Nuage de points à trois variables |
| Surface | Surfaces de type carte de hauteur |
| Carte de chaleur | Matrice 2D à couleurs |

### Configuration des axes

- **Échelle logarithmique** — Pour les données exponentielles (toutes les valeurs doivent être > 0)
- **Double axe Y** — Assignez chaque série à l'axe gauche ou droit (bascule G/D)
- **Barres d'erreur** — Sélectionnez une colonne contenant les valeurs d'erreur pour chaque série
- **Plage des axes** — Définissez un min/max manuel ou laissez vide pour un ajustement automatique

### Ajustement de courbe

Cliquez sur **Ajustement** pour ajuster des modèles mathématiques via le sidecar Python (scipy). Modèles disponibles :

- **Linéaire** — y = ax + b (pente/ordonnée à l'origine fixables)
- **Polynomial** — y = a + bx + cx² + … (ordre choisi)
- **Exponentiel** — y = a·exp(bx) (décroissance ou croissance)
- **Gaussien** — y = a·exp(-((x-b)/c)²) (ajustement de pic)
- **Lorentzien** — y = a/((x-b)² + c)
- **Personnalisé** — Toute expression numpy utilisant x et p0, p1, p2…

Les courbes ajustées se superposent au graphique et sont enregistrées avec le projet. Cliquez sur **Effacer l'ajustement** pour retirer.

### Panneau des propriétés du graphique

Affinez l'apparence dans le panneau droit :
- **Titre** : titre du graphique avec bascule afficher/masquer
- **Libellés des axes X/Y/Z** : texte descriptif des axes
- **Légende** : bascule de visibilité
- **Grille** : bascule des lignes de grille
- **Taille du canevas** et **Position** : contrôle les dimensions de la figure
- **Taille du tracé** : contrôle la zone de données dans la figure
- **Apparence des séries** : couleur, forme de marqueur, style de ligne, épaisseur et substitution de type par série
- **Décalage Y des séries** : décale une série individuelle vers le haut ou vers le bas le long de l'axe Y (en unités d'axe) pour séparer visuellement des courbes qui se chevauchent, sans modifier les données sous-jacentes`,
  },
  'molecule': {
    title: 'Visualiseur moléculaire',
    content: `## Visualisation moléculaire 3D

Le visualiseur Molecule (3Dmol.js) affiche les structures moléculaires et cristallines en 3D.

### Formats pris en charge

| Format | Source | Notes |
|---|---|---|
| CIF | Cristallographie | Maille + expansion par symétrie |
| PDB | Protein Data Bank | Macromolécules biologiques |
| XYZ | Calcul | Coordonnées atomiques simples |
| MOL / SDF | Chimie | Petites molécules avec liaisons |
| .mlcl | ChemThisTry | Scène + structure + vue |

### Ouverture de structures

- Cliquez sur **Ouvrir** → boîte de dialogue fichier (CIF/PDB/XYZ/MOL/SDF/.mlcl)
- Glissez-déposez un fichier sur le visualiseur
- Depuis le **Sketcher** : Exporter → Moleculer (génère du 3D à partir du 2D)
- Depuis **Fichier > Importer une molécule** : ouvre tout format pris en charge en nouvel onglet

### Styles de visualisation

- **Billes et tiges** — Sphères pour les atomes, cylindres pour les liaisons
- **Remplissage d'espace** — Grandes sphères aux rayons de van der Waals
- **Tiges** — Cylindres fins, petits chapeaux atomiques
- **Fil de fer** — Le plus rapide pour les grandes structures

### Schémas de couleurs

- **CPK** — Par élément (C=gris foncé, H=blanc, O=rouge, N=bleu, S=jaune, P=orange, etc.)
- **Uniforme** — Une seule couleur personnalisée pour tous les atomes
- **Chaîne** — Coloration par chaîne/résidu pour polymères et protéines

### Mesures

Utilisez la barre d'outils de gauche pour l'analyse quantitative :

- **Sélection (S)** — Cliquez sur les atomes pour mettre en évidence et inspecter
- **Distance (D)** — Cliquez sur 2 atomes, longueur de liaison en Å
- **Angle (A)** — Cliquez sur 3 atomes, angle de liaison en degrés
- **Dièdre (W)** — Cliquez sur 4 atomes, angle de torsion en degrés
- **Ajouter hydrogène (+)** — Cliquez sur un atome pour saturer la valence
- **Supprimer l'atome (×)** — Cliquez pour retirer
- **Élément/Fragments cycliques** — Construisez atome par atome

Les mesures apparaissent dans le panneau **Mesures** sous le plan (Outliner).

### Structures cristallines

Pour les fichiers CIF :

- Le contour de la **maille** est tracé automatiquement
- Le contrôle **Étendre** crée des super-mailles (1×1×1, 2×2×2, etc.)
- **Afficher les atomes de bordure** bascule les images périodiques
- **Afficher les axes de coordonnées** — X=rouge, Y=vert, Z=bleu
- Les atomes sont groupés dans le plan par site de **Wyckoff** (symétrie)

### Options d'affichage

- **Rayon des atomes / Rayon des liaisons** — Échelle des tailles visuelles
- **Fond transparent** — Pour la superposition/composition
- **Afficher les libellés atomiques** — Symboles d'éléments en 3D
- **Afficher les indices atomiques** — Numéros de série en 3D
- **Rotation** — Rotation automatique avec vitesse réglable

### Exportation

- **Exporter l'image** — PNG à résolution personnalisée avec fond transparent possible
- **Exporter le fichier** — Une seule boîte de dialogue pour la scène complète (.mlcl) ou les structures seules (PDB, CIF, XYZ, extXYZ, VASP, GEN, CFG ; l'export de structure nécessite le sidecar Python, ASE recommandé)

### Sidecar Python

Certaines fonctionnalités nécessitent le sidecar Python avec RDKit et ASE installés :
- Minimisation d'énergie 3D (RDKit ETKDGv3 + MMFF/UFF)
- Export de structure vers PDB/CIF/XYZ/VASP (ASE)
- Conversion de formats vectoriels (CairoSVG)

La barre d'état affiche « Python : connecté » lorsque le sidecar est disponible. S'il n'est pas connecté, l'optimisation 3D, l'export EPS/PDF vectoriel et l'export de structure basé sur ASE sont désactivés.

> **Windows** : le runtime Python n'est pas fourni avec l'installateur. Installez Python 3.9+ avec RDKit (voir Dépannage → Windows) pour que ces fonctionnalités fonctionnent.`,
  },
  'sketcher': {
    title: 'Éditeur de structures 2D',
    content: `## Dessin de structures chimiques

Le Sketcher (propulsé par Ketcher) est un éditeur de structures chimiques 2D complet.

### Outils de dessin (barre Ketcher)

- **Liaisons** — Simple, double, triple, aromatique, indifférenciée, coordinence, wedge haut/bas
- **Atomes** — Éléments rapides (C, N, O, S, F, Cl, Br, I, P) plus tableau périodique
- **Modèles** — Cycles courants (benzène, cyclohexane, cyclopentane, etc.)
- **Charges** — Positif, négatif, radical
- **Stéréochimie** — Liaisons wedge/hachure, stéréochimie améliorée
- **Réactions** — Flèche, signe plus, cartographie de réaction
- **Groupes R** — Marqueurs de substituants génériques
- **Texte** — Libellés atomiques et annotations

### Saisie SMILES

Le champ SMILES au-dessus de l'éditeur fonctionne dans les deux sens :

1. **Entrée** : collez une chaîne SMILES et cliquez sur **Charger** pour générer la structure
2. **Sortie** : le champ se met à jour lors du dessin, affichant le SMILES courant

Prend en charge la notation SMILES standard, y compris la stéréochimie (@, @@), les isotopes et les charges.

### Exportation

| Format | Usage |
|---|---|
| PNG | Image matricielle (fond transparent) |
| SVG | Graphique vectoriel éditable |
| PDF | Intégration dans un document |
| EPS | Figures LaTeX / publication |

### Intégration entre visualiseurs

- **→ Moleculer** — Envoie la structure 2D au visualiseur 3D. Le sidecar Python effectue l'empreinte 3D ETKDGv3 + l'optimisation par champ de force MMFF/UFF pour une géométrie réaliste.
- **→ Canvas** — Place la structure comme objet vectoriel lié. Les modifications dans le Sketcher mettent à jour la version Canvas automatiquement.

### Sélection multi-molécules

Lorsque votre dessin contient plusieurs fragments non connectés :
1. Utilisez l'outil **Sélection/Lasso** pour choisir un fragment
2. L'exportation n'envoie que le fragment sélectionné
3. Utile pour les schémas réactionnels avec plusieurs molécules sur un canevas

### Astuces

- Appuyez sur **Espace** pour l'outil sélection/lasso (raccourci personnalisé)
- Ketcher possède ses propres raccourcis pour les outils liaison/atome/modèle
- Utilisez l'annulation/rétablissement interne à Ketcher (et non celui de l'application) pour les modifications de dessin`,
  },
  'canvas': {
    title: 'Dessin sur Canvas',
    content: `## Illustration de qualité publication

Le visualiseur Canvas (Fabric.js) est un espace de dessin vectoriel pour créer des figures de publication.

### Outils de dessin

| Outil | Raccourci | Description |
|---|---|---|
| Sélection | V | Déplacer, redimensionner, pivoter les objets |
| Sélection directe | A | Éditer les points d'ancrage des chemins |
| Plume | P | Dessin de chemin à main levée |
| Ligne | — | Ligne droite entre deux points |
| Arc | — | Segment d'arc courbe |
| Rectangle | — | Rectangle à coins arrondis |
| Ellipse | — | Ellipse ou cercle |
| Flèche | — | Flèche à tête configurable |
| Polygone | — | Polygone régulier (3–12 côtés) |
| Étoile | — | Forme étoilée (3–12 pointes) |
| Texte | — | Ajouter du texte avec taille de police |
| Image | — | Importer PNG, JPEG, SVG |

### Propriétés des objets

Sélectionnez un objet pour éditer dans le panneau Propriétés :
- **Position** (X, Y) en pixels depuis l'origine de la page
- **Taille** (Largeur × Hauteur) en pixels
- **Angle** de rotation en degrés
- **Remplissage** couleur avec opacité
- **Contour** couleur avec largeur configurable
- **Rayon des coins** (rectangles uniquement)
- **Taille de police** (objets texte uniquement)

### Gestion des calques

Le panneau **Outliner** affiche les objets dans l'ordre z :

- **Glisser** les lignes pour réordonner (modifie l'empilement)
- **Icône œil** — Bascule la visibilité
- **Icône cadenas** — Empêche la sélection/déplacement accidentels
- **Double-clic sur le nom** — Renommer pour organisé
- **Grouper** (Cmd/Ctrl+G) — Combiner en une seule unité
- **Dégrouper** (Cmd/Ctrl+Shift+G) — Séparer

### Alignement et distribution

Sélectionnez plusieurs objets, puis utilisez les boutons de la barre d'outils :
- **Aligner** : Gauche, Centre, Droite, Haut, Milieu, Bas
- **Distribuer** : Espacer uniformément horizontalement ou verticalement
- **Bascule** « ⇲ Page » pour aligner par rapport à la page plutôt qu'entre eux

### Menu contextuel

Actions rapides pour les objets sélectionnés :
- Grouper / Dégrouper
- Retourner horizontalement / verticalement
- Premier plan / Arrière-plan / Avancer / Reculer
- Distribuer horizontalement / verticalement
- Dupliquer / Couper / Supprimer
- Tout sélectionner

### Configuration de page

Cliquez sur **Page** dans la barre d'état :

- **Préréglages revues** : Nature, Science, ACS, RSC, tailles personnalisées
- **Unité** : px, cm, mm
- **DPI** : Résolution d'export (72–600)
- **Largeur × Hauteur** : Dimensions personnalisées
- **Bleed** : Marge supplémentaire avec repères de coupe pour l'impression
- **Grille** : Bascule affichage, aimantation, pas de déplacement
- **Guides intelligents** : Indices d'alignement lors du déplacement

### Objets liés

Les objets provenant d'autres visualiseurs apparaissent avec une bordure bleue en pointillés :
- Structures du **Sketcher**
- Graphiques du **GraphViewer**
- Double-cliquez un objet lié pour ouvrir sa source
- Clic droit → **Mettre à jour** pour rafraîchir après modification de la source
- Clic droit → **Dissocier** pour rompre le lien

### Exportation

- **PNG** — Matriciel au DPI courant
- **SVG** — Vectoriel scalable, éditable dans Inkscape ou tout éditeur vectoriel
- **PDF** — Prêt pour l'impression avec bleed/repères de coupe
- **EPS** — Vectoriel compatible LaTeX (nécessite le sidecar Python)

Les bordures bleues liées sont automatiquement retirées lors de l'export.`,
  },
  'agent': {
    title: 'Agent',
    content: `## Assistance par IA

Le panneau Agent en bas de la fenêtre fournit un assistant intégré.

### Configuration

1. Ouvrez **Édition > Préférences > IA**
2. Configurez :
   - **Point de terminaison API** — Toute URL compatible OpenAI
   - **Clé API** — Votre clé d'authentification
   - **Modèle** — ex. gpt-4o-mini, gpt-4o, claude-3-opus (via proxy compatible)
   - **Température** — 0 = déterministe, 1 = créatif
   - **Jetons max** — Limite de longueur de réponse
3. Basculez vers l'onglet **Agent** du panneau inférieur

### Fournisseurs pris en charge

Tout point de terminaison compatible avec l'API OpenAI chat completions :
- **OpenAI** — api.openai.com
- **Ollama** (local) — http://localhost:11434/v1
- **LM Studio** (local) — http://localhost:1234/v1
- **Groq** — api.groq.com/openai/v1
- **Together AI** — api.together.xyz/v1
- **Proxys personnalisés** — Tout point de terminaison compatible

### Capacités

L'assistant est configuré comme expert en chimie. Il peut :
- Expliquer les structures et propriétés moléculaires
- Aider à analyser les données spectroscopiques et cristallographiques
- Suggérer des approches de traitement et d'analyse de données
- Déboguer et expliquer les formules DataViewer
- Recommander des types de visualisation pour vos données
- Répondre à des questions de chimie générales et avancées
- Générer des équations LaTeX
- Analyser les images que vous joignez (spectres, structures, graphiques) avec un modèle compatible vision

### Envoi d'images

- Cliquez sur le **bouton image** (＋) de la zone de saisie pour joindre une ou plusieurs images (captures, spectres, structures, graphiques).
- Les images sont réduites dans votre navigateur (côté le plus long ≤ 1568px, JPEG) avant l'envoi pour limiter l'usage de tokens.
- Fonctionne en mode discussion classique et en mode Agent.
- Nécessite un modèle compatible vision (ex. gpt-4o).

### Astuces d'utilisation

- **Entrée** envoie le message, **Maj+Entrée** insère un saut de ligne
- Les réponses sont diffusées en temps réel — vous pouvez lire pendant la génération
- Cliquez sur **Arrêter** pour interrompre une longue réponse
- Cliquez sur l'**icône corbeille** pour démarrer une nouvelle conversation
- L'historique de conversation est conservé pendant votre session

### Confidentialité et sécurité

- Les messages ne sont envoyés qu'à la pression d'Entrée/Envoyer
- La clé API est stockée localement dans le localStorage de votre navigateur
- Aucune donnée ne quitte votre machine tant que vous ne posez pas de question
- La clé API n'est envoyée qu'au point de terminaison que vous configurez
- L'historique de conversation n'est pas stocké entre les redémarrages`,
  },
  'preferences': {
    title: 'Préférences et plugins',
    content: `## Préférences

Ouvrez via **Édition > Préférences** (Cmd/Ctrl+,).

### Onglet Général

- **Thème** — Clair ou Sombre. Le mode sombre applique désormais une palette sombre unifiée à tous les modules — y compris l'éditeur de structures — si bien que les structures chimiques restent bien visibles sur un canevas sombre.
- **Langue** — 7 langues prises en charge : English, 简体中文, 繁體中文, Français, Español, 日本語, Dansk

### Onglet IA

Configurez la connexion API du Agent : URL du point de terminaison, clé API, nom du modèle, température (0–2) et jetons max (64–16384). Les changements prennent effet au prochain message.

### Onglet Plugins

Étendez ChemThisTry avec des modules tiers :

**Installation** : Cliquez sur **Installer un plugin…** pour sélectionner un fichier .js ou .mjs. Le module doit exporter l'un des deux :
- Export par défaut : \`{ id, name, activate }\`
- Ou exports nommés : \`activate\` avec \`id\`, \`name\` optionnels

**Gestion** : Basculez **Activé/Désactivé** pour activer ou désactiver. Cliquez sur **Désinstaller** pour retirer (les plugins intégrés ne peuvent pas être retirés).

**Persistance** : Les plugins installés et leur état d'activation sont enregistrés localement et restaurés entre les sessions. Les fichiers de plugin doivent rester à leur chemin d'origine — déplacer ou supprimer le fichier source provoquera l'échec du plugin au rechargement.

**Ce que peuvent faire les plugins** :
- Enregistrer des **commandes** (apparaissent dans la palette de commandes)
- Ajouter des **éléments de menu** au menu natif
- Créer de nouveaux **visualiseurs de type de document**
- Ajouter des **formats d'export** pour vecteurs et structures
- Accéder aux **données du projet**, **jeux de données** et **état de l'espace de travail**
- Utiliser le **pont IPC** pour les opérations sur le système de fichiers

Voir les définitions de types dans \`src/plugins/api.d.ts\` pour l'API complète.`,
  },
  'preferences-mobile': {
    title: 'Préférences',
    content: `## Préférences (mobile)

Sur téléphone, ouvrez les Préférences depuis le menu en haut à droite (l'icône en forme d'engrenage). Seuls quatre onglets sont disponibles :

- **Général** — Thème (Clair / Sombre / Système) et Langue (7 langues)
- **Graphiques** — Type de graphique par défaut, polices des axes et des étiquettes, palette par défaut, légende et grille par défaut
- **Export** — Format par défaut, DPI, marges, fond transparent, polices intégrées
- **À propos** — Version, licence et pile technique

Les onglets **IA**, **Plugins** et **Raccourcis clavier** sont réservés au bureau et n'apparaissent pas sur mobile.`,
  },
  'mobile-web': {
    title: 'Mobile et Web',
    content: `## ChemThisTry sur votre téléphone

L'application mobile est la même ChemThisTry compilée en page web statique — aucune installation requise. Ouvrez-la dans le navigateur de votre téléphone (sur le même Wi-Fi que votre ordinateur, ou via un lien hébergé).

### Ce qui diffère sur mobile
- L'écran d'accueil est ignoré — un **projet d'exemple** (Kinetics Example) se charge automatiquement pour que vous puissiez explorer chaque module immédiatement.
- La **boîte à outils** de gauche défile verticalement ; la **barre d'outils** du haut défile horizontalement — faites glisser pour tout atteindre sur un petit écran.
- Le **bouton document (?)** en haut à droite bascule l'ouverture et la fermeture de ce panneau d'aide.
- Les Préférences n'affichent que Général / Graphiques / Export / À propos (IA, Plugins et Raccourcis sont réservés au bureau).

### Fonctionnalités indisponibles dans la version web
La version web ne lance pas le sidecar Python natif, ces fonctionnalités sont donc indisponibles sur mobile :
- **Ajustement de courbes** (scipy) dans GraphViewer
- **Export de structure ASE** (PDB / CIF / XYZ / VASP) dans Moleculer
- Export **EPS / PDF vectoriel** (CairoSVG)

Tout le reste — tracé de données, structures chimiques 2D, visualisation moléculaire 3D et illustration vectorielle sur canvas — fonctionne comme sur le bureau.`,
  },
  'troubleshooting': {
    title: 'Dépannage',
    content: `## Problèmes courants

### Sidecar Python non connecté

La barre d'état affiche « Python : non connecté ». Cela signifie que le processus sidecar Python n'a pas démarré.

**Vérifiez** :
- Python 3.9+ est installé
- RDKit est installé
- Pour toutes les fonctionnalités, installez aussi : \`pip install ase scipy cairosvg\`
- Si Python est dans un emplacement non standard, définissez \`CHEMTHIS_PYTHON\` avec son chemin complet

### Windows : installation du sidecar Python

Sous Windows, l'application recherche \`python.exe\` (ou le lanceur \`py\`). La commande \`python3\` n'existe **pas** par défaut, donc la recherche la ignore.

1. Installez Python 3.9+ depuis python.org (cochez **Add Python to PATH** lors de l'installation).
2. Ouvrez un terminal et installez les paquets scientifiques :
   \`\`\`powershell
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   > Note : sous Windows, le paquet RDKit est publié sous le nom **\`rdkit-pypi\`**, et non \`rdkit\`.
3. Redémarrez ChemThisTry — la barre d'état devrait afficher « Python : connecté ».

**Code de sortie 9009 (« le système ne trouve pas le fichier spécifié »)**
Cela signifie que l'application n'a trouvé aucun interpréteur Python. Indiquez-le explicitement :
- Définissez \`CHEMTHIS_PYTHON\` avec le chemin complet de votre \`python.exe\` (ex. \`C:\\Users\\You\\AppData\\Local\\Programs\\Python\\Python311\\python.exe\`) puis relancez ; ou
- Recompilez l'application — les versions récentes détectent automatiquement \`python\` / \`py\` sous Windows.

L'installateur Windows n'inclut **pas** de runtime Python, vous devez donc installer Python vous-même pour que l'optimisation 3D, l'export de structure ASE et l'export EPS/PDF vectoriel fonctionnent.

### Linux : installation du sidecar Python

Sous Linux, l'application utilise la commande \`python3\` (standard sur la plupart des distributions ; les systèmes de type Arch peuvent ne l'exposer que sous le nom \`python\`). Contrairement à Windows, nous ne distribuons **pas** de runtime Python intégré, il doit donc être présent sur le système.

1. Vérifiez que Python 3.9+ est installé : \`python3 --version\`.
2. Installez les paquets scientifiques — soit via pip :
   \`\`\`bash
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   soit, sur Debian/Ubuntu, plus simplement via apt :
   \`\`\`bash
   sudo apt install python3-rdkit python3-scipy
   pip install cairosvg   # (cairosvg n'est pas toujours packagé)
   \`\`\`
   > Note : sur pip, le paquet RDKit est publié sous le nom **\`rdkit-pypi\`**, et non \`rdkit\`.
3. Redémarrez ChemThisTry — la barre d'état devrait afficher « Python : connecté ».

Si le sidecar ne démarre toujours pas, définissez \`CHEMTHIS_PYTHON\` avec le chemin complet de votre interpréteur (ex. \`/usr/bin/python3\` ou le \`python\` d'un environnement conda) puis relancez.

### Export de molécule impossible

L'export de structure basé sur ASE (PDB, CIF, XYZ, VASP) nécessite le paquet Python \`ase\`. Installez : \`pip install ase\`

### Performances du Canvas

Les grands canevas avec de nombreux objets peuvent être lents :
- Masquez les objets que vous n'éditez pas (icône œil dans l'Outliner)
- Groupez les objets liés pour réduire la charge DOM
- Réduisez le DPI du canevas si vous n'avez pas besoin de haute résolution pendant l'édition

### Le graphique n'affiche pas les données

Causes courantes :
- Les colonnes X ou Y contiennent des valeurs non numériques
- Toutes les valeurs Y sont identiques (plage nulle pour la mise à l'échelle auto)
- Échelle logarithmique avec zéros ou valeurs négatives
- Le type de graphique n'est pas compatible avec vos données (ex. camembert nécessite des données catégorielles)

### Erreurs de colonne formule

- Les noms de colonnes avec espaces ou caractères spéciaux doivent être entre guillemets : \`"My Column" * 2\`
- Vérifiez l'orthographe des noms de fonction (\`sin\` et non \`sine\`)
- La division par zéro produit des cellules NaN
- Référencez des colonnes inexistantes (l'ordre compte — la colonne référencée doit être à gauche)

### Ketcher ne se charge pas

Si le Sketcher affiche indéfiniment « Loading Ketcher editor… » :
- Attendez jusqu'à 15 secondes — Ketcher télécharge ~28 Mo de ressources au premier chargement
- Vérifiez votre connexion internet (premier chargement uniquement)
- Videz le cache du navigateur/Electron et rechargez

### Le fichier de projet ne s'ouvre pas

- Les fichiers .ctt de versions beaucoup plus anciennes peuvent être incompatibles
- Fichiers corrompus : essayez de les ouvrir avec un navigateur SQLite pour inspecter
- Les très grands fichiers peuvent prendre plus de temps à charger — attendez l'indicateur de progression`,
  },
  'article': {
    title: 'Rédacteur d\'articles',
    content: `## Rédacteur d'articles

Créez des documents structurés — rapports de labo, articles, notes — combinant texte vivant et figures intégrées.

### Création et organisation

- **Nouvel article** : + → Article dans l'explorateur de projet, ou depuis l'écran d'accueil.
- Les articles vivent dans le projet comme tout autre document ; organisez-les en dossiers et réordonnez-les librement.
- **Liens wiki** : tapez [[ suivi d'un nom de document pour lier un autre document du même projet. Renommer un document réécrit automatiquement les liens qui le ciblent.

### Rédaction

- Édition Markdown complète : titres, gras / italique / souligné / barré, code en ligne, blocs de code, citations, listes à puces / numérotées / de tâches, et ==surlignage==.
- **Tableaux** : insérez un squelette de tableau avec Cmd/Ctrl+T.
- **Maths** : saisissez des expressions LaTeX en ligne avec Alt+= — rendu par le même moteur que le reste de l'application.
- **Sauts de page** : Cmd/Ctrl+Enter commence une nouvelle page (pratique pour l'impression / PDF).
- **Images** : collez ou glissez des images ; définissez la largeur d'affichage via le slot title de l'image, ex. w=480.

### Référencer des figures

Les feuilles, graphiques, structures, molécules et canevas créés dans le même projet peuvent être intégrés dans un article et restent liés à leur source. Voir la section d'aide de chaque module.

### Export

- Export vers Word (.docx) avec mise en forme bibliographique, ou impression en PDF.
- Les options de mise en page (marges, polices, interligne) se règlent dans la fenêtre d'export.

### Raccourcis

Voir Raccourcis clavier → Article : titres Mod-Shift-1…6, lien Mod-K, maths Alt+=, saut de page Mod-Enter, et copier / coller Markdown avec Mod-Shift-C / V.`,
  },
  'flow': {
    title: 'Éditeur de flux',
    content: `## Éditeur de flux

Un éditeur de diagrammes pour workflows, pipelines et processus — des boîtes (nœuds) reliées par des lignes (arêtes) routées automatiquement.

### Construire un diagramme

- **Nouveau flux** : + → Flux dans l'explorateur de projet.
- Double-cliquez le canevas pour créer un nœud ; glissez depuis l'ancre d'un bord vers un autre nœud pour les relier.
- Les connexions sont **orthogonales** (angles droits) avec des ancres sur les quatre côtés de chaque nœud — commencez le glissement près d'un côté pour choisir cette ancre.
- Sélectionnez un nœud ou une arête pour éditer son libellé, sa couleur et son style dans le panneau de propriétés.

### Organiser

- **Panneau Outliner** : arbre de tous les nœuds et groupes — sélectionnez, réordonnez, regroupez sans rien glisser sur le canevas.
- Multi-sélection par rectangle ou Shift+clic, puis actions **aligner / distribuer / retourner**.
- **Premier plan / arrière-plan** et collage sur place gardent les diagrammes superposés lisibles.

### Outils d'édition

- Copier / coller / dupliquer, annuler / rétablir, supprimer — tout est standard.
- Glissez les nœuds pour les déplacer ; le routage se met à jour en direct.
- Zoom et déplacement par gestes habituels ; voir Raccourcis clavier → Flux.

### Raccourcis

Voir Raccourcis clavier → Flux : alignement (L / R / T / B / M / C), retournements (H / V), copier / coller, ordre de superposition et plus.`,
  },
  'agent-bridge': {
    title: 'Accès des agents externes',
    content: `## Accès des agents externes

Permet aux agents de cette machine (assistants IA compatibles MCP) de lire et modifier le projet ouvert — créer des feuilles, tracer des graphiques, exécuter du Python, dessiner des structures — pendant que vous regardez l'application se mettre à jour en direct.

### Activation

1. Ouvrez Édition > Préférences > Général.
2. Activez **Autoriser les agents externes (MCP)**.
3. Optionnel : activez **Mode lecture seule des agents** pour n'autoriser que les outils de lecture.

Le pont écoute sur 127.0.0.1 sur un port aléatoire et publie un fichier de découverte protégé par jeton. Désactivé par défaut ; accessible uniquement depuis cette machine.

### Connecter un agent

Dans la configuration MCP (JSON) de l'agent, pointez vers le proxy stdio fourni avec l'application :

- {"command": "node", "args": ["/path/to/ChemThisTry/mcp/stdio.mjs"]}

Remplacez /path/to/ChemThisTry par votre emplacement d'installation. L'application doit rester ouverte pendant que l'agent travaille ; sinon il reçoit une erreur claire « non joignable » avec les instructions.

### Ce que les agents peuvent faire

- **Feuilles** — créer des feuilles, ajouter des colonnes, écrire des cellules, importer des données.
- **Graphiques** — créer des graphiques depuis les feuilles, ajuster des courbes, retoucher le style.
- **Structures & molécules** — ajouter des structures depuis du texte SMILES / MOL, les relire.
- **Canevas, articles, flux** — créer des documents et inspecter leur contenu.
- **Python** — exécuter du code dans le runtime Python de l'application (numpy, scipy, pandas, matplotlib inclus). Le helper graph() transforme un DataFrame en graphique ; les figures matplotlib capturées reviennent en images.

### Mode lecture seule

- Seuls les outils de lecture sont autorisés (list / get / describe / read / open).
- Toute modification — y compris l'exécution de Python — est refusée avec une erreur claire. Utile quand un agent doit analyser sans toucher aux données.
- Effet immédiat, sans redémarrage.

### Sécurité

- Désactivé par défaut ; activation explicite requise dans les préférences.
- Connexion locale uniquement avec jeton Bearer ; fichier de découverte lisible par votre utilisateur seul.
- Chaque modification d'agent allume l'indicateur « non enregistré » — l'application propose de sauvegarder à la fermeture, aucune édition d'agent n'est perdue en silence.`,
  },
}
