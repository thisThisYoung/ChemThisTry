import { useEffect, useRef, useState, useCallback, useMemo, Fragment, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import ViewerFrame, { ToolButton, ViewerStatusBar, ExtraInfoButton } from '../workspace/ViewerFrame'
import { PortalFlyout } from '../workspace/PortalFlyout'
import { PanelSplit } from '../workspace/PanelSplit'
import { RadialToolMenu, type RadialToolItem } from './RadialToolMenu'
// @ts-ignore CSS resolved by Vite; tsc cannot resolve package subpath CSS
import 'ketcher-react/dist/index.css'
import { Editor, Icon, type IconName } from 'ketcher-react'
import type { Ketcher } from 'ketcher-core'
import { MolSerializer, KetSerializer, Pile } from 'ketcher-core'
// Ketcher's own bundled ring-template MOL strings (verbatim from
// ketcher-react/dist/index.js:3895). Deserialized into Structs so our fragment
// buttons dispatch the EXACT same action Ketcher's BottomToolbar does:
// editor.tool('template', { struct }).
import { KETCHER_RING_MOL } from './ketcherRingTemplates'
// @ts-ignore - aliased (electron.vite.config.ts) to a patch module that fixes
// Ketcher's Settings font dropdown inside Electron. Side-effect import: it
// loads the patch module (which patches FontFaceObserver.prototype.check at its
// own top level), so the very class Ketcher uses gets the fix.
import 'font-face-observer'
import { StandaloneStructServiceProvider, StandaloneStructService } from 'ketcher-standalone'
import { useCanvasExport } from '../../lib/canvasExport'
import { requestArticlerInsert } from '../../lib/articlerExport'
import { useT, translateFor, useLanguage, type Language } from '../../i18n'
import { ExportButton } from '../common/ExportButton'
import { exportVector, blobToDataUrl, insertIntoPowerPoint, type VectorFormat } from '../../lib/vectorExport'
import { isCapacitor, isTouchWeb, showInAppPreview, IS_WEB_BUILD } from '../../lib/webExport'
import { formatShortcut } from '../../lib/shortcut'
import { useProjectStore } from '../../store/projectStore'
import { useWorkspaceStore } from '../../store/workspaceStore'
import { viewerActions } from '../../lib/viewerActions'
import { molfileToSdf } from '../../lib/rdkitUtils'
import { useConsoleStore } from '../../store/consoleStore'
import { useResponsiveStore } from '../../store/responsiveStore'
import {
  subscribeSketchImport,
  getPendingSketchImport,
  clearPendingSketchImport,
  type PendingSketchImport,
} from '../../lib/sketcherDrop'
// Periodic-table data (atomic masses) shipped by ketcher-core. It is a runtime
// export but may be absent from this version's .d.ts typings, so we read it off
// the namespace with `any` to avoid a type error.
import * as KetcherCore from 'ketcher-core'
import { Settings, GripVertical, Eye, EyeOff, Lock, Unlock, X, FileInput, FolderOpen, ChevronDown } from 'lucide-react'

// ---------------------------------------------------------------------------
// WORKAROUND — make `ketcherProvider.getKetcher` resilient.
//
// `StandaloneStructService.calculate / check / transform` internally call
// `ketcherProvider.getKetcher(ketcherId)` and THROW
// "couldnt find ketcher instance N" whenever the active ketcher's id is not
// present in the global registry. Under React-StrictMode double-mounts (dev)
// and across document switches the registration/lookup can momentarily drift
// out of sync even though the ketcher is alive and usable.
//
// We wrap `getKetcher` once (module-level, idempotent) so that on a miss it
// returns the most-recently registered instance instead of throwing. The
// registry still holds every live ketcher, so the last entry is by definition
// the active one. `ensureKetcherRegistered` (below) additionally forces the
// key used by calculate to point at our ketcher.
// ---------------------------------------------------------------------------
(() => {
  const provider = (KetcherCore as unknown as {
    ketcherProvider?: {
      getKetcher: (id?: unknown) => unknown
      ketcherInstances: Map<unknown, unknown>
      __cttGetKetcherPatched?: boolean
    }
  }).ketcherProvider
  if (!provider || provider.__cttGetKetcherPatched) return
  const orig = provider.getKetcher.bind(provider)
  provider.getKetcher = function (id?: unknown) {
    try {
      const found = orig(id)
      if (found) return found
    } catch (e) {
      if (id != null) {
        const insts = Array.from(provider.ketcherInstances.values())
        if (insts.length) {
          console.warn(
            `[CTT-Sketcher] getKetcher(${String(id)}) missed — falling back to the last of ${insts.length} registered instance(s)`,
          )
          return insts[insts.length - 1]
        }
      }
      throw e
    }
    // id was falsy (or nothing found): fall back to the last registered instance
    const insts = Array.from(provider.ketcherInstances.values())
    return insts.length ? insts[insts.length - 1] : undefined
  } as unknown as typeof provider.getKetcher
  provider.__cttGetKetcherPatched = true
})()

// ---------------------------------------------------------------------------
// WORKAROUND (the real fix for "couldnt find ketcher instance N").
//
// Vite pre-bundles `ketcher-standalone` into its OWN chunk
// (node_modules/.vite/deps/index.modern-*.js) that ships a SEPARATE
// `ketcherProvider` singleton — distinct from the one `ketcher-react` and this
// module use. `StandaloneStructService.check/calculate/transform/...` all call
// `this.getStandardServerOptions(options)` -> `pickStandardServerOptions(id)`
// -> `ketcherProvider.getKetcher(id)`, but that lookup hits the *standalone*
// provider, whose registry is empty (the ketcher was registered into the OTHER
// provider). Hence the throw, and why patching the other provider never helped.
//
// Fix: replace `getStandardServerOptions` on the IndigoService prototype
// (exported as `StandaloneStructService`) with a local builder that returns the
// exact same option object WITHOUT ever consulting ketcherProvider. This covers
// check, calculate, aromatize, dearomatize, clean, CIP and explicit-H at once.
// ---------------------------------------------------------------------------
// Module-level handle to the most-recently-initialized ketcher. The patched
// `getStandardServerOptions` below reads `editor.options().ignoreChiralFlag`
// from here, because it cannot reach the ketcher through ketcherProvider
// (the standalone provider's registry is empty — that is the whole bug).
// Typed `any` on purpose: we only touch it inside a try/catch and read a
// single nested boolean, so a precise type would add noise without safety.
let cttActiveKetcher: any

(() => {
  // `StandaloneStructService` IS the `IndigoService` class whose prototype we
  // must patch. (`StandaloneStructServiceProvider` is only the factory and has
  // no such method.) `getStandardServerOptions` is `private` in the .d.ts, so
  // we cast through `unknown` to reach the runtime prototype.
  const SSS = StandaloneStructService as unknown as {
    prototype?: {
      getStandardServerOptions?: (o?: Record<string, unknown>) => unknown
      __cttGSSPatched?: boolean
    }
  }
  const proto = SSS?.prototype
  if (!proto || proto.__cttGSSPatched) return
  if (typeof proto.getStandardServerOptions !== 'function') {
    console.warn('[CTT-Sketcher] StandaloneStructService.getStandardServerOptions not found — patch skipped')
    return
  }
  proto.getStandardServerOptions = function (options?: Record<string, unknown>) {
    const opts = options ?? {}
    let ignoreNoChiralFlag = false
    try {
      const ed = cttActiveKetcher?.editor
      if (ed && typeof ed.options === 'function') {
        const o = ed.options()
        if (o && typeof o === 'object') {
          ignoreNoChiralFlag = !!(o as { ignoreChiralFlag?: boolean }).ignoreChiralFlag
        }
      }
    } catch {
      // non-fatal: fall back to false (the ketcher default)
    }
    return {
      'dearomatize-on-load': opts['dearomatize-on-load'],
      'aromaticity-model': 'generic',
      'smart-layout': opts['smart-layout'],
      'ignore-stereochemistry-errors': opts['ignore-stereochemistry-errors'],
      'mass-skip-error-on-pseudoatoms': opts['mass-skip-error-on-pseudoatoms'],
      'gross-formula-add-rsites': opts['gross-formula-add-rsites'],
      'gross-formula-add-isotopes': opts['gross-formula-add-isotopes'],
      'ignore-no-chiral-flag': ignoreNoChiralFlag,
      'aromatize-skip-superatoms': true,
    }
  }
  proto.__cttGSSPatched = true
  console.info('[CTT-Sketcher] StandaloneStructService.getStandardServerOptions patched (bypasses ketcherProvider)')
})()

// ---------------------------------------------------------------------------
// WORKAROUND (third leg — patch the only remaining provider accessor).
//
// `IndigoService.layout` (== StandaloneStructService) is the ONE structService
// method that still reaches into `ketcherProvider` AFTER getStandardServerOptions
// is patched: it computes `render-label-mode` via
//     getLabelRenderModeForIndigo(this.ketcherId)
// which does `ketcherProvider.getKetcher(id).editor.options().showHydrogenLabels`.
// That `getKetcher` lookup can throw "couldnt find ketcher instance" when the
// registry is out of sync (React StrictMode remounts + document switches).
//
// Why we can't just null `this.ketcherId` from the outside: `createApi`
// (ketcher-react/dist/index.js:89) returns `Object.assign(info, { layout:
// structService.layout.bind(structService), ... })` — `ketcher.structService` is
// the `info()` Promise with *bound* methods, so writing `ss.ketcherId = null`
// only sets a property on the Promise, NOT on the real `IndigoService` (the
// `this` locked in `layout`). And `ketcher-core` is an ES-module namespace, so
// its `getLabelRenderModeForIndigo` export is READ-ONLY and can't be reassigned.
//
// Fix: wrap `layout` on the `StandaloneStructService` PROTOTYPE so that, for the
// duration of the synchronous body, the instance's `ketcherId` is blanked. That
// makes the `render-label-mode` expression short-circuit to `undefined` (Indigo
// default = OFF) and never call getLabelRenderModeForIndigo. Because `createApi`
// does `structService.layout.bind(structService)` at editor-init time (AFTER our
// module-level patch runs), the bound function is our wrapper and `this` resolves
// to the real IndigoService — so `this.ketcherId = null` is the right object.
// getStandardServerOptions is already patched to read cttActiveKetcher, not
// ketcherId, so blanking it has no other effect.
// ---------------------------------------------------------------------------
function patchStandaloneLayout(): void {
  const proto = (StandaloneStructService as any)?.prototype as any
  if (!proto || proto.__cttLayoutPatched) return
  // Wrap a structService method so its `render-label-mode` lookup
  // (`getLabelRenderModeForIndigo(this.ketcherId) → ketcherProvider.getKetcher`)
  // can't throw "couldnt find ketcher instance" on StrictMode registry drift.
  // We blank `this.ketcherId` for the synchronous body so the expression
  // short-circuits to `undefined` (Indigo default label mode = OFF) and never
  // touches the provider. `getStandardServerOptions` is already patched to read
  // cttActiveKetcher, so blanking ketcherId here has no other effect.
  // `createApi` binds these methods (structService.<m>.bind(structService)) at
  // editor-init time — AFTER this module-level patch — so `this` is the real
  // IndigoService and `this.ketcherId = null` hits the correct object.
  const wrapBlankingKetcherId = (name: string) => {
    const orig = proto[name]
    if (typeof orig !== 'function') {
      console.warn(`[CTT-Sketcher] StandaloneStructService.${name} not found — patch skipped`)
      return
    }
    proto[name] = function (...args: any[]) {
      const self = this as any
      const saved = self.ketcherId
      self.ketcherId = null
      try {
        return orig.apply(self, args)
      } finally {
        self.ketcherId = saved
      }
    }
  }
  wrapBlankingKetcherId('layout')
  // Export path: getSketchSvg → k.generateImage → generateImageAsBase64 is the
  // OTHER method that computes `render-label-mode` via getLabelRenderModeForIndigo.
  wrapBlankingKetcherId('generateImageAsBase64')
  proto.__cttLayoutPatched = true
  console.info(
    '[CTT-Sketcher] StandaloneStructService.layout / generateImageAsBase64 patched (blank ketcherId during call)',
  )
}
patchStandaloneLayout()

// ---------------------------------------------------------------------------
// WORKAROUND — fix Ketcher's "Show hydrogen labels" element detection.
//
// In `ketcher-core` (dist/index.js), `ReAtom.show` calls
// `displayHydrogen(struct, this, …)` (line ~13696) and reads `atom.label.text`
// to decide whether an atom is a carbon (label 'c') and therefore whether to
// draw implicit-H labels. BUT the rendered label object is not assigned to
// `this.label` until line ~14304 (`atom.label = label`), which runs AFTER
// `displayHydrogen`. So on the FIRST render of a ReAtom (and every time
// `editor.options()` rebuilds the renderer with fresh ReAtom instances — which
// is exactly what our Settings panel does on every change), `this.label` is
// still `undefined`, `atom.label.text` resolves to `void 0`, and the
// `label !== 'c'` test degenerates to `void 0 !== 'c'` === true. The result:
// every non-Off mode paints implicit-H labels on CARBON too (e.g. propane shows
// CH3-CH2-CH3 in modes that should be C-C-C), making the toggle look dead.
//
// Fix: install a `label` accessor on the ReAtom PROTOTYPE with a backing field.
//   • get  — if a real Label has been set (backing field present) return it,
//            otherwise synthesize `{ text: this.a.label }` so the early
//            `displayHydrogen` call sees the correct element on the first frame.
//   • set  — store the rendered Label in the backing field. Do NOT clobber
//            `this.a.label` (the structural element string 'C'/'O'/…), and keep
//            the Label so later `.rbb` / `.path` reads keep working.
//
// This satisfies BOTH consumers (displayHydrogen's element check AND the later
// geometry reads) and survives `editor.options()`-driven renderer rebuilds.
// Installed ONCE at module load so it is present on every ReAtom the renderer
// ever creates.
// ---------------------------------------------------------------------------
let cttReAtomLabelPatched = false
function ensureReAtomLabelPatch(): void {
  if (cttReAtomLabelPatched) return
  try {
    const ReAtom = (KetcherCore as unknown as { ReAtom?: { prototype?: any } }).ReAtom
    const proto = ReAtom?.prototype
    if (!proto) {
      console.warn('[CTT-Sketcher] ReAtom not found — label shim skipped')
      return
    }
    if (Object.getOwnPropertyDescriptor(proto, 'label')) {
      cttReAtomLabelPatched = true
      return
    }
    const BACKING = '__cttRenderedLabel'
    Object.defineProperty(proto, 'label', {
      configurable: true,
      get(this: any) {
        if (this[BACKING] !== undefined) return this[BACKING]
        const l = this?.a?.label
        const text = typeof l === 'string' ? l : (l && l.text) || ''
        return { text }
      },
      set(this: any, v: any) {
        this[BACKING] = v
      },
    })
    cttReAtomLabelPatched = true
    console.info('[CTT-Sketcher] ReAtom.label shim installed (Show-hydrogen-labels now element-aware)')
  } catch {
    /* non-fatal */
  }
}
ensureReAtomLabelPatch()

// ---------------------------------------------------------------------------
// installHoverGuard — drop any path whose serialised `d` contains
// NaN / Infinity / undefined BEFORE Ketcher inserts it into the SVG.
//
// ROOT CAUSE (Windows / HarmonyOS ArkWeb only):
// When you hover a CHEMICAL BOND, Ketcher builds a hover/selection outline whose
// `d` attribute can contain NaN coordinates (e.g. an uninitialised `bond.angle`
// feeding getSelectionContour). Chromium (macOS) SILENTLY DROPS a path that
// contains NaN coordinates, so no stray line ever appears there. But ArkWeb and
// the Windows WebView render NaN coordinates as a polyline drawn FROM (0,0) to
// the first finite point — visually "a green outline shooting to the canvas
// origin when you hover a bond". Atoms never trigger it because their hover
// contours are built from element geometry that is always finite.
//
// FIX: Render.addReObjectPath is the SINGLE chokepoint through which EVERY
// Ketcher path — molecule skeleton, hover plate, selection contour — is inserted
// into the SVG. We wrap it once and skip any path whose `d` is non-finite.
// Legitimate paths never contain NaN, so only the broken overlay contour is
// dropped; molecule rendering is completely untouched. This is engine-agnostic
// and also makes macOS immune to the same latent data, so we no longer depend on
// a renderer-specific quirk.
//
// Installed ONCE via the live Render instance (its constructor.prototype) — we
// do NOT rely on ketcher-core's export name, which is minified/unstable.
// ---------------------------------------------------------------------------
let cttHoverGuardPatched = false
function installHoverGuard(ketcher?: unknown): void {
  if (cttHoverGuardPatched) return
  const controller = getZoomController(ketcher)
  const render = controller?.render ?? (ketcher as any)?.editor?.render
  const RenderClass = render?.constructor
  if (!RenderClass || typeof RenderClass.prototype?.addReObjectPath !== 'function') {
    console.warn('[CTT-Sketcher] Render.addReObjectPath not resolvable — hover guard skipped')
    return
  }
  try {
    const orig = RenderClass.prototype.addReObjectPath
    RenderClass.prototype.addReObjectPath = function cttAddReObjectPath(
      group: any,
      visel: any,
      path: any,
      ...rest: any[]
    ) {
      try {
        const isBad = (p: any): boolean => {
          if (!p) return true
          let d: any = ''
          try {
            d = typeof p.attr === 'function' ? p.attr('d') : ''
          } catch {
            /* ignore */
          }
          if ((!d || d === 'M0,0') && p.node && typeof p.node.getAttribute === 'function') {
            try {
              d = p.node.getAttribute('d') || ''
            } catch {
              /* ignore */
            }
          }
          if (d == null) d = ''
          return /NaN|Infinity|undefined/.test(String(d))
        }
        const list = Array.isArray(path) ? path : [path]
        const filtered = list.filter((p: any) => !isBad(p))
        // If EVERY path in this call is non-finite, drop the whole call —
        // never inject a (0,0) green line.
        if (filtered.length === 0) return
        // If only SOME were bad, re-invoke with the clean subset.
        if (filtered.length !== list.length) {
          return orig.call(this, group, visel, filtered, ...rest)
        }
        return orig.call(this, group, visel, path, ...rest)
      } catch {
        // On any guard failure, fall back to the original behaviour.
        return orig.call(this, group, visel, path, ...rest)
      }
    }
    cttHoverGuardPatched = true
    console.info('[CTT-Sketcher] hover/selection NaN path guard installed')
  } catch {
    /* non-fatal */
  }
	// -------------------------------------------------------------------------
	// REAL FIX for the "green line from the canvas origin" selection artifact.
	//
	// ROOT CAUSE (verified against ketcher-core source, not guessed):
	// The selection / highlight plate of an atom or bond is built ONCE in
	// `ReStruct.showItemSelection` (ketcher-core:45069) and CACHED on
	// `item.selectionPlate`. `showItemSelection` only (re)builds the plate when
	// `!exists` — on every later selection it merely calls
	// `item.selectionPlate.show()` on the cached path. Crucially,
	// `ReStruct.update()` (44719) does NOT call setSelection / showItemSelection
	// at all (it only rebuilds the skeleton via showAtoms/showBonds), so a plate
	// built during the FIRST paint — when the canvas is still 0×0 / the viewBox
	// has not yet been restored — stays anchored at the SVG origin and is cached
	// forever. The molecule SKELETON is fine precisely because `update()` rebuilds
	// it; only the cached selection contour keeps the stale, origin-anchored
	// geometry. Hover is unaffected because its plate is rebuilt on every hover
	// (makeHoverPlate / setHover), not cached. Toggling ANY setting calls
	// `editor.options()`, which FULLY RECREATES the renderer and therefore every
	// selection plate — that is exactly why any setting change clears the bug and
	// it never returns. macOS tolerates it only because Chromium drops the
	// degenerate contour; ArkWeb / Windows WebView paint it as the green line.
	//
	// FIX: when an item becomes selected, discard any previously-cached plate
	// (remove its DOM node + drop the reference) BEFORE delegating to the original
	// `showItemSelection`. With the cache cleared, the original rebuilds the plate
	// from the CURRENT geometry on every selection — identical to what a full
	// renderer recreate does, but without the heavy recreate. Impact is
	// negligible: setSelection runs only on actual selection changes, not per
	// frame, and only the (few) selected items are rebuilt.
	// -------------------------------------------------------------------------
	try {
		const ReStructClassSIS = render?.ctab?.constructor
		if (ReStructClassSIS && typeof ReStructClassSIS.prototype?.showItemSelection === 'function') {
			const origSIS = ReStructClassSIS.prototype.showItemSelection
			ReStructClassSIS.prototype.showItemSelection = function cttShowItemSelection(item: any, selected?: any) {
				try {
					if (selected) {
						const oldPlate = item?.selectionPlate
						const oldInfo = item?.additionalInfo
						if (oldPlate || oldInfo) {
							try {
								const visel = item?.visel
								if (Array.isArray((visel as any)?.paths)) {
									;(visel as any).paths = (visel as any).paths.filter(
										(p: any) => p !== oldPlate && p !== oldInfo
									)
								}
								;(oldPlate as any)?.remove?.()
								;(oldInfo as any)?.remove?.()
							} catch {
								/* ignore */
							}
							item.selectionPlate = null
							item.additionalInfo = null
						}
					}
				} catch {
					/* ignore — fall through to original */
				}
				return origSIS.call(this, item, selected)
			}
			console.info('[CTT-Sketcher] ReStruct.showItemSelection stale-plate purge installed')
		}
	} catch {
		/* non-fatal */
	}
}


// Dump ketcher / structService / registry state to pinpoint a
// "couldnt find ketcher instance N" failure in the console. Called from the
// Check / Calculate catch blocks so the active ids and the registry keys are
// visible exactly when the call fails.
function logRegistryDiagnostics(
  label: string,
  k: { id?: unknown; structService?: { ketcherId?: unknown } } | null,
) {
  try {
    const kp = (KetcherCore as unknown as {
      ketcherProvider?: { ketcherInstances?: Map<unknown, unknown> }
    }).ketcherProvider
    const keys = kp?.ketcherInstances ? Array.from(kp.ketcherInstances.keys()).map(String) : []
    console.warn(
      `[CTT-Sketcher][${label}] registry keys=[${keys.join(', ')}] | ketcherRef.id=${String(
        (k as { id?: unknown })?.id,
      )} | structService.ketcherId=${String(
        (k as { structService?: { ketcherId?: unknown } })?.structService?.ketcherId,
      )}`,
    )
  } catch (e) {
    console.warn(`[CTT-Sketcher][${label}] diagnostics error`, e)
  }
}

// Our own Ketcher-compatible settings panel (covers all of Ketcher's native
// Settings content in 7 tabs). Replaces the proxy to Ketcher's built-in dialog.
import SketcherSettings from './SketcherSettings'
// Hide Ketcher's built-in toolbars — we render our own 5-region layout.
import './sketcher-layout.css'

// NOTE: Ketcher's Settings → SystemFonts font dropdown is fixed by the
// FontFaceObserver.prototype.check patch that lives in the redirected module
// `src/patches/font-face-observer.ts` (wired via the
// `ctt-font-face-observer-patch` resolver plugin in electron.vite.config.ts).
// The side-effect import just below loads that patch so the very
// FontFaceObserver class Ketcher uses is patched before
// <Editor /> mounts. No DOM-level workaround is needed.

// Chemistry-sketcher-style keyboard shortcuts for the 2D sketcher.
//
// IMPORTANT — how tool switching ACTUALLY works in Ketcher 3.15:
//   Ketcher ships its OWN keyboard shortcuts. The hotkey listener is bound to
//   Ketcher's own root element (NOT document) via `initKeydownListener(element)`
//   -> `keyHandle` -> `keyNorm.lookup(hotKeys, event)` (ketcher-react:21159 /
//   21311). The built-in map already covers exactly the chemistry-sketcher keys we want:
//     1=single bond, 2=double bond, 3=triple bond, 4=wedge(up), 5=hash(down),
//     6=wavy(either), e=eraser, 0=select(lasso), plus element letters c/n/o…
//   So the ONLY thing we must do is make sure the key event REACHES that root
//   element. We must NOT stopPropagation() on those keys — doing so was the bug
//   that silently killed Ketcher's native shortcuts (it cut the event off before
//   it reached Ketcher's listener). Space is our one custom addition (select the
//   whole molecule) and is handled separately below.

// Labels are used ONLY for the console log. Tool switching itself is left to
// Ketcher's native keyboard handler (see the long comment above) — we never
// drive it ourselves, because intercepting those keys was what broke it.
const SHORTCUT_LABELS: Record<string, string> = {
  '0': 'Select (lasso)',
  '1': 'Single bond',
  '2': 'Double bond',
  '3': 'Triple bond',
  '4': 'Wedge bond (up)',
  '5': 'Hash bond (down)',
  '6': 'Wavy bond (either)',
  e: 'Eraser',
}

// Ketcher's built-in toolbar is rendered in the MAIN DOM with hardcoded English
// `title` attributes and exposes NO i18n hook. We localize the hover tooltips by
// walking the rendered DOM after Ketcher builds it and rewriting `title` (and a
// matching `aria-label`) using our own translation tables. This map is the
// English-source → i18n-key lookup used by that post-process. Strings were
// extracted from ketcher-react's built toolbar (node_modules/ketcher-react/dist).
const KETCHER_TITLE_MAP: Record<string, string> = {
  'Select': 'sketcher.tool.select',
  'Bond': 'sketcher.tool.bond',
  'Chain': 'sketcher.tool.chain',
  'Erase': 'sketcher.tool.erase',
  'Hand tool': 'sketcher.tool.hand',
  'Template': 'sketcher.tool.template',
  'R-Group': 'sketcher.tool.rgroup',
  'R-Group Fragment Tool': 'sketcher.tool.rgroupFragment',
  'R-Group Label Tool': 'sketcher.tool.rgroupLabel',
  'Periodic Table': 'sketcher.tool.periodicTable',
  'Shape Rectangle': 'sketcher.tool.shapeRectangle',
  'Shape Line': 'sketcher.tool.shapeLine',
  'Shape Ellipse': 'sketcher.tool.shapeEllipse',
  'Add text': 'sketcher.tool.text',
  'Charge': 'sketcher.tool.charge',
  'Charge Plus': 'sketcher.tool.chargePlus',
  'Charge Minus': 'sketcher.tool.chargeMinus',
  'Attachment Point Tool': 'sketcher.tool.attachmentPoint',
  'Rotate Tool': 'sketcher.tool.rotate',
  'Horizontal Flip': 'sketcher.tool.hFlip',
  'Reaction Plus Tool': 'sketcher.tool.reactionPlus',
  'Reaction Auto-Mapping Tool': 'sketcher.tool.reactionAutomap',
  'Reaction Unmapping Tool': 'sketcher.tool.reactionUnmap',
  'Reaction Mapping Tool': 'sketcher.tool.reactionMap',
  'Atom': 'sketcher.tool.atom',
  'Aromatize': 'sketcher.tool.aromatize',
  'Dearomatize': 'sketcher.tool.dearomatize',
  'Calculate CIP': 'sketcher.tool.calcCip',
  'CIP': 'sketcher.tool.cip',
  'Check Structure': 'sketcher.tool.checkStructure',
  'Check': 'sketcher.tool.check',
  'Clean Up': 'sketcher.tool.cleanUp',
  'Layout': 'sketcher.tool.layout',
  'Enhanced Stereo': 'sketcher.tool.enhancedStereo',
  'Functional Groups': 'sketcher.tool.functionalGroups',
  'Settings': 'sketcher.tool.settings',
  'Undo': 'sketcher.tool.undo',
  'Redo': 'sketcher.tool.redo',
  'Copy': 'sketcher.tool.copy',
  'Paste': 'sketcher.tool.paste',
  'Cut': 'sketcher.tool.cut',
  'Copy Image': 'sketcher.tool.copyImage',
  'Zoom In': 'sketcher.tool.zoomIn',
  'Zoom Out': 'sketcher.tool.zoomOut',
  'Zoom 100%': 'sketcher.tool.zoom100',
  'Fullscreen mode': 'sketcher.tool.fullscreen',
  'About': 'sketcher.tool.about',
  'Open…': 'sketcher.tool.open',
  'Save': 'sketcher.tool.save',
  'Save As…': 'sketcher.tool.saveAs',
  'Clear Canvas': 'sketcher.tool.clearCanvas',
  '3D Viewer': 'sketcher.tool.viewer3d',
  'Add Image': 'sketcher.tool.addImage',
  'Recognize Molecule': 'sketcher.tool.recognize',
  'S-Group': 'sketcher.tool.sgroup',
  'Select All': 'sketcher.tool.selectAll',
  'Deselect All': 'sketcher.tool.deselectAll',
  'Reset to Select Tool': 'sketcher.tool.resetSelect',
  'Lasso Selection': 'sketcher.tool.lasso',
  'Rectangle Selection': 'sketcher.tool.rectSelect',
  'Fragment Selection': 'sketcher.tool.fragmentSelect',
}

// A small default structure (aspirin) so the editor isn't empty on open.
const DEFAULT_MOL = `aspirin
  KetcherReact 2.13.0

 21 21  0  0  0  0            999 V2000
   -1.2240   -0.7140    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
   -1.2240    0.7140    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    0.0000    1.4280    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    1.2240    0.7140    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    1.2240   -0.7140    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    0.0000   -1.4280    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    2.4480    1.4280    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    2.4480    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    3.6720    0.7140    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
    3.6720   -0.7140    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0
    4.8960    0.0000    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
   -2.4480   -1.4280    0.0000 O   0  0  0  0  0  0  0  0  0  0  0  0
   -0.0000    2.8420    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
    2.4480    2.3420    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
    4.8960   -1.4280    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
    3.6720   -1.6280    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
    5.8200    0.7140    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
   -2.4480   -2.3420    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
   -3.3720   -1.4280    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
   -0.0000   -2.8420    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
   -2.4480    1.4280    0.0000 H   0  0  0  0  0  0  0  0  0  0  0  0
    1  2  2  0  0  0  0
    2  3  1  0  0  0  0
    3  4  2  0  0  0  0
    4  5  1  0  0  0  0
    5  6  2  0  0  0  0
    6  1  1  0  0  0  0
    4  7  1  0  0  0  0
    4  8  1  0  0  0  0
    8  9  2  0  0  0  0
    8 10  1  0  0  0  0
   10 11  2  0  0  0  0
    1 12  1  0  0  0  0
    3 13  1  0  0  0  0
    7 14  1  0  0  0  0
   10 15  1  0  0  0  0
   10 16  1  0  0  0  0
   11 17  1  0  0  0  0
   12 18  1  0  0  0  0
   12 19  1  0  0  0  0
    6 20  1  0  0  0  0
    2 21  1  0  0  0  0
M  END
`

// ---------------------------------------------------------------------------
// ACS 1996 drawing-style presets (chemistry-journal convention).
//
// IMPORTANT — these must use Ketcher's INTERNAL render-option keys (fontsz,
// fontszUnit, bondThickness, font), NOT the kebab-case keys exposed by the
// Settings dialog UI. `ketcher.setSettings()` only forwards a tiny whitelist
// (bondThickness …) and silently drops the kebab keys, so the previous
// `render-font-size` presets were no-ops. We apply these via
// `editor.setOptions(JSON.stringify(opts))` instead, which merges them straight
// into the live Render options.
//
// NOTE: the preset intentionally does NOT set `showHydrogenLabels`. That toggle
// is a *user preference* (set via the Settings dialog), not part of the drawing
// style, so we must never clobber it here. Ketcher's own default for it is
// 'Terminal and Hetero' (heteroatoms + terminal atoms show their H), which is
// exactly what we keep unless the user changes it.
// ---------------------------------------------------------------------------
type SketcherStyleMode = 'default' | 'acs1996'
const SKETCHER_STYLES: Record<SketcherStyleMode, Record<string, unknown>> = {
  // ChemThisTry default: thicker bonds, Arial, comfortable 20px labels.
  default: {
    fontsz: 20,
    fontszUnit: 'px',
    fontszsub: 20,
    fontszsubUnit: 'px',
    font: 'Arial',
    bondThickness: 1.6,
    bondThicknessUnit: 'px',
    // Hide Ketcher's enhanced-stereo fragment flag ("ABS"/"AND"/"OR"). For a
    // single absolute chiral center this label is redundant noise; the wedge /
    // dash bonds already convey the stereochemistry. Set false to keep it.
    showStereoFlags: false,
  },
  // ACS 1996 (J. Org. Chem. style): thin 0.6 px bonds, Arial, smaller labels.
  acs1996: {
    fontsz: 14,
    fontszUnit: 'px',
    fontszsub: 9,
    fontszsubUnit: 'px',
    font: 'Arial',
    bondThickness: 0.6,
    bondThicknessUnit: 'px',
    showStereoFlags: false,
  },
}

// Read a File as a base64 DataURL string (used for binary .cdx import).
function readFileAsDataURL(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const rd = new FileReader()
    rd.onload = () => resolve(rd.result as string)
    rd.onerror = () => reject(rd.error ?? new Error('FileReader failed'))
    rd.readAsDataURL(file)
  })
}

// Extract an array of numeric ids from one field of Ketcher's selection
// object. Ketcher 3.x is inconsistent about the runtime shape: it may be a
// number[], a Set<number>, a Map<number, …>, or an array of {id} objects.
// Normalise all of those to number[].
function extractIds(sel: unknown, key: 'atoms' | 'bonds'): number[] {
  const v = (sel as Record<string, unknown> | null | undefined)?.[key]
  if (v == null) return []
  if (Array.isArray(v)) {
    if (typeof v[0] === 'number') return v as number[]
    if (v[0] && typeof v[0] === 'object') {
      return (v as Array<{ id?: unknown }>).map((o) => Number((o as { id?: unknown }).id)).filter((n) => !Number.isNaN(n))
    }
    return []
  }
  if (typeof v === 'object') {
    // Set or Map → take the keys (atom/bond ids).
    const anyV = v as { keys?: () => Iterable<unknown>; values?: () => Iterable<unknown> }
    const src = anyV.keys ? anyV.keys() : anyV.values ? anyV.values() : []
    return Array.from(src)
      .map((x) => (typeof x === 'number' ? x : Number((x as { id?: unknown })?.id)))
      .filter((n) => !Number.isNaN(n))
  }
  if (typeof v === 'number') return [v]
  return []
}

