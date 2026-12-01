// Pure layer-ordering helpers for the GraphViewer Outliner.
//
// The layer palette shows a UNIFIED list (top-of-stack first) that contains
// both data series and the optional fit overlay. `fitOrder` is persisted as an
// absolute index into that combined list, so any reordering must keep the fit
// and the series in sync — otherwise shifting a series that sits below the fit
// silently moves the fit too (the ABCf -> ABfC -> ACfB bug).

const FIT_KEY = 'fitnl'

export interface LayerOrderState {
  yIds: string[]
  fitOrder: number
}

/**
 * Build the unified display order (top-of-stack first) from the persisted
 * series order and fit position.
 */
export function buildLayerOrder(
  yIds: string[],
  fitOrder: number,
  fitOverlay: boolean,
): string[] {
  const base = yIds.map((y) => `s:${y}`)
  if (!fitOverlay) return base
  const pos = Math.max(0, Math.min(fitOrder, yIds.length))
  return [...base.slice(0, pos), FIT_KEY, ...base.slice(pos)]
}

/**
 * Move `key` one step in direction `dir` (-1 = up/toward top, +1 = down) within
 * the unified layer order, then return the updated series order + fit position.
 * Out-of-range moves are no-ops (state returned unchanged).
 */
export function moveLayerInOrder(
  yIds: string[],
  fitOrder: number,
  fitOverlay: boolean,
  key: string,
  dir: -1 | 1,
): LayerOrderState {
  const order = buildLayerOrder(yIds, fitOrder, fitOverlay)
  const i = order.indexOf(key)
  const j = i + dir
  if (i < 0 || j < 0 || j >= order.length) return { yIds, fitOrder }
  ;[order[i], order[j]] = [order[j], order[i]]
  const newYIds = order.filter((k) => k.startsWith('s:')).map((k) => k.slice(2))
  const fitIdx = order.indexOf(FIT_KEY)
  return {
    yIds: newYIds,
    fitOrder: fitOverlay ? Math.max(0, Math.min(fitIdx, newYIds.length)) : fitOrder,
  }
}
