// Install the Node `Buffer` global BEFORE any other module is evaluated.
// Ketcher / ECharts / Pyodide read `Buffer` at module-eval time, and pptxgenjs
// (via jszip) calls `Buffer.isBuffer` / `Buffer.from` at export time. Importing
// this module performs the install as a side effect.
// See src/lib/bufferPolyfill.ts for why a naive `import { Buffer } from 'buffer'`
// does NOT work in dev (Vite pre-bundles the CJS polyfill with a default export
// only) and why the write must tolerate a READ-ONLY global (contextBridge).
import './lib/bufferPolyfill'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import './index.css'
// Install the web bridge (window.electron.ipcRenderer shim) before the app
// mounts. In the Electron build, window.electron is already provided by the
// preload, so this is a safe no-op there. In the browser build it enables the
// renderer (which only ever talks to the native layer via window.electron) to
// run unchanged.
import { installWebBridge } from './web-bridge'
import { initResponsive } from './store/responsiveStore'
import { initPwa } from './pwa'

installWebBridge()
// Track viewport width → isMobile / isTouch (drives the mobile layout).
initResponsive()
// Register the PWA (web build only; no-op in the Electron runtime).
initPwa()

// Mount the React tree. The web build inlines the entire bundle as a classic
// <script> that ArkWeb loads from $rawfile (file://-like, opaque origin) so it
// actually executes. That script lives in <head> and runs during head parsing
// — before <body> and #root exist — so calling createRoot() immediately would
// pass a null container and React throws "Target container is not a DOM
// element" (#299). Defer mounting until the DOM is fully parsed. This is a
// harmless no-op in every normal browser/Electron build.
function mountApp() {
  const container = document.getElementById('root')
  if (!container) return
  ReactDOM.createRoot(container).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountApp)
} else {
  mountApp()
}
