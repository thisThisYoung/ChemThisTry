// Canonical accent colour per document type. Shared by the Project Explorer
// tree, the MenuBar quick-create bar, the Command Palette and the Relation
// Graph panel so every surface paints each type with the same colour.
//
// NOTE: `sheet` uses `var(--accent)` so it tracks the live theme. Surfaces that
// render inside a canvas (ECharts) cannot resolve CSS variables, so they swap
// `sheet` for the runtime-resolved accent value instead (see RelGraphPanel).
export const DOC_TYPE_COLOR: Record<string, string> = {
  sheet: 'var(--accent)',
  graph: '#1f6feb',
  sketch: '#9a4b8f',
  molecule: '#b5640a',
  canvas: '#0f8a8a',
  flow: '#5b6bd6',
  flowviewer: '#5b6bd6',
  image: '#c2410c',
}
