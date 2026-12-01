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

if (!existsSync(htmlPath) || !existsSync(jsPath) || !existsSync(cssPath)) {
  console.error('inline-entry-for-arkweb: missing one of index.html / assets/index.js / assets/index.css under', dir)
  process.exit(1)
}

let html = readFileSync(htmlPath, 'utf8')
// Escape any literal closing tags so the inlined source cannot terminate the
// surrounding <script>/<style> early.
const js = readFileSync(jsPath, 'utf8').replace(/<\/script/gi, '<\\/script')
const css = readFileSync(cssPath, 'utf8').replace(/<\/style/gi, '<\\/style')

const scriptRe = /<script[^>]*\ssrc=["']\.\/assets\/index\.js["'][^>]*>\s*<\/script>/
const linkRe = /<link[^>]*\shref=["']\.\/assets\/index\.css["'][^>]*>/

if (!scriptRe.test(html)) {
  console.error('inline-entry-for-arkweb: entry <script src="./assets/index.js"> not found in', htmlPath)
  process.exit(1)
}
if (!linkRe.test(html)) {
  console.error('inline-entry-for-arkweb: <link href="./assets/index.css"> not found in', htmlPath)
  process.exit(1)
}

// IMPORTANT: pass a *function* as the replacement, not a template string.
// The inlined code contains literal `$&` / `$1` sequences (common in minified
// JS/CSS), and a string replacement would treat `$&` as "the whole match" and
// re-inject the external <script> tag back into the source — re-breaking the
// page. A function return value is inserted verbatim.
html = html.replace(scriptRe, () => `<script type="module">${js}</script>`)
html = html.replace(linkRe, () => `<style>${css}</style>`)

writeFileSync(htmlPath, html, 'utf8')
console.log(
  `inline-entry-for-arkweb: inlined index.js + index.css into ${htmlPath} ` +
  `(${(html.length / 1024 / 1024).toFixed(2)} MB html)`
)
