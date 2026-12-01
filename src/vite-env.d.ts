/// <reference types="vite/client" />

// KaTeX font files inlined as base64 via Vite's `?base64` suffix. Vite emits a
// string data-URL; declare the module shape so TS doesn't error on the import.
declare module '*.woff2?base64' {
  const src: string
  export default src
}