// Read the current atom/bond id lists from Ketcher's structure. Returns null
// if the structure isn't available (not yet initialised). On Ketcher 3.x the
// CoreEditor exposes `struct` as a *method* (no-arg getter / with-arg setter)
// returning the molecule whose `atoms`/`bonds` are Maps keyed by id.
// Resolve the currently active Ketcher tool into a short readable name for the
// mouse-operation log. We read it SYNCHRONOUSLY from `ketcher.editor.tool()`
// (ketcher-react:26378 — a *method*; when called with NO arguments it returns
// the live tool *instance*, `this._tool`, at :26381-26382). NOTE: it is a
// method, not a getter, so it MUST be invoked (`tool()`). Reading `editor.tool`
// without calling it just returns the function object — that was the reason
// the log printed "function" instead of the tool name.
// This is always accurate; the native tool-switch path does NOT dispatch
// `editor.events.selectTool`, so an event subscription would never fire and
// always log "unknown".
//   • BondTool exposes `.type` (1=single/2=double/3=triple) and `.stereo`
//     (0=none/1=up-wedge/4=either-wavy/6=down-hash) in `bondProps`
//     (ketcher-react:22424) — NOT on the tool itself.
//   • TemplateTool stores the chosen template's struct as `.template.molecule`
//     (ketcher-react:20358); the Struct carries the template name in `.name`
//     (ketcher-core:7101, e.g. "Benzene"/"Cyclopentadiene"), so we surface that
//     to tell one ring template from another.
//   • Any other tool: take the constructor name, strip the minified trailing
//     digit + "Tool" suffix. The dist appends a digit to avoid collisions
//     (e.g. `SelectTool2`, `SimpleObjectTool2`), so we must also drop the `2`.
function describeActiveTool(ketcher: Ketcher | null): string {
  const ed = (ketcher as unknown as { editor?: { tool?: () => unknown } } | null)?.editor
  let tool: unknown
  try {
    tool = ed?.tool ? ed.tool() : null
  } catch {
    return 'unknown'
  }
  if (!tool || typeof tool !== 'object') return 'unknown'
  const t = tool as {
    bondProps?: { type?: number; stereo?: number }
    atomProps?: { label?: string }
    template?: { molecule?: { name?: string } }
    constructor?: { name?: string }
  }
  // BondTool stores its type/stereo in `bondProps` (ketcher-react:22424), NOT
  // on the tool itself. type: 1=single/2=double/3=triple; stereo: 0=none/
  // 1=up-wedge/4=either-wavy/6=down-hash.
  if (t.bondProps && typeof t.bondProps.type === 'number') {
    const tp = t.bondProps.type
    const kind = tp === 1 ? 'single' : tp === 2 ? 'double' : tp === 3 ? 'triple' : String(tp)
    let stereo = ''
    const st = t.bondProps.stereo
    if (st === 1) stereo = '-up'
    else if (st === 4) stereo = '-either'
    else if (st === 6) stereo = '-down'
    return `bond-${kind}${stereo}`
  }
  // TemplateTool: show the actual template name so rings are distinguishable.
  if (t.template && typeof t.template.molecule?.name === 'string' && t.template.molecule.name) {
    const slug = t.template.molecule.name
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-')
      .replace(/[^a-z0-9-]/g, '')
    return slug ? `template:${slug}` : 'template'
  }
  const cname = t.constructor?.name ?? ''
  // Drop "Tool" AND any trailing minified digit (e.g. SelectTool2→select).
  const base = cname.replace(/Tool\d*$/, '').toLowerCase()
  if (base === 'atom') {
    const lbl = t.atomProps?.label
    if (lbl) return `atom-${lbl.toLowerCase()}`
  }
  return base || 'unknown'
}

function readStructIds(ketcher: Ketcher | null): { atoms: number[]; bonds: number[] } | null {
  if (!ketcher) return null
  try {
    const ed = ketcher.editor as unknown as {
      struct?: unknown
      getStruct?: () => unknown
    }
    let mol: { atoms?: Map<number, unknown>; bonds?: Map<number, unknown> } | null = null
    const s = ed.struct
    if (typeof s === 'function') {
      // `struct()` with no args returns the current molecule (the setter form
      // takes an arg). Call with the editor as `this`.
      const maybeMol = (s as () => unknown).call(ed)
      if (maybeMol && typeof maybeMol === 'object') {
        mol = maybeMol as { atoms?: Map<number, unknown>; bonds?: Map<number, unknown> }
      }
    } else if (s && typeof s === 'object') {
      mol = s as { atoms?: Map<number, unknown>; bonds?: Map<number, unknown> }
    } else if (typeof ed.getStruct === 'function') {
      const maybeMol = ed.getStruct()
      if (maybeMol && typeof maybeMol === 'object') {
        mol = maybeMol as { atoms?: Map<number, unknown>; bonds?: Map<number, unknown> }
      }
    }
    if (!mol || !mol.atoms) return null
    return {
      atoms: Array.from(mol.atoms.keys()),
      bonds: Array.from(mol.bonds ? mol.bonds.keys() : []),
    }
  } catch {
    return null
  }
}

// The full structure object (with `frags`, `atoms`, `bonds` Maps). Used to
// resolve molecule (fragment) membership for the Space shortcut. Returns null
// if the structure isn't available yet.
type MolStruct = {
  atoms: Map<number, { fragment?: number }>
  bonds: Map<number, { begin: number; end: number }>
  frags: Map<number, unknown>
  getFragmentIds?: (fid: number | number[]) => unknown
}
function readStruct(ketcher: Ketcher | null): MolStruct | null {
  if (!ketcher) return null
  try {
    const ed = ketcher.editor as unknown as {
      struct?: unknown
      getStruct?: () => unknown
    }
    let mol: unknown = null
    const s = ed.struct
    if (typeof s === 'function') {
      const maybeMol = (s as () => unknown).call(ed)
      if (maybeMol && typeof maybeMol === 'object') mol = maybeMol
    } else if (s && typeof s === 'object') {
      mol = s
    } else if (typeof ed.getStruct === 'function') {
      const maybeMol = ed.getStruct()
      if (maybeMol && typeof maybeMol === 'object') mol = maybeMol
    }
    if (!mol || !(mol as MolStruct).atoms || !(mol as MolStruct).frags) return null
    return mol as MolStruct
  } catch {
    return null
  }
}

// The fragment (connected molecule) id that a given atom belongs to. Reads the
// atom's `fragment` field directly (Ketcher sets this on every atom); when the
// field is missing or negative (Ketcher uses -1 for "unassigned"), fall back to
// scanning the fragment map so we never return a bogus -1.
function fragmentOfAtom(mol: MolStruct, atomId: number): number | null {
  const atom = mol.atoms.get(atomId) as { fragment?: number } | undefined
  if (atom && typeof atom.fragment === 'number' && atom.fragment >= 0) return atom.fragment
  for (const fid of Array.from(mol.frags.keys())) {
    const ids = readFragmentIds(mol, fid)
    if (ids && ids.atoms.includes(atomId)) return fid
  }
  return null
}

// Which fragment does a selection belong to? Prefers the first selected atom;
// falls back to the first selected bond's endpoint so a bond-only selection
// still counts as "operating" that fragment (Space then re-selects the whole
// molecule, not nothing).
function fragmentOfSelection(mol: MolStruct, atoms: number[], bonds: number[]): number | null {
  if (atoms.length) {
    const fid = fragmentOfAtom(mol, atoms[0])
    if (fid != null) return fid
  }
  if (bonds.length) {
    const b = mol.bonds.get(bonds[0]) as { begin: number; end: number } | undefined
    if (b) {
      const fid = fragmentOfAtom(mol, b.begin) ?? fragmentOfAtom(mol, b.end)
      if (fid != null) return fid
    }
  }
  return null
}

// All atom + bond ids belonging to a fragment. Atoms come from
// `struct.getFragmentIds(fid)` (a Pile, Iterable → Array.from); bonds are those
// whose both endpoints sit in that atom set (a fragment is a connected
// component, so no bond crosses fragment boundaries).
function readFragmentIds(mol: MolStruct, fid: number): { atoms: number[]; bonds: number[] } | null {
  if (!mol.frags.has(fid)) return null
  let atomIds: number[] = []
  try {
    const pile = mol.getFragmentIds ? mol.getFragmentIds(fid) : null
    if (pile != null) atomIds = Array.from(pile as Iterable<number>)
  } catch {
    /* fall back to manual scan */
  }
  if (atomIds.length === 0) {
    // Manual fallback: iterate atoms and collect those in the fragment.
    mol.atoms.forEach((atom, aid) => {
      if ((atom as { fragment?: number }).fragment === fid) atomIds.push(aid)
    })
  }
  const atomSet = new Set(atomIds)
  const bondIds: number[] = []
  mol.bonds.forEach((bond, bid) => {
    if (atomSet.has(bond.begin) && atomSet.has(bond.end)) bondIds.push(bid)
  })
  return { atoms: atomIds, bonds: bondIds }
}

// ---------------------------------------------------------------------------
// Micromolecules render-layer access (Raphael) — NOT the macromolecules d3 one.
//
// The `<Editor>` we mount is ketcher-react's StructEditor, backed by ketcher-core
// `Render`, whose `paper` is a **Raphael** paper (ketcher-core:
// `this.paper = new Raphael(clientArea, …)`). A Raphael paper exposes `.canvas`
// as the REAL `<svg>` DOM element.
//   ⚠️ The `canvas` that is a *d3 selection* belongs to the **macromolecules**
//   Render class — an entirely different class. Never mix the two up.
//
// Per-object DOM handles hang off the ReStruct (`render.ctab`):
//     render.ctab.atoms: Map<aid, ReAtom>    render.ctab.bonds: Map<bid, ReBond>
// and every ReAtom/ReBond carries `.visel.paths` — an array of Raphael elements
// (occasionally Raphael Sets). A Raphael element has `.node` (the real SVG DOM
// node) and `.toFront()`; a Raphael Set has `.items` / `.forEach`.
//
// ⚠️ Micromolecules does NOT tag nodes with `data-atomid` / `data-bondid` — those
// are *macromolecules* attributes. It only sets `data-atom-id` (hyphenated) on an
// atom's **label** element, and only for atoms that actually render a label, so a
// plain carbon skeleton produces no such node at all. Any DOM query built on
// those attributes is therefore unreliable — that was exactly why the Outliner
// eye/lock silently did nothing: the lookup returned null and we bailed out.
// ---------------------------------------------------------------------------

type RaphaelEl = {
  node?: SVGElement
  toFront?: () => unknown
  items?: unknown[]
  path?: unknown
  forEach?: (cb: (x: unknown) => void) => void
}
type ViselNode = { el: RaphaelEl; node: SVGElement }

// The ReStruct behind the live editor (`render.ctab`), holding every ReAtom /
// ReBond and therefore every Raphael handle.
function reStructOf(k: unknown): {
  atoms?: Map<number, unknown>
  bonds?: Map<number, unknown>
} | null {
  try {
    const r = (k as { editor?: { render?: { ctab?: unknown } } })?.editor?.render?.ctab
    return (r as { atoms?: Map<number, unknown>; bonds?: Map<number, unknown> }) ?? null
  } catch {
    return null
  }
}

// Raphael's paper.canvas IS the real <svg> element in micro mode.
function paperSvgOf(k: unknown): Element | null {
  try {
    const c = (k as { editor?: { render?: { paper?: { canvas?: unknown } } } })?.editor?.render
      ?.paper?.canvas
    if (c && typeof (c as Element).querySelectorAll === 'function') return c as Element
  } catch {
    /* fall through to DOM probing */
  }
  return null
}

// Resolve the live Ketcher render <svg>. Prefer the Raphael paper (authoritative);
// fall back to DOM probing for robustness across builds.
function resolveCanvasSvg(k?: unknown): Element | null {
  const fromPaper = paperSvgOf(k)
  if (fromPaper) return fromPaper
  const probe = document.querySelector('[data-atom-id],[data-atomid],[data-sgroup-id]')
  if (probe) {
    let el: Element | null = probe
    while (el && el.tagName.toLowerCase() !== 'svg') el = el.parentElement
    if (el) return el
  }
  // Last resort: the largest <svg> inside the sketcher host.
  const host = document.querySelector('.sketcher-host') ?? document.body
  let best: Element | null = null
  let bestArea = 0
  host.querySelectorAll('svg').forEach((svg) => {
    const r = svg.getBoundingClientRect()
    const area = r.width * r.height
    if (area > bestArea) {
      bestArea = area
      best = svg
    }
  })
  return best
}

// Flatten one `visel.paths` entry into concrete { Raphael element, DOM node }
// pairs. Entries are usually Raphael elements, but can be Raphael Sets (`.items`
// / `.forEach`) or `{ path: element }` wrappers, so unwrap defensively.
function pushRaphaelNodes(item: unknown, out: ViselNode[], depth = 0): void {
  if (!item || depth > 3) return
  const it = item as RaphaelEl
  if (it.node && (it.node as SVGElement).style) {
    out.push({ el: it, node: it.node })
    return
  }
  if (it.path) {
    pushRaphaelNodes(it.path, out, depth + 1)
    return
  }
  if (Array.isArray(it.items)) {
    it.items.forEach((x) => pushRaphaelNodes(x, out, depth + 1))
    return
  }
  if (typeof it.forEach === 'function') {
    try {
      it.forEach((x) => pushRaphaelNodes(x, out, depth + 1))
    } catch {
      /* not iterable after all */
    }
  }
}

// Collect the Raphael handles for a set of atom / bond ids.
function collectVisels(
  k: unknown,
  atomIds: number[],
  bondIds: number[],
): { atomNodes: ViselNode[]; bondNodes: ViselNode[] } {
  const atomNodes: ViselNode[] = []
  const bondNodes: ViselNode[] = []
  const re = reStructOf(k)
  if (!re) return { atomNodes, bondNodes }
  const grab = (map: Map<number, unknown> | undefined, id: number, out: ViselNode[]) => {
    const rec = map?.get(id) as { visel?: { paths?: unknown[] } } | undefined
    const paths = rec?.visel?.paths
    if (Array.isArray(paths)) paths.forEach((p) => pushRaphaelNodes(p, out))
  }
  atomIds.forEach((aid) => grab(re.atoms, aid, atomNodes))
  bondIds.forEach((bid) => grab(re.bonds, bid, bondNodes))
  return { atomNodes, bondNodes }
}

// Order-independent set equality of two id lists (selection comparison).
function sameIdSet(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  return a.every((x) => setB.has(x))
}

// Which fragment (connected molecule) is currently FULLY selected in the
// canvas — all of its atoms AND bonds, nothing more and nothing less? Returns
// the fragment id, or null when the selection doesn't exactly match one
// fragment. Used to highlight the matching Outliner row regardless of HOW the
// selection was made: Outliner click, the Space shortcut, or the selection
// tool directly on the canvas (which fires `selectionChange`, NOT `change`,
// so the Outliner sync has to be driven from that event too).
//
// `selOverride` (optional) is the raw selection payload to test against; when
// omitted we poll `editor.selection()`. Passing the event payload is more
// reliable inside the `selectionChange` handler (Ketcher may clear/commit the
// editor selection around that dispatch).
function fullySelectedFragment(ketcher: Ketcher | null, selOverride?: unknown): number | null {
  const mol = readStruct(ketcher)
  if (!mol) return null
  let curAtoms: number[] = []
  let curBonds: number[] = []
  try {
    if (selOverride !== undefined) {
      curAtoms = extractIds(selOverride, 'atoms')
      curBonds = extractIds(selOverride, 'bonds')
    } else if (ketcher) {
      const edObj = ketcher.editor as unknown as { selection?: (s?: unknown) => unknown }
      const selCall = edObj.selection as ((s?: unknown) => unknown) | undefined
      if (!selCall) return null
      const cur = selCall.call(edObj) as unknown
      curAtoms = extractIds(cur, 'atoms')
      curBonds = extractIds(cur, 'bonds')
    } else {
      return null
    }
  } catch {
    /* non-fatal */
  }
  for (const fid of Array.from(mol.frags.keys()).sort((a, b) => a - b)) {
    const frag = readFragmentIds(mol, fid)
    if (
      frag &&
      frag.atoms.length > 0 &&
      sameIdSet(curAtoms, frag.atoms) &&
      sameIdSet(curBonds, frag.bonds)
    ) {
      return fid
    }
  }
  return null
}

// Ketcher's periodic-table data. `Elements` is an object that exposes a
// `.get(symbol)` method (it is NOT a plain keyed object — `Elements['H']` would
// be `undefined`), so always read masses via `Elements.get(sym)`.
const Elements = (KetcherCore as unknown as {
  Elements?: { get: (sym: string) => { mass?: number; label?: string } | undefined }
}).Elements
const H_MASS = (Elements && Elements.get('H') && Elements.get('H')!.mass) || 1.008

// Derive molecule summary (Hill formula, molecular weight, atom/bond counts,
// net charge) from Ketcher's live struct. Ketcher exposes no built-in formula
// helper in this standalone build, so we compute it ourselves.
type MolInfo = {
  formula: string
  mass: number
  atomCount: number
  bondCount: number
  charge: number
}
type AtomRec = { label?: string; charge?: number; isotope?: number; implicitH?: number; radical?: number }
// Structural outline for the right-panel Outliner: ONE ENTRY PER MOLECULE
// (fragment) — not a flat atoms/bonds tree. Mirrors Canvas/Moleculer where the
// Outliner lists objects, here each molecule is one object.
type OutlineMol = {
  id: number // fragment id
  index: number // 1-based display order
  formula: string
  mass: number
  charge: number
  atomCount: number
  bondCount: number
}
// Info about a single selected atom, surfaced in the Properties panel so the
// "selected object" is shown there (not just the whole structure).
type AtomInfo = {
  label: string
  mass: number
  charge: number
  radical: number
  implicitH: number
}
type Outline = { molecules: OutlineMol[] }
// Hill-system formula (C first, H second, rest alphabetical) + mass + charge
// for an arbitrary atom set. Used for the whole structure (Properties panel)
// and per-molecule (each Outliner entry).
//
// IMPORTANT: Ketcher's `struct.atoms` contains ONLY the *explicit* atoms. The
// hydrogens a normal molecule "has" are *implicit* (derived from valence) and
// live on each atom as `atom.implicitH` — they are NOT separate atom records.
// So a skeletal C–C with no visible H would otherwise yield "C2" / mass 24
// instead of "C" + implicit 6H. We therefore fold each atom's `implicitH` into
// both the H count and the mass. (Whether the canvas *draws* those H depends on
// the `showHydrogenLabels` display setting — display and chemistry are
// independent.)
function hillFormula(atoms: Iterable<AtomRec>): {
  formula: string
  mass: number
  charge: number
  hCount: number // total H = explicit H atoms + implicit H
  implicitH: number // sum of implicit H only
} {
  const counts: Record<string, number> = {}
  let mass = 0
  let charge = 0
  let implicitH = 0
  for (const a of atoms) {
    const sym = (a.label || 'C').trim() || 'C'
    counts[sym] = (counts[sym] || 0) + 1
    const el = Elements && Elements.get(sym)
    if (el && typeof el.mass === 'number') mass += el.mass
    if (typeof a.charge === 'number') charge += a.charge
    const ih = typeof a.implicitH === 'number' ? a.implicitH : 0
    implicitH += ih
    mass += ih * H_MASS
  }
  // Explicit-H atoms were already counted under 'H' above; add the implicit H.
  counts['H'] = (counts['H'] || 0) + implicitH
  const c = counts['C'] || 0
  const h = counts['H'] || 0
  const others = Object.entries(counts)
    .filter(([k]) => k !== 'C' && k !== 'H')
    .sort(([a], [b]) => a.localeCompare(b))
  const parts: string[] = []
  if (c) parts.push(`C${c > 1 ? c : ''}`)
  if (h) parts.push(`H${h > 1 ? h : ''}`)
  others.forEach(([k, v]) => parts.push(`${k}${v > 1 ? v : ''}`))
  return {
    formula: parts.join(''),
    mass: Math.round(mass * 1000) / 1000,
    charge,
    hCount: h,
    implicitH,
  }
}
// Make sure every atom in the (live) struct carries an up-to-date `implicitH`.
// Ketcher computes this during render, but calling it defensively here keeps
// the formula correct regardless of event timing. Idempotent and non-visual
// (it only sets a number field; whether H is drawn depends on the
// `showHydrogenLabels` display setting).
function ensureImplicitH(mol: MolStruct | null) {
  try {
    const m = mol as unknown as { setImplicitHydrogen?: () => void } | null
    if (m && typeof m.setImplicitHydrogen === 'function') m.setImplicitHydrogen()
  } catch {
    /* non-fatal */
  }
}
function deriveMolInfo(struct: {
  atoms?: Map<number, AtomRec> | AtomRec[]
  bonds?: Map<number, unknown> | unknown[]
} | null | undefined): MolInfo {
  if (!struct || !struct.atoms) {
    return { formula: '', mass: 0, atomCount: 0, bondCount: 0, charge: 0 }
  }
  // Ketcher's struct.atoms is a Map — iterate its VALUES (atom records), not the
  // [id, atom] entries, so the Hill formula / mass are computed correctly.
  const atomSource = (struct.atoms as { values?: () => Iterable<AtomRec> }).values
    ? (struct.atoms as { values: () => Iterable<AtomRec> }).values()
    : (struct.atoms as Iterable<AtomRec>)
  const { formula, mass, charge, implicitH } = hillFormula(atomSource)
  // Explicit atoms (incl. any explicit H) + the implicit H we just folded in.
  const explicitAtomCount = struct.atoms ? Array.from(struct.atoms as Iterable<unknown>).length : 0
  const atomCount = explicitAtomCount + implicitH
  const bondCount = struct.bonds ? Array.from(struct.bonds as Iterable<unknown>).length : 0
  return { formula, mass, charge, atomCount, bondCount }
}

// Resolve the object that actually owns Ketcher's live zoom controller.
// ketcher-react's <Editor onInit> hands us the **CoreEditor** directly; the
// CoreEditor carries `.zoomTool` / `.lastCursorPosition` itself. (In some
// setups a public `Ketcher` wrapper sits on top, exposing the CoreEditor as
// `.editor` — we handle that too.) The old code always read `ketcher.editor.*`,
// which for the CoreEditor we hold is undefined, so getZoomApi() returned null
// and every zoom button silently no-op'd. Prefer whichever object owns zoomTool.
function getEditor(ketcher: unknown): any {
  const k = ketcher as any
  if (!k) return null
  if (k.zoomTool) return k
  if (k.editor?.zoomTool) return k.editor
  return k.editor ?? k
}

// The micro <Editor onInit> hands us the PUBLIC Ketcher (ketcher-core Ketcher).
// Its `.editor` is the molecules Editor (ketcher-react Editor / CoreEditor),
// and THAT object carries the real, wired zoom API:
//
//   editor.zoom(value)        // ketcher-react L26564
//     → this.render.setZoom(value)   // render.options.zoom = value
//     → this.render.update()         // re-renders the structure at the new zoom
//
// This is the EXACT path Ketcher's own top toolbar uses (its zoom-list calls
// `editor.zoom(zoomValue / 100)`, ketcher-react L17097). Driving this is the
// only way to visually zoom the micromolecules canvas.
//
// NOTE — the OLD implementation called `ZoomTool.instance.zoomIn()`. That is
// the POLYMER path: ZoomTool's `canvasWrapper`/`canvas` are hard-bound at
// module load to the selectors `#polymer-editor-canvas` / `.drawn-structures`
// (ketcher-core L3578-3579). `#polymer-editor-canvas` does not exist in the
// micro canvas, so `zoomAction` (L3683) applies the d3 transform to an EMPTY
// selection → the canvas never moves, while `_zoomTransform`/`zoomLevel` STILL
// update (that is why the % readout changed but the picture didn't). Hence we
// must use `editor.zoom()` and never the ZoomTool singleton for micro.
const ZOOM_LIST = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.7, 2, 2.5, 3, 3.5, 4]

// Resolve the object that owns the wired `zoom(value)` method (the molecules
// Editor). Returns null if none found so callers can no-op gracefully.
function getZoomController(ketcher: unknown): any {
  const k = ketcher as any
  if (!k) return null
  const candidates = [k.editor, k, k.editor?.editor]
  for (const c of candidates) {
    if (c && typeof c.zoom === 'function') return c
  }
  return null
}

// Bond type/stereo enums and the simple-object modes, read off the ketcher-core
// namespace (runtime exports that the shipped .d.ts does not always declare).
const KBond = (KetcherCore as unknown as {
  Bond?: { PATTERN: { TYPE: Record<string, number>; STEREO: Record<string, number> } }
}).Bond
const BT = KBond?.PATTERN?.TYPE ?? ({} as Record<string, number>)
const BS = KBond?.PATTERN?.STEREO ?? ({} as Record<string, number>)
// Bond-type hotkeys: hover over a bond and press 1–5 to change it in place.
//   1 single, 2 double, 3 triple, 4 wedge (up), 5 hash (down).
// Values match ketcher-core Bond.PATTERN (verified): TYPE SINGLE=1 DOUBLE=2
// TRIPLE=3; STEREO NONE=0 UP=1 DOWN=6.
const BOND_KEY_ATTRS: Record<string, { type: number; stereo: number }> = {
  '1': { type: BT.SINGLE ?? 1, stereo: BS.NONE ?? 0 },
  '2': { type: BT.DOUBLE ?? 2, stereo: BS.NONE ?? 0 },
  '3': { type: BT.TRIPLE ?? 3, stereo: BS.NONE ?? 0 },
  '4': { type: BT.SINGLE ?? 1, stereo: BS.UP ?? 1 },
  '5': { type: BT.SINGLE ?? 1, stereo: BS.DOWN ?? 6 },
}
const SOMode = (KetcherCore as unknown as { SimpleObjectMode?: Record<string, string> })
  .SimpleObjectMode ?? ({} as Record<string, string>)
const RxnArrowMode = (KetcherCore as unknown as { RxnArrowMode?: Record<string, string> })
  .RxnArrowMode ?? ({} as Record<string, string>)

// Hide ketcher's built-in SVG scrollbars (ScrollbarContainer → VerticalScrollbar
// + HorizontalScrollbar, drawn as Raphael `paper.rect` elements inside the
// canvas SVG whenever the molecule's bounding box exceeds the viewBox). They
// are unnecessary in our embedded sketcher — the user pans by dragging the
// canvas — and at high zoom they steal clicks and add visual noise.
//
// Patch the PROTOTYPE (not a single instance) because `Render.setMolecule()`
// destroys + recreates the ScrollbarContainer on every load, so an instance-
// level patch would be silently overwritten. The patched `update` delegates to
// `destroy()`, which removes the vertical/horizontal bar rects from the SVG
// (null-safe, idempotent — safe to call even if no bar was ever drawn).
// `Render.setViewBox` and `Render.update` both call `this.scrollbar.update()`,
// so this single prototype patch covers every scrollbar-recreation path.
try {
  const SC = (KetcherCore as unknown as {
    ScrollbarContainer?: {
      prototype?: { update?: () => void; destroy?: () => void }
    }
  }).ScrollbarContainer
  const proto = SC?.prototype as
    | { update: () => void; destroy: () => void; __cttNoScrollbars?: boolean }
    | undefined
  if (
    proto &&
    typeof proto.update === 'function' &&
    typeof proto.destroy === 'function' &&
    !proto.__cttNoScrollbars
  ) {
    proto.update = function patchedUpdate(this: { destroy: () => void }) {
      try {
        this.destroy()
      } catch {
        /* non-fatal */
      }
    }
    proto.__cttNoScrollbars = true
  }
} catch {
  /* non-fatal */
}

// Toolbar-id → Ketcher action. Mirrors ketcher-react's own action config so our
// custom toolbox behaves identically to the built-in toolbars.
//   • `tool` + `opts` → dispatched via `editor.tool(tool, opts)`
//   • `dialogTestId`  → proxy-click the built-in button (dialogs only)
// Mirror of Ketcher's left-toolbar actions (micromolecules). Keys match the
// `name` of each toolbar button in TOOL_GROUPS. Bond group covers all 14 Ketcher
// bond variants; `hand` / `sgroup` / `rgroup-fragment` are kept because they
// ARE part of Ketcher's left toolbar (template-lib / period-table are extra,
// kept because Sketcher has no top toolbar to host them).
// Ketcher's 8 ring templates as real Structs (deserialized from Ketcher's own
// bundled MOL V2000 strings — the same Structs Ketcher's BottomToolbar passes
// to editor.tool('template', { struct })). `null` entry = deserialize failed.
const ringStructs: Array<unknown | null> = KETCHER_RING_MOL.map((mol) => {
  try {
    return new MolSerializer().deserialize(mol)
  } catch {
    return null
  }
})

// --- Atom substituent hotkeys (1–9, 0) --------------------------------------
// Press a number while the pointer is over an ATOM to sprout a substituent from
// that atom: 1/2/3 single/double/triple bond, 4 benzene, 5 5-ring, 6 6-ring,
// 7 carbonyl, 8 isopropyl, 9 isopropyl (wedge), 0 isopropyl (hash). The rings
// reuse Ketcher's own ring Structs; the non-ring fragments are MOL V2000 whose
// atom #0 is the attachment point (merged onto the target when extraBond adds a
// fresh connecting atom).
const SUBSTITUENT_MOL: Record<string, string> = {
  // -CH(CH3)2 — central carbon (atom 0) with two methyl branches.
  isopropyl:
    'Isopropyl\n  Ketcher  5112215552D 1   1.00000     0.00000     0\n\n  3  2  0  0  0  0            999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n    1.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n   -0.5000    0.8660    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\n  1  2  1  0     0  0\n  1  3  1  0     0  0\nM  END',
}

function deserializeSubstituent(mol: string): unknown {
  try {
    return new MolSerializer().deserialize(mol)
  } catch {
    return null
  }
}
const isopropylStruct = deserializeSubstituent(SUBSTITUENT_MOL.isopropyl)

// Build a `template` object for `fromTemplateOnAtom`, mirroring ketcher-react's
// TemplateTool: rescale to unit bond length and record the angle from the
// attachment atom (atom 0) to the fragment centroid so the group points away
// from the target when placed.
function makeSubstituentTemplate(struct: unknown): { aid: number; molecule: unknown; angle0: number } {
  const s = struct as { rescale?: () => void; atoms?: Map<number, { pp: { x: number; y: number } }> }
  s.rescale?.()
  let cx = 0
  let cy = 0
  let n = 0
  s.atoms?.forEach((a) => {
    cx += a.pp.x
    cy += a.pp.y
    n++
  })
  if (n) {
    cx /= n
    cy /= n
  }
  const aid = 0
  const atom = s.atoms?.get(aid)
  const angle0 = atom ? Math.atan2(cy - atom.pp.y, cx - atom.pp.x) : 0
  return { aid, molecule: struct, angle0 }
}

type SubstituentDef =
  | { kind: 'bond'; type: number; stereo: number; label?: string }
  | { kind: 'template'; struct: unknown; extraBond: boolean; stereo?: number }

const SUBSTITUENTS: Record<string, SubstituentDef | undefined> = {
  '1': { kind: 'bond', type: BT.SINGLE ?? 1, stereo: BS.NONE ?? 0 },
  '2': { kind: 'bond', type: BT.DOUBLE ?? 2, stereo: BS.NONE ?? 0 },
  '3': { kind: 'bond', type: BT.TRIPLE ?? 3, stereo: BS.NONE ?? 0 },
  '4': { kind: 'template', struct: ringStructs[0], extraBond: false }, // benzene
  '5': { kind: 'template', struct: ringStructs[3], extraBond: false }, // cyclopentane
  '6': { kind: 'template', struct: ringStructs[2], extraBond: false }, // cyclohexane
  // 7: double-bonded oxygen (=O) directly onto the atom → ketone/aldehyde
  '7': { kind: 'bond', type: BT.DOUBLE ?? 2, stereo: BS.NONE ?? 0, label: 'O' },
  '8': { kind: 'template', struct: isopropylStruct, extraBond: true },
  '9': { kind: 'template', struct: isopropylStruct, extraBond: true, stereo: BS.UP ?? 1 },
  '0': { kind: 'template', struct: isopropylStruct, extraBond: true, stereo: BS.DOWN ?? 6 },
}

// Sprout a substituent from `atomId`. Returns true if an edit was applied.
function applySubstituent(
  editor: { render?: { ctab?: unknown }; update?: (action: unknown) => void },
  key: string,
  atomId: number,
): boolean {
  const def = SUBSTITUENTS[key]
  const restruct = editor.render?.ctab
  if (!def || !restruct || !editor.update) return false
  const KC = KetcherCore as unknown as {
    fromBondAddition?: (r: unknown, bond: { type: number; stereo: number }, begin: number, end: { label: string }, bp?: unknown, ep?: unknown) => unknown[]
    fromTemplateOnAtom?: (r: unknown, tpl: unknown, aid: number, angle: null, extraBond: boolean) => [unknown, { atoms: number[] }]
    fromBondsAttrs?: (r: unknown, id: number, attrs: { stereo: number }, reset: boolean) => unknown
  }
  try {
    if (def.kind === 'bond') {
      const res = KC.fromBondAddition?.(restruct, { type: def.type, stereo: def.stereo }, atomId, { label: def.label ?? 'C' }, undefined, undefined)
      if (res?.[0]) editor.update(res[0])
    } else if (def.struct) {
      const template = makeSubstituentTemplate(def.struct)
      const res = KC.fromTemplateOnAtom?.(restruct, template, atomId, null, def.extraBond)
      const action = res?.[0]
      const pasteItems = res?.[1]
      if (action) editor.update(action)
      if (def.stereo != null && pasteItems?.atoms?.length) {
        // The connecting bond is (atomId ↔ first pasted atom); set its stereo.
        const central = pasteItems.atoms[0]
        const mol = (restruct as { molecule?: { bonds?: Map<number, { begin: number; end: number }> } }).molecule
        let bid: number | null = null
        mol?.bonds?.forEach((b, id) => {
          if ((b.begin === atomId && b.end === central) || (b.begin === central && b.end === atomId)) bid = id
        })
        if (bid != null) {
          const sa = KC.fromBondsAttrs?.(restruct, bid, { stereo: def.stereo }, false)
          if (sa) editor.update(sa)
        }
      }
    } else {
      return false
    }
    return true
  } catch (err) {
    console.warn('[ChemThisTry][Sketcher] apply substituent failed', err)
    return false
  }
}


