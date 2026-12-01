// Canonical document / file-name sanitization, shared across the app so every
// code path that synthesizes a name obeys the same convention.
//
// The convention (documented in helpContent.ts): document and folder names are
// sanitized on rename — characters like / \ : * ? " < > | and control chars are
// stripped so names stay valid across platforms. Auto-generated names (e.g. from
// drag-and-drop or the Import menu) must obey it too, otherwise a freshly
// created document already violates the rule.

/** Illegal-in-filename characters across platforms. */
export const INVALID_NAME_CHARS = /[\\/:*?"<>|\x00-\x1f]/g

/** Strip illegal filename characters AND trim. Use for document titles. */
export function sanitizeDocName(name: string): string {
  return name.replace(INVALID_NAME_CHARS, '').trim()
}

/** Strip illegal filename characters WITHOUT trimming (preserves leading/trailing
 *  spaces the caller may want to keep). Use for on-disk filenames. */
export function sanitizeFileName(name: string): string {
  return name.replace(INVALID_NAME_CHARS, '')
}
