/**
 * Articler → PDF export (#1113 / #1173). Routes by runtime:
 *
 *   • Electron desktop — hand the self-contained HTML (see ./printHtml) to
 *     the `export:printToPdf` IPC: the main process renders it in a hidden
 *     BrowserWindow and returns `printToPDF` bytes as base64; the save
 *     dialog is the SHARED `export:saveFile` channel, so the UX is byte-
 *     for-byte the one every other module's export uses (Canvas / Moleculer
 *     / …). Page size + margins come from `ArticleLayout`; optional
 *     `headerTpl` / `footerTpl` are expanded to Chromium header/footer
 *     templates (`{{page}}` → live `<span class="pageNumber">`).
 *
 *   • Standalone web (web-bridge shim, `__CTT_IS_WEB__`) — the HTML is fully
 *     self-contained (KaTeX fonts inlined as data URLs), so a hidden iframe
 *     + `print()` produces the same output via the browser's print dialog
 *     ("Save as PDF"). Popup-blocking safe: no `window.open`.
 *
 *   • Touch web / ArkWeb (HarmonyOS) — no print pipeline exists; callers
 *     surface the thrown error as a toast.
 */

import { isTouchWeb } from '../../../lib/webExport'
import { buildPrintHtml } from './printHtml'
import { base64ToBytes, sanitizeFilename, saveBytes, PDF_FILTER } from './saveBytes'
import type { ArticleLayout, ProjectDoc } from '../../../types'

const PDF_MIME = 'application/pdf'

type PrintToPdfResult = { ok: true; base64: string } | { ok: false; error: string } | null

function escapeHtml(s: string): string {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Expand an `ArticleLayout` header/footer template into a Chromium
 * header/footer template. `{{page}}` becomes the live page-number span
 * (filled by the print engine per page); `{{title}}`/`{{date}}` are expanded
 * locally, same semantics as the DOCX writer's `templateRuns`.
 */
function chromiumTemplate(tpl: string, doc: ProjectDoc): string {
  const date = new Date().toLocaleDateString()
  const inner = tpl
    .replace(/\{\{\s*page\s*\}\}/gi, '<span class="pageNumber"></span>')
    .replace(/\{\{\s*title\s*\}\}/gi, escapeHtml(doc.name ?? ''))
    .replace(/\{\{\s*date\s*\}\}/gi, escapeHtml(date))
  return `<div style="width:100%;font-size:9px;color:#555;">${inner}</div>`
}

/**
 * Web fallback: load the print HTML into a hidden iframe and invoke the
 * browser print dialog. The document carries its own `<title>` (used as the
 * suggested filename by "Save as PDF"). The iframe is removed on `afterprint`
 * with a generous timeout backstop (a cancelled dialog may never fire it).
 */
function printViaBrowser(html: string): void {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.style.position = 'fixed'
  frame.style.right = '0'
  frame.style.bottom = '0'
  frame.style.width = '0'
  frame.style.height = '0'
  frame.style.border = '0'
  frame.style.visibility = 'hidden'
  let removed = false
  const cleanup = () => {
    if (removed) return
    removed = true
    frame.remove()
  }
  frame.addEventListener('load', () => {
    try {
      const win = frame.contentWindow
      if (!win) return
      win.addEventListener('afterprint', cleanup)
      win.focus()
      win.print()
    } catch (err) {
      cleanup()
      throw err
    }
    // Backstop: if the user cancels, `afterprint` still fires in Chromium,
    // but other engines may not — drop the frame after a minute regardless.
    setTimeout(cleanup, 60_000)
  })
  frame.srcdoc = html
  document.body.appendChild(frame)
}

/**
 * Build the PDF and save it through the platform's save path. Throws on
 * failure (including unsupported platforms) — the caller toasts.
 */
export async function exportArticlePdf(doc: ProjectDoc, layout: ArticleLayout): Promise<void> {
  const html = buildPrintHtml(doc, layout)
  const name = sanitizeFilename(doc.name || 'article')

  const w = window as unknown as {
    __CTT_IS_WEB__?: boolean
    electron?: { ipcRenderer?: { invoke: (c: string, p: unknown) => Promise<unknown> } }
  }

  // Standalone web build (web-bridge shim): browser print dialog. On touch
  // devices (ArkWeb / mobile) there is no print pipeline — fail loudly so the
  // caller's toast explains why nothing happened.
  if (w.__CTT_IS_WEB__) {
    if (isTouchWeb()) {
      throw new Error('PDF export is not supported on this device')
    }
    printViaBrowser(html)
    return
  }

  // Electron desktop: hidden-window printToPDF, then the shared save dialog.
  if (w.electron?.ipcRenderer) {
    const m = layout.margins
    const res = (await w.electron.ipcRenderer.invoke('export:printToPdf', {
      html,
      pageSize: layout.pageSize,
      // printToPDF margins are in INCHES; ArticleLayout stores millimetres.
      marginsIn: {
        top: m.top / 25.4,
        right: m.right / 25.4,
        bottom: m.bottom / 25.4,
        left: m.left / 25.4,
      },
      headerTemplate: layout.headerTpl?.trim() ? chromiumTemplate(layout.headerTpl, doc) : undefined,
      footerTemplate: layout.footerTpl?.trim() ? chromiumTemplate(layout.footerTpl, doc) : undefined,
    })) as PrintToPdfResult
    if (!res || !res.ok) {
      throw new Error(res && 'error' in res ? res.error : 'printToPDF failed')
    }
    await saveBytes(`${name}.pdf`, base64ToBytes(res.base64), PDF_MIME, PDF_FILTER)
    return
  }

  throw new Error('PDF export is not available in this environment')
}
