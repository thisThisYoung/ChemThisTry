import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useDeleteConfirmStore } from '../../store/deleteConfirmStore'
import { useT } from '../../i18n'

function shortcutLabel(text: string, key: string) {
  const idx = text.toLowerCase().indexOf(key.toLowerCase())
  const inner = (
    idx >= 0 ? (
      <>
        {text.slice(0, idx)}
        <span style={{ textDecoration: 'underline', textUnderlineOffset: 2 }}>{text.charAt(idx)}</span>
        {text.slice(idx + 1)}
      </>
    ) : (
      <>
        {text}
        <span style={{ textDecoration: 'underline', textUnderlineOffset: 2, marginLeft: 2 }}>{key.toUpperCase()}</span>
      </>
    )
  )
  return <span style={{ display: 'inline' }}>{inner}</span>
}

export default function DeleteConfirmPopup() {
  const t = useT()
  const { open, x, y, title, message, confirm, cancel } = useDeleteConfirmStore()
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'd' || e.key === 'D') {
        e.preventDefault()
        confirm()
      } else if (e.key === 'c' || e.key === 'C' || e.key === 'Escape') {
        e.preventDefault()
        cancel()
      }
    }
    const onClick = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        cancel()
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('mousedown', onClick)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('mousedown', onClick)
    }
  }, [open, confirm, cancel])

  if (!open) return null

  const width = 240
  const height = 110
  let left = x + 12
  let top = y + 12
  if (typeof window !== 'undefined') {
    left = Math.min(left, window.innerWidth - width - 8)
    top = Math.min(top, window.innerHeight - height - 8)
  }

  return createPortal(
    <div
      ref={panelRef}
      style={{
        position: 'fixed',
        left,
        top,
        zIndex: 1300,
        width,
        background: 'var(--bg-primary)',
        border: '0.5px solid var(--border-tertiary)',
        borderRadius: 'var(--radius-md)',
        boxShadow: '0 6px 20px rgba(0,0,0,0.2)',
        padding: '10px 12px',
        fontSize: 13,
      }}
    >
      <div style={{ fontWeight: 600, marginBottom: 4, color: 'var(--text-primary)' }}>{title}</div>
      <div style={{ color: 'var(--text-secondary)', marginBottom: 10, lineHeight: 1.35 }}>{message}</div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button className="btn" style={{ flex: 1, justifyContent: 'center', color: 'var(--text-secondary)' }} onClick={confirm} autoFocus>
          {shortcutLabel(t('common.delete'), 'D')}
        </button>
        <button className="btn" style={{ flex: 1, justifyContent: 'center', color: 'var(--text-secondary)' }} onClick={cancel}>
          {shortcutLabel(t('common.cancel'), 'C')}
        </button>
      </div>
    </div>,
    document.body
  )
}
