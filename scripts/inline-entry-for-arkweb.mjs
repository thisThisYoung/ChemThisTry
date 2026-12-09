#!/usr/bin/env node
// Inline the entry ES module + CSS into the HarmonyOS/ArkWeb index.html so the
// cold start loads with ZERO external <script src> / <link href> submodule
// requests.
//
// Why: ArkWeb refuses to fetch ES-module sub-resources from $rawfile — the
// document loads from an opaque null origin and the emitted <script type=module
// crossorigin src="./assets/index.js"> is CORS-blocked, which left a blank
// WebView. An onInterceptRequest shim in Index.ets proved unreliable for
// MODULE sub-resources under this SDK. Inlining only the entry (~9.5 MB) is
// far smaller than the old 41 MB monolith and keeps the heavy viewer chunks
// (Ketcher / 3Dmol / …) as on-demand dynamic imports.
//
// Run by harmonyos/sync-web.sh after copying dist-web into rawfile/www. The
// source dist-web keeps the standard multi-file ESM build (used by the web
// deploy + dev server); only the ArkWeb copy gets inlined.
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'

const dir = process.argv[2] || resolve(process.cwd(), 'harmonyos/entry/src/main/resources/rawfile/www')
const htmlPath = resolve(dir, 'index.html')
const jsPath = resolve(dir, 'assets/index.js')
const cssPath = resolve(dir, 'assets/index.css')

if (!existsSync(htmlPath) || !existsSync(jsPath)) {
  console.error('inline-entry-for-arkweb: missing index.html or assets/index.js under', dir)
  process.exit(1)
}

let html = readFileSync(htmlPath, 'utf8')
// Escape any literal closing tags so the inlined source cannot terminate the
// surrounding <script>/<style> early.
const js = readFileSync(jsPath, 'utf8').replace(/<\/script/gi, '<\\/script')
// CSS is OPTIONAL: the single-IIFE monolith build (vite.web.config.ts,
// format:'iife' + inlineDynamicImports) has Vite inject ALL styles into the JS
// bundle at runtime (no assets/index.css is emitted), while the ESM split
// build emits one. Handle both.
const css = existsSync(cssPath) ? readFileSync(cssPath, 'utf8').replace(/<\/style/gi, '<\\/style') : ''

const scriptRe = /<script([^>]*\ssrc=["']\.\/assets\/index\.js["'][^>]*)>\s*<\/script>/
const linkRe = /<link[^>]*\shref=["']\.\/assets\/index\.css["'][^>]*>/

if (!scriptRe.test(html)) {
  console.error('inline-entry-for-arkweb: entry <script src="./assets/index.js"> not found in', htmlPath)
  process.exit(1)
}

// IMPORTANT: pass a *function* as the replacement, not a template string.
// The inlined code contains literal `$&` / `$1` sequences (common in minified
// JS/CSS), and a string replacement would treat `$&` as "the whole match" and
// re-inject the external <script> tag back into the source — re-breaking the
// page. A function return value is inserted verbatim.
//
// ALWAYS inline the entry as a CLASSIC <script>. Vite tags the IIFE-monolith
// entry `<script type="module" crossorigin>` even though the bundle is an
// IIFE (format:'iife'), and executing an IIFE bundle as a module changes
// semantics (strict mode + top-level `this` becoming undefined) — legacy libs
// in the bundle rely on the global `this`. The v0.1.6 verified-working
// monolith shipped as a classic script; keep it that way.
html = html.replace(scriptRe, () => `<script>${js}</script>`)
if (css) {
  if (!linkRe.test(html)) {
    console.error('inline-entry-for-arkweb: <link href="./assets/index.css"> not found in', htmlPath)
    process.exit(1)
  }
  html = html.replace(linkRe, () => `<style>${css}</style>`)
}

writeFileSync(htmlPath, html, 'utf8')
console.log(
  `inline-entry-for-arkweb: inlined index.js + index.css into ${htmlPath} ` +
  `(${(html.length / 1024 / 1024).toFixed(2)} MB html)`
)
