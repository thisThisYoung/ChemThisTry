import { create } from 'zustand'
import { getLastPointer } from './regionStore'

export interface DeleteConfirmRequest {
  title: string
  message: string
  onConfirm: () => void
  onCancel?: () => void
}

interface DeleteConfirmState {
  open: boolean
  x: number
  y: number
  title: string
  message: string
  onConfirm: () => void
  onCancel: () => void
  request: (req: DeleteConfirmRequest) => void
  confirm: () => void
  cancel: () => void
}

export const useDeleteConfirmStore = create<DeleteConfirmState>((set, get) => ({
  open: false,
  x: 0,
  y: 0,
  title: '',
  message: '',
  onConfirm: () => {},
  onCancel: () => {},
  request: (req) => {
    const p = getLastPointer()
    set({
      open: true,
      x: p.x,
      y: p.y,
      title: req.title,
      message: req.message,
      onConfirm: req.onConfirm,
      onCancel: req.onCancel ?? (() => {}),
    })
  },
  confirm: () => {
    const s = get()
    s.onConfirm()
    set({ open: false })
  },
  cancel: () => {
    const s = get()
    s.onCancel()
    set({ open: false })
  },
}))
