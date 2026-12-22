import type { Dataset } from '../store/datasetStore'
import type { PlotConfig } from '../types'

/** English fallbacks for the role band when the caller has no t at hand. */
const DEFAULT_ROLES: Record<string, string> = {
  'chartData.role.x': 'X axis',
  'chartData.role.y': 'Y',
  'chartData.role.z': 'Z',
  'chartData.role.yErr': 'Y error',
  'chartData.role.xErr': 'X error',
  'chartData.role.label': 'Label',
}

/**
 * TSV snapshot of the data actually drawn by a chart: the X column plus the
 * currently-visible Y series (eye toggle), plus the Z column (3D / heatmap)
 * and any error columns, with the DataViewer's three-band header (Title /
 * Unit / Label) EXTENDED by a fourth "role" band (#1374 design): each column
 * is tagged with its plotting role — X轴 / Y / Z / Y误差(系列) / X误差 / 标签(系列)
 * — so the snapshot records not just the values but ALSO what each column
 * means in the figure. Changing the error-bar or label-column assignment in
 * the GraphViewer therefore changes the snapshot (columns and role tags).
 * Rows outside the configured X range are dropped for VALUE X columns
 * (category X ranges are 1-based row indices, not filterable values).
 *
 * Single source of truth shared by:
 *   - GraphViewer's "Extra Info" popover preview (chartDataText memo), and
 *   - the canvas-side 附加信息 chunk sync (#1373), which rebuilds the snapshot
 *     when the source graph's dataset changes.
 * Keeping both on this one function guarantees the exported snapshot and the
 * re-synced snapshot never diverge in format.
 */
export function chartDataTsv(
  dataset: Dataset | undefined,
  pc: Partial<PlotConfig> | undefined,
  t?: (k: string) => string,
): string {
  if (!dataset) return ''
  // Role tags (locale-aware when the caller passes t; English fallback).
  const tr = t ?? ((k: string) => DEFAULT_ROLES[k] ?? k)
  const roleName = (k: string) => tr(`chartData.role.${k}`)
  const xId = pc?.xCol ?? ''
  const yIds = pc?.yCols ?? []
  const layerVis = pc?.layerVis ?? {}
  const dimension = pc?.dimension
  const chartType = pc?.chartType
  const errCols = pc?.errorCols ?? {}
  const xMinRaw = pc?.xMin ?? ''
  const xMaxRaw = pc?.xMax ?? ''
  // Only emit the columns actually plotted in the chart: the X axis plus the
  // currently-visible Y series, plus the Z column (3D / heatmap) and any error
  // columns. Series hidden via the eye toggle in the Outliner are excluded, so
  // the "chart data" matches what is drawn — not the whole linked data sheet.
  const visibleY = yIds.filter((id) => layerVis[`s:${id}`] !== false)
  const wanted: string[] = []
  const seen = new Set<string>()
  const pushId = (id?: string) => {
    if (id && !seen.has(id) && dataset.columns.some((c) => c.id === id)) {
      seen.add(id)
      wanted.push(id)
    }
  }
  pushId(xId)
  visibleY.forEach(pushId)
  if (dimension === '3d' || chartType === 'heatmap') pushId(pc?.zCol)
  Object.values(errCols).forEach(pushId)
  // X error column and per-series label (category) columns — both are plotted
  // content (error whiskers / point labels), so changing either in the
  // GraphViewer must change the snapshot too (#1374).
  pushId(pc?.xErrorCol)
  Object.values(pc?.labelCols ?? {}).forEach(pushId)
  const cols = wanted.map((id) => dataset.columns.find((c) => c.id === id)!).filter(Boolean)
  if (!cols.length) return ''
  // Three-band header, mirroring the DataViewer's Title / Unit / Label header
  // rows, plus a fourth ROLE band (see doc comment): what each column means
  // in the figure. A preview that carried only the title row looked like the
  // unit and label rows were missing entirely.
  const colName = (id: string) => dataset.columns.find((c) => c.id === id)?.name ?? id
  const roleByCol = new Map<string, Set<string>>()
  const addRole = (id: string | undefined, role: string) => {
    if (!id) return
    let set = roleByCol.get(id)
    if (!set) { set = new Set(); roleByCol.set(id, set) }
    set.add(role)
  }
  addRole(xId, roleName('x'))
  visibleY.forEach((id) => addRole(id, roleName('y')))
  if (dimension === '3d' || chartType === 'heatmap') addRole(pc?.zCol ?? '', roleName('z'))
  for (const [yId, eId] of Object.entries(errCols)) addRole(eId, `${roleName('yErr')}(${colName(yId)})`)
  if (pc?.xErrorCol) addRole(pc.xErrorCol, roleName('xErr'))
  for (const [yId, lId] of Object.entries(pc?.labelCols ?? {})) addRole(lId, `${roleName('label')}(${colName(yId)})`)
  const lines = [
    cols.map((c) => c.name).join('\t'),
    cols.map((c) => c.unit ?? '').join('\t'),
    cols.map((c) => c.label ?? '').join('\t'),
    cols.map((c) => [...(roleByCol.get(c.id) ?? [])].join('/')).join('\t'),
  ]
  // Respect the chosen X-axis range: the preview is documented as "matches
  // what is drawn", and rows outside [xMin, xMax] are not drawn. Only filter
  // VALUE X columns — for a CATEGORY X axis, xMin/xMax mean 1-based row
  // indices, not values.
  const xColObj = dataset.columns.find((c) => c.id === xId)
  const xIsValue = (xColObj?.type ?? 'number') === 'number'
  const xLoRaw = xIsValue && xMinRaw.trim() ? Number(xMinRaw) : NaN
  const xHiRaw = xIsValue && xMaxRaw.trim() ? Number(xMaxRaw) : NaN
  const xLo = Number.isFinite(xLoRaw) ? xLoRaw : undefined
  const xHi = Number.isFinite(xHiRaw) ? xHiRaw : undefined
  const xIdx = cols.findIndex((c) => c.id === xId)
  const rowCount = cols.reduce((m, c) => Math.max(m, c.values.length), 0)
  for (let r = 0; r < rowCount; r++) {
    if (xIdx >= 0 && (xLo !== undefined || xHi !== undefined)) {
      const xv = Number(cols[xIdx].values[r])
      if (!Number.isFinite(xv)) continue
      if (xLo !== undefined && xv < xLo) continue
      if (xHi !== undefined && xv > xHi) continue
    }
    lines.push(cols.map((c) => String(c.values[r] ?? '')).join('\t'))
  }
  return lines.join('\n')
}
