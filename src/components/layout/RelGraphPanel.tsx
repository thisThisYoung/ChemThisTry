import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as echarts from 'echarts'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { useT } from '../../i18n'
import { buildRelGraph } from '../../lib/relGraph'
import { useResizeDrag } from '../../lib/useResizeDrag'
import { DOC_TYPE_COLOR } from '../../lib/docColors'

// Per-type colours come from the shared DOC_TYPE_COLOR map (lib/docColors.ts) so
// the Relation Graph panel paints each type with the *same* colour as the Project
// Explorer tree and the quick-create bar. CSS variables are NOT resolved inside
// an ECharts canvas, so we spread the literal-hex map here and re-resolve `sheet`
// from the live theme at runtime (see buildOption) to keep it in sync. The order
// also drives category/legend ordering, so it mirrors DOC_TYPE_COLOR's key order.
const TYPE_ORDER = Object.keys(DOC_TYPE_COLOR)

const MIN_H = 90
const MAX_H = 480
const DEFAULT_H = 200

export default function RelGraphPanel() {
  const t = useT()
  const docs = useProjectStore((s) => s.docs)
  const openDoc = useWorkspaceStore((s) => s.openDoc)
  const panes = useWorkspaceStore((s) => s.panes)
  const activePaneId = useWorkspaceStore((s) => s.activePaneId)

  const [height, setHeight] = useState(DEFAULT_H)

  const containerRef = useRef<HTMLDivElement>(null)
  const chartRef = useRef<echarts.ECharts | null>(null)
  const startH = useRef(height)
  // Cached node positions, captured once the force layout settles, then re-seeded
  // on every update so switching pages animates smoothly instead of snapping.
  const posCache = useRef<Record<string, { x: number; y: number }>>({})

  const { nodes, edges } = useMemo(() => buildRelGraph(docs), [docs])
  const hasNodes = nodes.length > 0

  // The currently focused editor tab (reactive — drives the highlighted node).
  const activeDocId = useMemo(() => {
    const pane = panes.find((p) => p.id === activePaneId) ?? panes[0]
    const tab = pane?.tabs.find((tp) => tp.id === pane.activeTabId)
    return tab?.docId ?? null
  }, [panes, activePaneId])

  // Build the ECharts option from the current graph + active node.
  const buildOption = useCallback(() => {
    const cs = getComputedStyle(document.documentElement)
    const labelColor = cs.getPropertyValue('--text-secondary').trim() || '#8a929e'
    // Sheet nodes use the theme accent, matching the document-type glyph colour
    // used everywhere else (Project Explorer tree, MenuBar, Command Palette).
    const accent = cs.getPropertyValue('--accent').trim() || '#2f6fed'
    const nodeColors: Record<string, string> = { ...DOC_TYPE_COLOR, sheet: accent }

    const categories: Array<{ name: string; itemStyle: { color: string } }> = TYPE_ORDER.map((ty) => ({
      name: ty,
      itemStyle: { color: nodeColors[ty] ?? '#888' },
    }))
    const catIndex = (ty: string): number => {
      let i = TYPE_ORDER.indexOf(ty)
      if (i === -1) {
        i = categories.length
        categories.push({ name: ty, itemStyle: { color: '#888' } })
      }
      return i
    }

    const data = nodes.map((n) => {
      const seed = posCache.current[n.id]
      return {
        id: n.id,
        name: n.id,
        docName: n.name,
        category: catIndex(n.type),
        symbolSize: n.id === activeDocId ? 22 : 15,
        itemStyle: n.id === activeDocId ? { borderColor: '#fff', borderWidth: 2 } : undefined,
        ...(seed ? { x: seed.x, y: seed.y } : {}),
      }
    })

    return {
      animationDuration: 600,
      animationDurationUpdate: 300,
      animationEasingUpdate: 'cubicOut',
      backgroundColor: 'transparent',
      tooltip: {
        textStyle: { color: labelColor, fontSize: 11 },
        formatter: (p: any) => (p.dataType === 'edge' ? '' : p.data?.docName ?? p.name),
      },
      series: [
        {
          type: 'graph',
          layout: 'force',
          roam: true,
          draggable: true,
          categories,
          data,
          links: edges.map((e) => ({ source: e.source, target: e.target })),
          label: {
            show: false,
            position: 'right' as const,
            color: labelColor,
            fontSize: 10,
            formatter: (p: any) => p.data?.docName ?? p.name,
          },
          lineStyle: { color: 'source', opacity: 0.5, curveness: 0.1, width: 1 },
          force: { repulsion: 90, edgeLength: 60, gravity: 0.06 },
          emphasis: {
            focus: 'adjacency' as const,
            label: { show: true, color: labelColor, fontSize: 10, formatter: (p: any) => p.data?.docName ?? p.name },
            lineStyle: { width: 2 },
          },
        },
      ],
    } as echarts.EChartsOption
  }, [nodes, edges, activeDocId])

  // Keep the latest builder reachable from the init effect without re-initing.
  const buildOptionRef = useRef(buildOption)
  buildOptionRef.current = buildOption

  // Init / dispose the chart instance when the document set changes. We
  // deliberately use MERGE mode (no `notMerge`) on every setOption so node
  // positions are preserved across updates — switching the active page only
  // re-styles the two affected nodes and animates smoothly instead of
  // restarting the force layout from scratch.
  useEffect(() => {
    if (!hasNodes || !containerRef.current) {
      chartRef.current?.dispose()
      chartRef.current = null
      return
    }
    const chart = echarts.init(containerRef.current)
    chartRef.current = chart
    // Double-click a node to jump to its document.
    chart.on('dblclick', (params: any) => {
      const id = params?.data?.id ?? params?.data?.name
      const d = id ? useProjectStore.getState().docs[id] : null
      if (d) openDoc(d)
    })
    chart.setOption(buildOptionRef.current())
    // Capture settled positions so subsequent updates re-seed from here.
    chart.on('finished', () => {
      const opt = chart.getOption() as { series?: Array<{ data?: Array<{ id?: string; x?: number; y?: number }> }> }
      const d = opt.series?.[0]?.data
      if (Array.isArray(d)) {
        for (const it of d) {
          if (it && it.id != null && typeof it.x === 'number' && typeof it.y === 'number') {
            posCache.current[it.id] = { x: it.x, y: it.y }
          }
        }
      }
    })
    const ro = new ResizeObserver(() => chart.resize())
    ro.observe(containerRef.current)
    return () => {
      ro.disconnect()
      chart.dispose()
      chartRef.current = null
    }
  }, [hasNodes, openDoc])

  // Refresh the option when data / active node changes (merge keeps layout).
  useEffect(() => {
    const chart = chartRef.current
    if (chart) chart.setOption(buildOption())
  }, [buildOption])

  const onResizeDown = useResizeDrag({
    axis: 'y',
    onStart: () => {
      startH.current = height
    },
    onDelta: (d) => {
      // The drag handle sits on the TOP edge of the panel, so dragging it
      // upward (d < 0) must grow the panel and dragging downward must shrink
      // it — i.e. the boundary follows the cursor. Negate the delta.
      setHeight(Math.max(MIN_H, Math.min(MAX_H, startH.current - d)))
    },
  })

  return (
    <div className="explorer-relgraph" data-region="relGraph">
      <div className="explorer-relgraph-handle" onMouseDown={onResizeDown} title={t('explorer.relGraphResize')} />
      <div className="explorer-relgraph-head">
        <span className="explorer-relgraph-title">{t('explorer.relGraph')}</span>
        <span className="explorer-relgraph-count">{nodes.length}</span>
      </div>
      <div className="explorer-relgraph-body" style={{ height }} ref={containerRef}>
        {!hasNodes && <div className="explorer-relgraph-empty">{t('explorer.relGraphEmpty')}</div>}
      </div>
    </div>
  )
}
