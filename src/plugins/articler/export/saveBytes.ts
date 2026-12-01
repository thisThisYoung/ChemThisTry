/**
 * Binary-safe file save for Articler exports (.docx / .pdf).
 *
 * Mirrors the established pattern in `src/lib/vectorExport.ts:saveBase64`
 * (Electron native save dialog via the `export:saveFile` IPC, HarmonyOS
 * `cttNative` picker, and an in-browser Blob download fallback) but is kept
 * self-contained so it does not pull the VectorFormat union / canvas stack
 * into the Articler bundle.
 *
 * The save path is intentionally kept byte-for-byte consistent with Canvas's
 * `saveBase64`: same `window.electron && !isTouchWeb()` gate, same
 * `export:saveFile` IPC args (incl. `filters`), and the same Blob-download
 * fallback. Diverging from that proven path is what previously left the
 * Articler export "doing nothing" — see #1167.
 *
 * The payload is sent to the main process as base64; `btoa` is byte-safe here
 * because we encode the raw bytes in fixed chunks (a single `btoa` on a long
 * binary string can overflow the call-stack argument limit).
 */

import { isTouchWeb } from '../../../lib/webExport'

/** Native file-dialog filters, matching Canvas's `FILTER` for `.docx`. */
const DOCX_FILTER = [{ name: 'Word Document', extensions: ['docx'] }]
export const PDF_FILTER = [{ name: 'PDF Document', extensions: ['pdf'] }]

/** Binary-safe base64 → Uint8Array (inverse of `bytesToBase64`). */
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

/** Uint8Array → binary-safe base64 (chunked to avoid arg-limit overflow). */
export function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  const CHUNK = 0x8000
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)))
  }
  return btoa(bin)
}

export async function saveBytes(
  filename: string,
  bytes: Uint8Array,
  mime: string,
  filters: { name: string; extensions: string[] }[] = DOCX_FILTER,
): Promise<void> {
  const base64 = bytesToBase64(bytes)

  // Electron desktop: native save dialog via web-bridge's `export:saveFile`.
  // Same gate Canvas uses — `window.electron && !isTouchWeb()` — so the dialog
  // is identical and mobile web silently falls through to the Blob download.
  const w = window as unknown as {
    electron?: { ipcRenderer?: { invoke: (c: string, p: unknown) => Promise<unknown> } }
    cttNative?: { saveFile?: (p: { defaultName: string; base64: string }) => Promise<string | null> }
  }
  if (w.electron && !isTouchWeb()) {
    try {
      const res = (await w.electron.ipcRenderer!.invoke('export:saveFile', {
        defaultName: filename,
        base64,
        filters,
      })) as string | null
      if (res) return
    } catch {
      /* fall through to the download path */
    }
  }

  // HarmonyOS (ArkWeb) native Document picker when present.
  if (w.cttNative?.saveFile) {
    try {
      const saved = await w.cttNative.saveFile({ defaultName: filename, base64 })
      if (saved) return
    } catch {
      /* fall through to Blob download */
    }
  }

  // Browser / Electron-without-native / mobile fallback: standard Blob download.
  const blob = new Blob([bytes as BlobPart], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** Strip characters that are illegal in file names across OSes. */
export function sanitizeFilename(name: string): string {
  return (name || 'article').replace(/[\\/:*?"<>|]+/g, '_').replace(/\s+/g, '_').slice(0, 80)
}
