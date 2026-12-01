/**
 * Articler page mode — automatic pagination (#1109).
 *
 * ## Approach: continuous editable flow + paged underlay (Word-Online style)
 * The page editor keeps ONE continuous, editable ProseMirror flow (typing,
 * the caret and IME composition are never disturbed). Pagination is visual:
 *
 *   • an underlay paints one "paper" rectangle per page behind the flow;
 *   • blocks that would cross the page bottom are pushed to the next page
 *     with a computed `margin-top` (the "seam"), so text never sits in the
 *     gap between two sheets;
 *   • the container height is `pages × pageH + (pages−1) × gap` — typing at
 *     the bottom of a full page adds a NEW sheet instead of stretching the
 *     current one (the user-visible bug).
 *
 * Block-granular (a paragraph never splits mid-line like Word does); a block
 * taller than a whole page is allowed to overflow across the seam. Manual
 * breaks (`---` horizontal rules, `pageBreakOnHr`) force a page break AFTER
 * them. Multi-column pages skip auto-pagination entirely (CSS columns make
 * per-block flow measurement meaningless).
 *
 * Coordinates: all measurements are taken relative to the prose element
 * (`position: relative`), whose top coincides with the first page's content
 * top (the container's padding-top). Page k's content area in prose
 * coordinates is therefore `[k × (pageH+gap), k × (pageH+gap) + contentH]`.
 */

/** Geometry of one page, in CSS px (pre-zoom logical units). */
export interface PageGeo {
  /** Usable height per page: pageH − padTop − padBottom. */
  contentH: number
  /** Full paper height (incl. vertical padding). */
  pageH: number
  /** Visual gap between consecutive sheets. */
  gap: number
}

/** A block's seam-free geometry, measured relative to the prose element. */
export interface BlockMeasure {
  /** offsetTop (px, prose-relative). */
  top: number
  /** offsetHeight (px, margins excluded). */
  h: number
  /** Computed margin-top (px) — feeds the seam compensation, see below. */
  mt: number
  /** Computed margin-bottom (px) — feeds the seam compensation, see below. */
  mb: number
}

export interface AutoSeam {
  /** Index of the block that starts a new page. */
  index: number
  /**
   * Height of the margin-neutral seam spacer inserted before the block, so
   * the block lands on the next page's content top.
   */
  margin: number
}

export interface PageLayout {
  seams: AutoSeam[]
  /** Index of the first block of every page (page 0 first). */
  pageStarts: number[]
  pages: number
  /**
   * Pages whose bottom gap is SPANNED by an oversized block (taller than a
   * whole page). The underlay extends those sheets' paper across the grey
   * gap so the overflowing content never floats on the background.
   */
  overflowPages: number[]
}

/**
 * Pure pagination core. `forcedAfter` lists block indices that force a page
 * break AFTER them (manual `---` breaks); those blocks are never auto-seamed
 * and never count as overflowing.
 *
 * Seam margin derivation: with the flow temporarily seam-free, a block at
 * prose-relative `top` on page k must move to the NEXT SHEET'S CONTENT TOP,
 * which in prose coordinates is `(k+1) × (pageH+gap)` — the next paper's top
 * plus its own top margin. Since the current page's content top is
 * `pageTop = k × (pageH+gap)`, the margin is `pageTop + pageH + gap − top`.
 * (Using `limit + gap` instead would forget both page margins and land the
 * block inside the previous sheet's bottom margin.)
 */
