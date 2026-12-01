import { useCallback, useRef } from 'react'

interface Options {
  /** 'x' drags horizontally (width), 'y' drags vertically (height). */
  axis: 'x' | 'y'
  /** Called once on mousedown, before deltas start. Capture the start size here. */
  onStart?: () => void
  /** Called on every mousemove with the signed delta (px) from drag start. */
  onDelta: (delta: number) => void
  /** Called once on mouseup. Persist here. */
  onEnd?: () => void
}

/**
 * Reusable resize-drag handler. Attach the returned `onMouseDown` to a
 * thin drag handle. While dragging it sets `document.body` cursor + disables
 * text selection, and cleans up listeners on mouseup. The component decides
 * how to map the delta onto its size (sign depends on which edge the handle
 * sits on).
 */
export function useResizeDrag({ axis, onStart, onDelta, onEnd }: Options) {
  const startPosRef = useRef(0)

  return useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()

      const startPos = axis === 'x' ? e.clientX : e.clientY
      startPosRef.current = startPos

      const cursor = axis === 'x' ? 'col-resize' : 'row-resize'
      document.body.style.cursor = cursor
      document.body.style.userSelect = 'none'

      const onMove = (ev: MouseEvent) => {
        const pos = axis === 'x' ? ev.clientX : ev.clientY
        onDelta(pos - startPosRef.current)
      }
      const onUp = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', onUp)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        onEnd?.()
      }

      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', onUp)

      onStart?.()
    },
    [axis, onStart, onDelta, onEnd],
  )
}