const TOOL_ACTIONS: Record<string, { tool?: string; opts?: unknown; dialogTestId?: string }> = {
  // Select group
  'select-rectangle': { tool: 'select', opts: 'rectangle' },
  'select-lasso': { tool: 'select', opts: 'lasso' },
  'select-fragment': { tool: 'fragmentSelection' },
  erase: { tool: 'eraser', opts: 1 },
  hand: { tool: 'hand' },
  // Bond group — all 14 Ketcher bond variants
  'bond-single': { tool: 'bond', opts: { type: BT.SINGLE, stereo: BS.NONE } },
  'bond-double': { tool: 'bond', opts: { type: BT.DOUBLE, stereo: BS.NONE } },
  'bond-triple': { tool: 'bond', opts: { type: BT.TRIPLE, stereo: BS.NONE } },
  'bond-any': { tool: 'bond', opts: { type: BT.ANY, stereo: BS.NONE } },
  'bond-aromatic': { tool: 'bond', opts: { type: BT.AROMATIC, stereo: BS.NONE } },
  'bond-singledouble': { tool: 'bond', opts: { type: BT.SINGLE_OR_DOUBLE, stereo: BS.NONE } },
  'bond-singlearomatic': { tool: 'bond', opts: { type: BT.SINGLE_OR_AROMATIC, stereo: BS.NONE } },
  'bond-doublearomatic': { tool: 'bond', opts: { type: BT.DOUBLE_OR_AROMATIC, stereo: BS.NONE } },
  'bond-dative': { tool: 'bond', opts: { type: BT.DATIVE, stereo: BS.NONE } },
  'bond-hydrogen': { tool: 'bond', opts: { type: BT.HYDROGEN, stereo: BS.NONE } },
  'bond-up': { tool: 'bond', opts: { type: BT.SINGLE, stereo: BS.UP } },
  'bond-down': { tool: 'bond', opts: { type: BT.SINGLE, stereo: BS.DOWN } },
  'bond-updown': { tool: 'bond', opts: { type: BT.SINGLE, stereo: BS.EITHER } },
  'bond-crossed': { tool: 'bond', opts: { type: BT.SINGLE, stereo: BS.CIS_TRANS } },
  // Chain / text / enhanced-stereo / charge
  chain: { tool: 'chain' },
  text: { tool: 'text' },
  'enhanced-stereo': { tool: 'enhancedStereo' },
  'charge-plus': { tool: 'charge', opts: 1 },
  'charge-minus': { tool: 'charge', opts: -1 },
  // S-Group + R-Group
  sgroup: { tool: 'sgroup' },
  'rgroup-label': { tool: 'rgroupatom' },
  'rgroup-fragment': { tool: 'rgroupfragment' },
  'rgroup-attpoints': { tool: 'apoint' },
  // Reaction group
  'reaction-plus': { tool: 'reactionplus' },
  'reaction-arrow': { tool: 'reactionarrow', opts: RxnArrowMode.OpenAngle },
  'reaction-map': { tool: 'reactionmap' },
  // Shapes
  'shape-ellipse': { tool: 'simpleobject', opts: SOMode.ellipse },
  'shape-rectangle': { tool: 'simpleobject', opts: SOMode.rectangle },
  'shape-line': { tool: 'simpleobject', opts: SOMode.line },
  // Dialogs — opened by proxy-clicking Ketcher's own (visually hidden) buttons.
  'template-lib': { dialogTestId: 'template-lib' },
  'period-table': { dialogTestId: 'period-table' },
  // Common ring fragments — exact mirror of Ketcher's BottomToolbar actions:
  // editor.tool('template', { struct }). These enter placement mode so the user
  // clicks on the canvas to drop the ring wherever they want (drag to rotate).
  'template-0': { tool: 'template', opts: { struct: ringStructs[0] } },
  'template-1': { tool: 'template', opts: { struct: ringStructs[1] } },
  'template-2': { tool: 'template', opts: { struct: ringStructs[2] } },
  'template-3': { tool: 'template', opts: { struct: ringStructs[3] } },
  'template-4': { tool: 'template', opts: { struct: ringStructs[4] } },
  'template-5': { tool: 'template', opts: { struct: ringStructs[5] } },
  'template-6': { tool: 'template', opts: { struct: ringStructs[6] } },
  'template-7': { tool: 'template', opts: { struct: ringStructs[7] } },
}

// --- Common-fragment palette -------------------------------------------------
// Exact mirror of Ketcher's BottomToolbar (ketcher-react/dist/index.js:14406):
// 8 ring fragments rendered with Ketcher's OWN bundled icons `template-0`..
// `template-7` (SvgTemplate0..SvgTemplate7), and each click dispatches the
// SAME action Ketcher uses — `editor.tool('template', { struct })` (see
// TOOL_ACTIONS['template-N'] + ketcher-react:14762). That enters Ketcher's
// template-placement mode, so the user clicks on the canvas to drop the ring
// wherever they want (drag to rotate) — not a fixed-center insert.
type FragmentDef = { iconName: IconName; label: string; actionId: string }

const COMMON_FRAGMENTS: FragmentDef[] = [
  { iconName: 'template-0', label: '苯 Benzene', actionId: 'template-0' },
  { iconName: 'template-1', label: '环戊二烯 Cyclopentadiene', actionId: 'template-1' },
  { iconName: 'template-2', label: '环己烷 Cyclohexane', actionId: 'template-2' },
  { iconName: 'template-3', label: '环戊烷 Cyclopentane', actionId: 'template-3' },
  { iconName: 'template-4', label: '环丙烷 Cyclopropane', actionId: 'template-4' },
  { iconName: 'template-5', label: '环丁烷 Cyclobutane', actionId: 'template-5' },
  { iconName: 'template-6', label: '环庚烷 Cycloheptane', actionId: 'template-6' },
  { iconName: 'template-7', label: '环辛烷 Cyclooctane', actionId: 'template-7' },
]

function TemplateFlyout({
  onActivate,
  activeId,
}: {
  onActivate: (id: string) => void
  activeId?: string | null
}) {
  return (
    <div className="tool-group-popup template-flyout">
      {COMMON_FRAGMENTS.map((f) => (
        <button
          key={f.actionId}
          type="button"
          className={`template-tile${activeId === f.actionId ? ' active' : ''}`}
          title={f.label}
          onClick={() => onActivate(f.actionId)}
        >
          <Icon name={f.iconName} />
        </button>
      ))}
    </div>
  )
}

// The "add radical" button activates an INTERACTIVE tool (not a one-shot
// command): click the button, then click any atom to toggle its free radical.
// Ketcher has no native radical tool, and its `toolsMap` is module-private, so
// we can't register one. Instead we reuse Ketcher's own ChargeTool — the
// canonical tool whose `click` already does "find atom under cursor →
// fromAtomsAttrs" — by activating it via `editor.tool('charge', …)` (which is
// guaranteed to be fully wired through Ketcher's event dispatcher) and then
// OVERRIDING its `click`/`mousemove` with radical behaviour. The resulting
// instance behaves exactly like a real tool, because structurally it IS one.
// The handlers below take the editor explicitly (so `this`-binding inside the
// overridden methods is irrelevant).
function radicalMousemove(
  _editor: {
    render: { ctab: { molecule: { atoms: Map<number, unknown> } } }
    findItem: (event: unknown, maps: string[]) => { map?: string; id?: number } | null
    hover: (ci: unknown, extra?: unknown, event?: unknown) => void
  },
  _event: unknown,
): boolean {
  // No-op: the Ketcher hover indicator (green/teal circle around the atom under
  // the cursor) is suppressed for the radical tools. Click still applies the
  // radical via radicalClick.
  return true
}

function radicalClick(
  editor: {
    render: { ctab: { molecule: { atoms: Map<number, { radical?: number; atomList?: unknown; rglabel?: unknown }> } } }
    findItem: (event: unknown, maps: string[]) => { map?: string; id?: number } | null
    hover: (ci: unknown) => void
    update: (action: unknown) => void
  },
  event: unknown,
  refresh: () => void,
  // The Ketcher `radical` value this tool applies: 1 → two dots (diradical /
  // carbene-looking), 2 → one dot (free radical). Toggled against 0 (none).
  radicalValue: number,
): boolean {
  try {
    const ctab = editor.render.ctab
    const molecule = ctab.molecule
    const ci = editor.findItem(event, ['atoms'])
    if (ci && ci.map === 'atoms') {
      const atom = molecule.atoms.get(ci.id as number)
      // Skip pseudo-atom lists / R-group atoms (ChargeTool does the same).
      // NOTE on the value: Ketcher's on-canvas renderer (ketcher-core
      // showRadical / macro SVG) draws `radical = 1` as TWO dots (looks like a
      // carbene) and `radical = 2` as ONE dot (the free-radical dot). So a
      // single-dot free radical is value 2, not 1.
      if (atom && !atom.atomList && !atom.rglabel && atom.radical !== undefined) {
        editor.hover(ci)
        const target = atom.radical === radicalValue ? 0 : radicalValue
        const action = KetcherCore.fromAtomsAttrs(
          ctab as never,
          ci.id as number,
          { radical: target },
          false,
        )
        editor.update(action)
        useConsoleStore
          .getState()
          .log(`[Sketcher] ${target ? '添加' : '移除'}自由基（原子 #${ci.id}）`)
        refresh()
        return true
      }
    }
  } catch (e) {
    console.warn('[ChemThisTry][Sketcher] radical tool click failed', e)
  }
  return true
}

/**
 * On-demand panel listing the SMILES of every structure currently in the
 * Sketcher document. Ketcher's `getSmiles()` returns a single SMILES that
 * separates disconnected fragments with '.', so we split on it to surface each
 * structure individually. Renders only while the "附加信息" popover is open
 * (the parent unmounts it on close, so the fetch re-runs next open).
 */
