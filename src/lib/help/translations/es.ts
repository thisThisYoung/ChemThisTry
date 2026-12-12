// Español (Spanish) — documentación de ayuda integrada en la aplicación.
// Clave por id de sección (e id de subsección). Se conserva la estructura Markdown;
// solo se traduce el texto en lenguaje natural. Los nombres propios
// (Ketcher, 3Dmol.js, RDKit, CIF, PDB, SMILES, etc.) se mantienen en inglés.

export const esHelp: Record<string, { title?: string; content?: string }> = {
  'getting-started': {
    title: 'Primeros pasos',
    content: `## Bienvenido a ChemThisTry

ChemThisTry es una aplicación multiplataforma de gráficos científicos y modelado molecular. Combina análisis de datos, gráficos 2D/3D, dibujo de estructuras químicas, visualización molecular 3D e ilustración de calidad de publicación, todo en un mismo espacio de trabajo.

### Los cinco tipos de documentos

Use la barra de herramientas superior para crear nuevos documentos:

- **Sheet** — Entrada y análisis de datos tabulares (como Excel)
- **Graph** — Gráficos científicos 2D y 3D a partir de sus datos
- **Sketch** — Dibujo de estructuras químicas 2D (con Ketcher)
- **Molecule** — Visualización molecular 3D (con 3Dmol.js)
- **Canvas** — Ilustración vectorial de calidad de publicación (con Fabric.js)

### Ejemplo de flujo de trabajo rápido

Un flujo de trabajo típico, de los datos sin procesar a la figura de publicación:

1. Cree una **Sheet** e importe sus datos CSV
2. Use la consola de trazado (Plot Console) para crear un **Graph** con el tipo de gráfico adecuado
3. Ajuste ejes, etiquetas y ajuste de curvas
4. Exporte el gráfico al **Canvas** para el diseño final
5. Dibuje estructuras moleculares en el **Sketcher** y envíelas a **Molecule** para la vista 3D
6. Combine gráfico + estructura en el Canvas, añada etiquetas y exporte como PDF

### Disposición del espacio de trabajo

- **Barra superior** — Crear documentos, deshacer/rehacer, abrir/guardar, cambiar tema
- **Área principal** — Paneles con pestañas (divididos con Cmd/Ctrl+\\)
- **Panel derecho** — Propiedades y esquema (Outliner) según el contexto
- **Panel inferior** — Consola (pestañas Terminal + Agente)
- **Barra de estado** — Nombre del proyecto, nº de documentos, estado de Python, estado de guardado`,
  },
  'keyboard-shortcuts': {
    title: 'Atajos de teclado',
    content: `### Global
| Atajo | Acción |
|---|---|
| Cmd/Ctrl+S | Guardar proyecto |
| Cmd/Ctrl+Shift+S | Guardar como… |
| Cmd/Ctrl+O | Abrir proyecto |
| Cmd/Ctrl+W | Cerrar pestaña |
| Cmd/Ctrl+Z | Deshacer |
| Cmd/Ctrl+Shift+Z | Rehacer |
| Cmd/Ctrl+Shift+P | Paleta de comandos |
| Cmd/Ctrl+\ | Dividir panel |
| Cmd/Ctrl+, | Preferencias |
| Shift+Tab | Abrir el cambiador de documentos (miniaturas) y alternar entre paneles |
| F1 | Abrir la documentación |

### Hoja (DataViewer)
| Atajo | Acción |
|---|---|
| Flechas | Mover la celda enfocada; desde el cuerpo, ↑/↓ sube también a las bandas de cabecera Título / Unidad / Etiqueta |
| Escribir un carácter | Empezar a editar la celda seleccionada (escribir para editar) |
| Enter / F2 | Editar la celda actual; confirmar el cambio |
| Tab | Ir a la celda siguiente |
| Doble clic | Editar la celda |
| Cmd/Ctrl+C / X | Copiar / cortar la selección |
| Cmd/Ctrl+V | Pegar |
| Cmd/Ctrl+F | Buscar |
| Cmd/Ctrl+H | Reemplazar |
| Enter / Shift+Enter (panel de búsqueda) | Coincidencia siguiente / anterior |
| Escape | Cerrar menús y el panel de búsqueda; salir de la edición |
| Supr / Retroceso | Eliminar las filas de la selección rectangular (estilo Excel, con confirmación) |

### Gráfico (GraphViewer)
| Atajo | Acción |
|---|---|
| Cmd/Ctrl+E | Exportar el gráfico como PNG |
| Shift+A | Abrir el menú «Añadir forma» en el cursor |
| Supr / Retroceso | Eliminar la forma o anotación seleccionada |
| Escape | Limpiar la selección |
| Forma de texto seleccionada: Cmd/Ctrl+B / I / U | Negrita / cursiva / subrayado |
| Cmd/Ctrl+= / Shift+= | Subíndice / superíndice |
| Cmd/Ctrl+L / E / R | Alinear el texto a la izquierda / centro / derecha |

### Sketcher
| Atajo | Acción |
|---|---|
| Shift+A | Abrir la rueda radial de herramientas en el cursor |
| Espacio | Seleccionar la última molécula manipulada (pulsar de nuevo para limpiar) |
| Escape | Deseleccionar y volver a la herramienta de selección rectangular (si hay un menú de herramientas abierto, primero lo cierra) |
| Edición de etiqueta de átomo: Cmd/Ctrl+= / Shift+= | Subíndice / superíndice |
| Cmd/Ctrl+Z / Y (Ketcher) | Deshacer / rehacer |

Las demás teclas de herramienta las aporta el editor químico integrado (Ketcher).

### Lienzo (Canvas)
| Atajo | Acción |
|---|---|
| V / A / H | Selección / selección directa / paneo |
| P / C / S / I | Pluma / recorte / pluma de curvatura / cuentagotas |
| Enter (pluma / curvatura) | Terminar el trazado |
| Shift+A | Abrir el menú Añadir en el cursor; con el menú Añadir en modo texto abierto, R E A P S L C T colocan esa primitiva en el cursor |
| Shift+D | Duplicar la selección |
| Supr / Retroceso | Eliminar los objetos seleccionados |
| Flechas | Mover finamente el objeto seleccionado |
| Cmd/Ctrl+D | Duplicar |
| Cmd/Ctrl+G / Shift+G | Agrupar / desagrupar |
| Cmd/Ctrl+A | Seleccionar todo |
| Cmd/Ctrl+E | Exportar como PNG (si no hay texto seleccionado) |
| Cmd/Ctrl+0 | Restablecer el zoom al 100 % |
| Cmd/Ctrl+= / - | Acercar / alejar |
| Cmd/Ctrl+] (Shift+] ) | Traer adelante (al frente) |
| Cmd/Ctrl+[ (Shift+[ ) | Enviar atrás (al fondo) |
| Cmd/Ctrl+Shift+Flechas | Alinear al borde (← izq., → der., ↑ arriba, ↓ abajo) |
| Cmd/Ctrl+Shift+L / R / T / B | Alinear izquierda / derecha / arriba / abajo |
| Cmd/Ctrl+Shift+M / C | Centrar horizontal / verticalmente |
| Cmd/Ctrl+Shift+H / V | Voltear horizontal / verticalmente |
| Cmd/Ctrl+Shift+J | Distribuir verticalmente |
| Cmd/Ctrl+Alt+H / V | Distribuir horizontal / verticalmente |
| Texto seleccionado: Cmd/Ctrl+B / I / U | Negrita / cursiva / subrayado |
| Cmd/Ctrl+= / Shift+= | Subíndice / superíndice |
| Cmd/Ctrl+L / E / R | Alinear el texto a la izquierda / centro / derecha |

### Artículo
| Atajo | Acción |
|---|---|
| Cmd/Ctrl+Shift+1…6 | Título de nivel 1–6 |
| Cmd/Ctrl+Shift+7 / 8 / 9 | Lista con viñetas / numerada / de tareas |
| Cmd/Ctrl+B / I / U / D | Negrita / cursiva / subrayado / tachado |
| Cmd/Ctrl+\` | Código en línea |
| Cmd/Ctrl+Shift+H | Resaltado (==) |
| Cmd/Ctrl+= / Shift+= | Subíndice / superíndice |
| Cmd/Ctrl+> | Cita en bloque |
| Cmd/Ctrl+Shift+\` | Bloque de código |
| Cmd/Ctrl+T | Insertar un esqueleto de tabla |
| Cmd/Ctrl+Enter | Salto de página manual (---) |
| Cmd/Ctrl+K | Insertar un enlace |
| Alt+= | Insertar un bloque matemático |
| Cmd/Ctrl+Shift+C / V | Copiar / pegar como Markdown |
| Cmd/Ctrl+Z / Y | Deshacer / rehacer |

### Flow
| Atajo | Acción |
|---|---|
| Cmd/Ctrl+Shift+L / R / T / B | Alinear izquierda / derecha / arriba / abajo |
| Cmd/Ctrl+Shift+M / C | Centrar horizontal / verticalmente |
| Cmd/Ctrl+Shift+H / V | Voltear horizontal / verticalmente |
| Cmd/Ctrl+Shift+J | Distribuir verticalmente |
| Cmd/Ctrl+Alt+H / V | Distribuir horizontal / verticalmente |
| Cmd/Ctrl+Z / Shift+Z / Y | Deshacer / rehacer / rehacer |
| Cmd/Ctrl+D | Duplicar la selección |
| Cmd/Ctrl+C / V | Copiar / pegar |
| Cmd/Ctrl+F | Pegar al frente |
| Cmd/Ctrl+B | Pegar al fondo |
| Escape | Cancelar la conexión; cerrar menús |`,
  },
  'project-files': {
    title: 'Archivos de proyecto',
    content: `### Formato de proyecto .ctt

Los proyectos se guardan como archivos **.ctt**, bases de datos SQLite que contienen todos tus documentos, conjuntos de datos, configuraciones de gráficos, estructuras moleculares y objetos del lienzo. Esto significa:

- todos los datos caben en un único archivo portátil;
- guardar y abrir es rápido incluso en proyectos grandes;
- el formato es autosuficiente: sin dependencias externas.

### Autoguardado

La aplicación guarda automáticamente cuando hay cambios. Cuando todo está persistido, la barra de estado muestra «● Guardado». También puedes guardar manualmente con **Archivo > Guardar**.

### Compatibilidad de versiones

El formato .ctt incluye una versión de esquema. Las versiones futuras de ChemThisTry migrarán automáticamente los archivos de proyecto antiguos. La compatibilidad hacia atrás no está garantizada: conserva siempre copias de seguridad.

### Tamaño de archivo

Los proyectos típicos van de unos cientos de KB a varios MB. Conjuntos de datos muy grandes (100 000 filas o más) o exportaciones de lienzo de alta resolución pueden aumentar el tamaño. El motor SQLite maneja grandes volúmenes de datos con eficiencia.

### Compartir proyectos

Los archivos .ctt son autosuficientes: envía el archivo a un colega y podrá abrirlo con cualquier instalación de ChemThisTry. Las imágenes incrustadas en el lienzo se almacenan en línea (inline); los enlaces a imágenes externas no están admitidos.

### Comportamiento del explorador de proyectos

- Tras crear o importar un documento, el explorador de proyectos lo selecciona automáticamente (despliega su carpeta padre y hace scroll hasta él).
- Los nombres de documentos y carpetas se depuran al renombrar: caracteres como / \\ : * ? " < > | y los caracteres de control se eliminan para que los nombres sean válidos en todas las plataformas.`,
  },

  'sheets': {
    title: 'Hojas y datos',
    content: `## Trabajar con datos

El visualizador Sheet es una potente hoja de cálculo para datos científicos. Cada columna tiene tres filas de cabecera:

- **T (Título)** — Nombre de la columna (p. ej. « Concentration »)
- **U (Unidad)** — Unidad de medida (p. ej. « mol/L »)
- **L (Etiqueta)** — Etiqueta descriptiva larga para gráficos (p. ej. « Substrate Concentration »)

Haga doble clic en cualquier campo de cabecera para editarlo. El conmutador T/Σ alterna entre texto plano y renderizado LaTeX.

### Importar datos

1. Haga clic en **Importar datos** en la barra de herramientas
2. Pegue o seleccione un archivo — formatos admitidos: CSV, TSV o texto con delimitador personalizado
3. Elija el delimitador (coma, tabulación, punto y coma, espacio, barra vertical o carácter único personalizado)
4. Indique los números de fila que contienen títulos, unidades y etiquetas (0 = ninguno)
5. Ajuste **Omitir primeras N filas** para ignorar comentarios de cabecera
6. La vista previa se actualiza en vivo — verifique que sus datos son correctos
7. Haga clic en **Importar** para cargarlos en la hoja

### Añadir y gestionar columnas

- **Añadir columna** — Añade una nueva columna vacía
- **Añadir columnas** — Introduzca una cantidad para añadir varias a la vez
- **Añadir fila / filas** — Extiende el conjunto de datos verticalmente
- **Columna fórmula** — Crea una columna derivada a partir de expresiones matemáticas
- **Estadísticas** — Ve y copia estadísticos resumen de todas las columnas numéricas

### Sintaxis de fórmulas

Referencie columnas por su nombre. Funciones disponibles: \`sin\`, \`cos\`, \`sqrt\`, \`log\`, \`ln\`, \`exp\`, \`mean\`, \`sum\`, \`abs\`, \`if\`, \`min\`, \`max\`. Operadores estándar: +, -, *, /, ^.

Los nombres de columna con espacios o caracteres especiales deben ir entre comillas en las fórmulas: \`"Column A" * 2\`.

\`\`\`
# Ejemplos:
A * 2 + B
sin(A) * exp(-B)
sqrt(A^2 + B^2)
mean("Time (s)", "Rate")
if(A > 0, A, 0)
ln(Concentration / Initial)
\`\`\`

### Estadísticas por columna

Haga clic en **Estadísticas** para todas las columnas numéricas: conteo, media, DE, EE, RSD%, mínimo, máximo, mediana. Haga clic en **Copiar CSV** para copiar los resultados al portapapeles.

### Sugerencias de datos

- Los nombres de columna que empiezan por « # » o « // » en los archivos de datos se tratan como comentarios
- Las filas vacías se omiten automáticamente
- Las celdas no numéricas en columnas numéricas se tratan como faltantes (NaN)
- Use la columna fórmula para conversiones de unidades, normalización o magnitudes derivadas`,
  },
  'graphing': {
    title: 'Creación de gráficos',
    content: `## Crear gráficos

La **consola de trazado** (icono de gráfico) en la barra de herramientas del DataViewer crea gráficos de calidad de publicación a partir de los datos de su hoja.

### Configuración básica

1. Abra una **Sheet** con datos
2. Haga clic en el icono de gráfico → la consola de trazado se abre en el panel derecho
3. Seleccione el **Tipo de gráfico** (2D o 3D)
4. Elija la columna del **eje X** (variable independiente)
5. Seleccione una o más columnas del **eje Y** (variables dependientes)
6. Haga clic en **Trazar ▸ Graph** para generar

### Tipos de gráficos

#### Gráficos 2D
| Tipo | Ideal para |
|---|---|
| Dispersión | Puntos de datos individuales |
| Línea | Tendencias continuas |
| Dispersión+Línea | Puntos con líneas de unión |
| Escalón | Datos por pasos (p. ej. valoración) |
| Barras / Barras apiladas | Comparación categórica |
| Área / Área apilada | Cantidades acumuladas |
| Histograma | Distribución de frecuencias |
| Diagrama de caja | Resumen estadístico con valores atípicos |
| Barra de error | Datos con incertidumbre |
| Pastel / Embudo | Composición proporcional |
| Burbujas | Relaciones de tres variables |
| Barras (categórico) | Media ± error agrupada por categoría |

#### Gráficos 3D
| Tipo | Ideal para |
|---|---|
| Dispersión 3D | Nube de puntos de tres variables |
| Superficie | Superficies tipo mapa de altura |
| Mapa de calor | Matriz 2D con mapa de color |

### Configuración de ejes

- **Escala logarítmica** — Para datos exponenciales (todos los valores deben ser > 0)
- **Doble eje Y** — Asigne cada serie al eje izquierdo o derecho (conmutador I/D)
- **Barras de error** — Seleccione una columna con los valores de error de cada serie
- **Rango de ejes** — Defina mín/máx manual o deje en blanco para ajuste automático

### Ajuste de curvas

Haga clic en **Ajuste** para ajustar modelos matemáticos con el sidecar Python (scipy). Modelos disponibles:

- **Lineal** — y = ax + b (pendiente/ordenada opcionalmente fijas)
- **Polinómico** — y = a + bx + cx² + … (elija orden)
- **Exponencial** — y = a·exp(bx) (decrecimiento o crecimiento)
- **Gaussiano** — y = a·exp(-((x-b)/c)²) (ajuste de pico)
- **Lorentziano** — y = a/((x-b)² + c)
- **Personalizado** — Cualquier expresión numpy con x y p0, p1, p2…

Las curvas ajustadas se superponen al gráfico y se guardan con el proyecto. Haga clic en **Borrar ajuste** para eliminarlas.

### Panel de propiedades del gráfico

Ajuste el aspecto en el panel derecho:
- **Título**: título del gráfico con conmutador mostrar/ocultar
- **Etiquetas de ejes X/Y/Z**: texto descriptivo de los ejes
- **Leyenda**: conmutador de visibilidad
- **Cuadrícula**: conmutador de líneas de cuadrícula
- **Tamaño del lienzo** y **Posición**: controlan las dimensiones de la figura
- **Tamaño de trazado**: controla el área de datos dentro de la figura
- **Apariencia de series**: color, forma de marcador, estilo de línea, grosor y sustitución de tipo por serie
- **Desplazamiento Y de series**: desplaza una serie individual hacia arriba o abajo a lo largo del eje Y (en unidades de eje) para separar visualmente curvas superpuestas sin alterar los datos subyacentes`,
  },
  'molecule': {
    title: 'Visualizador molecular',
    content: `## Visualización molecular 3D

El visualizador Molecule (3Dmol.js) renderiza estructuras moleculares y cristalinas en 3D.

### Formatos admitidos

| Formato | Origen | Notas |
|---|---|---|
| CIF | Cristalografía | Celda unidad + expansión por simetría |
| PDB | Protein Data Bank | Macromoléculas biológicas |
| XYZ | Computacional | Coordenadas atómicas simples |
| MOL / SDF | Química | Moléculas pequeñas con enlaces |
| .mlcl | ChemThisTry | Escena + estructura + vista |

### Abrir estructuras

- Haga clic en **Abrir** → diálogo de archivo (CIF/PDB/XYZ/MOL/SDF/.mlcl)
- Arrastre y suelte un archivo sobre el visualizador
- Desde el **Sketcher**: Exportar → Moleculer (genera 3D a partir de 2D)
- Desde **Archivo > Importar molécula**: abre cualquier formato admitido en una nueva pestaña

### Estilos de visualización

- **Bolas y varillas** — Esferas para átomos, cilindros para enlaces
- **Espacio relleno** — Grandes esferas en radios de van der Waals
- **Varillas** — Cilindros finos, casquetes atómicos pequeños
- **Líneas** — Alambre (renderizado más rápido para grandes estructuras)

### Esquemas de color

- **CPK** — Por elemento (C=gris oscuro, H=blanco, O=rojo, N=azul, S=amarillo, P=naranja, etc.)
- **Uniforme** — Un solo color personalizado para todos los átomos
- **Cadena** — Coloreado por cadena/residuo para polímeros y proteínas

### Medidas

Use la barra de herramientas izquierda para análisis cuantitativo:

- **Seleccionar (S)** — Haga clic en átomos para resaltar e inspeccionar
- **Distancia (D)** — Haga clic en 2 átomos, longitud de enlace en Å
- **Ángulo (A)** — Haga clic en 3 átomos, ángulo de enlace en grados
- **Diédrico (W)** — Haga clic en 4 átomos, ángulo de torsión en grados
- **Añadir hidrógeno (+)** — Haga clic en un átomo para saturar valencia
- **Eliminar átomo (×)** — Haga clic para quitar
- **Elemento/Fragmentos de anillo** — Construya estructuras átomo a átomo

Las medidas aparecen en el panel **Medidas** bajo el esquema (Outliner).

### Estructuras cristalinas

Para archivos CIF:

- El contorno de la **celda unidad** se dibuja automáticamente
- El control **Expandir** crea supertceldas (1×1×1, 2×2×2, etc.)
- **Mostrar átomos de borde** conmuta imágenes periódicas
- **Mostrar ejes de coordenadas** — X=rojo, Y=verde, Z=azul
- Los átomos se agrupan en el esquema por sitio de **Wyckoff** (simetría)

### Opciones de visualización

- **Radio de átomo / Radio de enlace** — Escala tamaños visuales
- **Fondo transparente** — Para superposición/composición
- **Mostrar etiquetas atómicas** — Símbolos de elemento en 3D
- **Mostrar índices atómicos** — Números de serie en 3D
- **Giro** — Rotación automática con velocidad ajustable

### Exportar

- **Exportar imagen** — PNG a resolución personalizada con fondo transparente opcional
- **Exportar archivo** — Un solo diálogo para toda la escena (.mlcl) o estructuras puras (PDB, CIF, XYZ, extXYZ, VASP, GEN, CFG; exportar estructuras requiere el sidecar Python, ASE recomendado)

### Sidecar Python

Algunas funciones requieren el sidecar Python con RDKit y ASE instalados:
- Minimización de energía 3D (RDKit ETKDGv3 + MMFF/UFF)
- Exportación de estructura a PDB/CIF/XYZ/VASP (ASE)
- Conversión de formatos vectoriales (CairoSVG)

La barra de estado muestra « Python: conectado » cuando el sidecar está disponible. Si no está conectado, la optimización 3D, la exportación EPS/PDF vectorial y la exportación de estructura basada en ASE se desactivan.

> **Windows**: el runtime de Python no se incluye con el instalador. Instale Python 3.9+ con RDKit (véase Solución de problemas → Windows) para que estas funciones funcionen.`,
  },
  'sketcher': {
    title: 'Editor de estructuras 2D',
    content: `## Dibujo de estructuras químicas

El Sketcher (con Ketcher) es un editor de estructuras químicas 2D completo.

### Herramientas de dibujo (barra Ketcher)

- **Enlaces** — Simple, doble, triple, aromático, cualquiera, coordinación, cuña arriba/abajo
- **Átomos** — Elementos rápidos (C, N, O, S, F, Cl, Br, I, P) más tabla periódica
- **Plantillas** — Anillos comunes (benceno, ciclohexano, ciclopentano, etc.)
- **Cargas** — Positivo, negativo, radical
- **Estereoquímica** — Enlaces cuña/raya, estereoquímica mejorada
- **Reacciones** — Flecha, signo más, mapeo de reacción
- **Grupos R** — Marcadores de sustituyentes genéricos
- **Texto** — Etiquetas atómicas y anotaciones

### Entrada SMILES

El campo SMILES sobre el editor funciona en ambos sentidos:

1. **Entrada**: pegue una cadena SMILES y haga clic en **Cargar** para generar la estructura
2. **Salida**: el campo se actualiza al dibujar, mostrando el SMILES actual

Admite la notación SMILES estándar, incluyendo estereoquímica (@, @@), isótopos y cargas.

### Exportar

| Formato | Uso |
|---|---|
| PNG | Imagen de trama (fondo transparente) |
| SVG | Gráfico vectorial editable |
| PDF | Inserción en documento |
| EPS | Figuras LaTeX / publicación |

### Integración entre visualizadores

- **→ Moleculer** — Envía la estructura 2D al visualizador 3D. El sidecar Python realiza la inserción 3D ETKDGv3 + optimización de campo de fuerza MMFF/UFF para una geometría realista.
- **→ Canvas** — Coloca la estructura como objeto vectorial vinculado. Los cambios en el Sketcher actualizan la versión del Canvas automáticamente.

### Selección multi-molécula

Cuando su dibujo contiene varios fragmentos desconectados:
1. Use la herramienta **Selección/Lazo** para elegir un fragmento
2. La exportación envía solo el fragmento seleccionado
3. Útil para esquemas de reacción con varias moléculas en un lienzo

### Sugerencias

- Pulse **Espacio** para la herramienta selección/lazo (atajo personalizado)
- Ketcher tiene sus propios atajos para herramientas de enlace/átomo/plantilla
- Use el deshacer/rehacer interno de Ketcher (no el de la aplicación) para cambios de dibujo`,
  },
  'canvas': {
    title: 'Dibujo en Canvas',
    content: `## Ilustración de calidad de publicación

El visualizador Canvas (Fabric.js) es un espacio de dibujo vectorial para crear figuras de publicación.

### Herramientas de dibujo

| Herramienta | Atajo | Descripción |
|---|---|---|
| Selección | V | Mover, redimensionar, rotar objetos |
| Selección directa | A | Editar puntos de ancla de trazados |
| Pluma | P | Dibujo de trazados a mano alzada |
| Línea | — | Línea recta entre dos puntos |
| Arco | — | Segmento de arco curvado |
| Rectángulo | — | Rectángulo con esquinas redondeadas |
| Elipse | — | Elipse o círculo |
| Flecha | — | Flecha con punta configurable |
| Polígono | — | Polígono regular (3–12 lados) |
| Estrella | — | Forma de estrella (3–12 puntas) |
| Texto | — | Añadir texto con tamaño de fuente |
| Imagen | — | Importar PNG, JPEG, SVG |

### Propiedades de objeto

Seleccione cualquier objeto para editar en el panel Propiedades:
- **Posición** (X, Y) en píxeles desde el origen de página
- **Tamaño** (Ancho × Alto) en píxeles
- **Ángulo** de rotación en grados
- **Relleno** color con opacidad
- **Trazo** color con grosor configurable
- **Radio de esquina** (solo rectángulos)
- **Tamaño de fuente** (solo objetos de texto)

### Gestión de capas

El panel **Outliner** muestra los objetos en orden z:

- **Arrastre** filas para reordenar (cambia el apilamiento)
- **Icono ojo** — Conmuta visibilidad
- **Icono candado** — Evita selección/movimiento accidental
- **Doble clic en el nombre** — Renombrar para organizar
- **Agrupar** (Cmd/Ctrl+G) — Combinar en una sola unidad
- **Desagrupar** (Cmd/Ctrl+Shift+G) — Separar

### Alineación y distribución

Seleccione varios objetos y use los botones de la barra de herramientas:
- **Alinear**: Izquierda, Centro, Derecha, Arriba, Medio, Abajo
- **Distribuir**: Espaciado uniforme horizontal o vertical
- **Conmutar** « ⇲ Página » para alinear respecto a la página en lugar de entre sí

### Menú contextual

Acciones rápidas para objetos seleccionados:
- Agrupar / Desagrupar
- Voltear horizontal / vertical
- Traer al frente / Enviar al fondo / Subir / Bajar
- Distribuir horizontal / verticalmente
- Duplicar / Cortar / Eliminar
- Seleccionar todo

### Configuración de página

Haga clic en **Página** en la barra de estado:

- **Ajustes preestablecidos de revistas**: Nature, Science, ACS, RSC, tamaños personalizados
- **Unidad**: px, cm, mm
- **DPI**: Resolución de exportación (72–600)
- **Ancho × Alto**: Dimensiones personalizadas
- **Sangrado**: Margen extra con marcas de corte para impresión
- **Cuadrícula**: Conmuta visualización, ajuste a cuadrícula, paso de desplazamiento
- **Guías inteligentes**: Sugerencias de alineación al mover objetos

### Objetos vinculados

Los objetos de otros visualizadores aparecen con un borde azul punteado:
- Estructuras del **Sketcher**
- Gráficos del **GraphViewer**
- Doble clic en un objeto vinculado para abrir su origen
- Clic derecho → **Actualizar ahora** para refrescar tras cambios en el origen
- Clic derecho → **Desvincular** para romper la conexión

### Exportar

- **PNG** — Trama al DPI actual
- **SVG** — Vector escalable, editable en Inkscape u otros editores vectoriales
- **PDF** — Listo para imprimir con sangrado/marcas de corte
- **EPS** — Vector compatible con LaTeX (requiere sidecar Python)

Los bordes azules vinculados se eliminan automáticamente al exportar.`,
  },
  'agent': {
    title: 'Agente',
    content: `## Asistencia por IA

El panel Agente en la parte inferior de la ventana proporciona un asistente integrado.

### Configuración

1. Abra **Edición > Preferencias > IA**
2. Configure:
   - **Punto de conexión API** — Cualquier URL compatible con OpenAI
   - **Clave API** — Su clave de autenticación
   - **Modelo** — p. ej. gpt-4o-mini, gpt-4o, claude-3-opus (vía proxy compatible)
   - **Temperatura** — 0 = determinista, 1 = creativo
   - **Máx. tokens** — Límite de longitud de respuesta
3. Cambie a la pestaña **Agente** del panel inferior

### Proveedores admitidos

Cualquier punto de conexión compatible con la API OpenAI chat completions:
- **OpenAI** — api.openai.com
- **Ollama** (local) — http://localhost:11434/v1
- **LM Studio** (local) — http://localhost:1234/v1
- **Groq** — api.groq.com/openai/v1
- **Together AI** — api.together.xyz/v1
- **Proxys personalizados** — Cualquier punto de conexión compatible

### Capacidades

El asistente está configurado como experto en química. Puede:
- Explicar estructuras y propiedades moleculares
- Ayudar a analizar datos espectroscópicos y cristalográficos
- Sugerir enfoques de procesamiento y análisis de datos
- Depurar y explicar fórmulas DataViewer
- Recomendar tipos de visualización para sus datos
- Responder preguntas de química generales y avanzadas
- Generar ecuaciones LaTeX
- Analizar las imágenes que adjuntes (espectros, estructuras, gráficos) con un modelo con capacidad de visión

### Envío de imágenes

- Haz clic en el **botón de imagen** (＋) del editor para adjuntar una o varias imágenes (capturas, espectros, estructuras, gráficos).
- Las imágenes se reducen en tu navegador (lado más largo ≤ 1568px, JPEG) antes de enviarse para reducir el uso de tokens.
- Funciona tanto en el chat en streaming normal como en el modo Agent.
- Requiere un modelo con capacidad de visión (p. ej. gpt-4o).

### Sugerencias de uso

- **Enter** envía el mensaje, **Shift+Enter** inserta un salto de línea
- Las respuestas se transmiten en tiempo real — puede leerlas mientras se generan
- Haga clic en **Detener** para interrumpir una respuesta larga
- Haga clic en el **icono de papelera** para iniciar una conversación nueva
- El historial de conversación se conserva durante su sesión

### Privacidad y seguridad

- Los mensajes solo se envían al pulsar Enter/Enviar
- La clave API se almacena localmente en el localStorage de su navegador
- Ningún dato sale de su máquina hasta que pregunta explícitamente
- La clave API solo se envía al punto de conexión que configure
- El historial de conversación no se almacena entre reinicios`,
  },
  'preferences': {
    title: 'Preferencias y plugins',
    content: `## Preferencias

Abra vía **Edición > Preferencias** (Cmd/Ctrl+,).

### Pestaña General

- **Tema** — Claro u Oscuro. El modo oscuro ahora aplica una paleta oscura unificada a todos los módulos — incluido el editor de estructuras —, de modo que las estructuras químicas siguen siendo claramente visibles sobre un lienzo oscuro.
- **Idioma** — 7 idiomas admitidos: English, 简体中文, 繁體中文, Français, Español, 日本語, Dansk

### Pestaña IA

Configure la conexión API del Agente: URL del punto de conexión, clave API, nombre del modelo, temperatura (0–2) y máx. tokens (64–16384). Los cambios surten efecto en el siguiente mensaje.

### Pestaña Plugins

Amplíe ChemThisTry con módulos de terceros:

**Instalación**: Haga clic en **Instalar plugin…** para seleccionar un archivo .js o .mjs. El módulo debe exportar uno de estos:
- Exportación por defecto: \`{ id, name, activate }\`
- O exportaciones con nombre: \`activate\` con \`id\`, \`name\` opcionales

**Gestión**: Conmute **Activado/Desactivado** para activar o desactivar. Haga clic en **Desinstalar** para eliminar (los plugins integrados no se pueden quitar).

**Persistencia**: Los plugins instalados y su estado de activación se guardan localmente y se restauran entre sesiones. Los archivos de plugin deben permanecer en su ruta original — mover o eliminar el archivo fuente hará que el plugin falle al recargar.

**Qué pueden hacer los plugins**:
- Registrar **comandos** (aparecen en la paleta de comandos)
- Añadir **elementos de menú** al menú nativo
- Crear nuevos **visualizadores de tipo de documento**
- Añadir **formatos de exportación** para vectores y estructuras
- Acceder a **datos del proyecto**, **conjuntos de datos** y **estado del espacio de trabajo**
- Usar el **puente IPC** para operaciones del sistema de archivos

Consulte las definiciones de tipos en \`src/plugins/api.d.ts\` para la API completa.`,
  },
  'preferences-mobile': {
    title: 'Preferencias',
    content: `## Preferencias (móvil)

En el teléfono, abra Preferencias desde el menú superior derecho (el icono de engranaje). Solo hay cuatro pestañas disponibles:

- **General** — Tema (Claro / Oscuro / Sistema) e Idioma (7 idiomas)
- **Gráficos** — Tipo de gráfico predeterminado, fuentes de ejes y etiquetas, paleta predeterminada, leyenda y cuadrícula predeterminadas
- **Exportar** — Formato predeterminado, DPI, márgenes, fondo transparente, fuentes embebidas
- **Acerca de** — Versión, licencia y pila tecnológica

Las pestañas **IA**, **Plugins** y **Atajos de teclado** son solo de escritorio y no aparecen en móvil.`,
  },
  'mobile-web': {
    title: 'Móvil y Web',
    content: `## ChemThisTry en su teléfono

La aplicación móvil es la misma ChemThisTry compilada como página web estática — no requiere instalación. Ábrala en el navegador de su teléfono (en la misma Wi-Fi que su ordenador, o mediante un enlace alojado).

### Qué es diferente en móvil
- Se omite la pantalla de bienvenida — un **proyecto de ejemplo** (Kinetics Example) se carga automáticamente para que pueda explorar cada módulo de inmediato.
- El **cuadro de herramientas** de la izquierda se desplaza verticalmente ; la **barra de herramientas** superior se desplaza horizontalmente — deslice para acceder a todo en una pantalla pequeña.
- El **botón de documento (?)** superior derecho alterna la apertura y el cierre de este panel de ayuda.
- Preferencias solo muestra General / Gráficos / Exportar / Acerca de (IA, Plugins y Atajos son solo de escritorio).

### Funciones no disponibles en la versión web
La versión web no inicia el sidecar de Python nativo, por lo que estas funciones no están disponibles en móvil :
- **Ajuste de curvas** (scipy) en GraphViewer
- **Exportación de estructura ASE** (PDB / CIF / XYZ / VASP) en Moleculer
- Exportación **EPS / PDF vectorial** (CairoSVG)

Todo lo demás — trazado de datos, estructuras químicas 2D, visualización molecular 3D e ilustración vectorial en canvas — funciona igual que en el escritorio.`,
  },
  'troubleshooting': {
    title: 'Solución de problemas',
    content: `## Problemas comunes

### Sidecar Python no conectado

La barra de estado muestra « Python: no conectado ». Esto significa que el proceso sidecar Python no se pudo iniciar.

**Compruebe**:
- Python 3.9+ está instalado
- RDKit está instalado
- Para funcionalidad completa, instale también: \`pip install ase scipy cairosvg\`
- Si Python está en una ubicación no estándar, defina \`CHEMTHIS_PYTHON\` con su ruta completa

### Windows: instalación del sidecar Python

En Windows la aplicación busca \`python.exe\` (o el lanzador \`py\`). El comando \`python3\` **no** existe por defecto, por lo que la búsqueda lo omite.

1. Instale Python 3.9+ desde python.org (marque **Add Python to PATH** durante la instalación).
2. Abra una terminal e instale los paquetes científicos:
   \`\`\`powershell
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   > Nota: en Windows el paquete RDKit se publica como **\`rdkit-pypi\`**, no como \`rdkit\`.
3. Reinicie ChemThisTry — la barra de estado debería mostrar « Python: conectado ».

**Código de salida 9009 (« el sistema no encuentra el archivo especificado »)**
Esto significa que la aplicación no encontró ningún intérprete de Python. Indíquelo explícitamente:
- Defina \`CHEMTHIS_PYTHON\` con la ruta completa de su \`python.exe\` (p. ej. \`C:\\Users\\You\\AppData\\Local\\Programs\\Python\\Python311\\python.exe\`) y relance; o
- Recompile la aplicación — las versiones recientes detectan automáticamente \`python\` / \`py\` en Windows.

El instalador de Windows **no** incluye un runtime de Python, por lo que debe instalar Python usted mismo para que funcionen la optimización 3D, la exportación de estructura ASE y la exportación EPS/PDF vectorial.

### Linux: instalación del sidecar Python

En Linux la aplicación usa el comando \`python3\` (estándar en la mayoría de las distribuciones; los sistemas tipo Arch pueden exponerlo solo como \`python\`). A diferencia de Windows, **no** distribuimos un runtime de Python integrado, por lo que debe estar presente en el sistema.

1. Asegúrese de que Python 3.9+ esté instalado: \`python3 --version\`.
2. Instale los paquetes científicos — ya sea vía pip:
   \`\`\`bash
   pip install rdkit-pypi ase scipy cairosvg
   \`\`\`
   o, en Debian/Ubuntu, más cómodamente vía apt:
   \`\`\`bash
   sudo apt install python3-rdkit python3-scipy
   pip install cairosvg   # (cairosvg no siempre está empaquetado)
   \`\`\`
   > Nota: en pip el paquete RDKit se publica como **\`rdkit-pypi\`**, no como \`rdkit\`.
3. Reinicie ChemThisTry — la barra de estado debería mostrar « Python: conectado ».

Si el sidecar aún no arranca, defina \`CHEMTHIS_PYTHON\` con la ruta completa de su intérprete (p. ej. \`/usr/bin/python3\` o el \`python\` de un entorno conda) y relance.

### Exportación de molécula no funciona

La exportación de estructura basada en ASE (PDB, CIF, XYZ, VASP) requiere el paquete Python \`ase\`. Instale: \`pip install ase\`

### Rendimiento del Canvas

Los lienzos grandes con muchos objetos pueden ir lentos:
- Oculte objetos que no está editando (icono ojo en el Outliner)
- Agrupe objetos relacionados para reducir la sobrecarga del DOM
- Reduzca el DPI del lienzo si no necesita alta resolución al editar

### El gráfico no muestra datos

Causas comunes:
- Las columnas X o Y contienen valores no numéricos
- Todos los valores Y son iguales (rango cero para el ajuste automático)
- Escala logarítmica con ceros o valores negativos
- El tipo de gráfico no es compatible con sus datos (p. ej. el pastel necesita datos categóricos)

### Errores de columna fórmula

- Los nombres de columna con espacios o caracteres especiales deben ir entre comillas: \`"My Column" * 2\`
- Compruebe errores de escritura en nombres de función (\`sin\` no \`sine\`)
- La división por cero produce celdas NaN
- Referencie columnas que aún no existen (el orden importa — la columna referenciada debe estar a la izquierda)

### Ketcher no carga

Si el Sketcher muestra « Loading Ketcher editor… » indefinidamente:
- Espere hasta 15 segundos — Ketcher descarga ~28 MB de recursos en la primera carga
- Compruebe su conexión a internet (solo primera carga)
- Borre la caché del navegador/Electron y recargue

### El archivo de proyecto no se abre

- Los archivos .ctt de versiones mucho más antiguas pueden ser incompatibles
- Archivos corruptos: intente abrirlos con un explorador SQLite para inspeccionar
- Los archivos muy grandes pueden tardar más en cargarse — espere el indicador de progreso`,
  },
  'article': {
    title: 'Redactor de artículos',
    content: `## Redactor de artículos

Cree documentos estructurados —informes de laboratorio, artículos, notas— que combinan texto vivo con figuras integradas.

### Creación y organización

- **Nuevo artículo**: + → Artículo en el explorador del proyecto, o desde la pantalla de inicio.
- Los artículos viven en el proyecto como cualquier otro documento; organícelos en carpetas y reordénelos libremente.
- **Enlaces wiki**: escriba [[ seguido de un nombre de documento para enlazar otro documento del mismo proyecto. Al renombrar un documento, los enlaces que apuntan a él se reescriben automáticamente.

### Redacción

- Edición Markdown completa: títulos, negrita / cursiva / subrayado / tachado, código en línea, bloques de código, citas, listas de viñetas / numeradas / de tareas y ==resaltado==.
- **Tablas**: inserte un esqueleto de tabla con Cmd/Ctrl+T.
- **Matemáticas**: escriba expresiones LaTeX en línea con Alt+= — mismo motor de renderizado que el resto de la aplicación.
- **Saltos de página**: Cmd/Ctrl+Enter inicia una página nueva (útil para impresión / PDF).
- **Imágenes**: pegue o arrastre imágenes; fije el ancho de visualización en el slot title de la imagen, p. ej. w=480.

### Referenciar figuras

Las hojas, gráficas, estructuras, moléculas y lienzos creados en el mismo proyecto pueden integrarse en un artículo y permanecen enlazados a su origen. Vea la sección de ayuda de cada módulo.

### Exportación

- Exporte a Word (.docx) con formato listo para bibliografía, o imprima a PDF.
- Las opciones de diseño (márgenes, fuentes, interlineado) están en el diálogo de exportación.

### Atajos

Vea Atajos de teclado → Artículo: títulos Mod-Shift-1…6, enlace Mod-K, matemáticas Alt+=, salto de página Mod-Enter, y copiar / pegar con Markdown mediante Mod-Shift-C / V.`,
  },
  'flow': {
    title: 'Editor de flujos',
    content: `## Editor de flujos

Un editor de diagramas para flujos de trabajo, pipelines y mapas de procesos — cajas (nodos) conectadas por líneas (aristas) con enrutamiento automático.

### Construir un diagrama

- **Nuevo flujo**: + → Flujo en el explorador del proyecto.
- Doble clic en el lienzo para crear un nodo; arrastre desde el ancla de un borde hasta otro nodo para conectarlos.
- Las conexiones son **ortogonales** (ángulos rectos) con anclas en los cuatro lados de cada nodo — comience a arrastrar cerca de un lado para elegir esa ancla.
- Seleccione un nodo o arista para editar su etiqueta, color y estilo en el panel de propiedades.

### Organizar

- **Panel Outliner**: árbol de todos los nodos y grupos — seleccione, reordene y reagrupe sin arrastrar nada en el lienzo.
- Multiselección con rectángulo o Shift+clic y luego acciones de **alinear / distribuir / voltear**.
- **Traer al frente / enviar al fondo** y pegar en el sitio mantienen ordenados los diagramas con capas.

### Herramientas de edición

- Copiar / pegar / duplicar, deshacer / rehacer, eliminar — todo estándar.
- Arrastre los nodos para moverlos; el enrutamiento se actualiza en vivo.
- Zoom y desplazamiento con gestos habituales; vea Atajos de teclado → Flujo.

### Atajos

Vea Atajos de teclado → Flujo: alineación (L / R / T / B / M / C), volteos (H / V), copiar / pegar, orden de capas y más.`,
  },
  'agent-bridge': {
    title: 'Acceso de agentes externos',
    content: `## Acceso de agentes externos

Permite que agentes de esta máquina (asistentes de IA compatibles con MCP) lean y editen el proyecto abierto — crear hojas, trazar gráficas, ejecutar Python, dibujar estructuras — mientras observa la aplicación actualizarse en tiempo real.

### Activación

1. Abra Edición > Preferencias > General.
2. Active **Permitir conexión de agentes externos (MCP)**.
3. Opcional: active **Modo de solo lectura para agentes** para permitir solo herramientas de lectura.

El puente se enlaza a 127.0.0.1 en un puerto aleatorio y publica un archivo de descubrimiento protegido con token. Desactivado por defecto; accesible solo desde esta máquina.

### Conectar un agente

Apunte el cliente MCP del agente al proxy stdio incluido con la aplicación. En la configuración MCP (JSON):

- {"command": "node", "args": ["/path/to/ChemThisTry/mcp/stdio.mjs"]}

Reemplace /path/to/ChemThisTry por su ubicación de instalación. La aplicación debe estar en ejecución mientras el agente trabaja; si no, recibirá un error claro de «no alcanzable» con instrucciones.

### Qué pueden hacer los agentes

- **Hojas** — crear hojas, añadir columnas, escribir celdas, importar datos.
- **Gráficas** — crear gráficas desde hojas, ajustar curvas, retocar estilos.
- **Estructuras y moléculas** — añadir estructuras desde texto SMILES / MOL y leerlas de vuelta.
- **Lienzos, artículos, flujos** — crear documentos e inspeccionar contenido.
- **Python** — ejecutar código en el runtime Python de la aplicación (numpy, scipy, pandas, matplotlib incluidos). El helper graph() convierte un DataFrame en gráfica; las figuras de matplotlib capturadas se devuelven como imágenes.

### Modo de solo lectura

- Solo se permiten herramientas de lectura (list / get / describe / read / open).
- Cualquier modificación —incluida la ejecución de Python— se rechaza con un error claro. Útil cuando el agente debe analizar sin tocar los datos.
- Efectivo al instante; sin reiniciar.

### Seguridad

- Desactivado por defecto; requiere activación explícita en Preferencias.
- Conexión solo local con token Bearer; el archivo de descubrimiento solo lo lee su usuario.
- Cada edición del agente enciende la marca «sin guardar» — la aplicación pide guardar al cerrar, así las ediciones del agente nunca se pierden en silencio.`,
  },
}
