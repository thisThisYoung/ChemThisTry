/** Collect panel records in display order without mutating the source payload. */
type Fields = Record<string, unknown>
type Panel = { description: Fields; child: Fields }
const geometry = new Set(['left', 'top', 'width', 'height', 'scaleX', 'scaleY', 'angle',
  'flipX', 'flipY', 'originX', 'originY', 'transformMatrix'])

export function panelLabel(n: number) {
  let name = ''
  while (n > 0) {
    n--
    name = String.fromCharCode(65 + n % 26) + name
    n = Math.floor(n / 26)
  }
  return name
}

export function canvasPanels(payload: Fields): Panel[] {
  const state = payload.chemthistry as Fields | undefined
  const doc = state?.document as Fields | undefined
  if (!state || !doc) return []
  const linked = (state.linked ?? {}) as Record<string, Fields>
  const pairs: Panel[] = []
  function add(key: unknown, description: Fields, caption: unknown, extra: Fields) {
    if (typeof key === 'string' && Object.hasOwn(linked, key)) {
      pairs.push({ description: { ...description, target: 'linked', key }, child: linked[key] })
    } else {
      pairs.push({ description: { ...description, target: 'visual' },
        child: { format: 'dFIG', version: '2.0', figure_type: 'image', caption: caption ?? '', extra } })
    }
  }
  function walk(objects: unknown, parents: Fields[]) {
    if (!Array.isArray(objects)) return
    for (const obj of objects) {
      if (!obj || typeof obj !== 'object') continue
      const layout = [...parents, Object.fromEntries(Object.entries(obj).filter(([k]) => geometry.has(k)))]
      if (obj.sourceDocId || obj.graphMeta || String(obj.type).toLowerCase() === 'image') {
        add(obj.linked === false ? undefined : obj.sourceDocId, { layout }, obj.name, { canvasObject: obj })
      } else walk(obj.objects, layout)
    }
  }
  if (doc.type === 'canvas') {
    try {
      const scene = typeof doc.content === 'string' ? JSON.parse(doc.content) : doc.content
      walk(scene?.objects ?? scene, [])
    } catch { return [] }
  } else if (doc.type === 'article') {
    const figures = (state.figures ?? {}) as Fields
    for (const [, caption, src, layout = ''] of String(doc.mdText ?? '').matchAll(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g)) {
      const key = layout.match(/(?:^|[\s,;])from=([^\s";]+)/)?.[1]
      const id = src.slice(11)
      add(key, { layout, caption }, caption, { src: src.startsWith('attachment:') && Object.hasOwn(figures, id) ? figures[id] : src })
    }
  }
  return pairs
}
