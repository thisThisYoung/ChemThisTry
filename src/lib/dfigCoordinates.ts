type AtomRow = [string, string, string, string]

function atomRow(element: unknown, ...xyz: unknown[]): AtomRow | null {
  if (typeof element !== 'string' || !element.trim() || xyz.length !== 3) return null
  const [x, y, z] = xyz.map(v => typeof v === 'number' || typeof v === 'string' ? String(v).trim() : '')
  if (![x, y, z].every(s => s && Number.isFinite(Number(s)))) return null
  // Keep the source precision, including trailing zeros and scientific notation.
  return [element.trim(), x, y, z]
}

/** Read the exported frame first. Never infer coordinates from a chemical formula. */
export function atomTable(format: string, content: string, display?: { atoms?: unknown[], coordinateUnit?: string }) {
  const rows: AtomRow[] = []
  if (Array.isArray(display?.atoms) && display.atoms.length) {
    for (const atom of display.atoms) {
      if (!atom || typeof atom !== 'object') return null
      const { elem, x, y, z } = atom as Record<string, unknown>
      const row = atomRow(elem, x, y, z)
      if (!row) return null
      rows.push(row)
    }
    return { rows, unit: typeof display.coordinateUnit === 'string' ? display.coordinateUnit : '' }
  }

  if (format !== 'xyz' && format !== 'extxyz' && format !== 'pdb') return null
  const lines = content.trimStart().split(/\r?\n/)
  if (format === 'pdb') {
    for (const line of lines) {
      if (line.startsWith('ENDMDL')) break
      if (!/^(ATOM  |HETATM)/.test(line)) continue
      const row = atomRow(line.slice(76, 78), line.slice(30, 38), line.slice(38, 46), line.slice(46, 54))
      if (!row) return null
      rows.push(row)
    }
  } else {
    const count = Number(lines[0])
    if (!Number.isInteger(count) || count < 1 || count > lines.length - 2) return null
    // Extended XYZ may have other columns before or between species and position.
    const properties = lines[1].match(/\bProperties\s*=\s*"?([^"\s]+)/)?.[1]
    let species = 0, pos = 1
    if (properties) {
      const fields = properties.split(':')
      species = pos = -1
      let offset = 0
      for (let i = 0; i < fields.length; i += 3) {
        const width = Number(fields[i + 2])
        if (!Number.isSafeInteger(width) || width < 1) return null
        if (fields[i] === 'species' && width === 1) species = offset
        if (fields[i] === 'pos' && width === 3) pos = offset
        offset += width
      }
      if (species < 0 || pos < 0) return null
    }
    for (const line of lines.slice(2, 2 + count)) {
      const fields = line.trim().split(/\s+/)
      const row = atomRow(fields[species], ...fields.slice(pos, pos + 3))
      if (!row) return null
      rows.push(row)
    }
  }
  return rows.length ? { rows, unit: 'Å' } : null
}