function StructuresSmiles({ ketcherRef }: { ketcherRef: React.MutableRefObject<any> }) {
  const t = useT()
  const [items, setItems] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  useEffect(() => {
    let alive = true
    setLoading(true)
    setErr('')
    ;(async () => {
      try {
        const k = ketcherRef.current
        if (!k || typeof k.getSmiles !== 'function') {
          if (alive) setErr(t('sketcher.smilesEmpty'))
          return
        }
        const raw = await k.getSmiles()
        if (!alive) return
        const list = String(raw || '')
          .split('.')
          .map((s) => s.trim())
          .filter(Boolean)
        setItems(list)
      } catch (e) {
        if (alive) setErr(e instanceof Error ? e.message : String(e))
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])
  const copyAll = () => {
    if (!items.length) return
    const text = items.join('\n')
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(() => {})
  }
  return (
    <div>
      <div className="panel-label" style={{ marginBottom: 6 }}>{t('sketcher.structuresSmiles')}</div>
      {loading && <div style={{ opacity: 0.7 }}>…</div>}
      {!loading && err && (
        <div style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>{err}</div>
      )}
      {!loading && !err && items.length === 0 && (
        <div style={{ color: 'var(--text-tertiary)', fontSize: 11 }}>{t('sketcher.smilesEmpty')}</div>
      )}
      {!loading && items.length > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
            <button type="button" className="mini-btn" title={t('dataviewer.copy')} onClick={copyAll}>
              {t('dataviewer.copy')}
            </button>
          </div>
          {items.map((s, i) => (
            <div
              key={i}
              style={{
                marginBottom: 6,
                padding: '6px 8px',
                borderRadius: 6,
                border: '0.5px solid var(--border-tertiary)',
                background: 'var(--bg-secondary)',
                fontFamily: 'monospace',
                fontSize: 11,
                wordBreak: 'break-all',
                whiteSpace: 'pre-wrap',
              }}
            >
              {s}
            </div>
          ))}
        </>
      )}
    </div>
  )
}

export default function Sketcher({ docId }: { docId: string }) {
  const t = useT()
  const { language } = useLanguage()
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [smiles, setSmiles] = useState('')
  const [runtimeError, setRuntimeError] = useState<string | null>(null)
  // Defer mounting ketcher-react's <Editor> until after the first commit, so
  // React 18 StrictMode's synchronous double-invoke of mount effects has already
  // settled. ketcher-react's MicromoleculesEditor creates its own React root via
  // `createRoot(container)` inside a `useEffect`; under StrictMode that effect
  // runs twice and its re-init path (`initPromise.finally(initKetcher)`) can call
  // `createRoot` on a ref cleared by an unmount (e.g. all docs deleted while the
  // Indigo-wasm build is still pending) → "createRoot(...): Target container is
  // not a DOM element." Mounting the Editor one commit later makes its effect run
  // exactly once, sidestepping that path entirely.
  const [editorMounted, setEditorMounted] = useState(false)
  useEffect(() => {
    setEditorMounted(true)
  }, [])
  // Drawing-style preset (ACS 1996 / default). Tracked in a ref too so the
  // onInit callback (which fires once after mount) can read the latest value.
  const [styleMode, setStyleMode] = useState<SketcherStyleMode>('default')
  const styleModeRef = useRef<SketcherStyleMode>('default')

  // ketcher-react does NOT auto-expose the instance on window.ketcher; the only
  // reliable way to get it is the onInit callback. The Editor fires onInit once
  // the 2D editor is ready (macromolecules is disabled, so we don't wait for it).
  const ketcherRef = useRef<Ketcher | null>(null)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveHandlerRef = useRef<((...args: unknown[]) => void) | null>(null)
  const editorRef = useRef<HTMLDivElement>(null)
  // Latest UI language, kept in a ref so the MutationObserver (which must close
  // over a stable value) always re-localizes with the current language.
  const langRef = useRef(language)
  langRef.current = language
  // Localize Ketcher's hardcoded-English toolbar tooltips. Walks the rendered
  // DOM and rewrites `title` (and any `aria-label` that mirrored the English
  // title) using our own translation tables. The original English source is
  // cached on data-ctt-en so re-runs after a language switch still map correctly
  // (the title will already be localized and no longer match KETCHER_TITLE_MAP).
  const applyKetcherTooltips = useCallback((lang: Language) => {
    const root = editorRef.current
    if (!root) return
    const nodes = root.querySelectorAll<HTMLElement>('[title]')
    for (const el of Array.from(nodes)) {
      // Resolve a stable English source + i18n key. The English is cached on
      // data-ctt-en so re-runs after a language switch still map correctly
      // (the title will already be localized and no longer match the map).
      let english: string | undefined = el.getAttribute('data-ctt-en') ?? undefined
      let key: string | undefined
      if (english) key = KETCHER_TITLE_MAP[english]
      if (!key) {
        const cur = el.getAttribute('title') ?? ''
        key = KETCHER_TITLE_MAP[cur]
        if (!key) continue
        english = cur
        el.setAttribute('data-ctt-en', english)
      }
      const localized = translateFor(lang, key)
      el.setAttribute('title', localized)
      if (el.hasAttribute('aria-label')) {
        const ariaEn = el.getAttribute('data-ctt-aria-en')
        const ariaCur = el.getAttribute('aria-label')
        if (ariaEn === null) {
          if (english && ariaCur === english) el.setAttribute('data-ctt-aria-en', english)
        } else if (ariaCur === ariaEn || ariaCur === el.getAttribute('data-ctt-aria-last')) {
          el.setAttribute('aria-label', localized)
        }
        el.setAttribute('data-ctt-aria-last', localized)
      }
    }
  }, [])
  // Re-localize immediately on language change.
  useEffect(() => {
    if (status === 'ready') applyKetcherTooltips(language)
  }, [language, status, applyKetcherTooltips])
  // Ketcher rebuilds parts of its DOM when opening wizard dialogs (periodic
  // table, templates, …). Watch the subtree and re-apply (debounced via rAF) so
  // those newly-created tooltips also get localized.
  useEffect(() => {
    if (status !== 'ready' || !editorRef.current) return
    const root = editorRef.current
    let raf = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => applyKetcherTooltips(langRef.current))
    })
    observer.observe(root, { childList: true, subtree: true })
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [status, applyKetcherTooltips])
  // Tracks whether this viewer is still mounted. Ketcher's async callbacks
  // (setMolecule .then, changeEvent, getMolfile) can resolve *after* the tab
  // was closed; touching a torn-down Ketcher instance throws internal errors
  // ("Cannot read properties of undefined (reading 'events')"). Guarding with
  // this flag keeps the editor from crashing the app on ⌘W close.
  const aliveRef = useRef(true)
  // How many times onInit actually fired. Under React StrictMode (dev) the
  // component mounts twice, so we EXPECT this to be 2 when working. If it is 0
  // or 1 while the editor is visibly usable, Ketcher's onInit did NOT re-fire on
  // the second mount and our ref stays null — that is the "Space does nothing"
  // root cause.
  const onInitCountRef = useRef(0)
  // Unsubscribe handles for the selection-tracking listeners (StrictMode-safe).
  const selUnsubRef = useRef<(() => void) | null>(null)
  const chgUnsubRef = useRef<(() => void) | null>(null)
  // Live structural-change subscription on the editor's own change event
  // (see subscribeSelection — the top-level `ketcher.changeEvent` is undefined
  // on the ketcher-react Ketcher instance, so we listen on `editor.event.change`).
  const edChgUnsubRef = useRef<(() => void) | null>(null)
  const zoomUnsubRef = useRef<(() => void) | null>(null)
  const wheelUnsubRef = useRef<(() => void) | null>(null)
  // Capture-phase Ctrl+wheel intercept (replaces Ketcher's too-fast fixed-step
  // zoom with a proportional one). Separate ref so it's torn down independently.
  const wheelCapUnsubRef = useRef<(() => void) | null>(null)
  // Chemistry-sketcher-style "Space selects the last edited object". Ketcher clears the
  // selection immediately after a draw, so the `selectionChange` event is
  // unreliable. Instead we track the *structure*: on every changeEvent we read
  // the current atom/bond ids from `editor.struct()` and diff them against the
  // previously-seen ids — the newly-added ids ARE the last edited object(s).
  // Pressing Space then restores them via `editor.selection({atoms,bonds})`.
  const lastEditedRef = useRef<{ atoms: number[]; bonds: number[] } | null>(null)
  // Chemistry-sketcher-style "Space selects the LAST OPERATED molecule (fragment)", not
  // every molecule on the canvas. We remember which fragment (connected
  // component) was operated most recently — via a draw (the diff below) or via
  // a click (selectionChange) — and Space then selects ONLY that fragment's
  // atoms + bonds. `null` means "nothing operated yet" → Space falls back to the
  // most-recently-created fragment (highest id), so a single-molecule canvas
  // behaves exactly as before.
  const lastFragRef = useRef<number | null>(null)
  // True once a real structural edit happens *after* the diff baseline is
  // seeded. Used by the Space fallback: if the diff tracker missed the last
  // object (e.g. a draw raced ahead of the initial molecule load and got
  // consumed as the seed), we still select the highest-id atom — but only when
  // the user has actually drawn something, so a pristine loaded molecule is
  // left untouched on Space.
  const editedRef = useRef(false)
  // Previously-seen atom/bond ids for the diff (seeded from the loaded molecule
  // so we don't treat the whole preloaded structure as "newly added").
  const prevIdsRef = useRef<{ atoms: Set<number>; bonds: Set<number> }>({
    atoms: new Set(),
    bonds: new Set(),
  })
  const seededRef = useRef(false)
  // mousedown bookkeeping so we can classify a gesture as click vs drag on
  // mouseup, and remember whether the press landed on the drawing canvas. The
  // active tool is read synchronously from `ketcher.editor.tool` (a live getter
  // returning the current tool instance — ketcher-react:26382) at mouseup time,
  // so it is always accurate and needs no event subscription.
  const mouseDownRef = useRef<{ x: number; y: number; button: number; onCanvas: boolean } | null>(
    null
  )
  const { requestExport, notify, modal } = useCanvasExport()

  // --- Derived molecule info + view state (5-region layout) ----------------
  // Molecule summary + selected-atom properties live in the right panel. The
  // Settings button (bottom bar) opens OUR OWN settings panel (SketcherSettings)
  // which re-implements all of Ketcher's native Settings content — no proxy to
  // Ketcher's built-in dialog, no intermediate popover.
  const [molInfo, setMolInfo] = useState<MolInfo>({
    formula: '', mass: 0, atomCount: 0, bondCount: 0, charge: 0,
  })
  const [zoomPct, setZoomPct] = useState(100)
  // Drives our custom Settings panel modal.
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Mirror of Ketcher's TopToolbar lives in our own top bar. These two pieces of
  // local UI state back that mirror: `isFs` tracks document fullscreen so the
  // fullscreen icon flips between enter/exit, and `copyOpen` drives the copy
  // dropdown (Ketcher's own copy dropdown is inlined inside the *hidden* top
  // toolbar, so we faithfully re-create it here using Ketcher's real public
  // instance methods instead of proxy-clicking the dead dropdown).
  const [isFs, setIsFs] = useState(false)
  const [copyOpen, setCopyOpen] = useState(false)
  const copyMenuRef = useRef<HTMLDivElement>(null)
  const [activeTool, setActiveTool] = useState<string | null>(null)
  // Which multi-tool group's flyout is open (Ketcher-style collapsed toolbar).
  const [openGroup, setOpenGroup] = useState<string | null>(null)
  // Mirror of `openGroup` for the window-level keydown handler, whose closure is
  // captured at effect-mount and would otherwise read a stale value. Lets the ESC
  // branch decide whether to just dismiss a flyout (modal priority) or to cancel
  // selection + switch to the rectangle-select tool.
  const openGroupRef = useRef<string | null>(null)
  useEffect(() => { openGroupRef.current = openGroup }, [openGroup])
  const isMobile = useResponsiveStore((s) => s.isMobile)
  // Per-group DOM node for the left-toolbox tool groups, so the mobile flyout
  // portal can anchor itself to the correct button's bounding rect.
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({})
  useEffect(() => {
    if (!openGroup) return
    const onDown = (e: MouseEvent) => {
      // The mobile flyout is portaled to <body> (class tool-group-popup-portal),
      // so it is no longer a DOM descendant of .tool-group — include that class
      // too or taps inside the portaled flyout would close it before the tool
      // button's own onClick runs.
      if (!(e.target as HTMLElement).closest('.tool-group, .tool-group-popup-portal')) setOpenGroup(null)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenGroup(null) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [openGroup])
  const [selectedAtomId, setSelectedAtomId] = useState<number | null>(null)
  const selectedAtomIdRef = useRef<number | null>(null)
  const [selectedAtomInfo, setSelectedAtomInfo] = useState<AtomInfo | null>(null)
  const [atomLabelInput, setAtomLabelInput] = useState('')
  // Right-panel Outliner: ONE entry PER MOLECULE (fragment), not a flat
  // atoms/bonds tree (mirrors Canvas/Moleculer where each Outliner object is a
  // molecule). `selectedMoleculeId` is the fragment id currently fully selected.
  const [outline, setOutline] = useState<Outline>({ molecules: [] })
  const [selectedMoleculeId, setSelectedMoleculeId] = useState<number | null>(null)
  // Manual (drag) ordering of Outliner rows, preserved across recomputes so a
  // drag reorder isn't wiped by the next structure change. Holds fragment ids
  // in display order. Reorder is DISPLAY-ONLY — the actual Ketcher fragment ids
  // are NOT renumbered (2D molecules have no inherent order; renumbering would
  // be chemically meaningless and risky).
  const moleculeOrderRef = useRef<number[]>([])
  const dragIdRef = useRef<number | null>(null)
  // Per-fragment eye / lock, mirroring Canvas's object panel. Keyed by fragment
  // id so the flags survive recomputeMolInfo rebuilds.
  //   • eye  → hides the fragment's Raphael nodes on the real canvas.
  //   • lock → makes the fragment genuinely non-selectable / non-interactive.
  // Delete, by contrast, truly removes the fragment from the structure.
  const [localVisible, setLocalVisible] = useState<Record<number, boolean>>({})
  const [localLocked, setLocalLocked] = useState<Record<number, boolean>>({})
  // Hidden / locked ATOM & BOND ids, mirrored into refs because the patched
  // `findItem` / `selection` (installed once in handleInit) must always read the
  // freshest sets without being re-installed on every state change.
  const hiddenAtomsRef = useRef<Set<number>>(new Set())
  const hiddenBondsRef = useRef<Set<number>>(new Set())
  const lockedAtomsRef = useRef<Set<number>>(new Set())
  const lockedBondsRef = useRef<Set<number>>(new Set())
  // The decoration applier, kept in a ref so the once-only MutationObserver
  // always calls the LATEST closure even though React recreates it on every
  // eye/lock state change.
  const applyVisRef = useRef<(() => void) | null>(null)
  const visObserverRef = useRef<MutationObserver | null>(null)
  // Latest (saveStructure + recomputeMolInfo) pair, exposed to the radical tool
  // (a Ketcher-side object) so it can refresh the panel after each click.
  const refreshMolRef = useRef<() => void>(() => {})
  // Guards against the observer feeding on our own DOM writes (z-order does
  // appendChild, which is a childList mutation → would loop forever).
  const applyingRef = useRef(false)
  const moRafRef = useRef(0)
  // Only re-stack the canvas once the user has actually dragged a row, so we
  // never disturb Ketcher's native layering for free.
  const zOrderDirtyRef = useRef(false)

  // Re-apply eye (hide) + z-order onto the live Raphael canvas. Ketcher rebuilds
  // every visel on each render/zoom/undo, so this must run again after changes;
  // we therefore walk ALL atoms/bonds and set the state explicitly (which also
  // clears anything we hid earlier).
  const applyCanvasDecorations = useCallback(() => {
    const k = ketcherRef.current
    if (!k) return
    const re = reStructOf(k)
    if (!re) return
    applyingRef.current = true
    try {
      const mol = readStruct(k)
      if (!mol) return
      const hiddenAtoms = new Set<number>()
      const hiddenBonds = new Set<number>()
      const lockedAtoms = new Set<number>()
      const lockedBonds = new Set<number>()
      for (const key of Object.keys(localVisible)) {
        if (localVisible[Number(key)] === false) {
          const frag = readFragmentIds(mol, Number(key))
          if (frag) {
            frag.atoms.forEach((a) => hiddenAtoms.add(a))
            frag.bonds.forEach((b) => hiddenBonds.add(b))
          }
        }
      }
      for (const key of Object.keys(localLocked)) {
        if (localLocked[Number(key)] === true) {
          const frag = readFragmentIds(mol, Number(key))
          if (frag) {
            frag.atoms.forEach((a) => lockedAtoms.add(a))
            frag.bonds.forEach((b) => lockedBonds.add(b))
          }
        }
      }
      hiddenAtomsRef.current = hiddenAtoms
      hiddenBondsRef.current = hiddenBonds
      lockedAtomsRef.current = lockedAtoms
      lockedBondsRef.current = lockedBonds

      // --- eye: show / hide the fragment's actual Raphael nodes -------------
      const paint = (
        map: Map<number, unknown> | undefined,
        hiddenSet: Set<number>,
        lockedSet: Set<number>,
      ) => {
        map?.forEach((rec, id) => {
          const nodes: ViselNode[] = []
          const paths = (rec as { visel?: { paths?: unknown[] } })?.visel?.paths
          if (Array.isArray(paths)) paths.forEach((p) => pushRaphaelNodes(p, nodes))
          if (nodes.length === 0) return
          const hide = hiddenSet.has(id)
          // A hidden fragment must not be interactive either. The real lock is
          // enforced in findItem/selection (Ketcher hit-tests geometry, not the
          // DOM), but killing pointer-events also stops the browser's own
          // cursor/hover feedback on the SVG nodes.
          const lock = hide || lockedSet.has(id)
          nodes.forEach(({ node }) => {
            node.style.display = hide ? 'none' : ''
            node.style.pointerEvents = lock ? 'none' : ''
          })
        })
      }
      paint(re.atoms, hiddenAtoms, lockedAtoms)
      paint(re.bonds, hiddenBonds, lockedBonds)

      // --- handle: real z-order on the canvas ------------------------------
      // Row 1 is the topmost layer. Raphael's toFront() appends the element to
      // the end of the <svg>, and in SVG later siblings paint ON TOP — so walk
      // the display order from the BOTTOM row upwards: the final toFront() wins
      // and leaves row 1 on top. Bonds are raised before atoms so atom labels
      // keep sitting above the bond lines, matching Ketcher's own layering.
      if (zOrderDirtyRef.current) {
        const order = moleculeOrderRef.current
        for (let i = order.length - 1; i >= 0; i -= 1) {
          const frag = readFragmentIds(mol, order[i])
          if (!frag) continue
          const { atomNodes, bondNodes } = collectVisels(k, frag.atoms, frag.bonds)
          const raise = ({ el, node }: ViselNode) => {
            if (typeof el.toFront === 'function') el.toFront()
            else node.parentNode?.appendChild(node)
          }
          bondNodes.forEach(raise)
          atomNodes.forEach(raise)
        }
      }
    } catch {
      /* non-fatal: re-applying decorations must never throw */
    } finally {
      // Release the observer guard only after this frame's mutations settle.
      requestAnimationFrame(() => {
        applyingRef.current = false
      })
    }
  }, [localVisible, localLocked])
  applyVisRef.current = applyCanvasDecorations
  useEffect(() => {
    applyCanvasDecorations()
  }, [applyCanvasDecorations])
  // Tear down the decoration observer on unmount (it is installed once, lazily,
  // inside handleInit — so it needs an explicit unmount-only cleanup here).
  useEffect(
    () => () => {
      visObserverRef.current?.disconnect()
      visObserverRef.current = null
      if (moRafRef.current) {
        cancelAnimationFrame(moRafRef.current)
        moRafRef.current = 0
      }
    },
    [],
  )
  // Structure-Check dialog: opened by the mirrored "Check" toolbar button. We run
  // Ketcher's structService.check directly (bypassing the disabled/hidden native
  // button and the body-level .Ketcher-root portal host) and render results here.
  type CheckWarnings = Record<string, string | string[]>
  const [checkOpen, setCheckOpen] = useState(false)
  const [checkLoading, setCheckLoading] = useState(false)
  const [checkData, setCheckData] = useState<{ result: CheckWarnings; error: string | null } | null>(null)
  // Calculated-Values dialog: opened by the mirrored "Calculated Values" toolbar
  // button. Runs structService.calculate directly and renders results here.
  const [calcOpen, setCalcOpen] = useState(false)
  const [calcLoading, setCalcLoading] = useState(false)
  const [calcData, setCalcData] = useState<{ values: Record<string, string | number>; error: string | null } | null>(null)
  const viewportRef = useRef<HTMLDivElement>(null)
  // Last pointer position (clientX/clientY) over the canvas — used to resolve
  // "the bond under the cursor" when a bond-type hotkey (1–5) is pressed.
  const lastPointerRef = useRef<{ clientX: number; clientY: number } | null>(null)
  // Live cursor coordinate read-out (top-left pill, shared `.coord-readout`
  // style so it matches Canvas / GraphViewer / Moleculer). We write straight to
  // the DOM node on mouse:move to avoid a React re-render per pointer sample.
  const coordRef = useRef<HTMLSpanElement | null>(null)
  // Wraps the whole Sketcher (editor + our chrome). Used to reach Ketcher's
  // visually-hidden built-in buttons when proxy-clicking its dialogs.
  const hostRef = useRef<HTMLDivElement>(null)
  // Shift+A radial tool wheel: `radial` is the render state, `radialRef` is the
  // mirror read by the keydown handler (capture phase, so it must read live
  // state without re-subscribing). `radialItemsRef` carries the current wheel
  // items so the handler can map digit keys to tool ids.
  const [radial, setRadial] = useState<{ x: number; y: number } | null>(null)
  const radialRef = useRef<{ x: number; y: number } | null>(null)
  const radialItemsRef = useRef<RadialToolItem[]>([])

  // (Ketcher's Font <select> is fixed by the FontFaceObserver prototype patch
  // in the redirected module src/patches/font-face-observer.ts, loaded via the
  // `import 'font-face-observer'` side-effect import above — so no DOM-level
  // workaround is needed here.)

  // Persist the current structure into the project doc so that switching tabs
  // (which unmounts this viewer) doesn't discard the drawing.
  //
  // Reliability is the priority. We capture the molecular graph *synchronously*
  // via editor.struct(), so the write can't be lost by an unmount timer-cancel
  // or by the instance being torn down before an async call resolves.
  //
  // Two copies are written:
  //   1. `structure`   — V2000 MOL (MolSerializer). This is the portable
  //      interchange format the Canvas "linked figure" redraw feeds to RDKit
  //      (molToSvg only parses MOL). It CANNOT represent text annotations /
  //      simple objects (arrows, rectangles) — those live in Ketcher's
  //      drawingEntitiesManager and are dropped by every MOL formatter, V2000
  //      and V3000 alike (the old "best-effort V3000" idea was wrong).
  //   2. `structureKet` — full-fidelity KET (KetSerializer). This is what the
  //      Sketcher reloads so text / simple objects survive. It is a pure
  //      synchronous JSON serialisation and needs no Indigo struct service.
  const saveStructure = () => {
    const k = ketcherRef.current
    if (!k) return
    const ed = k.editor as any
    const struct = ed?.struct?.()
    if (!struct) return
    let syncedMol = ''
    try {
      syncedMol = new MolSerializer().serialize(struct)
    } catch {
      syncedMol = ''
    }
    if (!syncedMol || !syncedMol.trim()) return
    useProjectStore.getState().setStructure(docId, syncedMol)
    // Full-fidelity KET copy (retains text annotations + simple objects).
    try {
      const ket = new KetSerializer().serialize(struct)
      if (ket && ket.trim()) useProjectStore.getState().setStructureKet(docId, ket)
    } catch {
      /* non-fatal — MOL copy still covers the molecular graph */
    }
    // Capture the full view (zoom + pan) for persistence so a tab switch that
    // unmounts the viewer doesn't lose the user's framing.
    //
    // The visual view in micromolecules is `render.viewBox` (an SVG {minX,minY,
    // width,height} pan/zoom window) plus `render.options.zoom`. Both are driven
    // by `editor.zoom(value)` (ketcher-react L26564 → render.setZoom +
    // render.setViewBox + render.update). We persist the real zoom and the live
    // viewBox so we can reproduce the exact framing on remount. (The old code
    // persisted the polymer ZoomTool._zoomTransform, which is a different,
    // empty-selection transform for micro and never reflected the real view.)
    try {
      const controller = getZoomController(k)
      // controller.zoom() (getter) returns render.options.zoom.
      const z = typeof controller?.zoom === 'function' ? controller.zoom() : 1
      const vb = controller?.render?.viewBox
      const view = {
        k: typeof z === 'number' ? z : 1,
        vb: vb && typeof vb === 'object'
          ? { minX: vb.minX, minY: vb.minY, width: vb.width, height: vb.height }
          : null,
      }
      useProjectStore.getState().setSketcherView(docId, JSON.stringify(view))
    } catch {}
  }

  // Real standalone structure service (bundles Indigo as a self-contained
  // base64 blob worker, so it runs inside the Electron renderer). The Editor
  // calls provider.createStructService() during mount, so a missing/invalid
  // provider would throw — we must pass a genuine one.
  const providerRef = useRef<StandaloneStructServiceProvider>()
  if (!providerRef.current) providerRef.current = new StandaloneStructServiceProvider()

  // Ketcher's hidden "cliparea" <textarea> (used to capture keyboard shortcuts +
  // clipboard) is rendered with autoFocus=true and contentEditable, so it grabs
  // focus on mount. Because it is an EDITABLE element, the OS input method (IME)
  // engages on every letter keydown — pressing Shift+A on the canvas pops the
  // IME candidate window, and `preventDefault()` on keydown cannot undo a
  // composition the IME has already started.
  //
  // Fix: make the cliparea `readonly` + `inputmode="none"` so it is no longer
  // user-editable and the IME never engages. This is safe because Ketcher does
  // NOT type into this textarea:
  //   * copy  → ClipboardItem / navigator.clipboard.write (ketcher-react
  //             cliparea.tsx `_copy`), not text insertion
  //   * paste → navigator.clipboard.read(); Ctrl+Alt+V uses the same API
  //   * text / label editing uses a SEPARATE input and is unaffected
  //   * keydown still fires on a readonly textarea, so shortcuts keep working
  // On touch devices this additionally stops the soft keyboard from popping up.
  const ketcherUnsubIMERef = useRef<(() => void) | null>(null)
  // Unsubscribe handle for OS drag-and-drop imports routed from App.tsx.
  const sketchDropUnsubRef = useRef<(() => void) | null>(null)

  const suppressClipareaIME = useCallback(() => {
    const root = editorRef.current
    if (!root) return
    const apply = () => {
      const ta = root.querySelector('textarea.cliparea') as HTMLTextAreaElement | null
      if (!ta) return
      ta.setAttribute('readonly', 'true')
      ta.setAttribute('inputmode', 'none')
    }
    apply()
    // Ketcher may recreate the textarea on re-render; keep re-applying via a
    // MutationObserver on the editor subtree.
    const mo = new MutationObserver(apply)
    mo.observe(root, { childList: true, subtree: true })
    // Best-effort cleanup on unmount.
    ketcherUnsubIMERef.current = () => mo.disconnect()
  }, [])

  // Hide Ketcher's built-in edge toolbars (left/right/top/bottom) and reclaim
  // their space — robustly, with NO reliance on finding specific toolbar nodes
  // or on stateful inline styles that can go stale across HMR.
  //
  // Two mechanisms, both safe:
  //   1) CSS (sketcher-layout.css) hides the toolbar elements AND their parent
  //      regions via `:has()` selectors. This is the primary mechanism and
  //      never goes stale (it is a stylesheet, not an inline style).
  //   2) JS belt-and-suspenders: hide the four known toolbar elements inline,
  //      AND — critically — clear any element under the host that still carries
  //      the v1 bug's signature inline style `width:0;height:0;overflow:hidden`.
  //      v1 wrote that onto the canvas row (Row$1) and the side regions; under
  //      HMR Ketcher reuses its DOM, so those 0x0 inline styles survive a
  //      component remount and keep the canvas 0x0 / blank even after the logic
  //      was fixed. We only clear elements that are explicitly `width:0 &&
  //      height:0` inline — Ketcher drives zoom/pan via CSS transforms, never
  //      via 0-sized boxes, so this is surgical and safe (it will not touch the
  //      real canvas). The toolbar elements stay in the DOM (just hidden) so
  //      proxyClick still works for settings/help/about/fullscreen.
  const cleanupKetcherLayout = useCallback(() => {
    const host = hostRef.current
    if (!host) return
    const regions = ['left-toolbar', 'right-toolbar', 'top-toolbar', 'bottom-toolbar']
    // SAFETY: never touch Ketcher's editor/grid/root containers. The editor is
    // a CSS grid (.App-module_app); zero-sizing it would blank the whole
    // canvas. The toolbar elements live INSIDE the grid-item regions, so their
    // parent can never be one of these — this guard is purely defensive.
    const isProtectedContainer = (n: HTMLElement | null) =>
      !!n &&
      /(App-module_app|Editor-module_editor|Ketcher-root|StructEditor-module_canvas)/.test(
        typeof n.className === 'string' ? n.className : '',
      )
    regions.forEach((tid) => {
      const el = host.querySelector<HTMLElement>(`[data-testid="${tid}"]`)
      if (!el) return
      // 1) Hide the toolbar element itself. It stays in the DOM (just hidden)
      //    so proxyClick still works for settings/help/about/fullscreen.
      el.style.setProperty('display', 'none', 'important')
      // 2) Collapse its DIRECT parent region (Layout.Left / Right / Top /
      //    Bottom — the grid items) via ZERO SIZE while keeping it IN the grid
      //    flow. We deliberately do NOT use `display:none`: removing the region
      //    from the flow makes Ketcher's canvas (the `canvas` grid cell, a
      //    sibling of the region in the same grid) mis-measure and stop
      //    receiving pointer events — the "canvas visible but clicks dead"
      //    regression. Zero-size + overflow:hidden reclaims the space without
      //    disturbing Ketcher's layout. The grid tracks are `minmax(36px,...)`
      //    / `auto`, so zero-sizing an item never collapses the track below its
      //    minimum — the canvas cell keeps its full 1fr size.
      const parent = el.parentElement as HTMLElement | null
      if (parent && !isProtectedContainer(parent)) {
        parent.style.setProperty('width', '0', 'important')
        parent.style.setProperty('min-width', '0', 'important')
        parent.style.setProperty('height', '0', 'important')
        parent.style.setProperty('min-height', '0', 'important')
        parent.style.setProperty('overflow', 'hidden', 'important')
        parent.style.setProperty('padding', '0', 'important')
        parent.style.setProperty('border', '0', 'important')
        parent.style.setProperty('margin', '0', 'important')
      }
      // 3) Scoped undo of v1's stale inline 0x0: ONLY on the region and the
      //    canvas row (the two ancestors v1 actually touched). We do NOT scan
      //    the whole subtree, so Ketcher's own legitimate hidden layers (e.g.
      //    the cliparea textarea, which is width/height:0 + overflow:hidden but
      //    z-index:-1) are never disturbed.
      for (const node of [parent, parent?.parentElement].filter(Boolean) as HTMLElement[]) {
        const s = node.style
        if (s.width === '0px' || s.height === '0px' || s.minWidth === '0px' || s.minHeight === '0px') {
          s.removeProperty('width')
          s.removeProperty('height')
          s.removeProperty('min-width')
          s.removeProperty('min-height')
          s.removeProperty('overflow')
        }
      }
    })
    // SAFEGUARD: pin Ketcher's `.App-module_app` grid container to its parent's
    // CONCRETE pixel box every run (the parent is .Ketcher-root, inset:0 over
    // .sketcher-canvas). This guarantees Ketcher's ResizeObserver measures a real
    // drawing surface (no 0x0 / 15x15 self-collapse) AND keeps the canvas in
    // sync with panel/window resizes — re-pinning on each run (driven by the
    // rAF-debounced MutationObserver + ResizeObserver) so it never goes stale.
    // Belt-and-suspenders alongside the pure-inset CSS rule in sketcher-layout.css.
    try {
      const appEl = host.querySelector<HTMLElement>("[class*='App-module_app']")
      if (appEl?.parentElement) {
        const p = appEl.parentElement
        const pw = p.clientWidth
        const ph = p.clientHeight
        if (pw > 0 && ph > 0) {
          appEl.style.setProperty('position', 'absolute', 'important')
          appEl.style.setProperty('inset', '0', 'important')
          appEl.style.setProperty('width', `${pw}px`, 'important')
          appEl.style.setProperty('height', `${ph}px`, 'important')
          appEl.style.setProperty('container-type', 'normal', 'important')
        }
      }
    } catch {
      /* ignore */
    }
  }, [])

  // Ketcher may recreate its edge toolbars / canvas row on theme or layout
  // changes; re-apply the cleanup (debounced). We only watch childList (not
  // `attributes`) so our own style writes don't retrigger the observer into a
  // busy loop.
  useEffect(() => {
    const host = hostRef.current
    if (!host) return
    let raf = 0
    const schedule = () => {
      if (raf) return
      raf = window.requestAnimationFrame(() => {
        raf = 0
        cleanupKetcherLayout()
      })
    }
    const mo = new MutationObserver(schedule)
    mo.observe(host, { childList: true, subtree: true })
    // Re-pin the canvas on panel/window resize (the MutObserver only fires on DOM
    // mutations, not layout changes).
    let ro: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(schedule)
      ro.observe(host)
    }
    return () => {
      if (raf) window.cancelAnimationFrame(raf)
      mo.disconnect()
      ro?.disconnect()
    }
  }, [cleanupKetcherLayout])

  // Ketcher's structService.calculate / check / transform internally call
  // `ketcherProvider.getKetcher(ketcherId)`. In standalone mode (we mount <Editor>
  // directly, NOT the full <App>), the active ketcher can drop out of that global
  // registry across React-StrictMode remounts or when switching between several
  // sketch documents — which surfaces as "couldnt find ketcher instance N".
  // We re-affirm the active ketcher in the registry AND force BOTH the key that
  // `addKetcherInstance` uses (ketcher.id) and the key that `calculate` looks up
  // (structService.ketcherId) to point at this ketcher. `ketcherProvider` is the
  // very same singleton that getKetcher reads from (see the module-level patch
  // above, which also makes a hard miss non-fatal).
  const ensureKetcherRegistered = useCallback((ketcher: Ketcher | null) => {
    if (!ketcher) return
    try {
      const kp = (KetcherCore as unknown as {
        ketcherProvider?: { ketcherInstances?: Map<unknown, unknown> }
      }).ketcherProvider
      const k = ketcher as unknown as {
        id?: unknown
        structService?: {
          ketcherId?: unknown
          addKetcherId?: (id: unknown) => void
        }
      }
      const id = k.id
      kp?.ketcherInstances?.set(id, ketcher)
      // Force the structService's own ketcherId to match, and register under it too,
      // so the lookup key used by calculate/check/transform always resolves.
      k.structService?.addKetcherId?.(id)
      const ssId = k.structService?.ketcherId
      if (ssId != null) kp?.ketcherInstances?.set(ssId, ketcher)
    } catch {
      /* non-fatal */
    }
  }, [])

  const handleInit = (ketcher: Ketcher) => {
    onInitCountRef.current += 1
    ketcherRef.current = ketcher
    // Keep the module-level handle fresh so the patched getStandardServerOptions
    // can read editor.options().ignoreChiralFlag without touching ketcherProvider.
    cttActiveKetcher = ketcher
    ensureKetcherRegistered(ketcher)
    // Subscribe to OS drag-and-drop imports routed from App.tsx. If a structure
    // file is dropped while THIS Sketcher is the active tab (already mounted),
    // App pushes the parsed content here and we import it on the live instance.
    // Tear down any prior subscription first (StrictMode calls onInit twice).
    sketchDropUnsubRef.current?.()
    sketchDropUnsubRef.current = subscribeSketchImport((p: PendingSketchImport) => {
      if (p.docId !== docId) return
      void importStructureContent(p.content, p.fileName)
    })
    // ---------------------------------------------------------------------
    // Subscribe to selection events. Ketcher clears the selection immediately
    // after a draw, so polling `editor.selection()` always reads null — the
    // `selectionChange` EVENT is the only reliable signal of "what was just
    // edited/selected". We also keep a `change`-event backup that reads the
    // selection synchronously in case the draw momentarily selects the atom.
    // ---------------------------------------------------------------------
    const subscribeSelection = () => {
      // Tear down any prior subscription (React StrictMode calls onInit twice).
      selUnsubRef.current?.()
      chgUnsubRef.current?.()
      edChgUnsubRef.current?.()
      selUnsubRef.current = null
      chgUnsubRef.current = null
      edChgUnsubRef.current = null
      const ed = ketcher.editor as unknown as {
        event?: {
          selectionChange?: {
            add: (h: (p: unknown) => void) => void
            remove: (h: (p: unknown) => void) => void
          }
        }
        selection?: (s?: unknown) => unknown
      }
      // 1) selectionChange event (best-effort): if Ketcher delivers a non-empty
      //    selection payload we record it, but on a draw it clears the selection
      //    immediately (payload null), so this alone is unreliable — the diff
      //    below is the real signal.
      const evt = ed.event
      if (evt?.selectionChange) {
        const onSel = (payload: unknown) => {
          const atoms = extractIds(payload, 'atoms')
          const bonds = extractIds(payload, 'bonds')
          if (atoms.length || bonds.length) {
            lastEditedRef.current = { atoms, bonds }
            // Any selection — click, rectangle, lasso, or fragment select —
            // counts as an operation. Remember the molecule it touches so Space
            // re-selects that WHOLE fragment, not just the picked atoms/bonds.
            const mol = readStruct(ketcher)
            const frag = mol ? fragmentOfSelection(mol, atoms, bonds) : null
            if (frag != null) lastFragRef.current = frag
          }
          // Item 5: when exactly one atom is selected, surface the Atom
          // Properties panel, prefill its Label field, and capture the full
          // atom record so the Properties summary shows THIS atom (not the
          // whole structure).
          if (atoms.length === 1) {
            const aid = atoms[0]
            let lbl = ''
            let info: AtomInfo | null = null
            try {
              const struct = (ketcher.editor as unknown as {
                struct?: () => { atoms?: Map<number, AtomRec> }
              }).struct?.()
              const a = struct?.atoms?.get(aid)
              if (a) {
                const sym = (a.label || 'C').trim() || 'C'
                const el = Elements && Elements.get(sym)
                lbl = a.label ?? ''
                info = {
                  label: sym,
                  mass: (el && typeof el.mass === 'number' ? el.mass : 0) +
                    (typeof a.implicitH === 'number' ? a.implicitH : 0) * H_MASS,
                  charge: typeof a.charge === 'number' ? a.charge : 0,
                  radical: typeof a.radical === 'number' ? a.radical : 0,
                  implicitH: typeof a.implicitH === 'number' ? a.implicitH : 0,
                }
              }
            } catch {
              /* ignore */
            }
            setSelectedAtomId(aid)
            selectedAtomIdRef.current = aid
            setSelectedAtomInfo(info)
            setAtomLabelInput(lbl)
          } else {
            setSelectedAtomId(null)
            selectedAtomIdRef.current = null
            setSelectedAtomInfo(null)
          }
          // Keep the Outliner in sync when a selection is made directly on the
          // canvas (selection tool / Space) — `selectionChange` fires here but
          // NOT the structural `change` event, so the Outliner row highlight
          // would otherwise lag. Also clears the row highlight on partial/deselect.
          setSelectedMoleculeId(fullySelectedFragment(ketcher, payload))
        }
        try {
          evt.selectionChange.add(onSel)
          selUnsubRef.current = () => {
            try {
              evt!.selectionChange!.remove(onSel)
            } catch {
              /* already disposed */
            }
          }
        } catch {
          /* event API unavailable */
        }
      }
      // 2) change-event → structural diff. This is the reliable signal: on every
      //    edit we read the current atom/bond ids and diff against the previous
      //    set. Newly-added ids == the last edited object(s). The first change
      //    (the loaded molecule) only seeds the baseline.
      const onChange = () => {
        // Refresh BOTH right-panel trees immediately on every structural change.
        // This is the live signal and MUST run before (and independently of) the
        // best-effort diff below — otherwise a thrown/handled error or an early
        // return in the diff logic would silently stall the Outliner.
        recomputeMolInfo()
        // Best-effort diff: track the most-recently-added atoms/bonds so the
        // Space shortcut can re-select the molecule that was just drawn/edited.
        // Isolated from the panel refresh above so a failure here can never
        // stall the Outliner / Properties panels.
        try {
          const ids = readStructIds(ketcher)
          if (!ids) return
          const newAtoms = ids.atoms.filter((a) => !prevIdsRef.current.atoms.has(a))
          const newBonds = ids.bonds.filter((b) => !prevIdsRef.current.bonds.has(b))
          if (!seededRef.current) {
            seededRef.current = true // baseline = preloaded molecule, not "new"
          } else if (newAtoms.length || newBonds.length) {
            lastEditedRef.current = { atoms: newAtoms, bonds: newBonds }
            editedRef.current = true
            // A draw adds atoms into some molecule — remember THAT molecule so
            // Space selects only the molecule just drawn, not every molecule.
            const mol = readStruct(ketcher)
            const frag = mol ? fragmentOfSelection(mol, newAtoms, newBonds) : null
            if (frag != null) lastFragRef.current = frag
          }
          prevIdsRef.current = {
            atoms: new Set(ids.atoms),
            bonds: new Set(ids.bonds),
          }
        } catch {
          /* diff is best-effort; panels were already refreshed above */
        }
      }
      // Subscribe to the editor's own change event. The top-level
      // `ketcher.changeEvent` is UNDEFINED on the ketcher-react Ketcher
      // instance (it only exists on the internal core Ketcher obtained via
      // `ketcherProvider.getKetcher(id)`), so listening there silently does
      // nothing — which is why the Outliner only refreshed after an explicit
      // action button. `editor.event.change` fires on EVERY low-level
      // interactive edit (placing/erasing atoms & bonds, load, clean, …) and is
      // the reliable live signal that keeps both panels in sync while drawing.
      const edEvt = (ketcher.editor as unknown as {
        event?: {
          change?: { add: (h: () => void) => void; remove: (h: () => void) => void }
        }
      }).event
      if (edEvt?.change) {
        try {
          edEvt.change.add(onChange)
          edChgUnsubRef.current = () => {
            try {
              edEvt.change!.remove(onChange)
            } catch {
              /* already disposed */
            }
          }
        } catch {
          /* change event unavailable */
        }
      }
      // Fallback: some builds DO expose `ketcher.changeEvent` (e.g. after a
      // setMolecule). Subscribe if present so we don't miss programmatic loads.
      try {
        const kce = (ketcher as unknown as {
          changeEvent?: { add: (h: () => void) => void; remove: (h: () => void) => void }
        }).changeEvent
        if (kce) {
          kce.add(onChange)
          chgUnsubRef.current = () => {
            try {
              kce.remove(onChange)
            } catch {
              /* already disposed */
            }
          }
        }
      } catch {
        /* change API unavailable */
      }
    }
    try {
      subscribeSelection()
    } catch {
      /* non-fatal */
    }

    // Keep the bottom status-bar zoom % in sync with Ketcher's actual zoom.
    // Two signals drive it:
    //   1. `editor.event.zoomChanged` — fired by Ketcher on programmatic zoom
    //      (our buttons, reset, fit, zoomAccordingContent).
    //   2. a DOM `wheel` listener — because Ketcher's mouse/trackpad wheel zoom
    //      updates `render.options.zoom` + re-renders but does NOT dispatch
    //      `zoomChanged` (confirmed: zoomChanged.dispatch() only appears inside
    //      zoomAccordingContent in ketcher-react; editor.zoom() and the wheel
    //      path never dispatch it). Without this, the % readout would freeze
    //      while the user scrolls to zoom.
    try {
      const controller = getZoomController(ketcher)
      const zc = controller?.event?.zoomChanged
      if (zc && typeof zc.add === 'function' && typeof zc.remove === 'function') {
        const onZoom = () => setZoomPct(Math.round((controller.zoom() ?? 1) * 100))
        zc.add(onZoom)
        zoomUnsubRef.current = () => {
          try {
            zc.remove(onZoom)
          } catch {
            /* already disposed */
          }
        }
        // Seed once so the readout is correct before any zoom event fires.
        setZoomPct(Math.round((controller.zoom() ?? 1) * 100))
      }

      // Real-time readout for wheel/pinch zoom: poll `controller.zoom()` (which
      // reads render.options.zoom live) on every animation frame for a short
      // window after each wheel event, then stop. This catches both the
      // intermediate and final zoom values regardless of how Ketcher schedules
      // its internal re-render.
      const vp = viewportRef.current
      if (vp && controller) {
        let rafId = 0
        let lastWheel = 0
        const tick = () => {
          try {
            const z = controller.zoom?.() ?? 1
            setZoomPct(Math.round((typeof z === 'number' ? z : 1) * 100))
          } catch {
            /* non-fatal */
          }
          if (Date.now() - lastWheel < 250) {
            rafId = requestAnimationFrame(tick)
          } else {
            rafId = 0
          }
        }
        const onWheel = () => {
          lastWheel = Date.now()
          if (!rafId) rafId = requestAnimationFrame(tick)
        }
        vp.addEventListener('wheel', onWheel, { passive: true })
        wheelUnsubRef.current = () => {
          vp.removeEventListener('wheel', onWheel)
          if (rafId) cancelAnimationFrame(rafId)
        }
      }

      // Dampened, proportional Ctrl+wheel / trackpad-pinch zoom.
      // Ketcher's own ctrl+wheel handler (StructEditor.handleWheel →
      // props.onZoomIn/onZoomOut) applies a FIXED step per event. A trackpad
      // pinch fires many tiny wheel events, so it zooms far too fast. We
      // intercept Ctrl+wheel in the CAPTURE phase on this (ancestor) node —
      // before it reaches Ketcher's canvas-level handler — stop it, and apply a
      // smooth proportional zoom (exp of scroll amount) so speed tracks how much
      // you scroll. Plain wheel (no Ctrl) is left alone → Ketcher still pans.
      const vpCap = viewportRef.current
      if (vpCap && controller) {
        const onWheelZoom = (event: WheelEvent) => {
          if (!event.ctrlKey) return // plain wheel = pan; let Ketcher handle it
          event.preventDefault()
          event.stopPropagation() // block Ketcher's fixed-step zoom
          try {
            const cur = controller.zoom?.() || 1
            // Normalize line-mode delta (Firefox wheel) to pixels.
            const dy = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY
            const factor = Math.exp(-dy * WHEEL_ZOOM_SENSITIVITY)
            let next = cur * factor
            next = Math.min(4, Math.max(0.2, next)) // match Ketcher's zoom range
            controller.zoom?.(next)
            setZoomPct(Math.round(next * 100))
          } catch {
            /* non-fatal */
          }
        }
        vpCap.addEventListener('wheel', onWheelZoom, { capture: true })
        wheelCapUnsubRef.current = () => {
          vpCap.removeEventListener('wheel', onWheelZoom, { capture: true })
        }
      }
    } catch {
      /* non-fatal */
    }

    // Phone-web: stop the hidden key-capture textarea from popping the iOS
    // virtual keyboard on every canvas tap.
    suppressClipareaIME()

    // Mirror Canvas's object-panel eye / lock / layer-order onto the Ketcher 2D
    // canvas. Ketcher rebuilds its visels on every edit/zoom/undo, wiping our
    // inline styles and stacking, so re-apply via a MutationObserver.
    try {
      const svg = resolveCanvasSvg(ketcher)
      if (svg && !visObserverRef.current) {
        const mo = new MutationObserver(() => {
          // Ignore the mutations our own re-apply produces (z-order does
          // appendChild → childList), otherwise this loops forever.
          if (applyingRef.current) return
          if (moRafRef.current) return
          moRafRef.current = requestAnimationFrame(() => {
            moRafRef.current = 0
            applyVisRef.current?.()
          })
        })
        mo.observe(svg, { childList: true, subtree: true })
        visObserverRef.current = mo
      }
      applyVisRef.current?.()
    } catch {
      /* non-fatal */
    }

    // Lock = genuinely non-selectable.
    //
    // Every Ketcher tool resolves "what is under the cursor" through the editor
    // instance method `findItem(event, maps, skip)` (ketcher-react →
    // `closest.item(render.ctab, pos, maps, skip, options)`), which is a pure
    // GEOMETRIC hit-test against the model — it never consults the DOM. That is
    // why `pointer-events: none` on the SVG nodes cannot make a molecule
    // unselectable, and why the previous attempt had no effect. Wrapping
    // `findItem` on the instance is the reliable interception point: hover,
    // click, drag and every tool funnel through it.
    //
    // Rubber-band (marquee) selection does not go through findItem, so we also
    // filter writes to `editor.selection(sel)` — together these cover all paths.
    try {
      const ed = ketcher.editor as unknown as {
        findItem?: (e: unknown, maps: unknown, skip?: unknown) => { map?: string; id?: number } | null
        selection?: (s?: unknown) => unknown
        __cttFindItemPatched?: boolean
        __cttSelectionPatched?: boolean
      }
      if (ed && typeof ed.findItem === 'function' && !ed.__cttFindItemPatched) {
        const orig = ed.findItem.bind(ed)
        ed.findItem = (event: unknown, maps: unknown, skip?: unknown) => {
          const res = orig(event, maps, skip)
          if (!res) return res
          try {
            const { map, id } = res
            if (typeof id === 'number') {
              if (map === 'atoms' && (lockedAtomsRef.current.has(id) || hiddenAtomsRef.current.has(id)))
                return null
              if (map === 'bonds' && (lockedBondsRef.current.has(id) || hiddenBondsRef.current.has(id)))
                return null
            }
          } catch {
            /* fall through: never break hit-testing */
          }
          return res
        }
        ed.__cttFindItemPatched = true
      }
      if (ed && typeof ed.selection === 'function' && !ed.__cttSelectionPatched) {
        const origSel = ed.selection.bind(ed)
        ed.selection = (...args: unknown[]) => {
          if (args.length === 0) return origSel()
          let sel = args[0]
          try {
            const la = lockedAtomsRef.current
            const lb = lockedBondsRef.current
            const ha = hiddenAtomsRef.current
            const hb = hiddenBondsRef.current
            if (sel && typeof sel === 'object' && (la.size || lb.size || ha.size || hb.size)) {
              const next = { ...(sel as Record<string, unknown>) }
              if (Array.isArray(next.atoms))
                next.atoms = (next.atoms as number[]).filter((a) => !la.has(a) && !ha.has(a))
              if (Array.isArray(next.bonds))
                next.bonds = (next.bonds as number[]).filter((b) => !lb.has(b) && !hb.has(b))
              sel = next
            }
          } catch {
            /* fall through with the original selection */
          }
          return origSel(sel)
        }
        ed.__cttSelectionPatched = true
      }
    } catch {
      /* non-fatal */
    }

    // (The active tool is read live from `ketcher.editor.tool` at mouseup time
    // via describeActiveTool() — no event subscription needed, because the
    // native tool-switch path does NOT dispatch `editor.events.selectTool`.)

    // Prefer the full-fidelity KET copy (retains text annotations / simple
    // objects); fall back to the V2000 MOL for legacy docs saved before the KET
    // field existed. setMolecule auto-detects either format.
    const savedDoc = useProjectStore.getState().docs[docId]
    const saved = savedDoc?.structureKet || savedDoc?.structure
    // A structure file dropped from the OS onto this doc (App.tsx → sketchDrop
    // bridge) takes precedence over any empty/legacy saved stub on first load.
    const dropInit = getPendingSketchImport(docId)
    const initialContent = dropInit ? dropInit.content : saved || DEFAULT_MOL
    // Restore the persisted drawing-style mode (default / acs1996) if the doc
    // carries one; otherwise keep the 'default' initial. Set both the ref (read
    // by applyStyle in the setMolecule .then below) and the state (drives the UI
    // selector) so they stay in sync across reloads.
    try {
      const savedStyle = savedDoc?.sketcherStyle
      if (savedStyle === 'default' || savedStyle === 'acs1996') {
        styleModeRef.current = savedStyle
        setStyleMode(savedStyle)
      }
    } catch {
      /* non-fatal */
    }
    // Decide whether we have a persisted view (zoom + pan). If so, we must stop
    // Ketcher from re-centering the structure on load: centerStruct() physically
    // translates the atom coordinates to the canvas centre, discarding the
    // user's positioning. Ketcher's setMolecule only runs centerStruct when no
    // `position` option is given (ketcher-core: `if x==null && y==null`), so
    // passing a position skips it — the structure then loads at its saved
    // coordinates and our viewport-restore below reproduces the exact view.
    // Without a saved view we let Ketcher centre/fit as the default behaviour.
    let hasSavedView = false
    try {
      const v = useProjectStore.getState().docs[docId]?.sketcherView
      const parsed = v ? JSON.parse(v) : null
      hasSavedView = !!(parsed && typeof parsed.k === 'number')
    } catch {}
    ketcher
      .setMolecule(initialContent, hasSavedView ? { position: { x: 0, y: 0 } } : undefined)
      .then(() => {
        // The viewer may already have been closed (⌘W / tab switch) while the
        // molecule was still loading. Bail out WITHOUT nulling ketcherRef: under
        // React StrictMode the first (discarded) mount's async .then can resolve
        // after the real mount is live, and nulling here would wipe the live
        // instance's ref. All Ketcher access is guarded by aliveRef + try/catch
        // anyway, so keeping the ref dangling on a true unmount is harmless.
        if (!aliveRef.current) return
        // Consume the one-shot drop buffer only on the mount that actually
        // applied it (alive), so React StrictMode's discarded first mount can't
        // clear it before the real second mount reads it.
        if (dropInit) clearPendingSketchImport(docId)
        setStatus('ready')
        // Reclaim the space reserved by Ketcher's built-in edge toolbars so the
        // canvas fills the whole area (structures must render everywhere, not
        // just right of a hidden left column).
        cleanupKetcherLayout()
        // Apply the currently-selected drawing style (ACS 1996 / default).
        applyStyle(styleModeRef.current)
        // Repair the Show-hydrogen-labels element check (ReAtom.label shim) so the
        // toggle is authoritative for carbon vs heteroatom. Runs once; safe to
        // call here because the render is already populated with atoms.
        ensureReAtomLabelPatch()
        // Re-apply user-persisted settings on mount/restore. Two sources, in
        // precedence order:
        //   (1) doc-level sketcherSettings (survives a project save/open)
        //   (2) Ketcher's global localStorage key
        // Both branches re-run `editor.options()` (full schema + unit conversion)
        // so the user's `showHydrogenLabels` / font-size choices are restored.
        // We always pass a family-only `font: 'Arial'` so the hardcoded
        // `30px Arial` size baked into Ketcher's defaultOptions is replaced and
        // the font-size / sub-font-size attributes actually drive the rendering.
        try {
          const docSettings = useProjectStore.getState().docs[docId]?.sketcherSettings
          let restored = false
          const applyToEditor = (opts: Record<string, unknown>) => {
            const ed = ketcher.editor as unknown as {
              options?: (s: Record<string, unknown>) => unknown
              setOptions?: (s: string) => unknown
            }
            ed.options?.({ ...opts, font: 'Arial' })
          }
          if (docSettings && typeof docSettings === 'object') {
            applyToEditor(docSettings as Record<string, unknown>)
            restored = true
          } else {
            // No doc-level settings — fall back to Ketcher's global localStorage
            // key. Apply the FULL saved options (so `showHydrogenLabels` is
            // restored too), with the family-only font fix applied.
            const raw = localStorage.getItem(
              (KetcherCore as unknown as { KETCHER_SAVED_OPTIONS_KEY: string }).KETCHER_SAVED_OPTIONS_KEY
            )
            if (raw) {
              try {
                const parsed = JSON.parse(raw) as Record<string, unknown>
                applyToEditor(parsed)
                restored = true
              } catch {
                /* non-fatal */
              }
            }
          }
          // No persisted settings at all (fresh load / new doc) — apply the app
          // default so the canvas uses our configured `showHydrogenLabels`
          // (Hetero) instead of Ketcher's hardcoded `Terminal and Hetero`. The
          // panel's DEFAULT_SETTINGS already shows Hetero, so this keeps the
          // first paint consistent with what the settings panel reports.
          if (!restored) {
            applyToEditor({
              showHydrogenLabels: KetcherCore.ShowHydrogenLabels.Hetero,
            })
          }
        } catch {
          /* non-fatal */
        }
        // Seed the molecule-info panel from the freshly loaded structure.
        try {
          const struct = (ketcher.editor as unknown as { struct?: () => unknown })?.struct?.()
          if (struct) setMolInfo(deriveMolInfo(struct as never))
        } catch {
          /* non-fatal */
        }
        // Restore the full view (zoom + pan). setMolecule() runs
        // zoomAccordingContent() which re-fits the canvas, so we must overwrite
        // that with the saved view to reproduce the user's exact framing.
        // The wired path is `editor.zoom(value)` (render.setZoom + render.update)
        // for the zoom level, plus `render.setViewBox(vb)` for the pan window.
        //
        // IMPORTANT (green selection-line fix): Ketcher's setMolecule also (a)
        // auto-selects the ENTIRE structure (ketcher-core setMolecule ->
        // editor.selection(getSelectionFromStruct(...))) and (b) schedules a
        // deferred re-fit (zoomAccordingContent -> update). The selection/hover
        // contour is drawn into the SAME <svg> viewBox as the molecule, so a
        // stale contour left over from a pre-restore re-fit can end up offset
        // from the molecule — the ~60px diagonal "green line" reported on both
        // the desktop (Electron) and ArkWeb builds. To defeat this we re-assert
        // the saved view on several passes (so it wins over Ketcher's deferred
        // fit no matter which microtask/frame it lands in) and, on the FINAL
        // pass, force a clean full re-render with autoScale disabled (purging any
        // stale selection/hover layer) and then clear Ketcher's auto-applied
        // full-structure selection so the viewer opens unselected.
        try {
          const savedView = useProjectStore.getState().docs[docId]?.sketcherView
          if (savedView) {
            const v = JSON.parse(savedView)
            if (typeof v.k === 'number') {
              // Restore the saved view on several passes (immediate + rAF + 60/180ms)
              // so it wins the race against Ketcher's deferred re-fit (zoomAccordingContent
              // -> Render.update -> window 'renderComplete') no matter which microtask/frame
              // it lands in. We then run the FINAL clean pass deterministically once Ketcher
              // has actually finished painting (the window 'renderComplete' event), instead
              // of guessing a fixed delay.
              // Apply the saved view (zoom + pan) in the CURRENT canvas
              // coordinate space. Returns true if it actually applied (the canvas
              // had a real size), false if it should be retried later.
              // CRITICAL: never apply a viewBox while the canvas reports 0×0.
              // On Windows/ArkWeb the canvas can stay 0×0 for the first several
              // frames; a zero-extent viewBox collapses the selection layer to the
              // SVG origin, so the user then sees a green line shooting to the
              // canvas top-left corner when they later select a bond. Skipping and
              // letting Ketcher's own autoScaled fit run (correct) avoids that.
              const tryApplySavedView = (): boolean => {
                try {
                  if (!aliveRef.current) return true
                  const controller = getZoomController(ketcher)
                  if (!controller || !controller.render) return false
                  const render = controller.render
                  const sz = render.getCanvasSizeVector?.()
                  if (!sz || !(sz.x > 1) || !(sz.y > 1)) return false
                  // Set the zoom level (writes options.zoom so the % readout is
                  // correct) AND a ratio-correct view window — ketcher's setZoom
                  // derives width/height from the LIVE canvas pixel size, so no
                  // letterbox.
                  controller.zoom(v.k)
                  // Restore the saved PAN (minX/minY). Recompute the viewBox
                  // width/height from the CURRENT canvas size (÷ zoom) instead of
                  // replaying the raw saved width/height. Ketcher's <svg> uses
                  // preserveAspectRatio='xMidYMid meet', so a saved viewBox whose
                  // aspect ratio differs from the live canvas letterboxes — using
                  // the live ratio keeps the framing exact (same zoom + pan).
                  if (v.vb && render.setViewBox) {
                    const w = sz.x / v.k
                    const h = sz.y / v.k
                    if (!(w > 0) || !(h > 0)) return false
                    // Remap the SVG viewBox directly. We deliberately do NOT call
                    // render.update() here: with autoScale enabled it would
                    // recompute (and override) the saved window, and with it
                    // disabled it skips the viewBox recompute entirely. setViewBox
                    // alone rewrites the <svg> viewBox attribute, which remaps
                    // the molecule AND every overlay layer (hover/selection)
                    // together — keeping them aligned.
                    render.setViewBox({ minX: v.vb.minX, minY: v.vb.minY, width: w, height: h })
                  }
                  // `editor.zoom()` / `setViewBox` do NOT dispatch `zoomChanged`,
                  // so the status-bar % would stay at the mount-time seed (100%).
                  // Re-read the now-applied zoom and push it to the readout.
                  setZoomPct(Math.round((controller.zoom?.() ?? 1) * 100))
                  return true
                } catch { return false }
              }
              const applySavedView = () => { tryApplySavedView() }

              // FINAL pass: force a clean re-render in the final coordinate space
              // so any stale selection/hover contour (drawn during Ketcher's deferred
              // re-fit before our view was restored) is purged and redrawn aligned
              // with the molecule. Disable autoScale first so update() does NOT re-fit
              // and clobber the saved view; restore it afterwards. Then clear Ketcher's
              // auto-applied full-structure selection so the viewer opens unselected.
              // Gated on a valid canvas size: if the canvas is still 0×0 we retry
              // (the green-line-to-top-left bug is exactly what happens if we don't).
              let finalPassDone = false
              let finalAttempts = 0
              const runFinalPass = () => {
                if (finalPassDone || !aliveRef.current) return
                if (!tryApplySavedView()) {
                  if (finalAttempts++ < 60) setTimeout(runFinalPass, 50)
                  return
                }
                finalPassDone = true
                try {
                  const controller = getZoomController(ketcher)
                  if (!controller || !controller.render) return
                  const render = controller.render
                  // Install the NaN-path guard now that a live Render instance
                  // exists. Idempotent — only the first call patches the prototype.
                  installHoverGuard(ketcher)
                  // Lock the saved view so the forced update below does NOT
                  // re-fit/clobber our viewBox (under `!isAutoScale` it only
                  // recomputes geometry + selection, not the viewBox).
                  if (render.options) render.options.autoScale = false
                  // Re-assert the saved window as the definitive final state
                  // (canvas is now sized, so this viewBox is valid). A plain
                  // setViewBox rewrites the <svg> viewBox attribute and remaps the
                  // molecule AND all overlay layers together, keeping them locked.
                  controller.zoom(v.k)
                  const sz = render.getCanvasSizeVector?.()
                  if (sz && sz.x > 1 && sz.y > 1 && v.vb && render.setViewBox) {
                    const w2 = sz.x / v.k
                    const h2 = sz.y / v.k
                    if (w2 > 0 && h2 > 0) {
                      render.setViewBox({ minX: v.vb.minX, minY: v.vb.minY, width: w2, height: h2 })
                    }
                  }
                  // Force ONE geometry recompute now that the view is locked and the
                  // canvas is sized. For some engines (Windows WebView / HarmonyOS
                  // ArkWeb) the initial post-load render leaves the BOND hover/
                  // selection contour geometry (half-bond .p / bond.angle) stale or
                  // uncomputed, which later renders as a green line to the canvas
                  // origin when hovering a chemical bond. modelToCanvas() scales by
                  // microModeScale (always finite), so the broken contour is NOT
                  // NaN — it is finite-but-wrong geometry that Chromium tolerates
                  // but ArkWeb/Windows paint from (0,0). A full update() recomputes
                  // that geometry with the final view state — EXACTLY what toggling
                  // the "show hydrogen labels" option does to clear the line (that
                  // option change also triggers render.update). autoScale is already
                  // false, so update(true) will not re-fit our viewBox.
                  try { render.update(true) } catch { /* non-fatal */ }
                  // Clear Ketcher's auto-applied full-structure selection so the
                  // viewer opens unselected (no stray green outline on open or on
                  // the first bond hover).
                  const ed = ketcher.editor as unknown as { selection?: (s?: unknown) => unknown }
                  ed?.selection?.(null)
                  setZoomPct(Math.round((controller.zoom?.() ?? 1) * 100))
                } catch { /* non-fatal */ }
              }
              // Deterministic trigger: Ketcher dispatches window 'renderComplete'
              // (debounced 250ms) after EVERY Render.update — including its own
              // deferred re-fit. Run the final pass on the first such event, which
              // is guaranteed to land AFTER Ketcher's re-fit has painted.
              const onRenderDone = () => {
                window.removeEventListener('renderComplete', onRenderDone)
                runFinalPass()
              }
              window.addEventListener('renderComplete', onRenderDone)
              // Fallback in case the event never fires (e.g. render suppressed).
              setTimeout(() => {
                window.removeEventListener('renderComplete', onRenderDone)
                runFinalPass()
              }, 800)

              applySavedView()
              requestAnimationFrame(() => applySavedView())
              setTimeout(() => applySavedView(), 60)
              setTimeout(() => applySavedView(), 180)
            }
          }
        } catch {}
        // Seed the structural-diff baseline from the loaded molecule so the
        // whole structure isn't mistaken for a "newly edited" object when the
        // user draws the first atom. Without this, setMolecule's changeEvent
        // (which fires before .then) can leave prevIds empty and the first draw
        // would diff against nothing.
        try {
          const ids = readStructIds(ketcher)
          if (ids) {
            prevIdsRef.current = { atoms: new Set(ids.atoms), bonds: new Set(ids.bonds) }
            seededRef.current = true
          }
        } catch {
          /* non-fatal */
        }
        // Persist on every structural change (debounced) so tab switches
        // don't lose the drawing. setMolecule itself also fires changeEvent.
        const handler = () => {
          if (saveTimer.current) clearTimeout(saveTimer.current)
          saveTimer.current = setTimeout(saveStructure, 500)
          // The "last edited object" is tracked by a separate rAF loop (see the
          // effect below) which polls editor.selection() every frame. That is
          // far more reliable than reading it synchronously here, because Ketcher
          // updates the selection AFTER dispatching changeEvent, so a synchronous
          // read can still be empty/stale.
        }
        try {
          ketcher.changeEvent.add(handler)
          saveHandlerRef.current = handler
        } catch {
          /* Ketcher may already be disposing — non-fatal */
        }
      })
      .catch((e) => {
        if (!aliveRef.current) return
        console.error('[ChemThisTry][Sketcher] setMolecule failed', e)
        setRuntimeError(e instanceof Error ? e.message : String(e))
      })
  }

  // If onInit never fires within 15s (e.g. the Indigo worker failed to start
  // in the Electron renderer), surface a helpful error instead of hanging.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!ketcherRef.current) {
        setStatus('error')
        setRuntimeError(
          'Ketcher did not initialise within 15s. The Indigo worker may have failed to start in the Electron renderer (check devtools console).'
        )
      }
    }, 15000)
    return () => clearTimeout(t)
  }, [])

  // Register Ketcher's own undo/redo as this viewer's local history so the
  // global Undo/Redo shortcut (routed by mouse focus) undoes the structure
  // drawing instead of project-wide history. `ketcher.editor.undo()/redo()`
  // exist on the runtime Editor even though the .d.ts omits them.
  useEffect(() => {
    const getEditor = () =>
      ketcherRef.current?.editor as unknown as
        | { undo?: () => void; redo?: () => void }
        | undefined
    viewerActions.register(docId, {
      undo: () => getEditor()?.undo?.(),
      redo: () => getEditor()?.redo?.(),
    })
    return () => viewerActions.unregister(docId)
  }, [docId])

  // Focus-aware Select All (Cmd/Ctrl+A routed by App.tsx while the cursor sits
  // over the Sketcher region): select every atom and bond in the structure via
  // the CoreEditor selection setter. readStructIds returns all current ids.
  useEffect(() => {
    const onSelectAll = () => {
      const k = ketcherRef.current
      if (!k) return
      const ids = readStructIds(k)
      if (!ids) return
      const editor = k.editor as unknown as {
        selection?: (sel: { atoms?: number[]; bonds?: number[] }) => void
      }
      editor?.selection?.({ atoms: ids.atoms, bonds: ids.bonds })
    }
    window.addEventListener('ctt:select-all-sketcher', onSelectAll)
    return () => window.removeEventListener('ctt:select-all-sketcher', onSelectAll)
  }, [])

  // "Select last edited object" is event-driven: `subscribeSelection()` (called
  // in handleInit) listens to `editor.event.selectionChange` plus a `change`
  // event that diffs the structure to recover the just-drawn ids (Ketcher
  // clears the selection right after a draw, so polling selection() misses it).

  // Chemistry-sketcher-style keyboard shortcuts, including "Space re-selects the last
  // edited object". Ketcher itself attaches its OWN keydown listener on
  // `document` (bubble phase), so focus can sit on <body> (e.g. right after
  // drawing an atom) and Ketcher still receives keys. To intercept *before*
  // Ketcher and guarantee Space works no matter where focus sits, we attach our
  // handler on `document` in the CAPTURE phase. The handler only acts when THIS
  // Sketcher is in scope: either the key's target is inside our Ketcher
  // container (the normal case — focus is on the canvas), or this Sketcher is
  // the active tab of some pane (covers focus having drifted to <body>). This
  // keeps Space/tool shortcuts from leaking into other viewers (e.g. Moleculer).
  useEffect(() => {
    const isInScope = (e: KeyboardEvent) => {
      // Active tab of *any* pane → in scope (reliable; doesn't depend on
      // pointer-enter timing like the old focusStore guard did).
      const ws = useWorkspaceStore.getState()
      const isActiveTab = ws.panes.some(
        (p) => p.tabs.find((t) => t.id === p.activeTabId)?.docId === docId
      )
      if (isActiveTab) return true
      // Or the key event originated inside our Ketcher container.
      return !!editorRef.current && e.target instanceof Node && editorRef.current.contains(e.target)
    }
    const onKey = (e: KeyboardEvent) => {
      // Events we re-dispatched ourselves (focus-redirect path) carry this
      // flag so they bubble straight to Ketcher's native handler without being
      // re-processed (which would recurse / double-log).
      if ((e as unknown as { cttRedirected?: boolean }).cttRedirected) return
      // Word-style superscript / subscript shortcuts inside Ketcher's Text
      // Editor: Ctrl/Cmd + Shift + "=" → superscript, Ctrl/Cmd + "=" → subscript.
      // Ketcher's Text Editor has NO keyboard binding for these (only toolbar
      // buttons), so we intercept the key and click the matching button.
      // Only acts when the Text Editor is actually open (its button exists in
      // the DOM); otherwise the key falls through unchanged.
      const mod = e.ctrlKey || e.metaKey
      if (mod && !e.altKey && (e.key === '=' || e.key === '+')) {
        const isSuper = e.key === '+' || e.shiftKey
        const testId = isSuper ? 'text-superscript' : 'text-subscript'
        const btn = document.querySelector(`[data-testid="${testId}"]`)
        if (btn) {
          e.preventDefault()
          e.stopPropagation()
          btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
          return
        }
      }
      // Leave modifier combos to the app / OS (Cmd+S, Cmd+Z, …).
      if (e.ctrlKey || e.metaKey || e.altKey) return
      // Radial tool menu owns the keyboard while it is open. Cmd/Ctrl/Alt combos
      // already returned above, so app/OS shortcuts (Cmd+W, Cmd+C, …) still work.
      // Esc closes it; 1..N select a tool; Shift+A is ignored (the wheel itself
      // selects on Shift/A release); any other key closes it.
      if (radialRef.current) {
        handleRadialKey(e)
        return
      }
      // Don't hijack typing in OUR text boxes (e.g. the SMILES field). But DO
      // allow Space when focus sits on Ketcher's own canvas input — it lives
      // *inside* the editor container, and that's exactly where "select last
      // object" should work. So only bail if the focused text entry is OUTSIDE
      // our Ketcher container (i.e. genuinely our own UI, not Ketcher's).
      const tgt = e.target as HTMLElement | null
      const isTextEntry =
        tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)
      if (isTextEntry && !(editorRef.current && tgt && editorRef.current.contains(tgt))) {
        return
      }
      // Only handle keys when THIS Sketcher is in scope (active tab or the key
      // originated inside our Ketcher container).
      if (!isInScope(e)) return
      // Shift+A → open the radial tool wheel at the cursor (Blender-style pie
      // menu). Position uses the last canvas pointer (lastPointerRef); if the
      // pointer never entered the canvas we fall back to the editor centre.
      // While the wheel is already open, repeated Shift+A keydowns are ignored so
      // the release-of-Shift/A chord can select the highlighted item.
      // NOTE: match on `e.code` (physical key), NOT `e.key`. When a CJK IME is
      // active, `e.key` becomes 'Process' during composition, so an `e.key === 'a'`
      // test never matches and we never preventDefault — the key falls through to
      // Ketcher's input and the IME candidate window pops up. `e.code === 'KeyA'`
      // is IME/layout-independent and always fires for the Shift+A chord.
      if (e.shiftKey && e.code === 'KeyA') {
        e.preventDefault()
        e.stopPropagation()
        openRadial()
        return
      }
      // Belt-and-suspenders: veto Shift+Tab here too. Our window-capture
      // listener (App.tsx) already opens/moves the document switcher and calls
      // stopImmediatePropagation, so normally this never runs — but if it ever
      // does (e.g. App's guard let the event through), we still stop Ketcher's
      // `document`-level rectangle-selection shortcut from firing. App's handler
      // wins the race and stopImmediatePropagation prevents this from double-firing.
      if (e.key === 'Tab' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        e.stopImmediatePropagation()
        const ws = useWorkspaceStore.getState()
        if (!ws.switcherOpen) ws.openSwitcher()
        else ws.moveSwitcher(1)
        return
      }
      const k = ketcherRef.current
      if (!k) return
      // ESC: cancel the current selection and switch to the rectangle-select tool
      // (chemistry-sketcher / draw.io convention). If a tool-group flyout is open, ESC has
      // modal priority and only dismisses it — a second ESC then performs the
      // deselect + tool switch. `openGroupRef` (not the state) is read here so we
      // don't depend on the effect re-subscribing on every flyout toggle.
      if (e.key === 'Escape') {
        if (openGroupRef.current) {
          e.preventDefault()
          e.stopPropagation()
          setOpenGroup(null)
        } else {
          e.preventDefault()
          e.stopPropagation()
          try {
            const ed = k.editor as unknown as {
              selection?: (s?: unknown) => unknown
              tool?: (name: string, opts?: unknown) => unknown
            }
            const selCall = ed.selection as ((s?: unknown) => unknown) | undefined
            selCall?.call(ed, { atoms: [], bonds: [] })
            // 用真实 API editor.tool，而非运行期不存在的 editor.selectTool。
            // 旧调用是可选链静默 no-op：实际功能工具没变，只有 setActiveTool 切了 UI 高亮。
            ed.tool?.('select', 'rectangle')
            setActiveTool('select-rectangle')
            useConsoleStore.getState().log('[Sketcher] ESC: deselect + switch to rectangle-select')
          } catch (err) {
            console.warn('[ChemThisTry][Sketcher] ESC deselect failed', err)
          }
        }
        return
      }
      const key = e.key.toLowerCase()
      // Chemistry-sketcher-style: Space selects the LAST-OPERATED molecule (one fragment
      // / connected component), NOT every molecule on the canvas. Toggle: if
      // that molecule is already fully selected, clear it. The fragment to
      // select is tracked in `lastFragRef` — set on draw via the change-event
      // diff, AND on ANY selection (click / rectangle / lasso / fragment) via
      // selectionChange, because selecting counts as an operation too. When
      // nothing has been operated yet it falls back to the most-recently-created
      // fragment (highest id), so a single-molecule canvas behaves as before.
      // Intercept in the capture phase so Ketcher never treats Space as a
      // pan/tool toggle. Typing Space inside the SMILES box or a text label is
      // excluded by the input/contentEditable guard above.
      if (e.key === ' ' || e.code === 'Space') {
        e.preventDefault()
        e.stopPropagation()
        try {
          const ed = k.editor as unknown as {
            selection?: (s?: unknown) => unknown
          }
          const selCall = ed.selection as ((s?: unknown) => unknown) | undefined
          if (!selCall) return
          const cur = selCall.call(ed) as unknown
          const curAtoms = extractIds(cur, 'atoms')
          const curBonds = extractIds(cur, 'bonds')
          const mol = readStruct(k)
          if (!mol) return
          const fragIds = Array.from(mol.frags.keys())
          if (fragIds.length === 0) return
          // "Last operated object": selection is an operation, so the fragment
          // to act on is the one of whatever is SELECTED right now (the select
          // tool leaves the selection in place, unlike a draw which clears it).
          // Fall back to the last-drawn/edited fragment, then to the most
          // recently created one (highest id) so a single-molecule canvas still
          // behaves as before.
          let fid = fragmentOfSelection(mol, curAtoms, curBonds)
          if (fid == null) {
            fid = lastFragRef.current
            if (fid == null || !mol.frags.has(fid)) fid = fragIds[fragIds.length - 1]
          }
          const frag = readFragmentIds(mol, fid)
          if (!frag) return
          const fragSelected = sameIdSet(curAtoms, frag.atoms) && sameIdSet(curBonds, frag.bonds)
          selCall.call(
            ed,
            fragSelected ? { atoms: [], bonds: [] } : { atoms: frag.atoms, bonds: frag.bonds }
          )
          useConsoleStore
            .getState()
            .log(
              fragSelected
                ? `[Sketcher] Deselect molecule (Space), fragment #${fid}`
                : `[Sketcher] Select last-operated molecule (Space), fragment #${fid}: ${frag.atoms.length} atoms / ${frag.bonds.length} bonds`
            )
        } catch (err) {
          console.warn('[ChemThisTry][Sketcher] space select-molecule failed', err)
          useConsoleStore.getState().log(`[Sketcher] ✗ Space select-molecule failed: ${(err as Error)?.message ?? err}`)
        }
        return
      }
      // V → rectangle selection. Ketcher binds this to Shift+Tab by default,
      // which collides with the global Shift+Tab document switcher (App.tsx
      // now stopPropagation's that key so it never reaches Ketcher). Remap the
      // rectangle-selection tool to "V" so the two never clash. Only acts when
      // this Sketcher is in scope.
      if (key === 'v' && !e.shiftKey) {
        e.preventDefault()
        e.stopImmediatePropagation()
        try {
          const ed = k.editor as unknown as {
            tool?: (name: string, opts?: unknown) => unknown
          }
            // 真实 API 是 editor.tool('select', 'rectangle')；editor.selectTool 运行期不存在。
            ed?.tool?.('select', 'rectangle')
            setActiveTool('select-rectangle')
        } catch (err) {
          console.warn('[ChemThisTry][Sketcher] V rectangle-select failed', err)
        }
        return
      }
      // Digit keys (0–9) over the canvas — context-sensitive shortcuts. Both are
      // custom: Ketcher's native digit hotkeys only switch the *drawing* tool,
      // they never edit what's under the cursor.
      //   • over a BOND  → 1–5 change that bond (single/double/triple/wedge/hash)
      //   • over an ATOM → 1–9,0 sprout a substituent (bond/ring/carbonyl/isopropyl)
      // When we match we preventDefault + stopPropagation; otherwise fall through
      // to Ketcher's native tool shortcut below.
      if (key >= '0' && key <= '9' && !e.shiftKey) {
        const ptr = lastPointerRef.current
        if (ptr) {
          const ed = k.editor as unknown as {
            findItem?: (event: { clientX: number; clientY: number }, maps: string[]) => { map?: string; id?: number } | null
            render?: { ctab?: unknown }
            update?: (action: unknown) => void
          }
          const ci = ed.findItem?.({ clientX: ptr.clientX, clientY: ptr.clientY }, ['atoms', 'bonds'])
          if (ci && typeof ci.id === 'number' && ed.render?.ctab) {
            if (ci.map === 'bonds' && key >= '1' && key <= '5') {
              e.preventDefault()
              e.stopPropagation()
              const attrs = BOND_KEY_ATTRS[key]
              const action = (KetcherCore as unknown as {
                fromBondsAttrs?: (restruct: unknown, id: number, attrs: { type: number; stereo: number }, reset: boolean) => unknown
              }).fromBondsAttrs?.(ed.render.ctab, ci.id, attrs, false)
              if (action) {
                ed.update?.(action)
                refreshMolRef.current?.()
              }
              useConsoleStore.getState().log(`[Sketcher] Bond #${ci.id} → type ${attrs.type} / stereo ${attrs.stereo} (key ${key})`)
              return
            }
            if (ci.map === 'atoms') {
              e.preventDefault()
              e.stopPropagation()
              const ok = applySubstituent(ed, key, ci.id)
              if (ok) refreshMolRef.current?.()
              useConsoleStore.getState().log(`[Sketcher] Substituent on atom #${ci.id} (key ${key})${ok ? '' : ' — skipped'}`)
              return
            }
          }
        }
      }
      // Tool / element-letter shortcuts (1/2/3…, e, c/n/o…):
      // Ketcher has its OWN keyboard handler bound to its root element. We just
      // make sure the key reaches that element and NEVER stopPropagation on the
      // normal path — that's what used to silently kill the native shortcuts.
      //   • focus already inside Ketcher -> let it bubble (do nothing);
      //   • focus drifted out (e.g. onto <body> after drawing) -> re-inject the
      //     key into Ketcher's root so the native handler still fires.
      const label = SHORTCUT_LABELS[key]
      if (editorRef.current && !(e.target instanceof Node && editorRef.current.contains(e.target))) {
        const root = editorRef.current
        const el = (root.firstElementChild as HTMLElement | null) || root
        e.preventDefault()
        e.stopPropagation()
        const cloned = new KeyboardEvent('keydown', {
          key: e.key,
          code: e.code,
          which: e.which,
          keyCode: e.keyCode,
          shiftKey: e.shiftKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          metaKey: e.metaKey,
          bubbles: true,
          cancelable: true,
        })
        // Mark so our own capture listener ignores this re-dispatched event
        // (otherwise it would recurse). It still bubbles to Ketcher's listener
        // and does the real work.
        ;(cloned as unknown as { cttRedirected?: boolean }).cttRedirected = true
        el.dispatchEvent(cloned)
        if (label) {
          useConsoleStore.getState().log(`[Sketcher] Tool: ${label}  (key ${key === 'e' ? 'E' : key})`)
        }
        return
      }
      // Focus already inside Ketcher: native handling takes over. Log intent.
      if (label) {
        useConsoleStore.getState().log(`[Sketcher] Tool: ${label}  (key ${key === 'e' ? 'E' : key})`)
      }
      return
    }
    // Attach on `window` in the CAPTURE phase: window is above `document`, so
    // our listener fires BEFORE Ketcher's own `document`-level keydown handler
    // (whichever phase it uses), guaranteeing we win the race and can
    // preventDefault/stopPropagation Space before Ketcher acts on it.
    window.addEventListener('keydown', onKey, { capture: true })
    return () => window.removeEventListener('keydown', onKey, { capture: true } as EventListenerOptions)
  }, [docId])

  // Live cursor coordinate read-out in the top-left pill. The user wants
  // pixel coordinates relative to the drawing-area's top-left corner, so we
  // use Ketcher's `editor.lastCursorPosition` (= pageX - canvasOffset), which
  // is exactly that: screen pixels measured from the canvas origin. It's updated
  // by Ketcher's own canvas handler, which runs before this bubble-phase
  // listener on the parent wrapper, so the value is current. Mirrors Canvas'
  // format: integer pixels to 1 decimal.
  useEffect(() => {
    const host = viewportRef.current
    if (!host) return
    const onMove = (e: MouseEvent) => {
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY }
      const el = coordRef.current
      if (!el) return
      try {
        const ed = getEditor(ketcherRef.current) as {
          lastCursorPosition?: { x: number; y: number }
        } | undefined
        const cv = ed?.lastCursorPosition
        if (cv && Number.isFinite(cv.x) && Number.isFinite(cv.y)) {
          el.textContent = `X ${cv.x.toFixed(1)}  Y ${cv.y.toFixed(1)}`
          return
        }
      } catch { /* editor not ready — fall through to blank */ }
      el.textContent = 'X —  Y —'
    }
    const onLeave = () => {
      lastPointerRef.current = null
      const el = coordRef.current
      if (el) el.textContent = 'X —  Y —'
    }
    host.addEventListener('mousemove', onMove)
    host.addEventListener('mouseleave', onLeave)
    return () => {
      host.removeEventListener('mousemove', onMove)
      host.removeEventListener('mouseleave', onLeave)
    }
  }, [docId])

  // Log mouse operations performed on the Ketcher drawing canvas. We bind on
  // the editor container and only treat a gesture as a canvas operation when
  // the press target is inside [data-testid="ketcher-canvas"] — clicking the
  // toolbar is NOT logged. The listener is purely observational: it never
  // preventDefault/stopPropagation, so Ketcher's own mouse handling is
  // untouched. mouseup is bound to window so drags released outside the canvas
  // still close cleanly and don't leave a stale mousedown record.
  useEffect(() => {
    const root = editorRef.current
    if (!root) return
    const BTN = ['left', 'middle', 'right'] as const
    const onCanvas = (t: EventTarget | null) =>
      t instanceof Element && !!t.closest('[data-testid="ketcher-canvas"]')
    const onMouseDown = (e: MouseEvent) => {
      mouseDownRef.current = {
        x: e.clientX,
        y: e.clientY,
        button: e.button,
        onCanvas: onCanvas(e.target),
      }
    }
    const onMouseUp = (e: MouseEvent) => {
      const down = mouseDownRef.current
      mouseDownRef.current = null
      if (!down || !down.onCanvas) return
      const tool = describeActiveTool(ketcherRef.current)
      const btn = BTN[down.button] ?? `button ${down.button}`
      const dist = Math.hypot(e.clientX - down.x, e.clientY - down.y)
      if (dist < 4) {
        useConsoleStore
          .getState()
          .log(`[Sketcher] Mouse: click (${btn}) with tool '${tool}' at (${down.x}, ${down.y})`)
      } else {
        useConsoleStore
          .getState()
          .log(
            `[Sketcher] Mouse: drag (${btn}) with tool '${tool}' from (${down.x}, ${down.y}) to (${e.clientX}, ${e.clientY})`
          )
      }
    }
    root.addEventListener('mousedown', onMouseDown)
    window.addEventListener('mouseup', onMouseUp)
    return () => {
      root.removeEventListener('mousedown', onMouseDown)
      window.removeEventListener('mouseup', onMouseUp)
    }
  }, [])

  // On unmount: detach the change listener, flush any pending debounce, and do
  // a final save so the last drawn structure is persisted before the viewer
  // disappears (tab switch / close). Every touch of the Ketcher instance is
  // guarded: by the time React unmounts <Editor>, Ketcher may have already torn
  // down its internal event system, and accessing it would throw an uncaught
  // "Cannot read properties of undefined (reading 'events')".
  useEffect(() => {
    return () => {
      aliveRef.current = false
      // Disconnect the cliparea IME-suppression observer.
      try {
        ketcherUnsubIMERef.current?.()
      } catch {
        /* no-op */
      }
      ketcherUnsubIMERef.current = null
      // Tear down the selection-tracking listeners.
      try {
        selUnsubRef.current?.()
      } catch {
        /* already disposed */
      }
      selUnsubRef.current = null
      try {
        chgUnsubRef.current?.()
      } catch {
        /* already disposed */
      }
      chgUnsubRef.current = null
      try {
        edChgUnsubRef.current?.()
      } catch {
        /* already disposed */
      }
      edChgUnsubRef.current = null
      try {
        zoomUnsubRef.current?.()
      } catch {
        /* already disposed */
      }
      zoomUnsubRef.current = null
      try {
        wheelUnsubRef.current?.()
      } catch {
        /* already disposed */
      }
      wheelUnsubRef.current = null
      try {
        wheelCapUnsubRef.current?.()
      } catch {
        /* already disposed */
      }
      wheelCapUnsubRef.current = null
      const k = ketcherRef.current
      if (saveHandlerRef.current && k?.changeEvent) {
        try {
          k.changeEvent.remove(saveHandlerRef.current)
        } catch {
          /* ketcher may already be disposed */
        }
      }
      if (saveTimer.current) {
        clearTimeout(saveTimer.current)
        saveTimer.current = null
      }
      // Flush synchronously while Ketcher is still alive, so the in-memory doc
      // reflects the latest drawing before this tab unmounts. saveStructure()
      // writes the molecular graph synchronously (V2000) and also kicks off a
      // best-effort async V3000 pass for text annotations — neither depends on
      // the debounce timer we just cleared, so a fast tab switch (within the
      // 500ms debounce window) no longer loses the drawing.
      if (k) {
        try {
          saveStructure()
        } catch {
          /* Ketcher already disposed — the debounced changeEvent save covers us */
        }
      }
      // NOTE: intentionally do NOT null ketcherRef here. Under React StrictMode
      // (dev) the component mounts→unmounts→mounts; nulling on the *discarded*
      // first unmount would wipe the instance our live (second) mount relies on,
      // leaving ketcherRef permanently null while the editor still renders. All
      // Ketcher access is guarded by aliveRef + try/catch, so a dangling ref on a
      // genuine unmount is harmless (the component is gone, no effect touches it).
    }
  }, [docId])

  // Keep the alive flag accurate across React StrictMode's mount→unmount→mount
  // double-invoke (dev), so a remount re-enables event wiring instead of
  // staying permanently disabled.
  useEffect(() => {
    aliveRef.current = true
    return () => {
      aliveRef.current = false
      // Drop the OS drag-and-drop import subscription on unmount.
      sketchDropUnsubRef.current?.()
      sketchDropUnsubRef.current = null
    }
  }, [])

  // Surface the REAL cause if anything throws asynchronously (e.g. Indigo worker
  // failure). Network/font/template 404s are non-fatal, so we ignore those to
  // avoid covering the editor with a false error overlay.
  useEffect(() => {
    const isFatal = (msg: string) =>
      !/Failed to fetch|Load failed|404|NetworkError|AbortError|net::ERR/i.test(msg)
    const onError = (e: ErrorEvent) => {
      const stack = e.error instanceof Error ? e.error.stack ?? '' : ''
      // Surface the precise origin so a residual async throw (e.g. a `focus`
      // error during Ketcher's re-render) can be pinpointed from the console.
      console.error(
        '[ChemThisTry][Sketcher] runtime error:',
        e.message,
        '\n@',
        e.filename,
        e.lineno,
        e.colno,
        '\n',
        stack,
      )
      if (isFatal(e.message)) {
        setRuntimeError(`${e.message}  (@ ${e.filename}:${e.lineno}:${e.colno})`)
        if (stack) useConsoleStore.getState().log(`[Sketcher] ✗ ${e.message}\n${stack}`)
      }
    }
    const onRejection = (e: PromiseRejectionEvent) => {
      const reason = e.reason
      const msg = reason instanceof Error ? reason.message : String(reason)
      const stack = reason instanceof Error ? reason.stack ?? '' : ''
      console.error('[ChemThisTry][Sketcher] unhandled rejection:', msg, '\n', stack)
      if (isFatal(msg)) {
        setRuntimeError(`${msg}  (unhandled rejection)`)
        if (stack) useConsoleStore.getState().log(`[Sketcher] ✗ ${msg}\n${stack}`)
      }
    }
    window.addEventListener('error', onError)
    window.addEventListener('unhandledrejection', onRejection)
    return () => {
      window.removeEventListener('error', onError)
      window.removeEventListener('unhandledrejection', onRejection)
    }
  }, [])

  const onLoadSmiles = async () => {
    const s = smiles.trim()
    const k = ketcherRef.current
    if (!s) return
    if (!k) {
      notify('Editor not ready')
      return
    }
    try {
      // Load SMILES → 2D structure. Ketcher's own ServerFormatter routes a
      // coord-less SMILES to `structService.layout` — NOT `convert`. `convert`
      // only RE-SERIALIZES a molecule, it never lays atoms out, so a bare
      // SMILES→MOL convert yields every atom stacked at (0,0,0) (that was the
      // "CC → one point" / "benzene → three points" bug). `layout` auto-detects
      // the SMILES input and generates real 2D coordinates, returning a KET
      // string we then load.
      // We call layout directly instead of setMolecule(s) because setMolecule
      // wraps parsing in runAsyncAction, which swallows errors — a failure
      // would look like a silent no-op.
      const ss = (k as unknown as {
        structService?: {
          ketcherId?: unknown
          layout?: (d: { struct: string; output_format: string }) => Promise<{ struct?: string }>
        }
      }).structService
      if (!ss?.layout) {
        notify('Editor not ready')
        return
      }
      // `StandaloneStructService.prototype.layout` is patched at module level
      // (patchStandaloneLayout) to blank `ketcherId` during the call, so its
      // `getLabelRenderModeForIndigo(this.ketcherId)` never runs and the
      // "couldnt find ketcher instance" registry miss (StrictMode drift) is
      // avoided. Just re-affirm the registry so OTHER paths that look up the
      // ketcher still work.
      ensureKetcherRegistered(k)
      const res = await ss.layout({ struct: s, output_format: KetcherCore.ChemicalMimeType.KET })
      const ket = res?.struct
      if (!ket || typeof ket !== 'string') {
        notify('Failed to parse SMILES')
        return
      }
      await k.setMolecule(ket)
      useConsoleStore.getState().log(`[Sketcher] Loaded SMILES: ${s}`)
    } catch (e) {
      console.error('[ChemThisTry][Sketcher] load SMILES failed', e)
      logRegistryDiagnostics(
        'loadSmiles',
        k as unknown as { id?: unknown; structService?: { ketcherId?: unknown } } | null,
      )
      // Include the stack (first meaningful frame) so the exact throw site is
      // visible in the toast without opening devtools.
      const msg = e instanceof Error ? e.message : String(e)
      const stackLine =
        e instanceof Error && e.stack
          ? e.stack
              .split('\n')
              .slice(1, 3)
              .map((l) => l.trim())
              .join(' <- ')
          : ''
      notify('Failed to load SMILES: ' + msg + (stackLine ? ' (' + stackLine + ')' : ''))
    }
  }

  /**
   * Full-fidelity structure payload for EVERY image-render call site.
   *
   * `getMolfile()` refuses to serialise a drawing containing reaction arrows
   * ("The structure cannot be saved as *.MOL due to reaction arrows"), and MOL
   * also silently drops text annotations / simple objects. KET is the exact
   * format Ketcher's own "Save as image" command feeds to Indigo, so it keeps
   * reaction arrows, pluses, shapes and text.
   * `selectionOnly` is used by the "→ Canvas" export: when the user has a live
   * selection, export just those objects (Ketcher's own copy-image semantics),
   * otherwise fall back to the whole drawing.
   */
  const getSketchRenderData = async (
    options?: { selectionOnly?: boolean },
  ): Promise<{ ketcher: Ketcher; ket: string } | null> => {
    const k = ketcherRef.current
    if (!k) {
      notify('Editor not ready')
      return null
    }
    // Struct.isBlank() covers atoms AND drawing entities (rxnArrows,
    // rxnPluses, simpleObjects, texts, images, multitailArrows), so an
    // arrow-only drawing is still exportable. The old "atom count from line 4
    // of the MOL" probe could not express that and required a MOL at all.
    const struct = k.editor.struct()
    if (struct.isBlank()) {
      notify('Draw or load a structure in the Ketcher editor first')
      return null
    }
    // "→ Canvas" exports only the highlighted objects. structSelected() is
    // Ketcher's own copy-image path: it clones atoms/bonds plus rxnArrows,
    // rxnPluses, simpleObjects, texts, images and multitailArrows, so reaction
    // arrows survive the round-trip (see #1270). With no selection it yields a
    // blank Struct, hence the explicit hasSelection guard + full-drawing
    // fallback.
    let ket = ''
    if (options?.selectionOnly) {
      const selection = k.editor.selection()
      const hasSelection =
        !!selection &&
        Object.entries(selection).some(
          ([key, ids]) => key !== 'enhancedFlags' && Array.isArray(ids) && ids.length > 0,
        )
      if (hasSelection) {
        try {
          const sub = k.editor.structSelected()
          if (sub && !sub.isBlank()) ket = new KetSerializer().serialize(sub)
        } catch (e) {
          console.warn('[Sketcher] selected sub-structure failed; using full drawing', e)
        }
      }
    }
    if (!ket) ket = await k.getKet()
    if (!ket || !ket.trim()) {
      notify('Draw or load a structure in the Ketcher editor first')
      return null
    }
    return { ketcher: k, ket }
  }

  /** Render the current structure to an SVG string (null if empty/failed). */
  // --- WYSIWYG editor-SVG serialization (text font-size + atom alias fix) ---
  // Indigo's generateImage renders every text as fixed ~15px glyph outlines
  // (it ignores the KET per-text font.size and the render-font-size option)
  // and drops atom aliases entirely, so text exported to Canvas shrank and
  // aliases vanished. The live Ketcher canvas renders both correctly (real
  // <text> nodes), so we serialize the editor's own SVG instead and keep the
  // Indigo render purely as a fallback.
  //
  // fabric's SVG import (v6.9, the Canvas side of this pipe) consumes <text>
  // verbatim but IGNORES a <tspan>'s dy — while Ketcher places the real glyph
  // baseline at y + tspan-dy (dy ≈ 0.35*fontSize: 4.5px @13px, 8.5px @24px).
  // Uncompensated, every imported text sits ~dy too high on Canvas — the
  // exact "alias drifted up off the bond axis" symptom. It also ignores
  // text-anchor and re-interprets transform, so both are baked into x/y.
  // Every bake is renderer-neutral: native and fabric land on identical
  // pixels (verified ink-bbox deltas 0/0 at 13px and 24px).
  // Snap also leaves one empty placeholder <rect class="*Layer"> per layer at
  // the origin, which fabric pulls into the group bbox and widens the
  // imported figure with a blank band top-left; serializeEditorSvg drops
  // every placeholder layer rect.
  const EDITOR_SVG_STRIP_CLASSES = [
    'backgroundLayer',
    'selectionPlateLayer',
    'selectionPointsLayer',
    'hoveringLayer',
    'dataLayer',
    'additionalInfoLayer',
    'indicesLayer',
  ]

  const serializeEditorSvg = (): string | null => {
    const canvas = ketcherRef.current?.editor?.render?.paper?.canvas as SVGSVGElement | undefined
    if (!canvas) return null
    const ctm = canvas.getScreenCTM()
    if (!ctm) return null
    const inv = ctm.inverse()
    const inStrip = (el: Element): boolean => {
      for (let n: Element | null = el; n && n !== canvas; n = n.parentElement) {
        const cls = n.getAttribute?.('class') ?? ''
        if (EDITOR_SVG_STRIP_CLASSES.includes(cls) || /Layer/.test(cls)) return true
      }
      return false
    }
    const isPlaceholderLayer = (el: Element): boolean => {
      // Snap layer placeholders: empty <rect class="*Layer"> at the origin.
      const cls = el.getAttribute('class') ?? ''
      return el.children.length === 0 && /Layer/.test(cls)
    }
    const isZeroOpacity = (el: Element): boolean => {
      // Ketcher-react paints an INVISIBLE hit-zone <circle r=13 opacity=0
      // data-testid="atom"> under every unlabeled (skeletal carbon) atom for
      // mouse picking. Native never draws ink for it, but fabric ignores the
      // opacity on import and renders a blank circle where the carbon sits.
      // Zero-opacity elements carry no ink in either renderer — drop them.
      if (el.getAttribute('opacity') === '0') return true
      const style = (el as SVGElement).style
      return !!(style && style.opacity === '0')
    }
    // fabric-compat compensation per non-empty <text> (see block comment).
    //   x' = x + tx + anchorShift     (transform x + text-anchor baked in)
    //   y' = y + ty + tspanDy         (transform y + tspan dy baked in)
    //   transform removed, tspan dy removed, anchor set to "start" (attr+style)
    // Computed on the LIVE tree (getComputedTextLength needs a rendered
    // element) and applied to the clone by document order — cloneNode
    // preserves querySelectorAll order, so the i-th compensated <text> in the
    // clone is the i-th in the live tree. Native final geometry equals the
    // original, so the bbox pass needs NO text shift.
    const textFix = new Map<Element, { dx: number; dy: number }>()
    const textFixList: Array<{ dx: number; dy: number }> = []
    canvas.querySelectorAll('text').forEach((t) => {
      if (!t.textContent?.trim()) return
      const noFix = { dx: 0, dy: 0 }
      let tx = 0
      let ty = 0
      const m = /matrix\(([^)]+)\)/.exec(t.getAttribute('transform') ?? '')
      if (m) {
        const [a, b, c, d, e, f] = m[1].split(',').map(Number)
        if (a === 1 && b === 0 && c === 0 && d === 1) {
          tx = e
          ty = f
        } else {
          // Non-translation transforms are rare (Ketcher emits translate-only
          // matrices for text); keep them untouched rather than corrupt.
          textFix.set(t, noFix)
          textFixList.push(noFix)
          return
        }
      }
      // Bake the tspan dy into y: native renders the baseline at y+dy, fabric
      // ignores the tspan dy and renders at y — same after the bake. Only
      // safe when every tspan carries the SAME dy and no absolute positioning.
      const tspans = Array.from(t.querySelectorAll('tspan'))
      let dyTspan = 0
      if (tspans.length > 0) {
        const dys = tspans.map((s) => parseFloat(s.getAttribute('dy') ?? '0'))
        const hasAbs = tspans.some((s) => s.hasAttribute('x') || s.hasAttribute('y'))
        if (!hasAbs && dys.every((v) => Math.abs(v - dys[0]) < 0.01)) {
          dyTspan = dys[0]
        } else {
          textFix.set(t, noFix)
          textFixList.push(noFix)
          return
        }
      }
      const anchor = t.getAttribute('text-anchor')
      let ax = 0
      try {
        const w = t.getComputedTextLength()
        if (anchor === 'middle' || anchor === 'center') ax = -w / 2
        else if (anchor === 'end' || anchor === 'right') ax = -w
      } catch {
        /* detached or unsupported — skip anchor shift */
      }
      const fix = { dx: tx + ax, dy: ty + dyTspan }
      textFix.set(t, fix)
      textFixList.push(fix)
    })
    // Content bbox in canvas user units. getBoundingClientRect() is screen
    // space (and includes stroke), so map it back through the inverse screen
    // CTM instead of using getBBox() (which is per-element local space and
    // would ignore group transforms). The text compensation keeps NATIVE
    // rendering pixel-identical (the transform cancels the y shift and the
    // anchor is baked into x), so text rects need no shift here.
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    canvas.querySelectorAll('*').forEach((el) => {
      if (inStrip(el) || isPlaceholderLayer(el) || isZeroOpacity(el)) return
      const tag = el.tagName.toLowerCase()
      if (tag === 'desc' || tag === 'title') return
      if (tag === 'text' && !el.textContent?.trim()) return
      const r = el.getBoundingClientRect()
      if (r.width === 0 && r.height === 0) return
      const tl = new DOMPoint(r.left, r.top).matrixTransform(inv)
      const br = new DOMPoint(r.right, r.bottom).matrixTransform(inv)
      minX = Math.min(minX, tl.x, br.x)
      minY = Math.min(minY, tl.y, br.y)
      maxX = Math.max(maxX, tl.x, br.x)
      maxY = Math.max(maxY, tl.y, br.y)
    })
    if (!Number.isFinite(minX)) return null
    const pad = 6
    const w = Math.max(1, maxX - minX) + pad * 2
    const h = Math.max(1, maxY - minY) + pad * 2
    const clone = canvas.cloneNode(true) as SVGSVGElement
    for (const cls of EDITOR_SVG_STRIP_CLASSES) {
      clone.querySelectorAll(`.${cls}`).forEach((n) => n.remove())
    }
    clone.querySelectorAll('rect').forEach((r) => {
      const cls = r.getAttribute('class') ?? ''
      if (r.children.length === 0 && /Layer/.test(cls)) r.remove()
    })
    let fixIndex = 0
    clone.querySelectorAll('text').forEach((t) => {
      if (!t.textContent?.trim()) {
        t.remove()
        return
      }
      const fix = textFixList[fixIndex++]
      if (!fix) return
      const x = parseFloat(t.getAttribute('x') ?? '0')
      const y = parseFloat(t.getAttribute('y') ?? '0')
      if (Number.isFinite(x)) t.setAttribute('x', (x + fix.dx).toFixed(2))
      if (Number.isFinite(y)) t.setAttribute('y', (y + fix.dy).toFixed(2))
      // Transform translation is baked into x/y above.
      t.removeAttribute('transform')
      // The anchor shift is baked into x. The attribute AND the inline style
      // must both say "start", or native re-shifts the baked position.
      t.setAttribute('text-anchor', 'start')
      if (t.style) t.style.textAnchor = 'start'
      // The tspan dy is baked into y (fabric ignores it; native would
      // double-apply it after the bake).
      t.querySelectorAll('tspan').forEach((s) => s.removeAttribute('dy'))
    })
    // After the text pass (so removals can't shift the fix-index alignment):
    // drop remaining layer placeholders AND zero-opacity hit-zones — both are
    // invisible natively and must not survive into the fabric import.
    clone.querySelectorAll('*').forEach((n) => {
      const cls = n.getAttribute('class') ?? ''
      if ((n.children.length === 0 && /Layer/.test(cls)) || isZeroOpacity(n)) n.remove()
    })
    clone.removeAttribute('style')
    clone.setAttribute('width', w.toFixed(2))
    clone.setAttribute('height', h.toFixed(2))
    clone.setAttribute(
      'viewBox',
      `${(minX - pad).toFixed(2)} ${(minY - pad).toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)}`,
    )
    return new XMLSerializer().serializeToString(clone)
  }

  // Render exactly what the editor shows to a standalone SVG. With a live
  // selection, the selected sub-structure is swapped in (Ketcher's own
  // copy-image semantics, see getSketchRenderData), serialized, then the
  // original struct + selection are restored; the two transient struct()
  // calls push undo actions, so the history stack is trimmed back.
  const renderEditorSvgWysiwyg = (k: Ketcher, selectionOnly: boolean): string | null => {
    const ed = k.editor as unknown as {
      struct: (s?: unknown, center?: boolean) => unknown
      selection: (sel?: unknown) => unknown
      structSelected: () => unknown
      historyStack: unknown[]
      historyPtr: number
    }
    const selection = k.editor.selection()
    const hasSelection =
      !!selection &&
      Object.entries(selection).some(
        ([key, ids]) => key !== 'enhancedFlags' && Array.isArray(ids) && ids.length > 0,
      )
    const prevStruct = k.editor.struct()
    const hLen = ed.historyStack?.length ?? 0
    const hPtr = ed.historyPtr ?? 0
    let swapped = false
    try {
      if (selectionOnly && hasSelection) {
        const sub = ed.structSelected() as { isBlank?: () => boolean; disableInitiallySelected?: () => void } | null
        if (!sub || (sub.isBlank?.() ?? false)) return null
        sub.disableInitiallySelected?.()
        ed.struct(sub, false)
        swapped = true
      }
      return serializeEditorSvg()
    } finally {
      if (swapped) {
        try {
          ed.struct(prevStruct, false)
          ed.selection(selection)
        } catch (e) {
          console.warn('[Sketcher] editor struct restore failed', e)
        }
        // Only trim when nothing was evicted from the capped stack in between.
        if (ed.historyStack && ed.historyStack.length === hLen + 2) {
          ed.historyStack.length = hLen
          ed.historyPtr = hPtr
        }
      }
    }
  }

  const getSketchSvg = async (selectionOnly = false): Promise<string | null> => {
    const k = ketcherRef.current
    if (!k) {
      notify('Editor not ready')
      return null
    }
    const struct = k.editor.struct()
    if (struct.isBlank()) {
      notify('Draw or load a structure in the Ketcher editor first')
      return null
    }
    // Preferred: WYSIWYG render of the live editor (correct text font sizes
    // and atom aliases, see serializeEditorSvg above).
    try {
      const wysiwyg = renderEditorSvgWysiwyg(k, selectionOnly)
      if (wysiwyg) return wysiwyg
    } catch (e) {
      console.warn('[Sketcher] editor SVG serialization failed; falling back to Indigo', e)
    }
    // Fallback: Indigo render of the KET payload (#1270 path).
    const payload = await getSketchRenderData({ selectionOnly })
    if (!payload) return null
    const { ketcher, ket } = payload
    // Indigo's option manager rejects hex-with-# (e.g. "#ffffff") as a color
    // value — it wants a named color ("white") or rgb(...). Fall back to no
    // background (transparent) if even that is rejected.
    let blob: Blob
    try {
      blob = await ketcher.generateImage(ket, { outputFormat: 'svg', backgroundColor: 'white' })
    } catch {
      blob = await ketcher.generateImage(ket, { outputFormat: 'svg' })
    }
    const svg = await blob.text()
    if (!svg) {
      // Every other failure path in this file already notifies with a specific
      // reason; only a genuinely empty render payload lands here.
      notify('Failed to generate structure image')
      return null
    }
    return svg
  }

  const onExport = async () => {
    try {
      // Only "→ Canvas" honours the live selection; file/PPT/PNG/Articler
      // exports keep their full-drawing behaviour.
      const svg = await getSketchSvg(true)
      // getSketchSvg already surfaced the specific reason (blank drawing,
      // empty render); don't overwrite it with a generic message.
      if (!svg) return
      // Inherit the sketch's data snapshot: SMILES of every structure (the
      // same content the Extra Info popover shows), split on Ketcher's '.'
      // fragment separator. Best-effort — a failure must not block the export.
      let smiles: string | undefined
      try {
        const k = ketcherRef.current
        if (k && typeof k.getSmiles === 'function') {
          const raw = await k.getSmiles()
          smiles =
            String(raw || '')
              .split('.')
              .map((s) => s.trim())
              .filter(Boolean)
              .join('\n') || undefined
        }
      } catch (e) {
        console.warn('[Sketcher] export: SMILES snapshot failed', e)
      }
      requestExport('sketch', svg, { sourceDocId: docId, sourceType: 'sketcher', linked: true, data: smiles })
    } catch (e) {
      console.error('[Sketcher] export failed', e)
      notify('Export failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  // Direct publication export of the drawn structure to a vector/raster file.
  const onExportFile = async (format: VectorFormat) => {
    try {
      const svg = await getSketchSvg()
      if (!svg) return
      await exportVector(svg, `structure_${docId.slice(-4)}`, format)
    } catch (e) {
      console.error('[Sketcher] file export failed', e)
      notify('Export failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  // Drop the drawn structure into the active slide of the running PowerPoint.
  const onExportPptx = async () => {
    try {
      const payload = await getSketchRenderData()
      if (!payload) return
      const blob = await payload.ketcher.generateImage(payload.ket, { outputFormat: 'png' })
      const png = await blobToDataUrl(blob)
      if (!png) { notify('Failed to generate structure image'); return }
      await insertIntoPowerPoint(png)
    } catch (e) {
      console.error('[Sketcher] PowerPoint insert failed', e)
      notify('Export failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  // Drop the current structure into an Articler doc as a VECTOR SVG
  // (getSketchSvg renders via Ketcher's generateImage; the DOCX export
  // rasterises it at export time). Notifies itself when empty/not ready.
  const onExportArticler = async () => {
    try {
      const svg = await getSketchSvg()
      if (!svg) return
      void requestArticlerInsert(svg, docId)
    } catch (e) {
      console.error('[Sketcher] Article insert failed', e)
      notify('Export failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  const onExportPNG = async () => {
    try {
      const payload = await getSketchRenderData()
      if (!payload) return
      const blob = await payload.ketcher.generateImage(payload.ket, { outputFormat: 'png' })
      const url = URL.createObjectURL(blob)
      // WKWebView ignores a.download; open directly on Capacitor.
      if (isCapacitor()) {
        window.open(url, '_blank')
        return
      }
      // On touch web (real phone) show an in-page preview so the user can
      // long-press → save. Popups are unreliable on iOS Safari.
      if (isTouchWeb()) {
        showInAppPreview(url, `structure_${docId.slice(-4)}.png`)
        return
      }
      const a = document.createElement('a')
      a.href = url
      a.download = `structure_${docId.slice(-4)}.png`
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('[Sketcher] PNG export failed', e)
      notify('PNG export failed')
    }
  }

  const onExport3D = async () => {
    const k = ketcherRef.current
    if (!k) { notify('Please draw or load a structure in Ketcher editor first'); return }
    try {
      // Export only the selected atoms/bonds when something is selected;
      // otherwise fall back to the whole structure (preserves the previous
      // single-molecule behaviour). We build a sub-structure with Ketcher's
      // Struct.clone(atomSet, bondSet) instead of getMolfile(), which always
      // serialises the entire canvas.
      const editor = k.editor
      const struct = editor.struct()
      const sel = editor.selection() as { atoms?: number[]; bonds?: number[] } | null
      const hasSelection = !!(sel && sel.atoms && sel.atoms.length > 0)
      let target = struct
      if (hasSelection) {
        // Sanitize against the live struct: a stale selection (canvas edited /
        // cleared / re-rendered between selection and export) can reference
        // atom or bond ids that no longer exist. Passing a non-existent id into
        // Struct.clone() makes Ketcher's internal
        // `bonds.filter(bid => this.bonds.get(bid).begin …)` read `.begin` off
        // `undefined` and throw "Cannot read properties of undefined (reading
        // 'begin')". Filter to valid ids before cloning so the export never
        // crashes on a dangling selection reference.
        const atomIds = (sel!.atoms ?? []).filter((id) => struct.atoms.has(id))
        const bondIds = (sel!.bonds ?? []).filter((id) => struct.bonds.has(id))
        // dropRxnSymbols=true: Struct.clone silently keeps ALL canvas reaction
        // arrows unless told otherwise (mergeInto's `if (!dropRxnSymbols)`).
        // A sub-structure carrying an arrow serialises as $RXN, where line 4
        // is no longer the V2000 counts line — the atomCount parse below then
        // yields NaN and we wrongly report "The selected part contains no
        // atoms". Moleculer is a 3D viewer: arrows carry no 3D semantics, so
        // stripping them is correct (same call shape as Ketcher's own $RXN
        // writer: molecule.clone(component, null, true)).
        target = struct.clone(new Pile(atomIds), new Pile(bondIds), true)
      } else if (struct.hasRxnArrow()) {
        // Full-canvas export with a reaction arrow serialises as $RXN too and
        // fails the same counts-line parse; strip arrows here as well so a
        // reaction sketch exports its molecules instead of a false error.
        const allAtoms = new Pile(Array.from(struct.atoms.keys()))
        const allBonds = new Pile(Array.from(struct.bonds.keys()))
        target = struct.clone(allAtoms, allBonds, true)
      }
      const mol = new MolSerializer().serialize(target)
      const atomCount = parseInt((mol.split('\n')[3] ?? '').trim().split(/\s+/)[0] ?? '0', 10)
      if (!Number.isFinite(atomCount) || atomCount <= 0) {
        notify(hasSelection ? 'The selected part contains no atoms' : 'Draw or load a structure first')
        return
      }
      const sdf = await molfileToSdf(mol)
      console.log('[Sketcher] Generated SDF (first 300 chars):\n' + sdf.slice(0, 300))
      const smiles = hasSelection ? '' : await k.getSmiles()
      const name = `3D: ${hasSelection ? 'selected ' : ''}${(smiles || 'Structure').slice(0, 24)}`
      const doc = useProjectStore.getState().addDoc('molecule', name)
      useProjectStore.getState().setMolecule(doc.id, { text: sdf, format: 'mol' })
      useWorkspaceStore.getState().openDoc(doc)
      useProjectStore.getState().requestSelectDoc(doc.id)
      notify(`Imported ${hasSelection ? 'selected ' : ''}3D structure into "${name}"`)
    } catch (e) {
      console.error('[Sketcher] export 3D failed', e)
      notify('3D export failed: ' + (e instanceof Error ? e.message : String(e)))
    }
  }

  // Apply render options to Ketcher's live Render.
  //
  // IMPORTANT: the ONLY path that correctly re-applies the full schema — including
  // the unit-bearing keys (fontsz/fontszsub/bondThickness/bondSpacing/...) that
  // Ketcher converts to `*InPx` via getOptionsWithConvertedUnits() inside
  // defaultOptions() — is `editor.options(obj)`, which RECREATES the Raphael
  // renderer. `editor.setOptions(JSON.stringify(opts))` only does a shallow
  // `render.updateOptions()` merge and does NOT re-run the unit conversion, so
  // passing `{fontsz:18}` through it leaves `fontszInPx` at its old value and the
  // on-screen font never changes. That was the real reason font size / bond
  // thickness silently failed to apply.
  //
  // So we merge the incoming opts over the CURRENT editor options and call
  // `editor.options(merged)` so every key (raw + converted) is recomputed.
  const applyRenderOptions = useCallback((opts: Record<string, unknown>) => {
    const k = ketcherRef.current
    if (!k) return
    try {
      const ed = getEditor(k)
      if (ed && typeof ed.options === 'function') {
        const current = (ed.options() as Record<string, unknown>) || {}
        ed.options({ ...current, ...opts })
      } else if (ed && typeof ed.setOptions === 'function') {
        // Fallback for any editor build that lacks the recreate path.
        ed.setOptions(JSON.stringify(opts))
      }
      useConsoleStore.getState().log('[Sketcher] Render options applied')
    } catch (e) {
      console.warn('[ChemThisTry][Sketcher] applyRenderOptions failed', e)
    }
  }, [])

  // Apply a drawing-style preset (ACS 1996 / default). The preset only governs
  // font size + bond-thickness aesthetics; it deliberately leaves the
  // `showHydrogenLabels` user preference alone (see the SKETCHER_STYLES note
  // above), so turning H labels on/off is never overridden by a style switch.
  const applyStyle = useCallback(
    (mode: SketcherStyleMode) => {
      applyRenderOptions(SKETCHER_STYLES[mode])
    },
    [applyRenderOptions]
  )

  // Item 5: write a custom label onto the selected atom and persist it. We read
  // the live Struct, clone it, mutate the atom's `label`, and push it back via
  // the `editor.struct(clone, false)` setter (false = keep current view, don't
  // recenter). The change is then saved (V3000) so it survives reopen.
  const setAtomLabel = useCallback(
    (id: number, label: string) => {
      const k = ketcherRef.current
      if (!k) return
      try {
        const ed = k.editor as unknown as {
          struct?: (v?: unknown, recenter?: boolean) => unknown
        }
        const getter = ed.struct as undefined | (() => {
          clone: () => { atoms: Map<number, { label?: string }> }
        })
        const struct = getter?.()
        if (!struct) return
        const clone = struct.clone()
        const atom = clone.atoms.get(id)
        if (!atom) return
        atom.label = label.trim() || 'C'
        ed.struct?.(clone, false)
        useConsoleStore.getState().log(`[Sketcher] Atom ${id} label → ${atom.label}`)
        saveStructure()
      } catch (e) {
        console.warn('[ChemThisTry][Sketcher] setAtomLabel failed', e)
      }
    },
    [saveStructure]
  )

  // Shared structure-import helper. Accepts already-parsed `content` (bare
  // base64 for .cdx, raw text otherwise) and feeds it to the live Ketcher
  // instance. Used by the click-Import dialog AND by OS drag-and-drop routed
  // from App.tsx (via the sketchDrop bridge).
  const importStructureContent = useCallback(
    async (content: string, fileName: string) => {
      const k = ketcherRef.current
      if (!k) {
        notify('Editor not ready')
        return
      }
      try {
        if (!content) {
          notify(t('sketcher.importError'))
          return
        }
        await k.setMolecule(content)
        notify(`${t('sketcher.import')}: ${fileName}`)
        useConsoleStore.getState().log(`[Sketcher] Imported structure from ${fileName}`)
      } catch (err) {
        console.error('[ChemThisTry][Sketcher] import failed', err)
        notify(t('sketcher.importError') + ': ' + (err instanceof Error ? err.message : String(err)))
      }
    },
    [notify, t]
  )

  // File import (.cdx / .cdxml, MOL, SDF, SMILES, RXN, InChI…).
  const fileInputRef = useRef<HTMLInputElement>(null)
  const onImportClick = useCallback(() => {
    fileInputRef.current?.click()
  }, [])
  const onImportFile = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      e.target.value = '' // reset so re-importing the same file works
      if (!file) return
      try {
        let content: string
        if (file.name.toLowerCase().endsWith('.cdx')) {
          // Binary .cdx: read as DataURL, strip the "data:…;base64," prefix
          // and pass the bare base64 to Ketcher (same path its Open dialog uses).
          const dataUrl = await readFileAsDataURL(file)
          content = dataUrl.slice(dataUrl.indexOf(',') + 1)
        } else {
          content = await file.text()
        }
        await importStructureContent(content, file.name)
      } catch (err) {
        console.error('[ChemThisTry][Sketcher] import failed', err)
        notify(t('sketcher.importError') + ': ' + (err instanceof Error ? err.message : String(err)))
      }
    },
    [importStructureContent, notify, t]
  )

  const onStyleChange = (m: SketcherStyleMode) => {
    setStyleMode(m)
    styleModeRef.current = m
    applyStyle(m)
    // Persist the chosen drawing style to the doc so it survives a project
    // save/open (previously it was component-local and reset to 'default').
    useProjectStore.getState().setSketcherStyle(docId, m)
  }

  const showEditor = !runtimeError && status !== 'error'

  // --- Tool / action helpers -------------------------------------------------
  // Rebuild both panels from the live structure. The Outliner now lists ONE
  // object per MOLECULE (fragment) — each row carries the Hill formula + atom /
  // bond counts for that fragment — instead of a flat atoms/bonds tree. We also
  // detect which fragment (if any) is currently *fully* selected, so the
  // Outliner can highlight the active molecule in sync with the canvas.
  const recomputeMolInfo = useCallback(() => {
    const k = ketcherRef.current
    if (!k) return
    try {
      const mol = readStruct(k)
      if (!mol) {
        setMolInfo(deriveMolInfo(null))
        setOutline({ molecules: [] })
        setSelectedMoleculeId(null)
        return
      }
      // Ensure every atom carries an up-to-date implicit-H count (Ketcher
      // computes this during render, but compute defensively so the formula /
      // atom count are correct regardless of event timing).
      ensureImplicitH(mol)
      setMolInfo(deriveMolInfo(mol as never))
      const fragIds = Array.from(mol.frags.keys()).sort((a, b) => a - b)
      const molMap = new Map<number, OutlineMol>()
      let idx = 1
      for (const fid of fragIds) {
        const frag = readFragmentIds(mol, fid)
        if (!frag) continue
        const fragAtoms: AtomRec[] = frag.atoms.map((aid) => {
          const a = mol.atoms.get(aid) as AtomRec | undefined
          return a || { label: 'C' }
        })
        const { formula, mass, charge } = hillFormula(fragAtoms)
        const fragImplicitH = fragAtoms.reduce(
          (s, a) => s + (typeof a.implicitH === 'number' ? a.implicitH : 0),
          0,
        )
        molMap.set(fid, {
          id: fid,
          index: idx++,
          formula,
          mass,
          charge,
          // explicit atoms in this fragment + the implicit H they carry
          atomCount: frag.atoms.length + fragImplicitH,
          bondCount: frag.bonds.length,
        })
      }
      // Preserve any manual (drag) ordering across edits; append newly-added
      // fragments (in ascending id order) at the end; drop removed ones.
      const prev = moleculeOrderRef.current
      const live = new Set(fragIds)
      const kept = prev.filter((id) => live.has(id))
      const added = fragIds.filter((id) => !prev.includes(id))
      const order = [...kept, ...added]
      moleculeOrderRef.current = order
      const molecules = order
        .map((id) => molMap.get(id))
        .filter((x): x is OutlineMol => !!x)
      molecules.forEach((x, i) => {
        x.index = i + 1
      })
      setOutline({ molecules })
      // Keep hidden/locked SVG nodes in sync after every structural change.
      applyVisRef.current?.()
      // Which molecule (if any) is fully selected right now?
      setSelectedMoleculeId(fullySelectedFragment(k))
      // Keep the selected-atom summary fresh on every structural change (e.g.
      // adding/removing a radical or charge), not just on selection change.
      if (selectedAtomIdRef.current != null) {
        try {
          const aid = selectedAtomIdRef.current
          const a = mol.atoms.get(aid) as AtomRec | undefined
          if (a) {
            const sym = (a.label || 'C').trim() || 'C'
            const el = Elements && Elements.get(sym)
            setSelectedAtomInfo({
              label: sym,
              mass: (el && typeof el.mass === 'number' ? el.mass : 0) +
                (typeof a.implicitH === 'number' ? a.implicitH : 0) * H_MASS,
              charge: typeof a.charge === 'number' ? a.charge : 0,
              radical: typeof a.radical === 'number' ? a.radical : 0,
              implicitH: typeof a.implicitH === 'number' ? a.implicitH : 0,
            })
          } else {
            setSelectedAtomInfo(null)
          }
        } catch {
          /* non-fatal */
        }
      }
    } catch {
      /* non-fatal */
    }
  }, [])

  // Reorder Outliner rows by dragging the grip handle. This moves `from` to just
  // before `to`, renumbers the rows, and — unlike before — also re-stacks the
  // real canvas so row 1 paints on top (see applyCanvasDecorations). The atom
  // coordinates and fragment ids are untouched; only SVG paint order changes.
  const reorderMolecules = useCallback(
    (from: number, to: number) => {
      const order = moleculeOrderRef.current.slice()
      const fromIdx = order.indexOf(from)
      const toIdx = order.indexOf(to)
      if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return
      order.splice(fromIdx, 1)
      const insertAt = order.indexOf(to)
      order.splice(insertAt, 0, from)
      moleculeOrderRef.current = order
      zOrderDirtyRef.current = true
      setOutline((prev) => {
        const map = new Map(prev.molecules.map((x) => [x.id, x]))
        const reordered = order
          .map((id) => map.get(id))
          .filter((x): x is OutlineMol => !!x)
        reordered.forEach((x, i) => {
          x.index = i + 1
        })
        return { molecules: reordered }
      })
      // Push the new stacking onto the canvas immediately.
      applyVisRef.current?.()
    },
    [],
  )

  // Activate a Ketcher tool from our custom left toolbox.
  //
  // IMPORTANT: `editor.selectTool()` does NOT exist. The real API is
  // `editor.tool(name, opts)` where `name` is Ketcher's *internal* tool name
  // (see `toolsMap` in ketcher-react) — NOT the kebab-case toolbar id. The
  // (id → {tool, opts}) mapping below mirrors ketcher-react's own action config
  // so behaviour matches the built-in toolbars exactly.
  //
  // Two entries are *dialogs*, not tools (Structure Library / Periodic Table).
  // They can only be opened through Ketcher's Redux store, which we cannot
  // reach from outside — so we proxy-click the built-in buttons instead. Those
  // Reuse Ketcher's real toolbar handlers by activating the (CSS-hidden) native
  // button. The hidden toolbar lives inside Ketcher's own React root (MicromoleculesEditor
  // builds the full Ketcher App into a `.Ketcher-root` div that is a descendant of hostRef),
  // so a programmatic activation bubbles up to Ketcher's event listener and fires the real
  // handler. We search hostRef first and fall back to the whole document, and we surface a
  // console warning when the button is missing or disabled — a silent no-op here used to
  // hide the real cause of "dead" toolbar buttons.
  const proxyClick = useCallback((testId: string) => {
    const selector = `[data-testid="${testId}"]`
    // Search the Sketcher host first; fall back to the whole document so a button that
    // lives outside our host (e.g. inside Ketcher's own portal tree) is still found.
    const roots = [hostRef.current, document].filter(Boolean) as Array<ParentNode | Document>
    let el: HTMLElement | null = null
    for (const r of roots) {
      el = r.querySelector<HTMLElement>(selector)
      if (el) break
    }
    if (!el) {
      console.warn(`[CTT-Sketcher] proxyClick: Ketcher button not found (data-testid="${testId}"). The hidden toolbar may not be mounted.`)
      return
    }
    const btn = el as HTMLButtonElement
    if (btn.disabled) {
      console.warn(`[CTT-Sketcher] proxyClick: Ketcher button is disabled, click is a no-op (data-testid="${testId}"). This is Ketcher's own enable/disable logic (e.g. Aromatize is disabled when the structure is already aromatic).`)
      return
    }
    // Dispatch a real, bubbling MouseEvent so React's (possibly separate-root)
    // event delegation reliably catches it — more faithful than HTMLElement.click().
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }))
  }, [])

  // Ketcher portals its dialogs into the FIRST `.Ketcher-root` node in the DOM.
  // Our standalone <Editor> already renders one (inside the canvas), but to guarantee
  // dialogs anchor to the viewport — never to a transformed/clipped ancestor that some
  // layout library may inject at runtime — we also provide a body-level `.Ketcher-root`
  // as the FIRST such node, so querySelector('.Ketcher-root') finds ours first.
  const [ketcherRootHost, setKetcherRootHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const el = document.createElement('div')
    el.className = 'Ketcher-root'
    document.body.insertBefore(el, document.body.firstChild)
    setKetcherRootHost(el)
    return () => { el.remove(); setKetcherRootHost(null) }
  }, [])

  // Keep the radical tool's post-click refresh wired to the latest
  // saveStructure/recomputeMolInfo closures.
  useEffect(() => {
    refreshMolRef.current = () => {
      saveStructure()
      recomputeMolInfo()
    }
  }, [saveStructure, recomputeMolInfo])

  const activateTool = useCallback((id: string) => {
    const k = ketcherRef.current
    if (!k) return
    // Custom tool (not in Ketcher's built-in toolbar): enter "add radical" mode.
    // The radical button in the charge flyout activates an interactive Ketcher
    // tool — click any atom to toggle its free radical — instead of acting on a
    // pre-selected atom. Ketcher has no native radical tool, so we reuse the
    // real ChargeTool (created + wired the exact same way as charge-plus) and
    // override its click/mousemove with radical behaviour. See radicalClick /
    // radicalMousemove above. Two buttons share this path with different
    // `radicalValue`: 'radical-add' → 2 (single dot), 'radical-add-2' → 1
    // (two dots / diradical).
    if (id === 'radical-add' || id === 'radical-add-2') {
      const radicalValue = id === 'radical-add' ? 2 : 1
      try {
        const ed = k.editor as unknown as {
          tool?: (n: string, o?: unknown) => unknown
          _tool?: unknown
        }
        // `ed.tool('charge', …)` builds a fully-wired ChargeTool instance and
        // installs it as the active tool — identical wiring to charge-plus.
        const base = ed?.tool?.('charge', undefined) as
          | { click?: (e: unknown) => unknown; mousemove?: (e: unknown) => unknown }
          | null
          | undefined
        if (base) {
          base.click = (e: unknown) =>
            radicalClick(ed as never, e, () => refreshMolRef.current(), radicalValue)
          base.mousemove = (e: unknown) => radicalMousemove(ed as never, e)
          // Persist in case Ketcher stored a fresh reference during tool().
          ed._tool = base
        }
      } catch (e) {
        console.warn('[ChemThisTry][Sketcher] activate radical tool failed', e)
      }
      setActiveTool(id)
      return
    }
    // Charge tools (charge-plus / charge-minus): activate normally but
    // suppress Ketcher's hover indicator (the green/teal circle around the
    // atom under the cursor) — it's visual noise. Click still applies the
    // charge via the original tool's `click` handler.
    if (id === 'charge-plus' || id === 'charge-minus') {
      const spec = TOOL_ACTIONS[id]
      try {
        const ed = k.editor as unknown as {
          tool?: (n: string, o?: unknown) => unknown
          _tool?: unknown
        }
        const base = ed?.tool?.(spec.tool!, spec.opts) as
          | { mousemove?: (e: unknown) => unknown }
          | null
          | undefined
        if (base && typeof base.mousemove === 'function') {
          base.mousemove = () => true
          ed._tool = base
        }
      } catch {
        /* non-fatal */
      }
      setActiveTool(id)
      return
    }
    const spec = TOOL_ACTIONS[id]
    try {
      if (spec?.dialogTestId) {
        proxyClick(spec.dialogTestId)
        return
      }
      if (!spec) return
      const ed = k.editor as unknown as { tool?: (n: string, o?: unknown) => unknown }
      ed?.tool?.(spec.tool!, spec.opts)
      setActiveTool(id)
    } catch {
      /* non-fatal */
    }
  }, [])

  const onUndo = useCallback(() => {
    const k = ketcherRef.current as unknown as { undo?: () => void; editor?: { undo?: () => void } }
    try { k?.undo?.() ?? k?.editor?.undo?.() } catch { /* non-fatal */ }
    setTimeout(recomputeMolInfo, 60)
  }, [recomputeMolInfo])
  const onRedo = useCallback(() => {
    const k = ketcherRef.current as unknown as { redo?: () => void; editor?: { redo?: () => void } }
    try { k?.redo?.() ?? k?.editor?.redo?.() } catch { /* non-fatal */ }
    setTimeout(recomputeMolInfo, 60)
  }, [recomputeMolInfo])
  const onClear = useCallback(() => {
    const k = ketcherRef.current as unknown as { clear?: () => void; editor?: { clear?: () => void } }
    try { k?.clear?.() ?? k?.editor?.clear?.() } catch { /* non-fatal */ }
    setTimeout(recomputeMolInfo, 60)
  }, [recomputeMolInfo])
  const onLayout = useCallback(() => {
    const k = ketcherRef.current as unknown as { layout?: () => void; editor?: { layout?: () => void } }
    try { k?.layout?.() ?? k?.editor?.layout?.() } catch { /* non-fatal */ }
    setTimeout(recomputeMolInfo, 60)
  }, [recomputeMolInfo])

  // Aromatize / Dearomatize / Clean: we call Ketcher's PUBLIC structService directly and
  // re-load the result, rather than clicking the hidden top-toolbar buttons.
  // WHY bypass the buttons: in standalone (<Editor> + local Indigo wasm) mode Ketcher
  // disables these top-toolbar buttons because their `disabled` predicate is
  // `!options.app.server` and `app.server` is undefined offline — so a proxyClick finds the
  // (disabled) hidden button and silently no-ops. Calling structService directly sidesteps
  // that entirely. The Indigo result is a KET string; re-loading it via setMolecule /
  // KetSerializer is faithful (NO aromaticity re-perception), so Dearomatize correctly
  // yields explicit (Kekulé) double bonds.
  // NOTE: we must NOT call `editor.aromatize/dearomatize/clean` — those only exist on the
  // internal structService, NOT on the CoreEditor exposed as `ketcherRef.current.editor`.
  const runTransform = useCallback(async (method: 'aromatize' | 'dearomatize' | 'clean' | 'calculateCip') => {
    const k = ketcherRef.current as unknown as {
      getKet?: () => Promise<string>
      structService?: Record<string, (d: { struct: string; output_format: string }) => Promise<{ struct?: string }>>
      setMolecule?: (s: string, fmt?: string) => Promise<void>
    }
    if (!k?.structService || !k?.getKet || !k?.setMolecule) return
    ensureKetcherRegistered(ketcherRef.current)
    try {
      const current = await k.getKet()
      if (!current) return
      const res = await k.structService[method]({
        struct: current,
        output_format: KetcherCore.ChemicalMimeType.KET,
      })
      const out = res && typeof res === 'object' ? res.struct : res
      if (!out || typeof out !== 'string') {
        console.warn(`[CTT-Sketcher] transform: no struct returned for ${method}`, res)
        return
      }
      await k.setMolecule(out)
      setTimeout(recomputeMolInfo, 60)
    } catch (e) {
      console.error('[CTT-Sketcher] transform failed:', method, e)
    }
  }, [recomputeMolInfo])

  // Open Ketcher's "Check Structure" dialog by calling structService.check
  // directly. The hidden native button is disabled offline (and its modal portals
  // into the body-level .Ketcher-root host, which is unreliable), so we run the
  // check ourselves and render the result in our own modal.
  const runCheck = useCallback(async () => {
    const k = ketcherRef.current as unknown as {
      id?: unknown
      getKet?: () => Promise<string>
      structService?: {
        ketcherId?: unknown
        check?: (d: { types: string[]; struct: string }, o?: unknown) => Promise<CheckWarnings>
      }
      editor?: { struct?: () => { atoms?: Map<number, { badConn?: boolean }>; frags?: Map<number, { enhancedStereoFlag?: string }> } }
    }
    if (!k?.structService?.check || !k?.getKet) return
    ensureKetcherRegistered(ketcherRef.current)
    setCheckOpen(true)
    setCheckLoading(true)
    setCheckData(null)
    // Server-side checks (mirrors Ketcher's default checkTypes minus the two
    // client-only ones below). `structService.check` lowercases group keys.
    const types = ['radicals', 'pseudoatoms', 'stereo', 'query', 'overlapping_atoms', 'overlapping_bonds', 'rgroups', 'chiral', '3d']
    try {
      const struct = await k.getKet()
      const serverRes = (await k.structService.check({ types, struct }, {})) || {}
      const merged: CheckWarnings = { ...serverRes }
      // Client-side checks Ketcher computes itself (valence + chiral_flag).
      try {
        const mol = k.editor?.struct?.()
        if (mol) {
          let badVal = 0
          mol.atoms?.forEach((a) => { if (a?.badConn) badVal++ })
          if (badVal > 0) merged.valence = `Structure contains ${badVal} atom${badVal !== 1 ? 's' : ''} with bad valence`
          const isAbs = Array.from(mol.frags?.values?.() ?? []).some((fr) => fr && fr.enhancedStereoFlag === 'abs')
          if (isAbs) merged.chiral_flag = 'Chiral flag is present on the canvas'
        }
      } catch {
        /* non-fatal */
      }
      setCheckData({ result: merged, error: null })
    } catch (e) {
      console.error('[CTT-Sketcher] check failed:', e)
      logRegistryDiagnostics('check', k)
      // Retry once after forcibly re-registering the active ketcher.
      try {
        ensureKetcherRegistered(ketcherRef.current)
        const struct2 = await k.getKet()
        const serverRes2 = (await k.structService.check({ types, struct: struct2 }, {})) || {}
        const merged2: CheckWarnings = { ...serverRes2 }
        setCheckData({ result: merged2, error: null })
        console.warn('[CTT-Sketcher] check recovered after re-register')
      } catch (e2) {
        console.error('[CTT-Sketcher] check failed again after retry:', e2)
        setCheckData({ result: {}, error: e2 instanceof Error ? e2.message : String(e2) })
      }
    } finally {
      setCheckLoading(false)
    }
  }, [])

  // Open Ketcher's "Calculated Values" dialog via structService.calculate directly.
  const runAnalyse = useCallback(async () => {
    const k = ketcherRef.current as unknown as {
      id?: unknown
      getKet?: () => Promise<string>
      structService?: {
        ketcherId?: unknown
        calculate?: (d: { properties: string[]; struct: string }, o?: unknown) => Promise<Record<string, string | number>>
      }
    }
    if (!k?.structService?.calculate || !k?.getKet) return
    ensureKetcherRegistered(ketcherRef.current)
    setCalcOpen(true)
    setCalcLoading(true)
    setCalcData(null)
    const properties = ['molecular-weight', 'most-abundant-mass', 'monoisotopic-mass', 'gross', 'mass-composition']
    try {
      const struct = await k.getKet()
      const values = (await k.structService.calculate({ properties, struct }, {})) || {}
      setCalcData({ values, error: null })
    } catch (e) {
      console.error('[CTT-Sketcher] calculate failed:', e)
      logRegistryDiagnostics('calculate', k)
      // Retry once after forcibly re-registering the active ketcher.
      try {
        ensureKetcherRegistered(ketcherRef.current)
        const struct2 = await k.getKet()
        const values2 = (await k.structService.calculate({ properties, struct: struct2 }, {})) || {}
        setCalcData({ values: values2, error: null })
        console.warn('[CTT-Sketcher] calculate recovered after re-register')
      } catch (e2) {
        console.error('[CTT-Sketcher] calculate failed again after retry:', e2)
        setCalcData({ values: {}, error: e2 instanceof Error ? e2.message : String(e2) })
      }
    } finally {
      setCalcLoading(false)
    }
  }, [])

  // Toggle explicit/implicit hydrogens via structService.toggleExplicitHydrogens
  // (mode 'auto' — adds H where missing, removes where present). No dialog; the
  // result is applied straight back to the editor. Bypasses the offline-disabled
  // hidden native button.
  const runToggleExplicitHydrogens = useCallback(async () => {
    const k = ketcherRef.current as unknown as {
      getKet?: () => Promise<string>
      setMolecule?: (s: string) => Promise<void>
      structService?: { toggleExplicitHydrogens?: (d: { struct: string; output_format: string }, o?: unknown) => Promise<{ struct?: string }> }
    }
    if (!k?.structService?.toggleExplicitHydrogens || !k?.getKet || !k?.setMolecule) return
    try {
      const current = await k.getKet()
      const res = await k.structService.toggleExplicitHydrogens({
        struct: current,
        output_format: KetcherCore.ChemicalMimeType.KET,
      }, {})
      const out = res && typeof res === 'object' ? res.struct : res
      if (out && typeof out === 'string') {
        await k.setMolecule(out)
        setTimeout(recomputeMolInfo, 60)
      }
    } catch (e) {
      console.error('[CTT-Sketcher] explicitHydrogens failed:', e)
    }
  }, [recomputeMolInfo])

  // All four zoom buttons drive Ketcher's REAL wired zoom: `editor.zoom(value)`
  // (ketcher-react L26564 → render.setZoom + render.update). `value` is an
  // ABSOLUTE zoom factor (1 = 100%). We read the current zoom via the no-arg
  // getter `editor.zoom()` and step from there. The controller is resolved
  // with getZoomController() (the molecules Editor owns `.zoom`).
  // NOTE: an earlier version called getZoomApi(...).zoomIn()/zoomOut()/zoomTo(),
  // but that controller never exposed those names → silent no-op (neither % nor
  // canvas moved). Resolve the Editor and use its `zoom(value)` instead.
  // ZOOM_STEP controls the per-click zoom increment for the 4 status-bar
  // buttons. Lowered from 1.25 (felt too fast) — tune here if the buttons
  // still feel too quick or too slow.
  const ZOOM_STEP = 1.1
  // WHEEL_ZOOM_SENSITIVITY scales Ctrl+wheel / trackpad-pinch zoom to the
  // *amount* scrolled (proportional, smooth) instead of Ketcher's native
  // fixed-step-per-event (which makes trackpad pinch zoom far too fast).
  // Higher = faster; lower = gentler. 0.0015 ≈ 14%/notch on a mouse wheel.
  const WHEEL_ZOOM_SENSITIVITY = 0.0015
  const updateZoomPct = useCallback(() => {
    const k = ketcherRef.current
    if (!k) return
    try {
      const controller = getZoomController(k)
      const z = controller?.zoom?.() ?? 1
      setZoomPct(Math.round((typeof z === 'number' ? z : 1) * 100))
    } catch {
      /* non-fatal */
    }
  }, [])
  const onZoomIn = useCallback(() => {
    try {
      const controller = getZoomController(ketcherRef.current)
      if (controller?.zoom) {
        const cur = controller.zoom() || 1
        controller.zoom(cur * ZOOM_STEP)
      }
    } catch { /* non-fatal */ }
    setTimeout(updateZoomPct, 0)
  }, [updateZoomPct])
  const onZoomOut = useCallback(() => {
    try {
      const controller = getZoomController(ketcherRef.current)
      if (controller?.zoom) {
        const cur = controller.zoom() || 1
        controller.zoom(cur / ZOOM_STEP)
      }
    } catch { /* non-fatal */ }
    setTimeout(updateZoomPct, 0)
  }, [updateZoomPct])
  const onZoomReset = useCallback(() => {
    try {
      const controller = getZoomController(ketcherRef.current)
      controller?.zoom?.(1)
    } catch { /* non-fatal */ }
    setTimeout(updateZoomPct, 0)
  }, [updateZoomPct])
  const onZoomFit = useCallback(() => {
    try {
      const controller = getZoomController(ketcherRef.current)
      // Fit-to-screen = Ketcher's own wired path: shrink zoom so the structure
      // fits the canvas (zoomAccordingContent) and center the viewport on it
      // (centerViewportAccordingToStruct). Both use render.setViewBox +
      // render.update under the hood, so the canvas actually moves.
      if (controller?.centerViewportAccordingToStruct) {
        controller.centerViewportAccordingToStruct()
      } else if (controller?.zoomAccordingContent) {
        controller.zoomAccordingContent(controller.struct?.())
      } else {
        controller?.zoom?.(1)
      }
    } catch { /* non-fatal */ }
    setTimeout(updateZoomPct, 0)
  }, [updateZoomPct])

  // --- Ketcher TopToolbar mirror: fullscreen tracking + copy dropdown --------
  // `fullscreenchange` fires for Ketcher's own fullscreen container (it uses the
  // Fullscreen API on the element carrying [data-ketcher-fullscreen-container]),
  // so tracking document.fullscreenElement keeps our icon in sync.
  useEffect(() => {
    const onFsChange = () => setIsFs(Boolean(document.fullscreenElement))
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  // Close the copy dropdown when clicking anywhere outside it.
  useEffect(() => {
    if (!copyOpen) return
    const onDocDown = (e: MouseEvent) => {
      if (copyMenuRef.current && !copyMenuRef.current.contains(e.target as Node)) {
        setCopyOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocDown)
    return () => document.removeEventListener('mousedown', onDocDown)
  }, [copyOpen])

  // Copy actions reuse Ketcher's real public instance API (getMolfile / getKet /
  // generateImage) — the exact data Ketcher's own copy menu serialises — so we
  // never guess the internals.
  const copyText = useCallback(async (text: string) => {
    try { await navigator.clipboard.writeText(text) } catch { /* non-fatal */ }
  }, [])
  const onCopyMol = useCallback(async () => {
    setCopyOpen(false)
    const k = ketcherRef.current as unknown as { getMolfile?: (o?: unknown) => Promise<string> | string }
    try { const d = await k?.getMolfile?.(); if (d) await copyText(d) } catch { /* non-fatal */ }
  }, [copyText])
  const onCopyKet = useCallback(async () => {
    setCopyOpen(false)
    const k = ketcherRef.current as unknown as { getKet?: () => Promise<string> | string }
    try { const d = await k?.getKet?.(); if (d) await copyText(d) } catch { /* non-fatal */ }
  }, [copyText])
  const onCopyImage = useCallback(async () => {
    setCopyOpen(false)
    const k = ketcherRef.current as unknown as {
      getKet?: () => Promise<string> | string
      generateImage?: (s: string, o: unknown) => Promise<Blob>
    }
    try {
      const ket = await k?.getKet?.()
      if (!ket) return
      const blob = await k?.generateImage?.(ket, { outputFormat: 'png', backgroundColor: '255, 255, 255' })
      if (blob && 'write' in navigator.clipboard) {
        await navigator.clipboard.write([
          new ClipboardItem({ [blob.type]: blob } as unknown as Record<string, Blob>),
        ])
      }
    } catch { /* non-fatal */ }
  }, [])

  // Save / Paste implemented natively against Ketcher's public instance
  // API (getMolfile / setMolecule) so they never depend on the visually-hidden
  // toolbar buttons — the most reliable path and avoids any modal/portal fragility.
  // (File OPEN is handled by the "import" button — onImportFile — which also
  // supports .cdx binary, so there's no separate "open" button here.)
  const onSave = useCallback(async () => {
    const k = ketcherRef.current
    if (!k) return
    try {
      const mol = await k.getMolfile('v3000')
      const blob = new Blob([mol], { type: 'chemical/x-mdl-molfile' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'structure.mol'
      a.click()
      URL.revokeObjectURL(url)
    } catch (e) {
      console.error('[CTT-Sketcher] save failed', e)
    }
  }, [])
  const onPaste = useCallback(async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (text && text.trim()) {
        await ketcherRef.current?.setMolecule(text)
        setTimeout(recomputeMolInfo, 60)
        return
      }
    } catch {
      /* clipboard blocked / empty — fall through to Ketcher's own paste dialog */
    }
    proxyClick('paste-button')
  }, [recomputeMolInfo])

  // --- Left toolbox — full mirror of Ketcher's left toolbar -----------------
  // Icons come from Ketcher's own <Icon> component (ketcher-react) so they are
  // pixel-identical; `name` values match Ketcher's iconNameToIcon map. Same-type
  // tools are collapsed into multi-tool groups (exactly like Ketcher): the group
  // button shows the current sub-tool and a flyout reveals the variants.
  type ToolItem = { name: string; icon: ReactNode; key: string; shortcut?: string }
  type ToolGroupDef =
    | { sep: true }
    | { single: ToolItem }
    | { group: string; defaultItem: string; dividersAfter?: number[]; items: ToolItem[]; groupIcon?: ReactNode; custom?: 'fragments' }
  const mkTool = (name: string, iconName: IconName, key: string, shortcut?: string): ToolItem => ({
    name, icon: <Icon name={iconName} />, key, shortcut,
  })
  // Tooltip with the tool's keyboard shortcut appended (when it has one), e.g.
  // "单键 (1)". The digit shortcuts (1/2/3 = single/double/triple bond) are
  // Ketcher's native micromolecules bindings (see SHORTCUT_LABELS).
  const toolTitle = (it: ToolItem): string =>
    it.shortcut ? `${t(it.key)} (${it.shortcut})` : t(it.key)
  // Custom "positive charge" glyph: a "+" enclosed in a ring (replaces Ketcher's
  // default charge-plus icon, per user request).
  const ChargePlusIcon = (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <line x1="9" y1="5.4" x2="9" y2="12.6" stroke="currentColor" strokeWidth={1.7} />
      <line x1="5.4" y1="9" x2="12.6" y2="9" stroke="currentColor" strokeWidth={1.7} />
    </svg>
  )
  // Custom "negative charge" glyph: a "−" enclosed in a ring.
  const ChargeMinusIcon = (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <line x1="5.4" y1="9" x2="12.6" y2="9" stroke="currentColor" strokeWidth={1.7} />
    </svg>
  )
  // Custom radical glyph: an atom ring with a single unpaired-electron dot in
  // the center — reads as "free radical" at a glance.
  const RadicalIcon = (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <circle cx="9" cy="9" r="1.7" fill="currentColor" stroke="none" />
    </svg>
  )
  // Two-dot radical glyph (Ketcher renders `radical = 1` as TWO dots — looks
  // like a carbene / diradical): an atom ring with a pair of dots on either
  // side. Reads as "diradical (two dots)" at a glance.
  const Radical2Icon = (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <circle cx="6" cy="9" r="1.6" fill="currentColor" stroke="none" />
      <circle cx="12" cy="9" r="1.6" fill="currentColor" stroke="none" />
    </svg>
  )
  const TOOL_GROUPS: ToolGroupDef[] = [
    { single: mkTool('hand', 'hand', 'sketcher.tool.hand') },
    { group: 'select', defaultItem: 'select-rectangle', items: [
      mkTool('select-rectangle', 'select-rectangle', 'sketcher.tool.selectRectangle'),
      mkTool('select-lasso', 'select-lasso', 'sketcher.tool.selectLasso'),
      mkTool('select-fragment', 'select-fragment', 'sketcher.tool.fragmentSelect'),
    ] },
    { single: mkTool('erase', 'erase', 'sketcher.tool.erase') },
    { group: 'bonds', defaultItem: 'bond-single', items: [
      mkTool('bond-single', 'bond-single', 'sketcher.tool.bondSingle', '1'),
      mkTool('bond-double', 'bond-double', 'sketcher.tool.bondDouble', '2'),
      mkTool('bond-triple', 'bond-triple', 'sketcher.tool.bondTriple', '3'),
      mkTool('bond-any', 'bond-any', 'sketcher.tool.bondAny'),
      mkTool('bond-aromatic', 'bond-aromatic', 'sketcher.tool.bondAromatic'),
      mkTool('bond-singledouble', 'bond-singledouble', 'sketcher.tool.bondSingledouble'),
      mkTool('bond-singlearomatic', 'bond-singlearomatic', 'sketcher.tool.bondSinglearomatic'),
      mkTool('bond-doublearomatic', 'bond-doublearomatic', 'sketcher.tool.bondDoublearomatic'),
      mkTool('bond-dative', 'bond-dative', 'sketcher.tool.bondDative'),
      mkTool('bond-hydrogen', 'bond-hydrogen', 'sketcher.tool.bondHydrogen'),
      mkTool('bond-up', 'bond-up', 'sketcher.tool.bondUp'),
      mkTool('bond-down', 'bond-down', 'sketcher.tool.bondDown'),
      mkTool('bond-updown', 'bond-updown', 'sketcher.tool.bondUpdown'),
      mkTool('bond-crossed', 'bond-crossed', 'sketcher.tool.bondCrossed'),
    ] },
    { single: mkTool('chain', 'chain', 'sketcher.tool.chain') },
    { single: mkTool('enhanced-stereo', 'enhanced-stereo', 'sketcher.tool.enhancedStereo') },
    // Charge group — the free-radical toggle is INSIDE this group's flyout (per
    // user request: keep it in the "add charge" tool, not a standalone button).
    // Left-click selects/applies the current tool (defaults to positive charge);
    // right-click opens the sub-level flyout to pick another variant.
    { group: 'charge', defaultItem: 'charge-plus', items: [
      { name: 'charge-plus', icon: ChargePlusIcon, key: 'sketcher.tool.chargePlus' },
      { name: 'charge-minus', icon: ChargeMinusIcon, key: 'sketcher.tool.chargeMinus' },
      { name: 'radical-add', icon: RadicalIcon, key: 'sketcher.tool.addRadical' },
      { name: 'radical-add-2', icon: Radical2Icon, key: 'sketcher.tool.addRadical2' },
    ] },
    { group: 'rgroup', defaultItem: 'rgroup-label', items: [
      mkTool('rgroup-label', 'rgroup-label', 'sketcher.tool.rgroup'),
      mkTool('rgroup-fragment', 'rgroup-fragment', 'sketcher.tool.rgroupFragment'),
      mkTool('rgroup-attpoints', 'rgroup-attpoints', 'sketcher.tool.attachmentPoint'),
    ] },
    { group: 'reaction', defaultItem: 'reaction-arrow', items: [
      mkTool('reaction-plus', 'reaction-plus', 'sketcher.tool.reactionPlus'),
      mkTool('reaction-arrow', 'reaction-arrow-open-angle', 'sketcher.tool.reactionArrow'),
      mkTool('reaction-map', 'reaction-map', 'sketcher.tool.reactionMap'),
    ] },
    { group: 'shapes', defaultItem: 'shape-ellipse', items: [
      mkTool('shape-ellipse', 'shape-ellipse', 'sketcher.tool.shapeEllipse'),
      mkTool('shape-rectangle', 'shape-rectangle', 'sketcher.tool.shapeRectangle'),
      mkTool('shape-line', 'shape-line', 'sketcher.tool.shapeLine'),
    ] },
    { single: mkTool('text', 'text', 'sketcher.tool.text') },
    { single: mkTool('template-lib', 'template-lib', 'sketcher.tool.template') },
    { group: 'fragments', defaultItem: 'template-0', custom: 'fragments', items: [
      mkTool('template-0', 'template-0', 'sketcher.tool.fragments'),
      mkTool('template-1', 'template-1', 'sketcher.tool.fragments'),
      mkTool('template-2', 'template-2', 'sketcher.tool.fragments'),
      mkTool('template-3', 'template-3', 'sketcher.tool.fragments'),
      mkTool('template-4', 'template-4', 'sketcher.tool.fragments'),
      mkTool('template-5', 'template-5', 'sketcher.tool.fragments'),
      mkTool('template-6', 'template-6', 'sketcher.tool.fragments'),
      mkTool('template-7', 'template-7', 'sketcher.tool.fragments'),
    ] },
    { single: mkTool('period-table', 'period-table', 'sketcher.tool.periodicTable') },
  ]
  // Shift+A radial wheel: a curated set of the most-used tools, laid out around
  // the ring. Icons + titles are reused from the toolbox definitions so the wheel
  // stays visually consistent with the left toolbar. Order = 1..N digit shortcuts.
  const radialTools: RadialToolItem[] = useMemo(() => {
    const find = (name: string): ToolItem | undefined => {
      for (const g of TOOL_GROUPS) {
        if ('single' in g) {
          if (g.single.name === name) return g.single
        } else if ('group' in g) {
          const f = g.items.find((it) => it.name === name)
          if (f) return f
        }
      }
      return undefined
    }
    const picks = [
      'chain',            // 1. 链工具
      'text',             // 2. 文字
      'reaction-arrow',   // 3. 反应箭头
      'template-0',       // 4. 苯环
      'template-3',       // 5. 五元环 (Cyclopentane)
      'template-2',       // 6. 六元环 (Cyclohexane)
      'charge-plus',      // 7. 添加正电荷
      'charge-minus',     // 8. 添加负电荷
      'radical-add',      // 9. 添加自由基
    ]
    return picks
      .map((name) => find(name))
      .filter((it): it is ToolItem => !!it)
      .map((it) => ({ id: it.name, icon: it.icon, title: toolTitle(it) }))
  }, [t])
  // Keeps radialItemsRef in sync with the latest items for the keydown handler.
  radialItemsRef.current = radialTools
  const openRadial = useCallback(() => {
    const ptr = lastPointerRef.current
    let x: number
    let y: number
    if (ptr) {
      x = ptr.clientX
      y = ptr.clientY
    } else {
      const r = editorRef.current?.getBoundingClientRect()
      x = r ? r.left + r.width / 2 : window.innerWidth / 2
      y = r ? r.top + r.height / 2 : window.innerHeight / 2
    }
    // Keep the wheel on-screen (radius + hub allowance ≈ 110px).
    const m = 120
    x = Math.max(m, Math.min(window.innerWidth - m, x))
    y = Math.max(m, Math.min(window.innerHeight - m, y))
    radialRef.current = { x, y }
    setRadial({ x, y })
  }, [])
  const closeRadial = useCallback(() => {
    radialRef.current = null
    setRadial(null)
  }, [])
  const selectRadial = useCallback(
    (id: string) => {
      closeRadial()
      activateTool(id)
    },
    [activateTool, closeRadial]
  )
  const handleRadialKey = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        closeRadial()
        return
      }
      if (e.code === 'KeyA' && e.shiftKey) {
        // Ignore repeated Shift+A while the wheel is open; the wheel itself
        // selects the highlighted item when Shift or A is released.
        e.preventDefault()
        e.stopPropagation()
        return
      }
      // Digit shortcuts are matched on `e.code` too so an active IME (which turns
      // `e.key` into 'Process') can't swallow them.
      const digitMatch = e.code.match(/^Digit([1-9])$/)
      if (digitMatch && !e.shiftKey) {
        const idx = Number(digitMatch[1]) - 1
        const items = radialItemsRef.current
        if (idx < items.length) {
          e.preventDefault()
          e.stopPropagation()
          selectRadial(items[idx].id)
          return
        }
      }
      // Any other key closes the menu (and is consumed so it doesn't leak through).
      e.preventDefault()
      e.stopPropagation()
      closeRadial()
    },
    [closeRadial, selectRadial]
  )
  const toolbox = (
    <div className="sketcher-toolbox">
      {TOOL_GROUPS.map((g, i) => {
        if ('sep' in g) {
          return <div key={`sep-${i}`} style={{ height: 1, background: 'var(--border-tertiary)', margin: '4px 2px' }} />
        }
        if ('single' in g) {
          const it = g.single
          return (
            <ToolButton
              key={it.name}
              icon={it.icon}
              title={toolTitle(it)}
              active={activeTool === it.name}
              onClick={() => activateTool(it.name)}
            />
          )
        }
        // Multi-tool group — Ketcher-style collapsed toolbar with a flyout.
        const gid = g.group
        const isActive = g.items.some((it) => it.name === activeTool)
        const primary = g.items.find((it) => it.name === activeTool)
          ?? g.items.find((it) => it.name === g.defaultItem)
          ?? g.items[0]
        // The parent (collapsed) button mirrors the ACTIVE sub-tool's glyph:
        // if a tool from this group is currently active, show its icon;
        // otherwise fall back to the group icon (if any) or the default item.
        const parentIcon =
          g.items.find((it) => it.name === activeTool)?.icon ??
          g.groupIcon ??
          primary.icon
        const open = openGroup === gid
        return (
          <div key={gid} className="tool-group" ref={(el) => { groupRefs.current[gid] = el }}>
            <ToolButton
              icon={parentIcon}
              title={toolTitle(primary)}
              active={isActive || open}
              flyout
              // Left-click: select/applies the current tool for this group
              // (defaults to positive charge). Right-click (below) opens the
              // sub-level flyout to pick a different variant.
              onClick={() => activateTool(primary.name)}
              // Right-click: expand the sub-level flyout to pick a variant.
              onContextMenu={(e) => {
                e.preventDefault()
                setOpenGroup((prev) => (prev === gid ? null : gid))
              }}
            />
            {open && (
              isMobile ? (
                <PortalFlyout anchor={groupRefs.current[gid]} onClose={() => setOpenGroup(null)}>
                  {g.custom === 'fragments' ? (
                    <TemplateFlyout
                      activeId={activeTool}
                      onActivate={(id) => { activateTool(id); setOpenGroup(null) }}
                    />
                  ) : (
                    <div className="tool-group-popup">
                      {g.items.map((it, idx) => (
                        <Fragment key={it.name}>
                          {g.dividersAfter?.includes(idx - 1) && <div className="tool-group-div" />}
                          <ToolButton
                            icon={it.icon}
                            title={toolTitle(it)}
                            active={activeTool === it.name}
                            onClick={() => { activateTool(it.name); setOpenGroup(null) }}
                          />
                        </Fragment>
                      ))}
                    </div>
                  )}
                </PortalFlyout>
              ) : (
                g.custom === 'fragments' ? (
                  <TemplateFlyout
                    activeId={activeTool}
                    onActivate={(id) => { activateTool(id); setOpenGroup(null) }}
                  />
                ) : (
                  <div className="tool-group-popup">
                    {g.items.map((it, idx) => (
                      <Fragment key={it.name}>
                        {g.dividersAfter?.includes(idx - 1) && <div className="tool-group-div" />}
                        <ToolButton
                          icon={it.icon}
                          title={toolTitle(it)}
                          active={activeTool === it.name}
                          onClick={() => { activateTool(it.name); setOpenGroup(null) }}
                        />
                      </Fragment>
                    ))}
                  </div>
                )
              )
            )}
          </div>
        )
      })}
    </div>
  )

  // --- Right panel: molecule info + selected-atom properties ----------------
  // Right panel mirrors Canvas: a draggable vertical split (PanelSplit) with the
  // Outliner (ONE row per MOLECULE / fragment) on top and Properties (whole
  // structure summary + selected-atom label editor) on the bottom — same
  // .panel-section structure. Clicking a molecule row selects the whole
  // fragment in the canvas (mirrors the Space select-molecule shortcut).
  const selectMolecule = (fid: number) => {
    const k = ketcherRef.current
    if (!k) return
    try {
      const mol = readStruct(k)
      if (!mol) return
      const frag = readFragmentIds(mol, fid)
      if (!frag) return
      const edObj = k.editor as unknown as { selection?: (s?: unknown) => unknown }
      const selCall = edObj.selection as ((s?: unknown) => unknown) | undefined
      if (!selCall) return
      const cur = selCall.call(edObj) as unknown
      const curAtoms = extractIds(cur, 'atoms')
      const curBonds = extractIds(cur, 'bonds')
      const isSelected =
        frag.atoms.length > 0 &&
        sameIdSet(curAtoms, frag.atoms) &&
        sameIdSet(curBonds, frag.bonds)
      selCall.call(
        edObj,
        isSelected ? { atoms: [], bonds: [] } : { atoms: frag.atoms, bonds: frag.bonds }
      )
      if (isSelected) {
        setSelectedMoleculeId(null)
      } else {
        setSelectedMoleculeId(fid)
        setSelectedAtomId(null)
        selectedAtomIdRef.current = null
        setSelectedAtomInfo(null)
      }
      useConsoleStore.getState().log(
        isSelected
          ? `[Sketcher] Deselect molecule, fragment #${fid}`
          : `[Sketcher] Select molecule, fragment #${fid}: ${frag.atoms.length} atoms / ${frag.bonds.length} bonds`
      )
    } catch (err) {
      console.warn('[ChemThisTry][Sketcher] select-molecule failed', err)
      useConsoleStore
        .getState()
        .log(`[Sketcher] ✗ Select molecule failed: ${(err as Error)?.message ?? err}`)
    }
  }

  // Truly delete a fragment (molecule) from the Ketcher structure. This mirrors
  // the Delete-key path exactly: force-select the whole fragment, then drive
  // Ketcher's canonical delete via the internal `deleteSelectedStructure` event
  // (which runs it through history + renderersContainer.update). The delete is
  // undoable through Ketcher's own history; the canvas molecule is removed for
  // real (unlike the eye/lock buttons, which are local-visual only).
  const deleteFragment = (fid: number) => {
    const k = ketcherRef.current
    if (!k) return
    const ed = k.editor as unknown as {
      render?: { ctab?: unknown }
      update?: (action: unknown, ignoreHistory?: boolean) => void
      selection?: (s?: unknown) => unknown
      focusCliparea?: () => void
    }
    try {
      const mol = readStruct(k)
      if (!mol) return
      const frag = readFragmentIds(mol, fid)
      if (!frag || frag.atoms.length === 0) return
      const restruct = ed.render?.ctab
      if (!restruct || typeof ed.update !== 'function') {
        console.warn('[CTT-Sketcher] deleteFragment: editor has no render.ctab / update')
        return
      }
      // Use Ketcher's OWN, officially-supported delete path — the exact one its
      // menu "Delete" button and every edit-mode use (ketcher-react cjs:28670 /
      // 27990). Build the deletion Action from the fragment's atoms+bonds and
      // apply it through `editor.update`. This drives the standard
      // render + history + changeEvent pipeline. It deliberately does NOT go
      // through the internal `deleteSelectedStructure` Subscription, whose
      // handler additionally fires `selectEntities.dispatch` + `clearTransientViews`
      // and was surfacing an async `Cannot read properties of undefined (reading
      // 'focus')` error in our standalone (toolbar-hidden) mount.
      const action = (KetcherCore as unknown as {
        fromFragmentDeletion: (
          restruct: unknown,
          sel: { atoms: number[]; bonds: number[] },
        ) => unknown
      }).fromFragmentDeletion(restruct, { atoms: frag.atoms, bonds: frag.bonds })
      ed.update(action)
      ed.selection?.(null)
      ed.focusCliparea?.()
      setSelectedMoleculeId(null)
      setSelectedAtomId(null)
      selectedAtomIdRef.current = null
      setSelectedAtomInfo(null)
      // Drop any local visual flags tied to this fragment id.
      setLocalVisible((prev) => { const n = { ...prev }; delete n[fid]; return n })
      setLocalLocked((prev) => { const n = { ...prev }; delete n[fid]; return n })
      useConsoleStore.getState().log(`[Sketcher] Deleted fragment #${fid}`)
      // The change event also recomputes, but call directly so the Outliner
      // updates immediately even if the event is momentarily coalesced.
      recomputeMolInfo()
    } catch (err) {
      console.warn('[ChemThisTry][Sketcher] delete-fragment failed', err)
      useConsoleStore
        .getState()
        .log(`[Sketcher] ✗ Delete fragment failed: ${(err as Error)?.message ?? err}`)
    }
  }

  const outliner = (
    <div className="panel-section">
      <div className="panel-section-head">{t('sketcher.outliner')}</div>
      <div className="panel-section-body scroll">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          {outline.molecules.length === 0 && (
            <div style={{ fontSize: 12, opacity: 0.6 }}>{t('sketcher.noMolecules')}</div>
          )}
          {outline.molecules.map((m) => {
            const visible = localVisible[m.id] !== false
            const locked = localLocked[m.id] === true
            const selected = selectedMoleculeId === m.id
            return (
              <div
                key={m.id}
                className={`layer-row${selected ? ' active' : ''}`}
                style={{
                  paddingLeft: 8,
                  opacity: visible ? 1 : 0.45,
                  cursor: locked ? 'default' : 'pointer',
                }}
                onClick={() => {
                  if (!locked) selectMolecule(m.id)
                }}
                title={t('sketcher.selectedMolecule')}
                onDragOver={(e) => {
                  if (dragIdRef.current != null && dragIdRef.current !== m.id) {
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  const from = dragIdRef.current
                  if (from != null && from !== m.id) reorderMolecules(from, m.id)
                  dragIdRef.current = null
                }}
              >
                <span
                  className="drag-handle"
                  title={t('canvas.dragToReorder')}
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', String(m.id))
                    dragIdRef.current = m.id
                    // Use the whole row as the drag image, not just the icon.
                    const row = (e.currentTarget as HTMLElement).closest('.layer-row') as HTMLElement | null
                    if (row) e.dataTransfer.setDragImage(row, 12, 12)
                  }}
                  onDragEnd={() => {
                    dragIdRef.current = null
                  }}
                >
                  <GripVertical size={14} />
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  title={visible ? t('canvas.visible') : t('canvas.hidden')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setLocalVisible((prev) => ({ ...prev, [m.id]: prev[m.id] === false ? true : false }))
                  }}
                >
                  {visible ? <Eye size={14} /> : <EyeOff size={14} />}
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title={locked ? t('canvas.locked') : t('canvas.unlocked')}
                  onClick={(e) => {
                    e.stopPropagation()
                    setLocalLocked((prev) => ({ ...prev, [m.id]: prev[m.id] !== true }))
                  }}
                >
                  {locked ? <Lock size={14} /> : <Unlock size={14} />}
                </button>
                <span
                  className="layer-name"
                  style={{ textDecoration: visible ? 'none' : 'line-through' }}
                  title={t('sketcher.selectedMolecule')}
                >
                  {m.index}. {m.formula || '—'}
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  title={t('canvas.delete')}
                  onClick={(e) => {
                    e.stopPropagation()
                    deleteFragment(m.id)
                  }}
                >
                  <X size={14} />
                </button>
              </div>
            )
          })}
        </div>
      </div>
    </div>
  )

  const selectedFragMol = selectedMoleculeId != null
    ? outline.molecules.find((m) => m.id === selectedMoleculeId)
    : undefined
  // The summary shows the SELECTED object: a single atom if one is selected,
  // else the selected molecule, else the whole structure.
  const displayInfo: MolInfo = selectedFragMol
    ? {
        formula: selectedFragMol.formula,
        mass: selectedFragMol.mass,
        atomCount: selectedFragMol.atomCount,
        bondCount: selectedFragMol.bondCount,
        charge: selectedFragMol.charge,
      }
    : molInfo
  const scopeLabel =
    selectedAtomId != null && selectedAtomInfo
      ? `${t('sketcher.selectedAtom')} #${selectedAtomId}`
      : selectedFragMol
        ? `${t('sketcher.selectedMolecule')} #${selectedFragMol.id}`
        : t('sketcher.wholeStructure')

  const properties = (
    <div className="panel-section">
      <div className="panel-section-head">{t('sketcher.properties')}</div>
      <div className="panel-section-body scroll">
        <div style={{ fontSize: 11, opacity: 0.6, marginBottom: 8 }}>{scopeLabel}</div>
        {selectedAtomId != null && selectedAtomInfo ? (
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', rowGap: 4, columnGap: 12 }}>
            <span style={{ opacity: 0.7 }}>{t('sketcher.element')}</span>
            <span>{selectedAtomInfo.label}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.mass')}</span>
            <span>{selectedAtomInfo.mass ? selectedAtomInfo.mass.toFixed(3) : '—'}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.charge')}</span>
            <span>{selectedAtomInfo.charge ? String(selectedAtomInfo.charge) : '0'}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.radical')}</span>
            <span>{selectedAtomInfo.radical ? String(selectedAtomInfo.radical) : '—'}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.implicitHydrogen')}</span>
            <span>{selectedAtomInfo.implicitH}</span>
          </div>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', rowGap: 4, columnGap: 12 }}>
            <span style={{ opacity: 0.7 }}>{t('sketcher.formula')}</span>
            <span>{displayInfo.formula || '—'}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.molecularWeight')}</span>
            <span>{displayInfo.mass ? displayInfo.mass.toFixed(3) : '—'}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.atoms')}</span>
            <span>{displayInfo.atomCount}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.bonds')}</span>
            <span>{displayInfo.bondCount}</span>
            <span style={{ opacity: 0.7 }}>{t('sketcher.charge')}</span>
            <span>{displayInfo.charge ? String(displayInfo.charge) : '0'}</span>
          </div>
        )}
        {selectedAtomId != null && (
          <div style={{ marginTop: 10, borderTop: '0.5px solid var(--border-tertiary)', paddingTop: 8 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
              <span style={{ fontWeight: 600, fontSize: 12 }}>{t('sketcher.atomProps')}</span>
              <button
                className="icon-btn"
                onClick={() => { setSelectedAtomId(null); selectedAtomIdRef.current = null; setSelectedAtomInfo(null) }}
                style={{ fontSize: 12, padding: '0 4px' }}
              >✕</button>
            </div>
            <div style={{ fontSize: 12, opacity: 0.7, marginBottom: 6 }}>{t('sketcher.selectSingleAtom')}</div>
            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
              <span>{t('sketcher.label')}</span>
              <input
                value={atomLabelInput}
                onChange={(e) => setAtomLabelInput(e.target.value)}
                style={{ width: 120 }}
                placeholder="C"
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 6 }}>
              <button onClick={() => setAtomLabel(selectedAtomId, atomLabelInput)}>{t('sketcher.apply')}</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )

  const panel = <PanelSplit top={outliner} bottom={properties} />

  // --- Ketcher TopToolbar mirror: small render helpers -----------------------
  // `KBtn` renders a Ketcher icon inside our standard icon button so the mirror
  // is pixel-identical to Ketcher's own toolbar. `TSep` is a 1px vertical
  // divider matching the native toolbar's group separators. When a button has a
  // real shortcut, it is appended to the tooltip so the label advertises it
  // (shown as "Cmd/Ctrl" so the label is correct on every OS).
  const KBtn = (name: IconName, title: string, onClick: () => void, testId?: string, shortcut?: string) => (
    <button
      type="button"
      className="icon-btn"
      title={shortcut ? `${title} (${shortcut})` : title}
      aria-label={shortcut ? `${title} (${shortcut})` : title}
      data-testid={testId}
      onClick={onClick}
      style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28 }}
    >
      <Icon name={name} title={title} />
    </button>
  )
  const TSep = () => (
    <span style={{ width: 1, height: 18, background: 'var(--border-tertiary)', margin: '0 4px' }} />
  )

  const toolbar = (
    <div className="sketcher-topbar">
      <span className="module-label">{t('sketcher.title')} (Ketcher)</span>
      <span style={{ width: 1, height: 18, background: 'var(--border-tertiary)', margin: '0 4px' }} />
      {/* --- Ketcher TopToolbar mirror (real icon names + real actions) -------- */}
      {KBtn('clear', t('sketcher.tool.clearCanvas'), onClear, 'ctt-clear')}
      {KBtn('save', t('sketcher.tool.save'), () => onSave(), 'ctt-save', formatShortcut({ mod: true, key: 'S' }))}
      <div ref={copyMenuRef} style={{ position: 'relative', display: 'inline-flex' }}>
        <button
          type="button"
          className="icon-btn"
          title={`${t('sketcher.tool.copy')} (${formatShortcut({ mod: true, key: 'C' })})`}
          aria-label={`${t('sketcher.tool.copy')} (${formatShortcut({ mod: true, key: 'C' })})`}
          data-testid="ctt-copy"
          aria-haspopup="menu"
          aria-expanded={copyOpen}
          onClick={() => setCopyOpen((o) => !o)}
          style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28 }}
        >
          <Icon name="copy" title={t('sketcher.tool.copy')} />
          <ChevronDown size={11} strokeWidth={2} aria-hidden style={{ marginLeft: 1, flex: '0 0 auto' }} />
        </button>
        {copyOpen && (
          <div className="tb-copy-menu" role="menu">
            <button type="button" role="menuitem" onClick={onCopyMol}>MOL</button>
            <button type="button" role="menuitem" onClick={onCopyKet}>KET</button>
            <button type="button" role="menuitem" onClick={onCopyImage}>PNG</button>
          </div>
        )}
      </div>
      {KBtn('cut', t('sketcher.tool.cut'), () => proxyClick('cut-button'), 'ctt-cut', formatShortcut({ mod: true, key: 'X' }))}
      {KBtn('paste', t('sketcher.tool.paste'), () => onPaste(), 'ctt-paste', formatShortcut({ mod: true, key: 'V' }))}
      <TSep />
      {KBtn('undo', t('sketcher.tool.undo'), onUndo, 'ctt-undo', formatShortcut({ mod: true, key: 'Z' }))}
      {KBtn('redo', t('sketcher.tool.redo'), onRedo, 'ctt-redo', formatShortcut({ mod: true, shift: true, key: 'Z' }))}
      <TSep />
      {KBtn('arom', t('sketcher.tool.aromatize'), () => runTransform('aromatize'), 'ctt-arom')}
      {KBtn('dearom', t('sketcher.tool.dearomatize'), () => runTransform('dearomatize'), 'ctt-dearom')}
      {KBtn('layout', t('sketcher.tool.layout'), onLayout, 'ctt-layout')}
      {KBtn('clean', t('sketcher.tool.cleanUp'), () => runTransform('clean'), 'ctt-clean')}
      {KBtn('cip', t('sketcher.tool.cip'), () => runTransform('calculateCip'), 'ctt-cip')}
      {KBtn('check', t('sketcher.tool.check'), () => runCheck(), 'ctt-check')}
      {KBtn('analyse', t('sketcher.tool.calculatedValues'), () => runAnalyse(), 'ctt-calc-values')}
      {KBtn('explicit-hydrogens', t('sketcher.tool.explicitHydrogens'), () => runToggleExplicitHydrogens(), 'ctt-explicit-h')}
      <TSep />
      {KBtn('help', t('sketcher.tool.help'), () => proxyClick('help-button'), 'ctt-help')}
      <input
        value={smiles}
        onChange={(e) => setSmiles(e.target.value)}
        placeholder={t('sketcher.pasteSmiles')}
        style={{ width: 160 }}
      />
      <button
        type="button"
        className="icon-btn"
        onClick={onLoadSmiles}
        title={t('sketcher.load')}
        aria-label={t('sketcher.load')}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28 }}
      >
        <FileInput size={16} />
      </button>
      <TSep />
      <button
        type="button"
        className="icon-btn"
        onClick={onImportClick}
        title={t('sketcher.import')}
        aria-label={t('sketcher.import')}
        style={{ display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 28, height: 28 }}
      >
        <FolderOpen size={16} />
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept=".cdx,.cdxml,.mol,.sdf,.smi,.smiles,.rxn,.inchi,.ket,.cml,.txt"
        style={{ display: 'none' }}
        onChange={onImportFile}
      />
      <div className="fill" />
      <ExportButton
        title={t('sketcher.export')}
        items={[
          { key: 'png', label: 'PNG' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'svg', label: 'SVG' }]),
          { key: 'pdf', label: 'PDF' },
          ...(IS_WEB_BUILD ? [] : [{ key: 'eps', label: 'EPS' }]),
          { key: 'ppt', label: '→ PPT' },
          { key: 'articler', label: '→ Articler' },
          { key: 'moleculer', label: t('sketcher.toMoleculer') },
          { key: 'canvas', label: t('sketcher.toCanvas') },
        ]}
        onSelect={(k) => {
          if (k === 'png') onExportPNG()
          else if (k === 'ppt') onExportPptx()
          else if (k === 'articler') void onExportArticler()
          else if (k === 'canvas') onExport()
          else if (k === 'moleculer') onExport3D()
          else if (k) onExportFile(k as any)
        }}
      />
    </div>
  )

  const onKeyDown = useCallback((e: React.KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'e') {
      e.preventDefault()
      onExportPNG()
    }
  }, [])

  // Read Ketcher's persisted settings so the panel opens reflecting the user's
  // current configuration. Re-reads whenever the modal opens.
  // Preference order:
  //   1. The doc-level `sketcherSettings` (survives a project save/open).
  //   2. Ketcher's own localStorage key (global preference, next mount).
  const savedSettings = useMemo<Record<string, unknown> | null>(() => {
    if (!settingsOpen) return null
    try {
      const docSettings = useProjectStore.getState().docs[docId]?.sketcherSettings
      if (docSettings && typeof docSettings === 'object') {
        return docSettings as Record<string, unknown>
      }
    } catch {
      /* fall through to localStorage */
    }
    try {
      const raw = localStorage.getItem(
        (KetcherCore as unknown as { KETCHER_SAVED_OPTIONS_KEY: string }).KETCHER_SAVED_OPTIONS_KEY
      )
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : null
    } catch {
      return null
    }
  }, [settingsOpen, docId])

  // NOTE: the "Show hydrogen labels" element check (carbon vs heteroatom) is
  // repaired at the ketcher level by the `ensureReAtomLabelPatch` shim installed
  // during init — the display toggle is therefore authoritative for implicit-H
  // text labels. Explicit-H atoms (real circles, toggled via the Explicit
  // Hydrogens toolbar button) are part of the structure and are intentionally
  // NOT touched when the user changes the display setting.

  // Apply handler for the custom Settings panel.
  // `editor.options(obj)` is the ONLY apply path that fully re-applies every
  // setting: it recreates the Raphael renderer, which runs defaultOptions() →
  // getOptionsWithConvertedUnits() (so fonts, bond thickness with units, bond
  // length/scale all convert correctly). ketcher.setSettings() only forwards a
  // 4-key whitelist via editor.setOptions() (a shallow updateOptions merge that
  // does NOT re-convert units), so it cannot cover the full schema.
  // The recreation preserves the molecule + zoom but may reset the PAN, so we
  // capture the current view first and restore it afterwards (mirrors the
  // existing applySavedView logic).
  const handleApplySettings = useCallback(
    async (settings: Record<string, unknown>) => {
      const k = ketcherRef.current
      if (!k) {
        setSettingsOpen(false)
        return
      }
      let preZoom: number | null = null
      let preVB: any = null
      const controller = getZoomController(k)
      if (controller) {
        try {
          preZoom = controller.zoom?.() ?? null
          preVB = controller.render?.viewBox ?? null
        } catch {
          /* non-fatal */
        }
      }
      // Persist to Ketcher's own localStorage key so the next mount loads it.
      try {
        localStorage.setItem(
          (KetcherCore as unknown as { KETCHER_SAVED_OPTIONS_KEY: string }).KETCHER_SAVED_OPTIONS_KEY,
          JSON.stringify(settings)
        )
      } catch {
        /* non-fatal */
      }
      // Persist to the doc so the settings survive a project save/open (the
      // doc travels inside the .ctt; localStorage does not).
      try {
        useProjectStore.getState().setSketcherSettings(docId, settings)
      } catch {
        /* non-fatal */
      }
      // Apply (recreates renderer with full unit conversion).
      const ed = getEditor(k)
      // --- diagnostics: surface the runtime shape so a silent no-op is visible ---
      // eslint-disable-next-line no-console
      console.info(
        '[CTT-Sketcher] applySettings: editor=',
        ed && ed.constructor && ed.constructor.name,
        '| has options()?',
        typeof (ed && (ed as any).options) === 'function',
        '| has setOptions()?',
        typeof (ed && (ed as any).setOptions) === 'function'
      )
      // Ketcher hardcodes `options.font = '30px Arial'` in its defaultOptions,
      // and buildLabel applies that string as an inline CSS `font` shorthand on
      // every atom label. Because the shorthand bakes in a size (30px), it
      // overrides the `font-size` SVG attribute (fontszInPx / fontszsubInPx) via
      // CSS precedence — so changing the font / sub-font size had NO visual effect.
      // Fix: pass a family-only `font` shorthand (no size). Raphael then leaves
      // `style.fontSize` to the `font-size` attribute, which ketcher derives from
      // fontsz / fontszsub. Verified against real Raphael: family-only font +
      // font-size:N => effective size N (main AND subscript independently).
      const applyOpts = { ...settings, font: 'Arial' }
      const applyViaRecreate = ed && typeof (ed as any).options === 'function'
      try {
        if (applyViaRecreate) {
          ;(ed as any).options(applyOpts)
        } else if (ed && typeof (ed as any).setOptions === 'function') {
          // Fallback: shallow merge — unit-bearing keys (fontsz→fontszInPx, …)
          // will NOT be recomputed, but at least raw keys land in render.options.
          ;(ed as any).setOptions(JSON.stringify(applyOpts))
        } else {
          // eslint-disable-next-line no-console
          console.error('[CTT-Sketcher] applySettings: no usable apply path on editor')
          setSettingsOpen(false)
          return
        }
      } catch (e) {
        // eslint-disable-next-line no-console
        console.error('[CTT-Sketcher] applySettings failed', e)
        setSettingsOpen(false)
        return
      }
      // --- diagnostics: confirm the settings actually landed in render.options ---
      try {
        const resolved = (ed as any).options && (ed as any).options()
        if (resolved) {
          // eslint-disable-next-line no-console
          console.info('[CTT-Sketcher] applySettings resolved:', {
            fontsz: resolved.fontsz,
            fontszInPx: resolved.fontszInPx,
            fontszsubInPx: resolved.fontszsubInPx,
            showHydrogenLabels: resolved.showHydrogenLabels,
            reactionComponentMarginSize: resolved.reactionComponentMarginSize,
            bondThicknessInPx: resolved.bondThicknessInPx,
          })
        }
      } catch {
        /* non-fatal */
      }
      // Restore the captured view. `editor.options()` rebuilds the renderer and
      // its internal `setMolecule` re-fits/re-centers the viewport (it only
      // re-applies the *zoom* level, never the pan). So after applying we must
      // re-assert the exact pre-apply viewBox. Ketcher may defer its own
      // re-center to a microtask / rAF, so we re-assert on several ticks to
      // guarantee ours wins.
      const restoreView = () => {
        try {
          const c2 = getZoomController(k)
          if (!c2 || !c2.render) return
          // Sync the zoom readout/level first; this recenters, so the exact
          // captured pan is re-applied afterwards via setViewBox.
          if (preZoom != null && typeof c2.zoom === 'function') c2.zoom(preZoom)
          if (preVB && typeof c2.render.setViewBox === 'function') {
            c2.render.setViewBox({
              minX: preVB.minX,
              minY: preVB.minY,
              width: preVB.width,
              height: preVB.height,
            })
            c2.render.update()
          }
          setZoomPct(Math.round((c2.zoom?.() ?? 1) * 100))
        } catch {
          /* non-fatal */
        }
      }
      restoreView()
      queueMicrotask(restoreView)
      requestAnimationFrame(restoreView)
      setTimeout(restoreView, 0)
      setTimeout(restoreView, 60)
    },
    []
  )

  return (
    <>
      {/* Shift+A radial tool wheel — portaled to <body> so it floats above the
          canvas at the cursor and isn't clipped by overflow:hidden ancestors. */}
      {radial &&
        createPortal(
          <RadialToolMenu
            items={radialTools}
            x={radial.x}
            y={radial.y}
            onSelect={selectRadial}
            onClose={closeRadial}
          />,
          document.body
        )}
      <ViewerFrame toolbar={toolbar} toolbox={toolbox} panel={panel} region="sketcher">
      <div
        ref={hostRef}
        className="sketcher-host"
        tabIndex={0}
        onKeyDown={onKeyDown}
        style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', outline: 'none', position: 'relative' }}
      >
        <div
          ref={viewportRef}
          className="fill sketcher-canvas"
          style={{
            minHeight: 0,
            overflow: 'hidden',
            position: 'relative',
          }}
        >
          {/* Live cursor coordinate read-out, pinned to the top-left of the
              drawing area — same `.coord-readout` pill as Canvas / GraphViewer /
              Moleculer. Values are Ketcher model coordinates (the space atoms
              are placed in). */}
          <span ref={coordRef} className="coord-readout">
            X —  Y —
          </span>
          {runtimeError && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                padding: 20,
                color: 'var(--danger)',
                fontSize: 13,
                overflow: 'auto',
                background: '#fff',
                zIndex: 2,
              }}
            >
              <strong>{t('sketcher.ketcherError')}</strong>
              <pre style={{ whiteSpace: 'pre-wrap', marginTop: 8 }}>{runtimeError}</pre>
            </div>
          )}
          {showEditor && status === 'loading' && (
            <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--text-tertiary)',
                fontSize: 13,
                zIndex: 1,
              }}
            >
              {t('sketcher.loading')}
            </div>
          )}
          {showEditor && editorMounted && (
            <div ref={editorRef} style={{ position: 'absolute', inset: 0 }}>
              <Editor
                disableMacromoleculesEditor
                staticResourcesUrl="/"
                errorHandler={(message: string) => console.error('[Ketcher]', message)}
                structServiceProvider={providerRef.current!}
                onInit={handleInit}
                buttons={{ miew: { hidden: true } }}
              />
            </div>
          )}
        </div>

        {/* Bottom status bar (inside the main column so it's flanked by the left
            toolbox and right panel). Mirrors Canvas's ViewerStatusBar. */}
        <ViewerStatusBar
          left={
            <>
              <button
                title={t('sketcher.tool.settings')}
                onClick={() => setSettingsOpen(true)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 20,
                  padding: '0 8px',
                  fontSize: 12,
                  fontWeight: 600,
                  color: settingsOpen ? 'var(--accent)' : 'var(--text-secondary)',
                  background: settingsOpen ? 'var(--bg-primary)' : 'transparent',
                  border: `0.5px solid ${settingsOpen ? 'var(--accent)' : 'var(--border-tertiary)'}`,
                  borderRadius: 6,
                  cursor: 'pointer',
                }}
              >
                <Settings size={14} />
                {t('sketcher.tool.settings')}
              </button>
              <ExtraInfoButton width={420}>
                <StructuresSmiles ketcherRef={ketcherRef} />
              </ExtraInfoButton>
              {selectedAtomId != null && (
                <span style={{ opacity: 0.8 }}>{t('sketcher.selectedAtom')}: #{selectedAtomId}</span>
              )}
            </>
          }
          zoomPct={zoomPct}
          onZoomOut={onZoomOut}
          onZoomIn={onZoomIn}
          onReset={onZoomReset}
          onFit={onZoomFit}
        />

      </div>
      {modal}
      {checkOpen && (
        <div
          onClick={() => setCheckOpen(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 1000,
            background: 'rgba(0,0,0,0.35)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 420, maxWidth: '90vw', maxHeight: '80vh', overflow: 'auto',
              background: '#fff', borderRadius: 10, boxShadow: '0 8px 30px rgba(0,0,0,0.25)',
              fontFamily: 'Arial, sans-serif', color: '#222',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid #eee' }}>
              <strong style={{ fontSize: 15 }}>{t('sketcher.tool.checkStructure')}</strong>
              <button onClick={() => setCheckOpen(false)} style={{ border: 'none', background: 'transparent', fontSize: 20, lineHeight: 1, cursor: 'pointer', color: '#888' }}>×</button>
            </div>
            <div style={{ padding: 16, fontSize: 13, lineHeight: 1.6 }}>
              {checkLoading ? (
                <div style={{ color: '#666' }}>{t('sketcher.check.checking')}</div>
              ) : checkData?.error ? (
                <div style={{ color: '#c0392b' }}>{t('sketcher.check.failed')}：{checkData.error}</div>
              ) : checkData && Object.keys(checkData.result).length === 0 ? (
                <div style={{ color: '#1e8e3e', fontWeight: 600 }}>{t('sketcher.check.noIssues')}</div>
              ) : checkData ? (
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {Object.entries(checkData.result).map(([group, msgs]) => (
                    <li key={group} style={{ marginBottom: 8 }}>
                      <strong>{group}</strong>
                      <ul style={{ marginTop: 2, paddingLeft: 18 }}>
                        {(Array.isArray(msgs) ? msgs : [msgs]).map((m, i) => (
                          <li key={i} style={{ color: '#c0392b' }}>{m}</li>
                        ))}
                      </ul>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </div>
        </div>
      )}
      {calcOpen && (
        <div
          onClick={() => setCalcOpen(false)}
          style={{
            position: 'fixed', inset: 0, zIndex: 1000,
            background: 'rgba(0,0,0,0.35)',
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              width: 380, maxWidth: '90vw', background: '#fff', borderRadius: 10,
              boxShadow: '0 8px 30px rgba(0,0,0,0.25)', fontFamily: 'Arial, sans-serif', color: '#222',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid #eee' }}>
              <strong style={{ fontSize: 15 }}>{t('sketcher.tool.calculatedValues')}</strong>
              <button onClick={() => setCalcOpen(false)} style={{ border: 'none', background: 'transparent', fontSize: 20, lineHeight: 1, cursor: 'pointer', color: '#888' }}>×</button>
            </div>
            <div style={{ padding: 16, fontSize: 13, lineHeight: 1.7, overflowX: 'auto' }}>
              {calcLoading ? (
                <div style={{ color: '#666' }}>{t('sketcher.calc.calculating')}</div>
              ) : calcData?.error ? (
                <div style={{ color: '#c0392b' }}>{t('sketcher.calc.failed')}：{calcData.error}</div>
              ) : calcData && Object.keys(calcData.values).length === 0 ? (
                <div style={{ color: '#666' }}>{t('sketcher.calc.noResults')}</div>
              ) : calcData ? (
                (() => {
                  const labels: Record<string, string> = {
                    'molecular-weight': t('sketcher.molecularWeight'),
                    'most-abundant-mass': t('sketcher.mostAbundantMass'),
                    'monoisotopic-mass': t('sketcher.monoisotopicMass'),
                    gross: t('sketcher.grossFormula'),
                    'mass-composition': t('sketcher.massComposition'),
                  }
                  const renderCalcValue = (key: string, val: string) => {
                    if (key === 'mass-composition') {
                      // Indigo returns e.g. "C 92.26 H 7.74" — element/percentage pairs
                      // separated by spaces. Put each element on its own line.
                      const tokens = val.trim().split(/\s+/)
                      const lines: string[] = []
                      for (let i = 0; i + 1 < tokens.length; i += 2) {
                        lines.push(`${tokens[i]} ${tokens[i + 1]}`)
                      }
                      if (tokens.length % 2 === 1) lines.push(tokens[tokens.length - 1])
                      return lines.map((line, i) => (
                        <div key={i} style={{ whiteSpace: 'nowrap' }}>{line}</div>
                      ))
                    }
                    return <span style={{ whiteSpace: 'nowrap' }}>{val}</span>
                  }
                  return (
                    <table style={{ width: '100%', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
                      <tbody>
                        {Object.entries(calcData.values).map(([key, val]) => (
                          <tr key={key} style={{ borderBottom: '1px solid #f2f2f2' }}>
                            <td
                              style={{
                                padding: '6px 4px',
                                color: '#666',
                                width: '55%',
                                verticalAlign: 'top',
                                wordBreak: 'break-word',
                              }}
                            >
                              {labels[key] ?? key}
                            </td>
                            <td
                              style={{
                                padding: '6px 4px',
                                textAlign: 'right',
                                fontFamily: 'monospace',
                                verticalAlign: 'top',
                              }}
                            >
                              {renderCalcValue(key, String(val))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )
                })()
              ) : null}
            </div>
          </div>
        </div>
      )}
    </ViewerFrame>
    {/*
      Body-level `.Ketcher-root` host (created in a useEffect above and prepended as the
      FIRST such node). Ketcher portals its dialogs here, so position:fixed dialogs always
      anchor to the viewport regardless of any transformed/clipped ancestor in the app tree.
    */}
    {ketcherRootHost && createPortal(<div className="Ketcher-root" />, ketcherRootHost)}
    <SketcherSettings
      open={settingsOpen}
      initialSettings={savedSettings}
      styleMode={styleMode}
      onStyleChange={onStyleChange}
      onApply={handleApplySettings}
      onClose={() => setSettingsOpen(false)}
    />
  </>
  )
}