export function computePageLayout(
  blocks: readonly BlockMeasure[],
  geo: PageGeo,
  forcedAfter: readonly number[] = [],
): PageLayout {
  const { contentH, pageH, gap } = geo
  const stride = pageH + gap
  const forced = new Set(forcedAfter)
  const seams: AutoSeam[] = []
  const overflowPages: number[] = []
  const pageStarts: number[] = blocks.length ? [0] : []

  if (contentH <= 0 || blocks.length === 0) {
    return { seams, pageStarts, pages: 1, overflowPages }
  }

  // shift = total margin already inserted above the current block.
  let shift = 0
  // Current page's content window in prose coordinates.
  let pageTop = 0 // content top of the current page
  let limit = contentH // content bottom of the current page
  let pages = 1
  let pendingBreak = false

  for (let i = 0; i < blocks.length; i++) {
    const { h } = blocks[i]
    const top = blocks[i].top + shift
    const isForced = forced.has(i)

    let seam = false
    if (pendingBreak) {
      // A manual break before this block — break unless it already sits at
      // the top of a fresh page.
      seam = top > pageTop + 0.5
      pendingBreak = false
    } else if (!isForced && top > pageTop + 0.5 && top + h > limit) {
      // Would cross the page bottom: push the whole block to the next page
      // when it can fit there. Oversized blocks overflow instead.
      if (h <= contentH) seam = true
    }

    // Where the block actually renders. For a seamed block this is the
    // position AFTER the shift the seam just added (`top` above was computed
    // before the seam branch mutated `shift`).
    let renderedTop = top
    if (seam) {
      // Push the block to the NEXT PAGE'S CONTENT TOP. In prose coordinates
      // that is `pageTop + pageH + gap` (the next sheet's top + its top
      // margin) — NOT `limit + gap`, which forgets the bottom/top page
      // margins and lands the block inside the previous sheet's bottom
      // margin (the "content touches the page edge" bug).
      //
      // Seam spacer, margin-neutral (`.ctt-page-seam { margin: 0 }`): the
      // spacer is a WIDGET positioned by DOC ARITHMETIC (`doc.child(k)`
      // sizes — never `posAtDOM`, whose DOM→doc round-trip mis-attached the
      // spacer inside a block, #1184-z). A widget element is required because
      // `Decoration.node` attrs are silently ignored by NodeViews that don't
      // implement `update()` — mathBlock and callout did not move at all
      // (#1184-z round 2). Inserting the spacer between the previous block
      // and this one UN-COLLAPSES the pair's vertical margins, so the spacer
      // height shaves `min(prevMb, myMt)` (the collapse the seam-free flow
      // had): prevMb + spacer + myMt = max(prevMb, myMt) + margin, exactly
      // the seam-free gap plus the page hop. `shift` still accumulates the
      // full margin — the content after the seam is displaced by the full
      // margin, only the spacer is shorter.
      const collapse = Math.min(i > 0 ? blocks[i - 1].mb ?? 0 : 0, blocks[i].mt ?? 0)
      const margin = pageTop + pageH + gap - top
      // Keep the margin FLOAT: rounding each seam to integers accumulates up
      // to 0.5px per seam (visible as blocks landing ~2-3px above the next
      // page's content top after five seams). CSS heights accept fractions.
      seams.push({ index: i, margin: Math.max(0, margin - collapse) })
      shift += margin
      renderedTop = top + margin
      pageTop = pageTop + pageH + gap
      limit = pageTop + contentH
      pages++
      pageStarts[pages - 1] = i
    }

    // Overflow: a non-forced block whose box still crosses the current page
    // bottom opens sheets behind it and reports each spanned boundary (the
    // underlay stretches those sheets' paper across the gap). For blocks
    // just seamed above this only fires when the block is OVERSIZED — the
    // pendingBreak branch seams without a height check, and its tail then
    // spans further boundaries. Normal seamed blocks fit exactly (h ≤
    // contentH from the fresh content top), so the loop never runs for them.
    // Forced blocks (hr) are exempt: a 2px rule crossing the bottom margin
    // by a hair must not strand the following content on a blank page.
    if (!isForced) {
      while (renderedTop + h > limit) {
        overflowPages.push(pages - 1)
        pageTop = pageTop + pageH + gap
        limit = pageTop + contentH
        pages++
        pageStarts[pages - 1] = i
      }
    }

    if (isForced) pendingBreak = true
  }

  return { seams, pageStarts, pages, overflowPages }
}

/**
 * Seam margins are NOT written as persistent DOM styles — ProseMirror may
 * rebuild block elements at any time (commit round-trips, decorations) and a
 * rebuilt element silently loses inline styles. The caller applies each seam
 * as a `Decoration.widget` spacer; the widget's doc position comes from doc
 * arithmetic (`doc.child(k).nodeSize`), never `posAtDOM` — see the #1184-z
 * history on the apply side.
 *
 * Measuring has to run on the seam-FREE flow: the caller first dispatches an
 * empty DecorationSet (PM updates its DOM synchronously inside `dispatch`),
 * so the offsets below are measured without any seam spacers. That keeps
 * `computePageLayout` input stable → the computed layout is idempotent → no
 * update loop.
 */

/**
 * Measure the prose flow's top-level blocks plus the indices of top-level
 * `<hr>` blocks (each forces a break after it).
 *
 * CONTRACT: the caller must have REMOVED all seam widgets before measuring
 * (dispatch an empty DecorationSet — PM updates its DOM synchronously inside
 * `dispatch`). Subtracting live seam heights from rendered offsets instead
 * would make the measurement self-referential (the seam depends on the
 * measurement depends on the seam) and never converge.
 */
export function measureProseFlow(
  prose: HTMLElement,
): { blocks: BlockMeasure[]; elements: HTMLElement[]; hrAfter: number[] } {
  const kids = Array.from(prose.children) as HTMLElement[]
  const blocks: BlockMeasure[] = []
  const elements: HTMLElement[] = []
  const hrAfter: number[] = []
  for (const el of kids) {
    // Defensive: a leftover seam widget is not content.
    if (el.classList && el.classList.contains('ctt-page-seam')) continue
    // Computed margins feed the seam compensation (#1184): when a spacer is
    // later inserted before this block, the pair (prev.mb, this.mt) stops
    // collapsing and both margins apply separately.
    const cs = window.getComputedStyle(el)
    blocks.push({
      top: el.offsetTop,
      h: el.offsetHeight,
      mt: parseFloat(cs.marginTop) || 0,
      mb: parseFloat(cs.marginBottom) || 0,
    })
    elements.push(el)
    if (el.tagName === 'HR') hrAfter.push(blocks.length - 1)
  }
  // ProseMirror always keeps ONE trailing empty paragraph (the caret
  // placeholder, "开始写作，或用 --- 插入分页符…"). It is not content: counting
  // it would push it onto a page of its own — a blank sheet carrying nothing
  // but the placeholder text. Keep it in the flow (the caret lives there) but
  // out of the pagination math; when the user actually types into it, it stops
  // being empty and rejoins the layout.
  const lastEl = elements[elements.length - 1]
  if (elements.length > 1 && lastEl?.tagName === 'P' && !(lastEl.textContent ?? '').trim()) {
    blocks.pop()
    elements.pop()
  }
  return { blocks, elements, hrAfter }
}

/**
 * Idempotence signature — lets the caller skip re-applying identical layouts
 * (prevents a ResizeObserver feedback loop: margins change the prose height,
 * which re-triggers the observer).
 */
export function layoutSignature(layout: PageLayout): string {
  return `${layout.pages}|${layout.seams.map((s) => `${s.index}:${s.margin}`).join(',')}|${layout.overflowPages.join(',')}`
}
