import type {
  ExplicitBond,
  LegacyMoleculeDoc,
  MlclDoc,
  MlclMolecule,
  MoleculePayload,
} from '../types'

export type { ExplicitBond, LegacyMoleculeDoc, MlclDoc, MlclMolecule, MoleculePayload }

export function isMlclDoc(x: unknown): x is MlclDoc {
  if (!x || typeof x !== 'object') return false
  const o = x as any
  return o.format === 'mlcl' && o.molecule && typeof o.molecule.text === 'string'
}

/** Normalize either shape into a canonical .mlcl document. */
export function normalizeMlclDoc(input: MoleculePayload | null | undefined): MlclDoc | undefined {
  if (!input) return undefined
  if (isMlclDoc(input)) {
    const mol: MlclMolecule = {
      text: input.molecule.text,
      format: input.molecule.format || 'xyz',
    }
    if (input.molecule.bonds?.length) mol.bonds = input.molecule.bonds.map((b) => ({ ...b }))
    const out: MlclDoc = { format: 'mlcl', version: 1, molecule: mol }
    if (input.view) out.view = input.view
    return out
  }
  const legacy = input as LegacyMoleculeDoc
  if (typeof legacy.text !== 'string') return undefined
  const mol: MlclMolecule = { text: legacy.text, format: legacy.format || 'xyz' }
  if (legacy.bonds?.length) mol.bonds = legacy.bonds.map((b) => ({ ...b }))
  const out: MlclDoc = { format: 'mlcl', version: 1, molecule: mol }
  if (legacy.view) out.view = legacy.view
  return out
}

/** Read flat structure/view fields from either stored shape. */
export function readMoleculeFields(input: unknown): LegacyMoleculeDoc | null {
  const doc = normalizeMlclDoc(input as MoleculePayload)
  if (!doc) return null
  return {
    text: doc.molecule.text,
    format: doc.molecule.format,
    ...(doc.molecule.bonds?.length ? { bonds: doc.molecule.bonds } : {}),
    ...(doc.view ? { view: doc.view } : {}),
  }
}

/** Serialize a canonical .mlcl document for file export. */
export function serializeMlcl(doc: MlclDoc): string {
  return JSON.stringify(
    { format: 'mlcl', version: 1, molecule: doc.molecule, ...(doc.view ? { view: doc.view } : {}) },
    null,
    2,
  )
}
