/**
 * Articler — inline prompt dialog.
 *
 * Replaces `window.prompt` for the toolbox's value-driven inserts (callout
 * type, TeX source, wiki-link target, link URL, image URL). `window.prompt` is
 * not usable in the packaged Electron renderer (and not available on
 * HarmonyOS/ArkWeb either), which is exactly why GraphViewer / ShapeOverlay
 * already moved off it. The dialog is a plain controlled overlay: the host owns
 * the pending request and resolves the promise the toolbox is awaiting.
 */
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useT } from '../../i18n'

export interface AskRequest {
  title: string
  value: string
  placeholder?: string
}

export function ArticlerAsk({
  req,
  onAnswer,
}: {
  req: AskRequest | null
  /** Resolve with the typed value, or `null` when cancelled / dismissed. */
  onAnswer: (value: string | null) => void
}) {
  const t = useT()
  const [text, setText] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!req) return
    setText(req.value)
    // Focus after paint so the field is scrolled into view and preselected
    // (lets the user overwrite the suggested default immediately).
    const id = window.requestAnimationFrame(() => {
      inputRef.current?.focus()
      inputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(id)
  }, [req])

  if (!req) return null

  // Portaled to <body>: the viewer's panes clip with `overflow: hidden`, and a
  // `position: fixed` layer inside them would be trapped (or lost behind the
  // split panes) — same reason PortalFlyout / DeleteConfirmPopup portal out.
  return createPortal(
    <div className="ctt-art-ask-overlay" onMouseDown={() => onAnswer(null)}>
      <div className="ctt-art-ask" onMouseDown={(e) => e.stopPropagation()}>
        <div className="ctt-art-ask-title">{req.title}</div>
        <input
          ref={inputRef}
          className="ctt-art-ask-input"
          value={text}
          placeholder={req.placeholder}
          spellCheck={false}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              onAnswer(text)
            } else if (e.key === 'Escape') {
              e.preventDefault()
              onAnswer(null)
            }
          }}
        />
        <div className="ctt-art-ask-actions">
          <button type="button" className="btn" onClick={() => onAnswer(null)}>
            {t('common.cancel')}
          </button>
          <button type="button" className="btn btn-primary" onClick={() => onAnswer(text)}>
            {t('common.ok')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  )
}
