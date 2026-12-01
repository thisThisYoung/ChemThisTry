import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
  /** Label shown in the fallback, e.g. the doc type. */
  label?: string
  /**
   * When this value changes, any captured error is cleared so the boundary
   * recovers automatically (e.g. when the active document switches, or a viewer
   * is unmounted because its tab closed). Without this, an error thrown during
   * a viewer's *unmount* (which happens when the last tab closes and React
   * tears down the boundary alongside it) would otherwise escape to the
   * top-level boundary and blank the whole app.
   */
  resetKey?: string | number | null
}
interface State {
  error: Error | null
  resetKey?: string | number | null
}

/**
 * Contains render/runtime errors from a single Workspace component so a crash
 * in one (e.g. Ketcher's WASM failing to load) does NOT blank the whole app.
 */
export default class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey ?? null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  // Recover automatically when `resetKey` changes (doc switch / tab close), so
  // a transient unmount error does not stick and does not bubble upward.
  static getDerivedStateFromProps(props: Props, state: State): State | null {
    if (props.resetKey !== state.resetKey) {
      return { error: null, resetKey: props.resetKey ?? null }
    }
    return null
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ChemThisTry] component crashed:', error, info)
  }

  render() {
    // Only surface the crash fallback when a document is actually open. If the
    // error was thrown during a viewer's *unmount* (e.g. closing the last tab),
    // `resetKey` is already null and we render the normal (no-document) child
    // instead of a misleading "failed to render" message for a closed tab.
    if (this.state.error && this.props.resetKey != null) {
      return (
        <div
          style={{
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 24,
            color: 'var(--danger)',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 14, fontWeight: 600 }}>
            {this.props.label ?? 'This panel'} failed to render
          </div>
          <div
            style={{
              fontSize: 12,
              color: 'var(--text-secondary)',
              maxWidth: 460,
              overflow: 'auto',
              fontFamily: 'var(--font-mono)',
            }}
          >
            {this.state.error.message}
          </div>
          <button onClick={() => this.setState({ error: null })}>Retry</button>
        </div>
      )
    }
    return this.props.children
  }
}
