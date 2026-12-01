/**
 * Safe, dependency-free formula evaluator.
 *
 * Two evaluation modes share one tokenizer + recursive-descent AST:
 *
 *  1. COLUMN formulas (`evaluateFormula`) — vectorised. A column reference is a
 *     per-row vector, so `A*2` yields a vector of every row doubled. Used for
 *     derived (computed) columns. References are by column name or by
 *     Spreadsheet-style single-letter alias (A, B, C → columns[0..2]).
 *
 *  2. CELL formulas (`evaluateCellFormula`) — scalar. Supports spreadsheet-style
 *     cell coordinates (`A1`), ranges (`A1:B5`), and the same function set.
 *     Used for per-cell formulas entered directly into the DataViewer grid.
 *
 * SECURITY: this is a hand-written tokenizer + recursive-descent AST evaluator.
 * It never uses `eval`/`Function`, so user input cannot execute arbitrary code.
 */

/** Atomic element of a formula value: a number, boolean, or text string. */
export type Elem = number | boolean | string
/** A vector (column / range) of elements. */
export type Vec = Elem[]
/** Any formula value: a scalar element or a vector. */
export type Val = Elem | Vec

export interface EvalResult {
  ok: boolean
  /** Computed per-row values (numeric, for derived columns); length === rowCount.
   *  NaN marks invalid rows. Booleans/text produced by the formula are coerced
   *  (TRUE→1, text→NaN) so the result is always a plain number vector. */
  values?: number[]
  error?: string
}

/** A column reference for the COLUMN (vectorised) evaluator. */
export interface FormulaColumn {
  name: string
  values: number[]
}

/** A column reference for the CELL (scalar) evaluator. */
export interface CellFormulaColumn {
  id: string
  name: string
  values: (number | string)[]
}

/** Environment used while walking the AST. */
export interface EvalEnv {
  rowCount: number
  resolveVar(name: string): Val
  resolveCell(col: number, row: number): Val
  resolveRange(c0: number, r0: number, c1: number, r1: number): Val
}

/**
 * Excel-style error tokens. Thrown (as `Error.message`) from the evaluator so
 * the UI can render them verbatim in the cell — mirroring Excel's `#DIV/0!`,
 * `#REF!`, `#VALUE!`, `#NUM!`, `#NAME?`, `#N/A`. They start with `#` and end with
 * `!`/`?` so the store can recognise them and display the exact token instead of
 * a generic fallback.
 */
export const FORMULA_ERROR = {
  DIV0: '#DIV/0!',
  REF: '#REF!',
  VALUE: '#VALUE!',
  NUM: '#NUM!',
  NAME: '#NAME?',
  NA: '#N/A',
} as const

// ── Tokenizer ──────────────────────────────────────────────────────────────
type Tok =
  | { k: 'num'; v: number }
  | { k: 'id'; v: string }
  | { k: 'cellref'; col: number; row: number; absCol: boolean; absRow: boolean }
  | { k: 'range'; c0: number; r0: number; c1: number; r1: number; absCol0: boolean; absRow0: boolean; absCol1: boolean; absRow1: boolean }
  | { k: 'op'; v: string }
  | { k: 'str'; v: string }
  | { k: 'err'; v: string }
  | { k: 'lp' }
  | { k: 'rp' }
  | { k: 'comma' }

/** Convert a spreadsheet column label (A, B, …, Z, AA, AB, …) to a 0-based index. */
function colLettersToIndex(s: string): number {
  let n = 0
  for (const ch of s.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

/**
 * Parse a single spreadsheet reference segment into column index, row index, and
 * anchor flags. Supports every absolute/relative combination Excel allows:
 *
 *   - `A1`        → { col, row:0, absCol:false, absRow:false }
 *   - `$A$1`      → absolute column AND absolute row
 *   - `$A1`       → absolute column, relative row
 *   - `A$1`       → relative column, absolute row
 *   - `A`         → whole-column reference (`row === -1` sentinel) — B6
 *   - `$A`        → whole-column, absolute-col marker (preserved, no behaviour change)
 *
 * A bare letter (`A`) with no row is a whole-column reference; `row === -1` is the
 * sentinel consumed by `resolveRange`/`extractCellRefs` (expanded with `rowCount`).
 * Returns `null` for anything that isn't a valid reference (e.g. a function name
 * like `SUM`).
 */
function parseRefSegment(s: string): { col: number; row: number; absCol: boolean; absRow: boolean } | null {
  let m: RegExpMatchArray | null
  if ((m = /^\$([A-Za-z]+)\$([0-9]+)$/.exec(s)))
    return { absCol: true, col: colLettersToIndex(m[1]), absRow: true, row: parseInt(m[2], 10) - 1 }
  if ((m = /^\$([A-Za-z]+)([0-9]+)$/.exec(s)))
    return { absCol: true, col: colLettersToIndex(m[1]), absRow: false, row: parseInt(m[2], 10) - 1 }
  if ((m = /^([A-Za-z]+)\$([0-9]+)$/.exec(s)))
    return { absCol: false, col: colLettersToIndex(m[1]), absRow: true, row: parseInt(m[2], 10) - 1 }
  if ((m = /^([A-Za-z]+)([0-9]+)$/.exec(s)))
    return { absCol: false, col: colLettersToIndex(m[1]), absRow: false, row: parseInt(m[2], 10) - 1 }
  if ((m = /^\$?([A-Za-z]+)$/.exec(s)))
    return { absCol: s.startsWith('$'), col: colLettersToIndex(m[1]), absRow: false, row: -1 }
  return null
}

function tokenize(src: string): Tok[] {
  const toks: Tok[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++
      continue
    }
    if (ch >= '0' && ch <= '9') {
      let j = i + 1
      while (j < n && /[0-9.]/.test(src[j])) j++
      let numStr = src.slice(i, j)
      // scientific notation: 1e3, 2.5E-4
      if (j < n && (src[j] === 'e' || src[j] === 'E')) {
        let k = j + 1
        if (k < n && (src[k] === '+' || src[k] === '-')) k++
        while (k < n && /[0-9]/.test(src[k])) k++
        numStr = src.slice(i, k)
        j = k
      }
      const v = Number(numStr)
      if (!Number.isFinite(v)) throw new Error(`Illegal number "${numStr}"`)
      toks.push({ k: 'num', v })
      i = j
      continue
    }
    if (ch === '$' || /[A-Za-z_]/.test(ch)) {
      // A reference may carry `$` anchors (`$A$1`, `$A1`, `A$1`, `$A`) or be a
      // whole-column reference (`A`, `A:A`). Scan a word that may include `$`
      // separators, then let `parseRefSegment` decide whether it is a reference or
      // an identifier (function name like `SUM`).
      let j = i + 1
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j++
      const word = src.slice(i, j)
      const seg = parseRefSegment(word)
      if (seg) {
        // Reserved boolean constants (`TRUE`/`FALSE`, case-insensitive) are
        // all-letters and would otherwise be mis-read as whole-column references.
        // Keep them as identifiers so `resolveVar` returns the boolean value.
        if (seg.row === -1 && /^(TRUE|FALSE)$/i.test(word)) {
          toks.push({ k: 'id', v: word })
          i = j
          continue
        }
        // A function call like `A1(...)` is legacy-nonsense; preserve the old
        // behaviour only for words that contain no `$` and are followed by `(`.
        let k = j
        while (k < n && (src[k] === ' ' || src[k] === '\t')) k++
        if (src[k] === '(' && !word.includes('$')) {
          toks.push({ k: 'id', v: word })
          i = j
          continue
        }
        // Possibly the start of a range: A1:B5, A:B, A1:A, A:A5 …
        if (src[k] === ':') {
          let m = k + 1
          while (m < n && (src[m] === ' ' || src[m] === '\t')) m++
          let p = m
          while (p < n && /[A-Za-z0-9_$]/.test(src[p])) p++
          const w2 = src.slice(m, p)
          const seg2 = parseRefSegment(w2)
          if (seg2) {
            toks.push({
              k: 'range',
              c0: seg.col, r0: seg.row, absCol0: seg.absCol, absRow0: seg.absRow,
              c1: seg2.col, r1: seg2.row, absCol1: seg2.absCol, absRow1: seg2.absRow,
            })
            i = p
            continue
          }
        }
        toks.push({ k: 'cellref', col: seg.col, row: seg.row, absCol: seg.absCol, absRow: seg.absRow })
        i = j
        continue
      }
      toks.push({ k: 'id', v: word })
      i = j
      continue
    }
    if (ch === '"') {
      let j = i + 1
      let s = ''
      while (j < n && src[j] !== '"') {
        if (src[j] === '\\' && j + 1 < n) {
          s += src[j + 1]
          j += 2
          continue
        }
        s += src[j]
        j++
      }
      if (j >= n) throw new Error('Unterminated string literal')
      toks.push({ k: 'str', v: s })
      i = j + 1
      continue
    }
    if (ch === '#') {
      // Error-literal token, e.g. #REF! / #DIV/0! / #VALUE! / #NUM! / #NAME? / #N/A.
      // Treated as a literal error value so a formula containing it (produced when
      // a column reference is deleted and remapped) evaluates to that exact error.
      const m = /^(#(?:REF|DIV\/0|VALUE|NUM|NAME|NULL|SPILL|CYCLE|ERROR)!|#N\/A)/.exec(src.slice(i))
      if (m) {
        toks.push({ k: 'err', v: m[1] })
        i += m[1].length
        continue
      }
      throw new Error(`Unrecognized character "${ch}"`)
    }
    if ('+-*/^%=&<>'.includes(ch)) {
      // Multi-character operators: >= , <= , <>
      if ((ch === '>' || ch === '<') && src[i + 1] === '=') {
        toks.push({ k: 'op', v: ch + '=' })
        i += 2
        continue
      }
      if (ch === '<' && src[i + 1] === '>') {
        toks.push({ k: 'op', v: '<>' })
        i += 2
        continue
      }
      toks.push({ k: 'op', v: ch })
      i++
      continue
    }
    if (ch === '(') {
      toks.push({ k: 'lp' })
      i++
      continue
    }
    if (ch === ')') {
      toks.push({ k: 'rp' })
      i++
      continue
    }
    if (ch === ',') {
      toks.push({ k: 'comma' })
      i++
      continue
    }
    throw new Error(`Unrecognized character "${ch}"`)
  }
  return toks
}

// ── Parser (recursive descent) ─────────────────────────────────────────────
type Node =
  | { t: 'num'; v: number }
  | { t: 'var'; name: string }
  | { t: 'cellref'; col: number; row: number; absCol: boolean; absRow: boolean }
  | { t: 'range'; c0: number; r0: number; c1: number; r1: number; absCol0: boolean; absRow0: boolean; absCol1: boolean; absRow1: boolean }
  | { t: 'unary'; op: string; a: Node }
  | { t: 'bin'; op: string; a: Node; b: Node }
  | { t: 'str'; v: string }
  | { t: 'err'; err: string }
  | { t: 'call'; name: string; args: Node[] }

class Parser {
  private pos = 0
  constructor(private toks: Tok[]) {}

  parse(): Node {
    const node = this.parseExpr()
    if (this.pos !== this.toks.length) throw new Error('Expression has trailing content')
    return node
  }

  private peek(): Tok | undefined {
    return this.toks[this.pos]
  }
  private next(): Tok {
    const t = this.toks[this.pos++]
    if (!t) throw new Error('Expression ended unexpectedly')
    return t
  }

  private parseExpr(): Node {
    return this.parseCompare()
  }

  // Comparison operators (lowest precedence): = <> < > <= >=
  private parseCompare(): Node {
    let a = this.parseConcat()
    for (;;) {
      const t = this.peek()
      if (t?.k === 'op' && (t.v === '=' || t.v === '<>' || t.v === '<' || t.v === '>' || t.v === '<=' || t.v === '>=')) {
        this.next()
        const b = this.parseConcat()
        a = { t: 'bin', op: t.v, a, b }
      } else break
    }
    return a
  }

  // Text concatenation: &
  private parseConcat(): Node {
    let a = this.parseAddSub()
    for (;;) {
      const t = this.peek()
      if (t?.k === 'op' && t.v === '&') {
        this.next()
        const b = this.parseAddSub()
        a = { t: 'bin', op: '&', a, b }
      } else break
    }
    return a
  }

  private parseAddSub(): Node {
    let a = this.parseMulDiv()
    for (;;) {
      const t = this.peek()
      if (t?.k === 'op' && (t.v === '+' || t.v === '-')) {
        this.next()
        const b = this.parseMulDiv()
        a = { t: 'bin', op: t.v, a, b }
      } else break
    }
    return a
  }

  private parseMulDiv(): Node {
    let a = this.parseUnary()
    for (;;) {
      const t = this.peek()
      if (t?.k === 'op' && (t.v === '*' || t.v === '/')) {
        this.next()
        const b = this.parseUnary()
        a = { t: 'bin', op: t.v, a, b }
      } else if (t?.k === 'op' && t.v === '%') {
        // Postfix percent (Excel: 50% → 0.5). Chained %% allowed (50%% → 0.005).
        this.next()
        a = { t: 'unary', op: '%', a }
      } else break
    }
    return a
  }

  private parseUnary(): Node {
    const t = this.peek()
    if (t?.k === 'op' && (t.v === '-' || t.v === '+')) {
      this.next()
      const a = this.parseUnary()
      return t.v === '-' ? { t: 'unary', op: '-', a } : a
    }
    return this.parsePow()
  }

  private parsePow(): Node {
    const a = this.parsePrimary()
    const t = this.peek()
    if (t?.k === 'op' && t.v === '^') {
      this.next()
      const b = this.parseUnary() // right associative
      return { t: 'bin', op: '^', a, b }
    }
    return a
  }

  private parsePrimary(): Node {
    const t = this.next()
    if (t.k === 'num') return { t: 'num', v: t.v }
    if (t.k === 'cellref') return { t: 'cellref', col: t.col, row: t.row, absCol: t.absCol, absRow: t.absRow }
    if (t.k === 'range') return { t: 'range', c0: t.c0, r0: t.r0, c1: t.c1, r1: t.r1, absCol0: t.absCol0, absRow0: t.absRow0, absCol1: t.absCol1, absRow1: t.absRow1 }
    if (t.k === 'str') return { t: 'str', v: t.v }
    if (t.k === 'err') return { t: 'err', err: t.v }
    if (t.k === 'id') {
      // function call?
      if (this.peek()?.k === 'lp') {
        this.next() // consume '('
        const args: Node[] = []
        if (this.peek()?.k !== 'rp') {
          args.push(this.parseExpr())
          while (this.peek()?.k === 'comma') {
            this.next()
            args.push(this.parseExpr())
          }
        }
        const close = this.next()
        if (close.k !== 'rp') throw new Error('Expected ")"')
        return { t: 'call', name: t.v, args }
      }
      return { t: 'var', name: t.v }
    }
    if (t.k === 'lp') {
      const e = this.parseExpr()
      const close = this.next()
      if (close.k !== 'rp') throw new Error('Expected ")"')
      return e
    }
    throw new Error('Incomplete expression')
  }
}

// ── Scalar coercions for arithmetic / comparison / text ───────────────────────
/** Strict numeric coercion: booleans → 0/1, numeric strings → number, else #VALUE!. */
function toNum(v: Elem): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  const t = String(v).trim()
  const n = Number(t)
  if (t !== '' && Number.isFinite(n)) return n
  throw new Error(FORMULA_ERROR.VALUE)
}
/** Lenient numeric coercion: non-numeric → NaN (used by aggregations that ignore text). */
function toNumSoft(v: Elem): number {
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  const t = String(v).trim()
  const n = Number(t)
  return t !== '' && Number.isFinite(n) ? n : NaN
}
/** Arithmetic coercion: a blank cell (NaN) is treated as 0 — Excel rule that
 *  empty cells are zero in arithmetic (e.g. =A1+1 with empty A1 → 1). Text still
 *  raises #VALUE! via toNum. */
function arithNum(v: Elem): number {
  if (typeof v === 'number' && Number.isNaN(v)) return 0
  return toNum(v)
}
/** Convert any element to its spreadsheet text form (TRUE/FALSE, numbers, text). */
function toStr(v: Elem): string {
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
  if (typeof v === 'number') return Number.isNaN(v) ? '' : String(v)
  return v
}
/** Truthiness for IF / AND / OR / NOT (non-empty / non-zero / non-false → true). */
function toBool(v: Elem): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v)
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (s === '') return false
    if (s === 'true') return true
    if (s === 'false') return false
    return true
  }
  return false
}
function isNumericElem(v: Elem): boolean {
  if (typeof v === 'number') return !Number.isNaN(v)
  if (typeof v === 'boolean') return true
  const t = String(v).trim()
  return t !== '' && Number.isFinite(Number(t))
}
/** Three-way comparison following Excel semantics (number < text, case-insensitive text). */
function compareVals(x: Elem, y: Elem): number {
  // A blank cell (NaN) compares as the number 0, matching Excel
  // (e.g. =A1=0 with an empty A1 → TRUE; =A1>B1 with both blank → equal).
  if (typeof x === 'number' && Number.isNaN(x)) x = 0
  if (typeof y === 'number' && Number.isNaN(y)) y = 0
  const xn = isNumericElem(x)
  const yn = isNumericElem(y)
  if (xn && yn) {
    const a = toNumSoft(x)
    const b = toNumSoft(y)
    return a < b ? -1 : a > b ? 1 : 0
  }
  if (xn && !yn) return -1
  if (!xn && yn) return 1
  const xs = String(x).toLowerCase()
  const ys = String(y).toLowerCase()
  return xs < ys ? -1 : xs > ys ? 1 : 0
}
function compareOp(op: string, x: Elem, y: Elem): boolean {
  const c = compareVals(x, y)
  switch (op) {
    case '>': return c > 0
    case '<': return c < 0
    case '>=': return c >= 0
    case '<=': return c <= 0
    case '=': return c === 0
    case '<>': return c !== 0
    default: throw new Error(`Unknown operator "${op}"`)
  }
}
const COMPARE_OPS = new Set(['>', '<', '>=', '<=', '=', '<>'])

/** Flatten args into a numeric array, dropping blank/non-numeric elements.
 *  Excel semantics: SUM/AVERAGE/MIN/MAX ignore text cells and empty cells
 *  (they do NOT become NaN and poison the whole aggregate). */
function flat(args: Val[]): number[] {
  const out: number[] = []
  for (const a of args) {
    const xs = Array.isArray(a) ? a : [a]
    for (const x of xs) {
      const n = toNumSoft(x)
      if (Number.isFinite(n)) out.push(n)
    }
  }
  return out
}
/** Flatten args into raw elements (keeps booleans/strings — for logic functions). */
function flatElem(args: Val[]): Elem[] {
  return args.flatMap((a) => (Array.isArray(a) ? a : [a]))
}
/** Lift a unary number→number math fn to operate on Val scalars/vectors. */
const m = (f: (x: number) => number) => (x: Elem) => f(toNum(x))
/** Lift a binary number×number→number math fn to operate on Val scalars/vectors. */
const mb = (f: (x: number, y: number) => number) => (x: Elem, y: Elem) => f(toNum(x), toNum(y))
function mapEach(x: Elem, f: (x: Elem) => Elem): Val {
  return Array.isArray(x) ? x.map(f) : f(x)
}
function binEach(a: Val, b: Val, f: (x: Elem, y: Elem) => Elem): Val {
  const av = Array.isArray(a)
  const bv = Array.isArray(b)
  if (!av && !bv) return f(a as Elem, b as Elem)
  if (av && !bv) return (a as Vec).map((x) => f(x, b as Elem))
  if (!av && bv) return (b as Vec).map((x) => f(a as Elem, x))
  const A = a as Vec
  const B = b as Vec
  if (A.length !== B.length) throw new Error(`Vector length mismatch (${A.length} vs ${B.length})`)
  return A.map((x, i) => f(x, B[i]))
}

/** Ternary broadcast over up to three Val arguments → Elem[] (or a scalar when none are vectors). */
function ternEach(a: Val, b: Val, c: Val, f: (x: Elem, y: Elem, z: Elem) => Elem): Val {
  const len = Math.max(
    Array.isArray(a) ? a.length : 0,
    Array.isArray(b) ? b.length : 0,
    Array.isArray(c) ? c.length : 0
  )
  if (len === 0) return f(a as Elem, b as Elem, c as Elem)
  const av = Array.isArray(a) ? a : [a]
  const bv = Array.isArray(b) ? b : [b]
  const cv = Array.isArray(c) ? c : [c]
  const out: Elem[] = []
  for (let i = 0; i < len; i++) {
    const x = av.length === 1 ? av[0] : av[i]
    const y = bv.length === 1 ? bv[0] : bv[i]
    const z = cv.length === 1 ? cv[0] : cv[i]
    out.push(f(x as Elem, y as Elem, z as Elem))
  }
  return out
}

// ── Text functions (P0-④) ──────────────────────────────────────────────────
function fnLeft(x: Elem, n: Elem): string {
  const s = toStr(x)
  const k = Math.trunc(toNum(n))
  return k <= 0 ? '' : s.slice(0, k)
}
function fnRight(x: Elem, n: Elem): string {
  const s = toStr(x)
  const k = Math.trunc(toNum(n))
  return k <= 0 ? '' : s.slice(s.length - k)
}
function fnMid(x: Elem, start: Elem, len: Elem): string {
  const s = toStr(x)
  const st = Math.trunc(toNum(start))
  const ln = Math.trunc(toNum(len))
  if (st < 1 || ln <= 0) return ''
  return s.slice(st - 1, st - 1 + ln)
}
function fnLen(x: Elem): number {
  return toStr(x).length
}
function fnTrim(x: Elem): string {
  return toStr(x).replace(/\s+/g, ' ').trim()
}
function fnUpper(x: Elem): string {
  return toStr(x).toUpperCase()
}
function fnLower(x: Elem): string {
  return toStr(x).toLowerCase()
}
function fnValue(x: Elem): number {
  const s = toStr(x).trim()
  const n = Number(s)
  if (s !== '' && Number.isFinite(n)) return n
  throw new Error(FORMULA_ERROR.VALUE)
}
/** Minimal Excel-style number formatter. Supports decimals, thousands separator,
 *  percent, and scientific notation — enough for P0 (e.g. "0.00", "#,##0", "0.0%"). */
function formatExcelNumber(num: number, format: string): string {
  if (!Number.isFinite(num)) return String(num)
  const section = format.split(';')[0] || '0'
  // scientific: 0.00E+00
  if (/^0(\.0+)?E[+-]0+$/.test(section.trim())) {
    const decimals = /\.(0+)/.test(section) ? section.match(/\.(0+)/)![1].length : 0
    const [mant, expo] = num.toExponential(decimals).split('e')
    const expNum = parseInt(expo, 10)
    const sign = expNum < 0 ? '-' : '+'
    const absExp = Math.abs(expNum).toString().padStart(2, '0')
    return `${mant.toUpperCase()}E${sign}${absExp}`
  }
  let working = section.replace(/\s/g, '')
  let hasPercent = false
  if (working.includes('%')) {
    hasPercent = true
    working = working.replace(/%/g, '')
  }
  const thousands = working.includes(',')
  working = working.replace(/,/g, '')
  const decimals = /\.([0#]+)/.test(working) ? working.match(/\.([0#]+)/)![1].length : 0
  const val = num * (hasPercent ? 100 : 1)
  const fixed = val.toFixed(decimals)
  let [intPart, fracPart] = fixed.split('.')
  if (thousands) {
    const neg = intPart.startsWith('-')
    const digits = neg ? intPart.slice(1) : intPart
    const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    intPart = (neg ? '-' : '') + grouped
  }
  return (fracPart !== undefined ? `${intPart}.${fracPart}` : intPart) + (hasPercent ? '%' : '')
}
function fnText(x: Elem, fmt: Elem): string {
  return formatExcelNumber(toNum(x), toStr(fmt))
}
function fnConcat(args: Val[]): Val {
  const lens = args.map((x) => (Array.isArray(x) ? x.length : 0))
  const maxLen = Math.max(0, ...lens)
  if (maxLen === 0) {
    return args.map((x) => toStr(x as Elem)).join('')
  }
  const out: Elem[] = []
  for (let i = 0; i < maxLen; i++) {
    let s = ''
    for (const arg of args) {
      const e = Array.isArray(arg) ? arg[i] : arg
      s += toStr(e as Elem)
    }
    out.push(s)
  }
  return out
}

// ── Conditional aggregations (P0-⑤) ─────────────────────────────────────────
/** Match a single cell value against an Excel criteria spec (number, "text", or a
 *  comparison/inequality string like ">0", "<=3", "<>x", "=y"). */
function matchCriteria(v: Elem, crit: Elem): boolean {
  const cs = toStr(crit)
  const m = /^(>=|<=|<>|>|<|=)([\s\S]*)$/.exec(cs)
  if (m) {
    const op = m[1]
    const rhs = m[2]
    if (op === '=') {
      return isNumericElem(v) && isNumericElem(rhs)
        ? toNumSoft(v) === toNumSoft(rhs)
        : toStr(v).toLowerCase() === rhs.toLowerCase()
    }
    if (op === '<>') {
      return isNumericElem(v) && isNumericElem(rhs)
        ? toNumSoft(v) !== toNumSoft(rhs)
        : toStr(v).toLowerCase() !== rhs.toLowerCase()
    }
    if (!isNumericElem(v)) return false
    const rhsNum = toNumSoft(rhs)
    if (!Number.isFinite(rhsNum)) return false
    const a = toNumSoft(v)
    switch (op) {
      case '>':
        return a > rhsNum
      case '<':
        return a < rhsNum
      case '>=':
        return a >= rhsNum
      case '<=':
        return a <= rhsNum
    }
    return false
  }
  // Pure-equality criteria: support Excel wildcards (*, ?, ~) on text values.
  // (Comparison-operator criteria like ">0" are handled by the branch above.)
  if (/[*?~]/.test(cs)) return wildcardMatch(toStr(v), cs)
  return isNumericElem(v) && isNumericElem(crit)
    ? toNumSoft(v) === toNumSoft(crit)
    : toStr(v).toLowerCase() === cs.toLowerCase()
}
// ── Lookup / reference helpers ─────────────────────────────────────────────
/** Take the first element of a possibly-array value (lookup keys are scalars). */
function firstElem(v: Val): Elem {
  return Array.isArray(v) ? (v.length ? v[0] : NaN) : (v as Elem)
}
/** Excel wildcard matcher: `*`=any run, `?`=one char, `~`=escape next char. */
function wildcardMatch(text: string, pattern: string): boolean {
  let re = '^'
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]
    if (ch === '~' && i + 1 < pattern.length) {
      re += escapeRegex(pattern[++i])
    } else if (ch === '*') {
      re += '.*'
    } else if (ch === '?') {
      re += '.'
    } else {
      re += escapeRegex(ch)
    }
  }
  return new RegExp(re + '$', 'i').test(text)
}
function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
/** True if an element carries a spreadsheet error literal (e.g. `#N/A`, `#DIV/0!`). */
const ERROR_SET = new Set<string>(Object.values(FORMULA_ERROR))
function isErrorElem(v: Elem): boolean {
  return typeof v === 'string' && ERROR_SET.has(v)
}
/** Resolve an AST node into a flat column-major 2D buffer {flat, rows, cols}.
 *  Ranges keep their true shape; scalars/vectors are treated as a single cell /
 *  single column. Column-major matches `resolveRange` (outer=col, inner=row), so
 *  element (col c, row r) sits at `flat[c * rows + r]`. */
function getRangeData(node: Node, env: EvalEnv): { flat: Elem[]; rows: number; cols: number } {
  if (node.t === 'range') {
    const eR0 = node.r0 === -1 ? 0 : node.r0
    const eR1 = node.r1 === -1 ? env.rowCount - 1 : node.r1
    const rows = eR1 - eR0 + 1
    const cols = node.c1 - node.c0 + 1
    const flat = flatElem([env.resolveRange(node.c0, node.r0, node.c1, node.r1)]) as Elem[]
    return { flat, rows, cols }
  }
  if (node.t === 'cellref') {
    const v = env.resolveCell(node.col, node.row)
    const e = (Array.isArray(v) ? v : [v]) as Elem[]
    return { flat: e, rows: e.length || 1, cols: 1 }
  }
  const v = evalNode(node, env)
  const e = (Array.isArray(v) ? v : [v]) as Elem[]
  return { flat: e, rows: e.length || 1, cols: 1 }
}
// ── Scientific / statistical helpers ─────────────────────────────────────────
/** Coerce an element to number for product ops; blanks/text → 0 (Excel SUMPRODUCT). */
function toNumOrZero(v: Elem): number {
  if (typeof v === 'number') return Number.isNaN(v) ? 0 : v
  if (typeof v === 'boolean') return v ? 1 : 0
  const t = String(v).trim()
  const n = Number(t)
  return t !== '' && Number.isFinite(n) ? n : 0
}
/** Keep only index-aligned numeric pairs from two (possibly text-bearing) arrays. */
function numericPairs(xs: Elem[], ys: Elem[]): { x: number[]; y: number[] } {
  const n = Math.min(xs.length, ys.length)
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < n; i++) {
    const a = toNumSoft(xs[i])
    const b = toNumSoft(ys[i])
    if (Number.isFinite(a) && Number.isFinite(b)) {
      x.push(a)
      y.push(b)
    }
  }
  return { x, y }
}
/** Ordinary least-squares fit y = slope·x + intercept. */
function linreg(x: number[], y: number[]): { slope: number; intercept: number } {
  const n = x.length
  let sx = 0
  let sy = 0
  for (let i = 0; i < n; i++) {
    sx += x[i]
    sy += y[i]
  }
  const mx = sx / n
  const my = sy / n
  let num = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    num += (x[i] - mx) * (y[i] - my)
    den += (x[i] - mx) ** 2
  }
  if (den === 0) throw new Error(FORMULA_ERROR.DIV0)
  const slope = num / den
  return { slope, intercept: my - slope * mx }
}
/** Pearson product-moment correlation coefficient. */
function pearson(x: number[], y: number[]): number {
  const n = x.length
  let sx = 0
  let sy = 0
  for (let i = 0; i < n; i++) {
    sx += x[i]
    sy += y[i]
  }
  const mx = sx / n
  const my = sy / n
  let num = 0
  let dx = 0
  let dy = 0
  for (let i = 0; i < n; i++) {
    num += (x[i] - mx) * (y[i] - my)
    dx += (x[i] - mx) ** 2
    dy += (y[i] - my) ** 2
  }
  const den = Math.sqrt(dx * dy)
  if (den === 0) throw new Error(FORMULA_ERROR.DIV0)
  return num / den
}
/** PERCENTILE.INC on an ascending-sorted array: linear interpolation. */
function percentileSorted(sorted: number[], k: number): number {
  const n = sorted.length
  if (n === 1) return sorted[0]
  const pos = (n - 1) * k
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  if (lo === hi) return sorted[lo]
  return sorted[lo] + (pos - lo) * (sorted[hi] - sorted[lo])
}
function sampleVar(xs: number[]): number {
  if (xs.length < 2) throw new Error(FORMULA_ERROR.DIV0)
  const m = xs.reduce((s, v) => s + v, 0) / xs.length
  return xs.reduce((s, v) => s + (v - m) ** 2, 0) / (xs.length - 1)
}
function popVar(xs: number[]): number {
  if (xs.length < 1) throw new Error(FORMULA_ERROR.DIV0)
  const m = xs.reduce((s, v) => s + v, 0) / xs.length
  return xs.reduce((s, v) => s + (v - m) ** 2, 0) / xs.length
}
// ── Date / time & engineering helpers ─────────────────────────────────────────
const EXCEL_EPOCH = Date.UTC(1899, 11, 30)
function excelSerial(y: number, m: number, d: number, h = 0, min = 0, s = 0): number {
  return (Date.UTC(y, m - 1, d, h, min, s) - EXCEL_EPOCH) / 86400000
}
function fromSerial(serial: number) {
  const t = serial * 86400000 + EXCEL_EPOCH
  const d = new Date(t)
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    h: d.getUTCHours(), min: d.getUTCMinutes(), s: d.getUTCSeconds(),
  }
}
function todaySerial(): number {
  const n = new Date()
  return excelSerial(n.getFullYear(), n.getMonth() + 1, n.getDate())
}
function nowSerial(): number {
  const n = new Date()
  return excelSerial(n.getFullYear(), n.getMonth() + 1, n.getDate(), n.getHours(), n.getMinutes(), n.getSeconds())
}
function eDateSerial(start: number, months: number): number {
  const s = fromSerial(start)
  let m = s.m + months
  const y = s.y + Math.floor((m - 1) / 12)
  m = ((m - 1) % 12 + 12) % 12 + 1
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return excelSerial(y, m, Math.min(s.d, last))
}
function eomonthSerial(start: number, months: number): number {
  const s = fromSerial(start)
  let m = s.m + months
  const y = s.y + Math.floor((m - 1) / 12)
  m = ((m - 1) % 12 + 12) % 12 + 1
  return excelSerial(y, m + 1, 0) // day 0 ⇒ last day of month m
}
function datedif(start: number, end: number, unit: string): number {
  const s = fromSerial(start)
  const e = fromSerial(end)
  const ds = Date.UTC(s.y, s.m - 1, s.d)
  const de = Date.UTC(e.y, e.m - 1, e.d)
  if (de < ds) throw new Error(FORMULA_ERROR.NUM)
  const u = toStr(unit).trim().toUpperCase()
  const days = Math.round((de - ds) / 86400000)
  if (u === 'D') return days
  if (u === 'M') return e.m - s.m + (e.y - s.y) * 12
  if (u === 'Y') return Math.floor((e.m - s.m + (e.y - s.y) * 12) / 12)
  if (u === 'YM') return ((e.m - s.m) % 12 + 12) % 12
  if (u === 'MD') {
    const dim = new Date(Date.UTC(e.y, e.m, 0)).getUTCDate()
    let diff = e.d - s.d
    if (diff < 0) diff += dim
    return diff
  }
  if (u === 'YD') {
    const anchor = Date.UTC(e.y, s.m - 1, s.d)
    let diff = Math.round((de - anchor) / 86400000)
    if (diff < 0) diff += Math.round((Date.UTC(e.y + 1, s.m - 1, s.d) - anchor) / 86400000)
    return diff
  }
  throw new Error(FORMULA_ERROR.NA)
}
function weekdayNum(serial: number, type: number): number {
  const s = fromSerial(serial)
  const dow = new Date(Date.UTC(s.y, s.m - 1, s.d)).getUTCDay() // 0=Sun..6=Sat
  if (type === 1) return dow + 1
  if (type === 2) return dow === 0 ? 7 : dow
  if (type === 3) return dow === 0 ? 6 : dow - 1
  if (type >= 11 && type <= 17) {
    const first = type - 10 // 1=Mon..7=Sun
    const firstDow = first === 7 ? 0 : first
    return ((dow - firstDow + 7) % 7) + 1
  }
  throw new Error(FORMULA_ERROR.VALUE)
}
function dateValue(text: string): number {
  const d = new Date(toStr(text).trim())
  if (Number.isNaN(d.getTime())) throw new Error(FORMULA_ERROR.VALUE)
  return excelSerial(d.getFullYear(), d.getMonth() + 1, d.getDate())
}

// Engineering unit conversion. Factor-based per category; temperature special-cased.
type UnitDef = { cat: string; f?: number }
const UNITS: Record<string, UnitDef> = {
  // mass (base g)
  g: { cat: 'mass', f: 1 }, kg: { cat: 'mass', f: 1000 }, mg: { cat: 'mass', f: 1e-3 }, ug: { cat: 'mass', f: 1e-6 },
  t: { cat: 'mass', f: 1e6 }, lb: { cat: 'mass', f: 453.59237 }, oz: { cat: 'mass', f: 28.349523125 },
  // length (base m)
  m: { cat: 'length', f: 1 }, cm: { cat: 'length', f: 1e-2 }, mm: { cat: 'length', f: 1e-3 },
  um: { cat: 'length', f: 1e-6 }, nm: { cat: 'length', f: 1e-9 }, km: { cat: 'length', f: 1e3 },
  in: { cat: 'length', f: 0.0254 }, ft: { cat: 'length', f: 0.3048 }, yd: { cat: 'length', f: 0.9144 },
  mi: { cat: 'length', f: 1609.344 },
  // volume (base L)
  l: { cat: 'volume', f: 1 }, ml: { cat: 'volume', f: 1e-3 }, ul: { cat: 'volume', f: 1e-6 },
  m3: { cat: 'volume', f: 1e3 }, gal: { cat: 'volume', f: 3.785411784 },
  // time (base s)
  s: { cat: 'time', f: 1 }, min: { cat: 'time', f: 60 }, hr: { cat: 'time', f: 3600 }, day: { cat: 'time', f: 86400 },
  // energy (base J)
  j: { cat: 'energy', f: 1 }, kj: { cat: 'energy', f: 1e3 }, cal: { cat: 'energy', f: 4.184 },
  kcal: { cat: 'energy', f: 4184 }, wh: { cat: 'energy', f: 3600 }, kwh: { cat: 'energy', f: 3.6e6 },
  ev: { cat: 'energy', f: 1.602176634e-19 },
  // pressure (base Pa)
  pa: { cat: 'pressure', f: 1 }, kpa: { cat: 'pressure', f: 1e3 }, mpa: { cat: 'pressure', f: 1e6 },
  bar: { cat: 'pressure', f: 1e5 }, mbar: { cat: 'pressure', f: 1e2 }, atm: { cat: 'pressure', f: 101325 },
  mmhg: { cat: 'pressure', f: 133.322 }, psi: { cat: 'pressure', f: 6894.757293168 },
  // amount of substance (base mol)
  mol: { cat: 'amount', f: 1 }, mmol: { cat: 'amount', f: 1e-3 }, umol: { cat: 'amount', f: 1e-6 },
  // temperature (special)
  c: { cat: 'temp' }, f: { cat: 'temp' }, k: { cat: 'temp' },
}
function toKelvin(v: number, unit: string): number {
  if (unit === 'c') return v + 273.15
  if (unit === 'f') return ((v - 32) * 5) / 9 + 273.15
  return v
}
function fromKelvin(k: number, unit: string): number {
  if (unit === 'c') return k - 273.15
  if (unit === 'f') return (k * 9) / 5 - 459.67
  return k
}
function convertUnit(num: number, from: string, to: string): number {
  const u1 = UNITS[from.toLowerCase()]
  const u2 = UNITS[to.toLowerCase()]
  if (!u1 || !u2) throw new Error(FORMULA_ERROR.NA)
  if (u1.cat !== u2.cat) throw new Error(FORMULA_ERROR.NA)
  if (u1.cat === 'temp') return fromKelvin(toKelvin(num, from.toLowerCase()), to.toLowerCase())
  return (num * (u1.f as number)) / (u2.f as number)
}
/** Gauss error function — Abramowitz & Stegun 7.1.26 approximation. */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1
  const ax = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * ax)
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax))
  return sign * y
}
function countNums(args: Val[]): number {
  const els = flatElem(args)
  return els.filter((x) => typeof x === 'number' && Number.isFinite(x)).length
}
function countA(args: Val[]): number {
  const els = flatElem(args)
  return els.filter((x) => x !== '' && !(typeof x === 'number' && Number.isNaN(x))).length
}

// Minimum / maximum argument counts per function. `max` undefined ⇒ variadic.
// Enforced in `evalNode` so an arity mismatch surfaces as `#VALUE!` (Excel
// behaviour) instead of a silent `NaN`.
const ARITY: Record<string, { min: number; max?: number }> = {
  sin: { min: 1, max: 1 }, cos: { min: 1, max: 1 }, tan: { min: 1, max: 1 },
  asin: { min: 1, max: 1 }, acos: { min: 1, max: 1 }, atan: { min: 1, max: 1 },
  sinh: { min: 1, max: 1 }, cosh: { min: 1, max: 1 }, tanh: { min: 1, max: 1 },
  exp: { min: 1, max: 1 }, ln: { min: 1, max: 1 }, log: { min: 1, max: 1 },
  log2: { min: 1, max: 1 }, log10: { min: 1, max: 1 }, sqrt: { min: 1, max: 1 },
  cbrt: { min: 1, max: 1 }, abs: { min: 1, max: 1 }, sign: { min: 1, max: 1 },
  floor: { min: 1, max: 1 }, ceil: { min: 1, max: 1 }, round: { min: 1, max: 1 },
  pow: { min: 2, max: 2 }, mod: { min: 2, max: 2 }, hypot: { min: 2, max: 2 },
  atan2: { min: 2, max: 2 },
  sum: { min: 0 }, min: { min: 0 }, max: { min: 0 },
  mean: { min: 1 }, median: { min: 1 }, std: { min: 1 },
  and: { min: 1 }, or: { min: 1 }, not: { min: 1, max: 1 },
  // text functions (P0-④)
  left: { min: 1, max: 2 }, right: { min: 1, max: 2 }, mid: { min: 3, max: 3 },
  len: { min: 1, max: 1 }, trim: { min: 1, max: 1 }, upper: { min: 1, max: 1 }, lower: { min: 1, max: 1 },
  concat: { min: 1 }, value: { min: 1, max: 1 }, text: { min: 2, max: 2 },
  // conditional aggregations (P0-⑤)
  count: { min: 1 }, counta: { min: 1 }, countif: { min: 2, max: 2 },
  sumif: { min: 2, max: 3 }, averageif: { min: 2, max: 3 },
  // lookup & reference + multi-criteria aggregations
  match: { min: 2, max: 3 }, choose: { min: 2 },
  sumifs: { min: 3 }, countifs: { min: 2 }, averageifs: { min: 3 },
  maxifs: { min: 3 }, minifs: { min: 3 },
  // scientific / statistical aggregations
  correl: { min: 2, max: 2 }, slope: { min: 2, max: 2 }, intercept: { min: 2, max: 2 },
  linest: { min: 2, max: 2 }, sumproduct: { min: 1 },
  large: { min: 2, max: 2 }, small: { min: 2, max: 2 }, rank: { min: 2, max: 3 },
  percentile: { min: 2, max: 2 }, quartile: { min: 2, max: 2 }, mode: { min: 1 },
  var: { min: 1 }, varp: { min: 1 }, stdevp: { min: 1 }, geomean: { min: 1 },
  // logic / date-time / engineering (P0-⑥)
  xor: { min: 1 }, switch: { min: 3 },
  date: { min: 3, max: 3 }, time: { min: 3, max: 3 },
  year: { min: 1, max: 1 }, month: { min: 1, max: 1 }, day: { min: 1, max: 1 },
  hour: { min: 1, max: 1 }, minute: { min: 1, max: 1 }, second: { min: 1, max: 1 },
  today: { min: 0 }, now: { min: 0 },
  edate: { min: 2, max: 2 }, eomonth: { min: 2, max: 2 },
  datedif: { min: 3, max: 3 }, weekday: { min: 1, max: 2 }, datevalue: { min: 1, max: 1 },
  convert: { min: 3, max: 3 },
  erf: { min: 1, max: 1 }, erfc: { min: 1, max: 1 },
  delta: { min: 1, max: 2 }, gestep: { min: 1, max: 2 },
}

const FUNCS: Record<string, (args: Val[]) => Val> = {
  sin: (a) => mapEach(a[0] as Elem, m(Math.sin)),
  cos: (a) => mapEach(a[0] as Elem, m(Math.cos)),
  tan: (a) => mapEach(a[0] as Elem, m(Math.tan)),
  asin: (a) => mapEach(a[0] as Elem, m(Math.asin)),
  acos: (a) => mapEach(a[0] as Elem, m(Math.acos)),
  atan: (a) => mapEach(a[0] as Elem, m(Math.atan)),
  sinh: (a) => mapEach(a[0] as Elem, m(Math.sinh)),
  cosh: (a) => mapEach(a[0] as Elem, m(Math.cosh)),
  tanh: (a) => mapEach(a[0] as Elem, m(Math.tanh)),
  exp: (a) => mapEach(a[0] as Elem, m(Math.exp)),
  ln: (a) => mapEach(a[0] as Elem, m(Math.log)),
  log: (a) => mapEach(a[0] as Elem, m(Math.log10)),
  log2: (a) => mapEach(a[0] as Elem, m(Math.log2)),
  log10: (a) => mapEach(a[0] as Elem, m(Math.log10)),
  sqrt: (a) => mapEach(a[0] as Elem, m(Math.sqrt)),
  cbrt: (a) => mapEach(a[0] as Elem, m(Math.cbrt)),
  abs: (a) => mapEach(a[0] as Elem, m(Math.abs)),
  sign: (a) => mapEach(a[0] as Elem, m(Math.sign)),
  floor: (a) => mapEach(a[0] as Elem, m(Math.floor)),
  ceil: (a) => mapEach(a[0] as Elem, m(Math.ceil)),
  round: (a) => mapEach(a[0] as Elem, m(Math.round)),
  pow: (a) => binEach(a[0], a[1], mb(Math.pow)),
  mod: (a) =>
    binEach(a[0], a[1], (x, y) => {
      const yy = toNum(y)
      if (yy === 0) throw new Error(FORMULA_ERROR.DIV0)
      return toNum(x) % yy
    }),
  hypot: (a) => binEach(a[0], a[1], mb(Math.hypot)),
  atan2: (a) => binEach(a[0], a[1], mb(Math.atan2)),
  // aggregations → scalar
  sum: (a) => flat(a).reduce((s, x) => s + x, 0),
  mean: (a) => {
    const f = flat(a)
    return f.length ? f.reduce((s, x) => s + x, 0) / f.length : NaN
  },
  median: (a) => {
    const f = flat(a).filter((x) => Number.isFinite(x)).slice().sort((x, y) => x - y)
    if (!f.length) return NaN
    const m0 = Math.floor(f.length / 2)
    return f.length % 2 ? f[m0] : (f[m0 - 1] + f[m0]) / 2
  },
  std: (a) => {
    const f = flat(a).filter((x) => Number.isFinite(x))
    if (f.length < 2) return NaN
    const m0 = f.reduce((s, x) => s + x, 0) / f.length
    return Math.sqrt(f.reduce((s, x) => s + (x - m0) ** 2, 0) / (f.length - 1))
  },
  min: (a) => {
    const f = flat(a)
    return f.length ? Math.min(...f) : 0
  },
  max: (a) => {
    const f = flat(a)
    return f.length ? Math.max(...f) : 0
  },
  // logic (P0)
  and: (a) => {
    const e = flatElem(a)
    return e.length ? e.every((x) => toBool(x)) : false
  },
  or: (a) => {
    const e = flatElem(a)
    return e.length ? e.some((x) => toBool(x)) : false
  },
  not: (a) => {
    const v = a[0]
    if (Array.isArray(v)) return v.map((x) => !toBool(x))
    return !toBool(v as Elem)
  },
  // text functions (P0-④)
  left: (a) => binEach(a[0], a.length > 1 ? a[1] : 1, (x, y) => fnLeft(x, y)),
  right: (a) => binEach(a[0], a.length > 1 ? a[1] : 1, (x, y) => fnRight(x, y)),
  mid: (a) => ternEach(a[0], a[1], a[2], (x, y, z) => fnMid(x, y, z)),
  len: (a) => mapEach(a[0] as Elem, (x) => fnLen(x)),
  trim: (a) => mapEach(a[0] as Elem, (x) => fnTrim(x)),
  upper: (a) => mapEach(a[0] as Elem, (x) => fnUpper(x)),
  lower: (a) => mapEach(a[0] as Elem, (x) => fnLower(x)),
  value: (a) => mapEach(a[0] as Elem, (x) => fnValue(x)),
  text: (a) => binEach(a[0], a[1], (x, y) => fnText(x, y)),
  concat: (a) => fnConcat(a),
  // conditional aggregations (P0-⑤)
  count: (a) => countNums(a),
  counta: (a) => countA(a),
  countif: (a) => {
    const r = flatElem([a[0]])
    const crit = a[1] as Elem
    return r.filter((x) => matchCriteria(x, crit)).length
  },
  sumif: (a) => {
    const r = flatElem([a[0]])
    const crit = a[1] as Elem
    const s = a.length > 2 ? flatElem([a[2]]) : r
    let sum = 0
    for (let i = 0; i < r.length; i++) {
      if (matchCriteria(r[i], crit)) {
        const sv = s[i]
        const n = typeof sv === 'number' ? sv : toNumSoft(sv as Elem)
        if (Number.isFinite(n)) sum += n
      }
    }
    return sum
  },
  averageif: (a) => {
    const r = flatElem([a[0]])
    const crit = a[1] as Elem
    const s = a.length > 2 ? flatElem([a[2]]) : r
    let sum = 0
    let cnt = 0
    for (let i = 0; i < r.length; i++) {
      if (matchCriteria(r[i], crit)) {
        const sv = s[i]
        const n = typeof sv === 'number' ? sv : toNumSoft(sv as Elem)
        if (Number.isFinite(n)) {
          sum += n
          cnt++
        }
      }
    }
    if (cnt === 0) throw new Error(FORMULA_ERROR.DIV0)
    return sum / cnt
  },
  // ── Lookup & reference (single-dimension inputs) ──────────────────────────
  match: (a) => {
    const lookup = firstElem(a[0])
    const arr = flatElem([a[1]])
    const type = a.length > 2 ? Math.trunc(toNum(a[2] as Elem)) : 1
    if (type === 0) {
      for (let i = 0; i < arr.length; i++)
        if (compareVals(arr[i], lookup) === 0) return i + 1
      throw new Error(FORMULA_ERROR.NA)
    }
    if (type === 1) {
      // largest value ≤ lookup (robust linear scan — no sort requirement)
      let best = -1
      let bestVal: Elem = NaN
      for (let i = 0; i < arr.length; i++) {
        if (compareVals(arr[i], lookup) <= 0 && (best < 0 || compareVals(arr[i], bestVal) > 0)) {
          best = i
          bestVal = arr[i]
        }
      }
      if (best < 0) throw new Error(FORMULA_ERROR.NA)
      return best + 1
    }
    if (type === -1) {
      // smallest value ≥ lookup (robust linear scan — no sort requirement)
      let best = -1
      let bestVal: Elem = NaN
      for (let i = 0; i < arr.length; i++) {
        if (compareVals(arr[i], lookup) >= 0 && (best < 0 || compareVals(arr[i], bestVal) < 0)) {
          best = i
          bestVal = arr[i]
        }
      }
      if (best < 0) throw new Error(FORMULA_ERROR.NA)
      return best + 1
    }
    throw new Error(FORMULA_ERROR.VALUE)
  },
  choose: (a) => {
    const idx = Math.trunc(toNum(a[0] as Elem))
    if (!Number.isInteger(idx) || idx < 1) throw new Error(FORMULA_ERROR.VALUE)
    if (idx >= a.length) throw new Error(FORMULA_ERROR.VALUE)
    return a[idx]
  },
  // ── Multi-criteria aggregations ───────────────────────────────────────────
  sumifs: (a) => {
    if (a.length < 3 || a.length % 2 === 0) throw new Error(FORMULA_ERROR.VALUE)
    const sum = flatElem([a[0]])
    const n = sum.length
    let total = 0
    for (let i = 0; i < n; i++) {
      let ok = true
      for (let p = 1; p < a.length; p += 2) {
        const crit = a[p + 1] as Elem
        const cv = flatElem([a[p]])[i] ?? ''
        if (!matchCriteria(cv, crit)) { ok = false; break }
      }
      if (ok) {
        const sv = sum[i]
        const num = typeof sv === 'number' ? sv : toNumSoft(sv as Elem)
        if (Number.isFinite(num)) total += num
      }
    }
    return total
  },
  countifs: (a) => {
    if (a.length < 2 || a.length % 2 !== 0) throw new Error(FORMULA_ERROR.VALUE)
    const first = flatElem([a[0]])
    const n = first.length
    let cnt = 0
    for (let i = 0; i < n; i++) {
      let ok = true
      for (let p = 0; p < a.length; p += 2) {
        const crit = a[p + 1] as Elem
        const cv = flatElem([a[p]])[i] ?? ''
        if (!matchCriteria(cv, crit)) { ok = false; break }
      }
      if (ok) cnt++
    }
    return cnt
  },
  averageifs: (a) => {
    if (a.length < 3 || a.length % 2 === 0) throw new Error(FORMULA_ERROR.VALUE)
    const sum = flatElem([a[0]])
    const n = sum.length
    let total = 0
    let cnt = 0
    for (let i = 0; i < n; i++) {
      let ok = true
      for (let p = 1; p < a.length; p += 2) {
        const crit = a[p + 1] as Elem
        const cv = flatElem([a[p]])[i] ?? ''
        if (!matchCriteria(cv, crit)) { ok = false; break }
      }
      if (ok) {
        const sv = sum[i]
        const num = typeof sv === 'number' ? sv : toNumSoft(sv as Elem)
        if (Number.isFinite(num)) {
          total += num
          cnt++
        }
      }
    }
    if (cnt === 0) throw new Error(FORMULA_ERROR.DIV0)
    return total / cnt
  },
  maxifs: (a) => {
    if (a.length < 3 || a.length % 2 === 0) throw new Error(FORMULA_ERROR.VALUE)
    const sum = flatElem([a[0]])
    const n = sum.length
    let mx = 0
    let any = false
    for (let i = 0; i < n; i++) {
      let ok = true
      for (let p = 1; p < a.length; p += 2) {
        const crit = a[p + 1] as Elem
        const cv = flatElem([a[p]])[i] ?? ''
        if (!matchCriteria(cv, crit)) { ok = false; break }
      }
      if (ok) {
        const sv = sum[i]
        const num = typeof sv === 'number' ? sv : toNumSoft(sv as Elem)
        if (Number.isFinite(num) && (!any || num > mx)) {
          mx = num
          any = true
        }
      }
    }
    return any ? mx : 0
  },
  minifs: (a) => {
    if (a.length < 3 || a.length % 2 === 0) throw new Error(FORMULA_ERROR.VALUE)
    const sum = flatElem([a[0]])
    const n = sum.length
    let mn = 0
    let any = false
    for (let i = 0; i < n; i++) {
      let ok = true
      for (let p = 1; p < a.length; p += 2) {
        const crit = a[p + 1] as Elem
        const cv = flatElem([a[p]])[i] ?? ''
        if (!matchCriteria(cv, crit)) { ok = false; break }
      }
      if (ok) {
        const sv = sum[i]
        const num = typeof sv === 'number' ? sv : toNumSoft(sv as Elem)
        if (Number.isFinite(num) && (!any || num < mn)) {
          mn = num
          any = true
        }
      }
    }
    return any ? mn : 0
  },
  // ── Scientific / statistical aggregations ────────────────────────────────────
  correl: (a) => {
    // Excel: CORREL(array1, array2) — order is symmetric, but we keep array1=xs.
    const p = numericPairs(flatElem([a[1]]), flatElem([a[0]]))
    if (p.x.length < 2) throw new Error(FORMULA_ERROR.DIV0)
    return pearson(p.x, p.y)
  },
  slope: (a) => {
    // Excel SLOPE(known_ys, known_xs): a[0]=ys, a[1]=xs → p.x must be xs.
    const p = numericPairs(flatElem([a[1]]), flatElem([a[0]]))
    if (p.x.length < 2) throw new Error(FORMULA_ERROR.DIV0)
    return linreg(p.x, p.y).slope
  },
  intercept: (a) => {
    const p = numericPairs(flatElem([a[1]]), flatElem([a[0]]))
    if (p.x.length < 2) throw new Error(FORMULA_ERROR.DIV0)
    return linreg(p.x, p.y).intercept
  },
  // LINEST returns the array [slope, intercept] (Excel array-formula semantics).
  // Direct cell use therefore yields #VALUE! — wrap with INDEX(…,1)/(…,2) or use
  // the scalar SLOPE / INTERCEPT helpers instead.
  linest: (a) => {
    const p = numericPairs(flatElem([a[1]]), flatElem([a[0]]))
    if (p.x.length < 2) throw new Error(FORMULA_ERROR.DIV0)
    const { slope, intercept } = linreg(p.x, p.y)
    return [slope, intercept]
  },
  sumproduct: (a) => {
    if (a.length < 1) throw new Error(FORMULA_ERROR.VALUE)
    const arrs = a.map((x) => flatElem([x]).map(toNumOrZero))
    const n = Math.min(...arrs.map((x) => x.length))
    if (arrs.some((x) => x.length !== n)) throw new Error(FORMULA_ERROR.VALUE)
    let total = 0
    for (let i = 0; i < n; i++) {
      let prod = 1
      for (const arr of arrs) prod *= arr[i]
      total += prod
    }
    return total
  },
  large: (a) => {
    const xs = flat([a[0]])
    const k = Math.trunc(toNum(a[1] as Elem))
    if (k < 1 || k > xs.length) throw new Error(FORMULA_ERROR.NUM)
    return xs.slice().sort((p, q) => q - p)[k - 1]
  },
  small: (a) => {
    const xs = flat([a[0]])
    const k = Math.trunc(toNum(a[1] as Elem))
    if (k < 1 || k > xs.length) throw new Error(FORMULA_ERROR.NUM)
    return xs.slice().sort((p, q) => p - q)[k - 1]
  },
  rank: (a) => {
    const xs = flat([a[1]])
    const num = toNum(a[0] as Elem)
    const order = a.length > 2 ? Math.trunc(toNum(a[2] as Elem)) : 0
    if (!xs.includes(num)) throw new Error(FORMULA_ERROR.NA)
    // descending (default): rank = 1 + # values strictly greater; ties share rank.
    if (order === 0) return 1 + xs.filter((v) => v > num).length
    return 1 + xs.filter((v) => v < num).length
  },
  percentile: (a) => {
    const xs = flat([a[0]]).slice().sort((p, q) => p - q)
    const k = toNum(a[1] as Elem)
    if (k < 0 || k > 1 || xs.length === 0) throw new Error(FORMULA_ERROR.NUM)
    return percentileSorted(xs, k)
  },
  quartile: (a) => {
    const xs = flat([a[0]]).slice().sort((p, q) => p - q)
    const q = Math.trunc(toNum(a[1] as Elem))
    if (q < 0 || q > 4 || xs.length === 0) throw new Error(FORMULA_ERROR.NUM)
    return percentileSorted(xs, q / 4)
  },
  mode: (a) => {
    const xs = flat([a[0]])
    if (xs.length === 0) throw new Error(FORMULA_ERROR.NA)
    const freq = new Map<number, number>()
    let best: number | null = null
    let bestCnt = 0
    for (const v of xs) {
      const c = (freq.get(v) ?? 0) + 1
      freq.set(v, c)
      if (c > bestCnt) {
        bestCnt = c
        best = v
      }
    }
    if (best == null || bestCnt < 2) throw new Error(FORMULA_ERROR.NA)
    return best
  },
  var: (a) => sampleVar(flat(a)),
  varp: (a) => popVar(flat(a)),
  stdevp: (a) => Math.sqrt(popVar(flat(a))),
  geomean: (a) => {
    const xs = flat(a)
    if (xs.length === 0) throw new Error(FORMULA_ERROR.NUM)
    let prod = 1
    for (const v of xs) {
      if (v <= 0) throw new Error(FORMULA_ERROR.NUM)
      prod *= v
    }
    return Math.pow(prod, 1 / xs.length)
  },
  // ── Logic ──
  xor: (a) => {
    const els = flatElem(a)
    let trues = 0
    for (const e of els) if (toBool(e)) trues++
    return (trues % 2) === 1
  },
  // ── Date / time (numbers are Excel serials: days since 1899-12-30) ──
  date: (a) =>
    excelSerial(Math.trunc(toNum(a[0] as Elem)), Math.trunc(toNum(a[1] as Elem)), Math.trunc(toNum(a[2] as Elem))),
  time: (a) => (toNum(a[0] as Elem) * 3600 + toNum(a[1] as Elem) * 60 + toNum(a[2] as Elem)) / 86400,
  year: (a) => fromSerial(toNum(a[0] as Elem)).y,
  month: (a) => fromSerial(toNum(a[0] as Elem)).m,
  day: (a) => fromSerial(toNum(a[0] as Elem)).d,
  hour: (a) => fromSerial(toNum(a[0] as Elem)).h,
  minute: (a) => fromSerial(toNum(a[0] as Elem)).min,
  second: (a) => fromSerial(toNum(a[0] as Elem)).s,
  today: () => todaySerial(),
  now: () => nowSerial(),
  edate: (a) => eDateSerial(toNum(a[0] as Elem), Math.trunc(toNum(a[1] as Elem))),
  eomonth: (a) => eomonthSerial(toNum(a[0] as Elem), Math.trunc(toNum(a[1] as Elem))),
  datedif: (a) => datedif(toNum(a[0] as Elem), toNum(a[1] as Elem), toStr(a[2] as Elem)),
  weekday: (a) => weekdayNum(toNum(a[0] as Elem), a.length > 1 ? Math.trunc(toNum(a[1] as Elem)) : 1),
  datevalue: (a) => dateValue(toStr(a[0] as Elem)),
  // ── Engineering ──
  convert: (a) => convertUnit(toNum(a[0] as Elem), toStr(a[1] as Elem), toStr(a[2] as Elem)),
  erf: (a) => erf(toNum(a[0] as Elem)),
  erfc: (a) => 1 - erf(toNum(a[0] as Elem)),
  delta: (a) => (toNum(a[0] as Elem) === (a.length > 1 ? toNum(a[1] as Elem) : 0) ? 1 : 0),
  gestep: (a) => (toNum(a[0] as Elem) >= (a.length > 1 ? toNum(a[1] as Elem) : 0) ? 1 : 0),
}

function applyBin(op: string, a: Val, b: Val): Val {
  const av = Array.isArray(a)
  const bv = Array.isArray(b)
  if (!av && !bv) return scalarBin(op, a as Elem, b as Elem)
  if (av && !bv) return (a as Vec).map((x) => scalarBin(op, x, b as Elem))
  if (!av && bv) return (b as Vec).map((x) => scalarBin(op, a as Elem, x))
  const A = a as Vec
  const B = b as Vec
  if (A.length !== B.length) throw new Error(`Vector length mismatch (${A.length} vs ${B.length})`)
  return A.map((x, i) => scalarBin(op, x, B[i]))
}

function scalarBin(op: string, x: Elem, y: Elem): number {
  const a = arithNum(x)
  const b = arithNum(y)
  switch (op) {
    case '+':
      return a + b
    case '-':
      return a - b
    case '*':
      return a * b
    case '/':
      if (b === 0) throw new Error(FORMULA_ERROR.DIV0)
      return a / b
    case '^':
      return Math.pow(a, b)
    default:
      throw new Error(`Unknown operator "${op}"`)
  }
}

/** Broadcast a comparison operator over scalars/vectors → boolean(s). */
function applyCompare(op: string, a: Val, b: Val): Val {
  const av = Array.isArray(a)
  const bv = Array.isArray(b)
  const cmp = (x: Elem, y: Elem) => compareOp(op, x, y)
  if (!av && !bv) return cmp(a as Elem, b as Elem)
  if (av && !bv) return (a as Vec).map((x) => cmp(x, b as Elem))
  if (!av && bv) return (b as Vec).map((x) => cmp(a as Elem, x))
  const A = a as Vec
  const B = b as Vec
  if (A.length !== B.length) throw new Error(`Vector length mismatch (${A.length} vs ${B.length})`)
  return A.map((x, i) => cmp(x, B[i]))
}

/** Broadcast the text-concatenation operator (&) over scalars/vectors. */
function applyConcat(a: Val, b: Val): Val {
  const av = Array.isArray(a)
  const bv = Array.isArray(b)
  const cat = (x: Elem, y: Elem) => toStr(x) + toStr(y)
  if (!av && !bv) return cat(a as Elem, b as Elem)
  if (av && !bv) return (a as Vec).map((x) => cat(x, b as Elem))
  if (!av && bv) return (b as Vec).map((x) => cat(a as Elem, x))
  const A = a as Vec
  const B = b as Vec
  if (A.length !== B.length) throw new Error(`Vector length mismatch (${A.length} vs ${B.length})`)
  return A.map((x, i) => cat(x, B[i]))
}

function applyUnary(a: Val): Val {
  return Array.isArray(a) ? a.map((x) => -arithNum(x as Elem)) : -arithNum(a as Elem)
}
/** Excel postfix % operator: divides by 100 (50% → 0.5). Blank → 0, text → #VALUE!. */
function applyPercent(a: Val): Val {
  const f = (x: Elem) => arithNum(x) / 100
  return Array.isArray(a) ? a.map((x) => f(x as Elem)) : f(a as Elem)
}

/** Shared cell / range accessors for both evaluation modes. `rowCount` is needed
 *  to expand whole-column references (`row === -1` sentinel) to every data row. */
function makeAccessors(columns: { name: string; values: (number | string)[] }[], rowCount: number) {
  return {
    resolveCell(col: number, row: number): Val {
      // A column that doesn't exist is an invalid reference (Excel: #REF!).
      // A valid column with a blank/absent row stays NaN (treated as 0 by Excel
      // arithmetic) — NOT an error.
      if (col < 0 || col >= columns.length) throw new Error(FORMULA_ERROR.REF)
      // Whole-column reference (`A`) used as a scalar operand → return the entire
      // column as a vector so aggregations (SUM(A)) consume it; a bare `=A` in a
      // cell is later rejected as #VALUE! by the single-cell guard.
      if (row === -1) {
        const c = columns[col]
        if (!c) return []
        return c.values.map((v) => (v === undefined ? NaN : typeof v === 'number' ? v : typeof v === 'string' ? v : Number(v)))
      }
      const c = columns[col]
      if (!c) return NaN
      const v = c.values[row]
      if (v === undefined) return NaN
      return typeof v === 'number' ? v : typeof v === 'string' ? v : Number(v)
    },
    resolveRange(c0: number, r0: number, c1: number, r1: number): Val {
      if (c0 < 0 || c1 < 0 || c0 >= columns.length || c1 >= columns.length)
        throw new Error(FORMULA_ERROR.REF)
      // Whole-column endpoints: `A:A` → [0, rowCount); `A1:A` → [0, rowCount);
      // `A:A5` → [0, 4]. Anchors are irrelevant to expansion (no fill logic yet).
      const rr0 = r0 === -1 ? 0 : r0
      const rr1 = r1 === -1 ? rowCount - 1 : r1
      const out: Elem[] = []
      for (let cc = c0; cc <= c1; cc++) {
        const c = columns[cc]
        if (!c) continue
        for (let rr = rr0; rr <= rr1; rr++) {
          const v = c.values[rr]
          if (v === undefined) out.push(NaN)
          else out.push(typeof v === 'number' ? v : typeof v === 'string' ? v : Number(v))
        }
      }
      return out
    },
  }
}

function makeColumnEnv(columns: FormulaColumn[], rowCount: number): EvalEnv {
  const byName = new Map(columns.map((c) => [c.name, c]))
  const acc = makeAccessors(columns, rowCount)
  return {
    rowCount,
    resolveVar(name: string): Val {
      if (name === 'pi') return Math.PI
      if (name === 'e') return Math.E
      if (name === 'true' || name === 'TRUE') return true
      if (name === 'false' || name === 'FALSE') return false
      const exact = byName.get(name)
      if (exact) return exact.values
      // single uppercase letter → columns[0..25]
      if (/^[A-Z]$/.test(name)) {
        const idx = name.charCodeAt(0) - 65
        const col = columns[idx]
        if (col) return col.values
      }
      throw new Error(`Unknown column or variable "${name}"`)
    },
    resolveCell: acc.resolveCell,
    resolveRange: acc.resolveRange,
  }
}

// ── Evaluator ──────────────────────────────────────────────────────────────
function evalNode(node: Node, env: EvalEnv): Val {
  switch (node.t) {
    case 'num':
      return node.v
    case 'str':
      return node.v
    case 'err':
      throw new Error(node.err)
    case 'var':
      return env.resolveVar(node.name)
    case 'cellref':
      return env.resolveCell(node.col, node.row)
    case 'range':
      return env.resolveRange(node.c0, node.r0, node.c1, node.r1)
    case 'unary':
      return node.op === '%' ? applyPercent(evalNode(node.a, env)) : applyUnary(evalNode(node.a, env))
    case 'bin': {
      const a = evalNode(node.a, env)
      const b = evalNode(node.b, env)
      if (node.op === '&') return applyConcat(a, b)
      if (COMPARE_OPS.has(node.op)) return applyCompare(node.op, a, b)
      return applyBin(node.op, a, b)
    }
    case 'call': {
      const name = node.name.toLowerCase()
      // IF: lazy evaluation — only the taken branch is evaluated, so e.g.
      // =IF(A1>0, 1/A1, 0) never divides by zero when A1<=0.
      if (name === 'if') {
        if (node.args.length < 2) throw new Error(FORMULA_ERROR.VALUE)
        const rawCond = evalNode(node.args[0], env)
        // Vector condition → broadcast element-wise (Excel array-aware IF).
        if (Array.isArray(rawCond)) {
          const t = evalNode(node.args[1], env)
          const f = node.args[2] ? evalNode(node.args[2], env) : false
          return rawCond.map((c, i) => {
            const branch = toBool(c as Elem) ? t : f
            return Array.isArray(branch) ? branch[i] : branch
          })
        }
        if (toBool(rawCond as Elem)) return evalNode(node.args[1], env)
        return node.args[2] ? evalNode(node.args[2], env) : false
      }
      // IFERROR: catch any evaluation error and return the fallback value.
      // IFERROR: catch any evaluation error and return the fallback value. When the
      // first argument is a vector (e.g. a range), errors are substituted per-element
      // with the (optionally broadcast) fallback — matching Excel's array semantics.
      if (name === 'iferror') {
        if (node.args.length < 1) throw new Error(FORMULA_ERROR.VALUE)
        let v: Val
        try {
          v = evalNode(node.args[0], env)
        } catch {
          return node.args[1] ? evalNode(node.args[1], env) : ''
        }
        if (Array.isArray(v)) {
          const fb = node.args[1] ? evalNode(node.args[1], env) : ''
          const fba = Array.isArray(fb) ? (fb as Elem[]) : null
          return v.map((x, i) => (isErrorElem(x) ? (fba ? fba[Math.min(i, fba.length - 1)] : (fb as Elem)) : x))
        }
        if (isErrorElem(v as Elem)) return node.args[1] ? evalNode(node.args[1], env) : ''
        return v
      }
      // IFS(cond1,val1,cond2,val2,…): return the value of the first TRUE condition,
      // evaluated left-to-right. Odd arg count → #VALUE!; no match → #N/A (Excel).
      if (name === 'ifs') {
        if (node.args.length < 2 || node.args.length % 2 !== 0) throw new Error(FORMULA_ERROR.VALUE)
        for (let i = 0; i < node.args.length; i += 2) {
          if (toBool(evalNode(node.args[i], env) as Elem)) return evalNode(node.args[i + 1], env)
        }
        throw new Error(FORMULA_ERROR.NA)
      }
      // IFNA(value, fallback): like IFERROR but catches ONLY #N/A; other errors
      // (e.g. #DIV/0!, #REF!) propagate unchanged. Vectorized like IFERROR.
      if (name === 'ifna') {
        if (node.args.length < 2) throw new Error(FORMULA_ERROR.VALUE)
        let v: Val
        try {
          v = evalNode(node.args[0], env)
        } catch (e) {
          if (e instanceof Error && e.message === FORMULA_ERROR.NA) return node.args[1] ? evalNode(node.args[1], env) : ''
          throw e
        }
        if (Array.isArray(v)) {
          const fb = evalNode(node.args[1], env)
          const fba = Array.isArray(fb) ? (fb as Elem[]) : null
          return v.map((x, i) =>
            x === FORMULA_ERROR.NA ? (fba ? fba[Math.min(i, fba.length - 1)] : (fb as Elem)) : x
          )
        }
        if (v === FORMULA_ERROR.NA) return evalNode(node.args[1], env)
        return v
      }
      // SWITCH(expr, v1,r1, v2,r2, …, [default]): evaluate expr once, then return
      // the result paired with the first matching value. Lazy — only the taken
      // value branch is evaluated. An odd arg count adds a trailing default; if no
      // match and no default → #N/A (Excel).
      if (name === 'switch') {
        if (node.args.length < 3) throw new Error(FORMULA_ERROR.VALUE)
        // SWITCH(expr, v1,r1, v2,r2, …, [default]): arg layout is `1 + 2n + d`,
        // so an EVEN arg count carries a trailing default, an ODD count does not.
        const hasDefault = node.args.length % 2 === 0
        const expr = evalNode(node.args[0], env)
        const lastPair = hasDefault ? node.args.length - 2 : node.args.length - 1
        for (let i = 1; i + 1 <= lastPair; i += 2) {
          const cand = evalNode(node.args[i], env)
          if (Array.isArray(cand) || Array.isArray(expr)) {
            const cv = Array.isArray(cand) ? cand : [cand]
            const ev = Array.isArray(expr) ? expr : [expr]
            let hit = false
            for (let k = 0; k < Math.max(cv.length, ev.length); k++) {
              if (compareVals(cv[k % cv.length] as Elem, ev[k % ev.length] as Elem) === 0) { hit = true; break }
            }
            if (hit) return evalNode(node.args[i + 1], env)
          } else if (compareVals(cand as Elem, expr as Elem) === 0) {
            return evalNode(node.args[i + 1], env)
          }
        }
        if (hasDefault) return evalNode(node.args[node.args.length - 1], env)
        throw new Error(FORMULA_ERROR.NA)
      }
      // ── Lookup & reference: need the raw AST to recover 2-D range shape ──
      // INDEX(array, row_num, [col_num]): 1-based, 0 = whole row/column.
      if (name === 'index') {
        if (node.args.length < 2 || node.args.length > 3) throw new Error(FORMULA_ERROR.VALUE)
        const data = getRangeData(node.args[0], env)
        const rowNum = Math.trunc(toNum(firstElem(evalNode(node.args[1], env)) as Elem))
        const colNum = node.args.length > 2 ? Math.trunc(toNum(firstElem(evalNode(node.args[2], env)) as Elem)) : 1
        if (rowNum === 0 || colNum === 0) {
          if (rowNum === 0 && colNum === 0) throw new Error(FORMULA_ERROR.VALUE)
          const out: Elem[] = []
          if (colNum === 0) {
            const r = rowNum - 1
            for (let c = 0; c < data.cols; c++) out.push(data.flat[c * data.rows + r])
          } else {
            const c = colNum - 1
            for (let r = 0; r < data.rows; r++) out.push(data.flat[c * data.rows + r])
          }
          return out
        }
        if (rowNum < 1 || rowNum > data.rows || colNum < 1 || colNum > data.cols)
          throw new Error(FORMULA_ERROR.REF)
        return data.flat[(colNum - 1) * data.rows + (rowNum - 1)]
      }
      // VLOOKUP(lookup, table, col_idx, [range_lookup=true]): search first column.
      if (name === 'vlookup') {
        if (node.args.length < 3 || node.args.length > 4) throw new Error(FORMULA_ERROR.VALUE)
        const lookup = firstElem(evalNode(node.args[0], env))
        const data = getRangeData(node.args[1], env)
        const colIdx = Math.trunc(toNum(firstElem(evalNode(node.args[2], env)) as Elem))
        const rangeLookup = node.args.length > 3 ? toBool(firstElem(evalNode(node.args[3], env)) as Elem) : true
        if (colIdx < 1 || colIdx > data.cols) throw new Error(FORMULA_ERROR.REF)
        let found = -1
        if (!rangeLookup) {
          for (let r = 0; r < data.rows; r++)
            if (compareVals(data.flat[r], lookup) === 0) { found = r; break }
          if (found < 0) throw new Error(FORMULA_ERROR.NA)
        } else {
          for (let r = 0; r < data.rows; r++) {
            const c = compareVals(data.flat[r], lookup)
            if (c <= 0) found = r
            else break
          }
          if (found < 0) throw new Error(FORMULA_ERROR.NA)
        }
        return data.flat[(colIdx - 1) * data.rows + found]
      }
      // HLOOKUP(lookup, table, row_idx, [range_lookup=true]): search first row.
      if (name === 'hlookup') {
        if (node.args.length < 3 || node.args.length > 4) throw new Error(FORMULA_ERROR.VALUE)
        const lookup = firstElem(evalNode(node.args[0], env))
        const data = getRangeData(node.args[1], env)
        const rowIdx = Math.trunc(toNum(firstElem(evalNode(node.args[2], env)) as Elem))
        const rangeLookup = node.args.length > 3 ? toBool(firstElem(evalNode(node.args[3], env)) as Elem) : true
        if (rowIdx < 1 || rowIdx > data.rows) throw new Error(FORMULA_ERROR.REF)
        let found = -1
        if (!rangeLookup) {
          for (let c = 0; c < data.cols; c++)
            if (compareVals(data.flat[c * data.rows], lookup) === 0) { found = c; break }
          if (found < 0) throw new Error(FORMULA_ERROR.NA)
        } else {
          for (let c = 0; c < data.cols; c++) {
            const cmp = compareVals(data.flat[c * data.rows], lookup)
            if (cmp <= 0) found = c
            else break
          }
          if (found < 0) throw new Error(FORMULA_ERROR.NA)
        }
        return data.flat[found * data.rows + (rowIdx - 1)]
      }
      // XLOOKUP(lookup, lookup_array, return_array, [if_not_found], [match_mode=0], [search_mode=1]).
      if (name === 'xlookup') {
        if (node.args.length < 3 || node.args.length > 6) throw new Error(FORMULA_ERROR.VALUE)
        const lookup = firstElem(evalNode(node.args[0], env))
        const la = getRangeData(node.args[1], env)
        const ra = getRangeData(node.args[2], env)
        const ifNotFound = node.args.length > 3 ? node.args[3] : null
        const matchMode = node.args.length > 4 ? Math.trunc(toNum(firstElem(evalNode(node.args[4], env)) as Elem)) : 0
        const searchMode = node.args.length > 5 ? Math.trunc(toNum(firstElem(evalNode(node.args[5], env)) as Elem)) : 1
        const L = Math.min(la.flat.length, ra.flat.length)
        const dir = searchMode === -1 ? -1 : 1
        const order: number[] = []
        for (let i = dir === 1 ? 0 : L - 1; dir === 1 ? i < L : i >= 0; i += dir) order.push(i)
        let found = -1
        if (matchMode === 0 || matchMode === 2) {
          for (const i of order) {
            const eq = matchMode === 2
              ? wildcardMatch(toStr(la.flat[i]), toStr(lookup))
              : compareVals(la.flat[i], lookup) === 0
            if (eq) { found = i; break }
          }
        } else if (matchMode === -1) {
          // exact, else next smaller (largest value ≤ lookup)
          for (const i of order) {
            const c = compareVals(la.flat[i], lookup)
            if (c === 0) { found = i; break }
            if (c < 0) found = i
            else if (dir === 1) break
          }
        } else if (matchMode === 1) {
          // exact, else next larger (smallest value ≥ lookup)
          for (const i of order) {
            const c = compareVals(la.flat[i], lookup)
            if (c === 0) { found = i; break }
            if (c > 0) { found = i; break }
          }
        }
        if (found < 0) {
          if (ifNotFound == null) throw new Error(FORMULA_ERROR.NA)
          return evalNode(ifNotFound, env)
        }
        return ra.flat[found]
      }
      const fn = FUNCS[name]
      if (!fn) throw new Error(FORMULA_ERROR.NAME)
      const ar = ARITY[name]
      const args = node.args.map((a) => evalNode(a, env))
      if (ar) {
        if (args.length < ar.min) throw new Error(FORMULA_ERROR.VALUE)
        if (ar.max != null && args.length > ar.max) throw new Error(FORMULA_ERROR.VALUE)
      }
      const out = fn(args)
      // Domain-error detection (#NUM!) only applies to *numeric* results
      // (sqrt(-1), log(-5), …). Boolean/string results (logic & text functions,
      // IF, IFERROR) never raise #NUM!.
      const numericOut =
        typeof out === 'number' || (Array.isArray(out) && out.every((x) => typeof x === 'number'))
      if (numericOut) {
        const allFinite = args.every((a) =>
          Array.isArray(a) ? a.every((x) => Number.isFinite(x)) : Number.isFinite(a as number)
        )
        if (allFinite) {
          const bad = (x: number) => !Number.isFinite(x)
          if (Array.isArray(out)) {
            if ((out as number[]).some(bad)) throw new Error(FORMULA_ERROR.NUM)
          } else if (bad(out as number)) {
            throw new Error(FORMULA_ERROR.NUM)
          }
        }
      }
      return out
    }
  }
}

/**
 * Evaluate a column (vectorised) formula against the given columns.
 * @returns {ok:true, values} on success, or {ok:false, error} on any failure.
 */
export function evaluateFormula(expr: string, columns: FormulaColumn[]): EvalResult {
  const trimmed = (expr ?? '').trim()
  if (!trimmed) return { ok: false, error: 'Formula is empty' }
  const rowCount = columns.reduce((m, c) => Math.max(m, c.values.length), 0)
  try {
    const toks = tokenize(trimmed)
    if (toks.length === 0) return { ok: false, error: 'Formula is empty' }
    const ast = new Parser(toks).parse()
    const env = makeColumnEnv(columns, rowCount)
    const result = evalNode(ast, env)
    let raw: Elem[]
    if (Array.isArray(result)) {
      if (result.length !== rowCount) {
        return { ok: false, error: `Result length (${result.length}) does not match row count (${rowCount})` }
      }
      raw = result
    } else {
      raw = new Array(rowCount).fill(result as Elem)
    }
    // Derived columns store numbers; coerce booleans→0/1 and text→NaN for storage.
    const values: number[] = raw.map(toNumSoft)
    return { ok: true, values }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Evaluate a single-cell (scalar) formula against the dataset's columns.
 * Supports spreadsheet-style cell coordinates (`A1`), ranges (`A1:B5`), absolute
 * anchors (`$A$1`, `$A1`, `A$1`), and whole-column references (`A`, `A:A`,
 * `A1:A`, `A:A5`) — in addition to the shared function set. A bare whole-column
 * reference used directly as a cell value (`=A`) yields `#VALUE!`; inside an
 * aggregation (`=SUM(A)`, `=AVERAGE(A:A)`) it expands to every data row.
 *
 * @returns {ok:true, value} (a scalar number or string), or {ok:false, error}.
 */
export function evaluateCellFormula(
  expr: string,
  columns: CellFormulaColumn[]
): { ok: boolean; value?: number | string; error?: string } {
  const trimmed = (expr ?? '').trim()
  if (!trimmed) return { ok: false, error: 'Formula is empty' }
  const body = trimmed.startsWith('=') ? trimmed.slice(1) : trimmed
  const rowCount = Math.max(0, ...columns.map((c) => c.values.length))
  try {
    const toks = tokenize(body)
    if (toks.length === 0) return { ok: false, error: 'Formula is empty' }
    const ast = new Parser(toks).parse()
    const acc = makeAccessors(columns, rowCount)
    const env: EvalEnv = {
      rowCount,
      resolveVar(name: string): Val {
        if (name === 'pi') return Math.PI
        if (name === 'e') return Math.E
        if (name === 'true' || name === 'TRUE') return true
        if (name === 'false' || name === 'FALSE') return false
        throw new Error(
          `Unknown name "${name}" in cell formula (use A1-style cell references, e.g. A1, B2:B10)`
        )
      },
      resolveCell: acc.resolveCell,
      resolveRange: acc.resolveRange,
    }
    const result = evalNode(ast, env)
    if (Array.isArray(result)) {
      // A range (vector) leaked into a single-cell formula. Ranges are only valid
      // inside aggregations like SUM(A1:B5) that consume the vector and return a
      // scalar. Used directly as a cell value, or as an operand of a scalar
      // function/operator (e.g. `=A1:B5`, `=SQRT(A1:B5)`, `=A1:B5*2`), legacy
      // Excel rejects this as #VALUE! — so do we.
      throw new Error(FORMULA_ERROR.VALUE)
    }
    if (typeof result === 'boolean') {
      return { ok: true, value: result ? 'TRUE' : 'FALSE' }
    }
    return { ok: true, value: result as number | string }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/**
 * Extract every cell coordinate referenced by a cell formula (ranges are
 * expanded to all covered cells). Used to build the dependency graph for cycle
 * detection. Returns [] on parse failure. Coordinates are 0-based.
 */
export function extractCellRefs(
  expr: string,
  rowCount = 0
): Array<{ col: number; row: number }> {
  const trimmed = (expr ?? '').trim()
  const body = trimmed.startsWith('=') ? trimmed.slice(1) : trimmed
  try {
    const toks = tokenize(body)
    if (toks.length === 0) return []
    const ast = new Parser(toks).parse()
    const out: Array<{ col: number; row: number }> = []
    const walk = (n: Node) => {
      if (n.t === 'cellref') {
        // Whole-column reference (`A`, row === -1) → every data row.
        if (n.row === -1) {
          for (let rr = 0; rr < rowCount; rr++) out.push({ col: n.col, row: rr })
        } else out.push({ col: n.col, row: n.row })
      } else if (n.t === 'range') {
        const rr0 = n.r0 === -1 ? 0 : n.r0
        const rr1 = n.r1 === -1 ? rowCount - 1 : n.r1
        for (let cc = n.c0; cc <= n.c1; cc++)
          for (let rr = rr0; rr <= rr1; rr++) out.push({ col: cc, row: rr })
      } else if (n.t === 'unary') walk(n.a)
      else if (n.t === 'bin') {
        walk(n.a)
        walk(n.b)
      } else if (n.t === 'err') {
        // no references inside an error literal
      } else if (n.t === 'call') n.args.forEach(walk)
    }
    walk(ast)
    return out
  } catch {
    return []
  }
}

/**
 * Rewrite every A1-style column reference inside a cell-formula string so it keeps
 * pointing at the same physical column after the columns array is resized or
 * reordered. Row numbers are preserved (0-based `row` is never touched). The
 * `shift` callback maps an OLD 0-based column index to a NEW one, or returns
 * `null` to mark the reference as invalid (emitted as `#REF!`, mirroring Excel).
 *
 * Works on both storage styles (`=A1` / `A1`) and on ranges (`A1:B5`), absolute
 * anchors (`$A$1`, `$A1`, `A$1`), bare whole-column references (`A`) and partial
 * whole-column ranges (`A:A`, `A1:A`, `A:A5`); it ignores function names, strings,
 * and numbers. `$` anchors are round-tripped verbatim (they affect only the
 * not-yet-implemented fill/copy behaviour, not the column index). The formula is
 * re-serialised from the token stream, so surrounding whitespace is normalised and
 * numeric literals are rendered canonically (e.g. `2.5E-4` → `0.00025`) — the
 * result is always a valid, semantically identical formula. On parse failure the
 * original string is returned untouched (better a possibly-stale value than a
 * destroyed formula).
 */
export function remapCellFormulaColumns(
  expr: string,
  shift: (col: number) => number | null
): string {
  const trimmed = (expr ?? '').trim()
  if (!trimmed) return expr
  const hadEq = trimmed.startsWith('=')
  const body = hadEq ? trimmed.slice(1) : trimmed
  try {
    const toks = tokenize(body)
    if (toks.length === 0) return expr
    let out = ''
    for (const t of toks) {
      switch (t.k) {
        case 'cellref': {
          const nc = shift(t.col)
          if (nc == null) { out += '#REF!'; break }
          // Whole-column reference (`row === -1`): emit only the column letters
          // (plus an absolute-col `$` anchor if present); no row number.
          const letters = indexToColLetters(nc)
          if (t.row === -1) out += (t.absCol ? '$' : '') + letters
          else out += (t.absCol ? '$' : '') + letters + (t.absRow ? '$' : '') + (t.row + 1)
          break
        }
        case 'range': {
          const c0 = shift(t.c0)
          const c1 = shift(t.c1)
          if (c0 == null || c1 == null) { out += '#REF!'; break }
          const a0 = (t.absCol0 ? '$' : '') + indexToColLetters(c0) + (t.r0 === -1 ? '' : (t.absRow0 ? '$' : '') + (t.r0 + 1))
          const a1 = (t.absCol1 ? '$' : '') + indexToColLetters(c1) + (t.r1 === -1 ? '' : (t.absRow1 ? '$' : '') + (t.r1 + 1))
          out += a0 + ':' + a1
          break
        }
        case 'id': {
          // A single uppercase letter is a whole-column reference (columns[idx]).
          if (/^[A-Z]$/.test(t.v)) {
            const nc = shift(t.v.charCodeAt(0) - 65)
            out += nc == null ? '#REF!' : indexToColLetters(nc)
          } else {
            out += t.v
          }
          break
        }
        case 'str':
          out += '"' + t.v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
          break
        case 'err':
          out += t.v
          break
        case 'num':
          out += String(t.v)
          break
        case 'op':
          out += t.v
          break
        case 'lp':
          out += '('
          break
        case 'rp':
          out += ')'
          break
        case 'comma':
          out += ','
          break
      }
    }
    return hadEq ? '=' + out : out
  } catch {
    return expr
  }
}

/**
 * Shift every cell/range reference in a formula by (rowShift, colShift),
 * honouring `$` anchors (absolute rows/columns are not shifted). This is the
 * building block for Excel-style autofill: a formula copied to a new cell
 * keeps absolute refs but advances relative refs by the drag distance.
 *
 * Returns the same string unchanged if it has no references or fails to parse.
 */
export function remapCellFormulaRefs(
  expr: string,
  rowShift: number,
  colShift: number
): string {
  const trimmed = (expr ?? '').trim()
  if (!trimmed) return expr
  const hadEq = trimmed.startsWith('=')
  const body = hadEq ? trimmed.slice(1) : trimmed
  try {
    const toks = tokenize(body)
    if (toks.length === 0) return expr
    let out = ''
    for (const t of toks) {
      switch (t.k) {
        case 'cellref': {
          const nc = t.absCol ? t.col : t.col + colShift
          if (nc < 0) { out += '#REF!'; break }
          const letters = indexToColLetters(nc)
          if (t.row === -1) out += (t.absCol ? '$' : '') + letters
          else {
            const nr = t.absRow ? t.row : t.row + rowShift
            if (nr < 0) { out += '#REF!'; break }
            out += (t.absCol ? '$' : '') + letters + (t.absRow ? '$' : '') + (nr + 1)
          }
          break
        }
        case 'range': {
          const c0 = t.absCol0 ? t.c0 : t.c0 + colShift
          const c1 = t.absCol1 ? t.c1 : t.c1 + colShift
          if (c0 < 0 || c1 < 0) { out += '#REF!'; break }
          const r0 = t.r0 === -1 ? -1 : (t.absRow0 ? t.r0 : t.r0 + rowShift)
          const r1 = t.r1 === -1 ? -1 : (t.absRow1 ? t.r1 : t.r1 + rowShift)
          if ((r0 !== -1 && r0 < 0) || (r1 !== -1 && r1 < 0)) { out += '#REF!'; break }
          const a0 = (t.absCol0 ? '$' : '') + indexToColLetters(c0) + (t.r0 === -1 ? '' : (t.absRow0 ? '$' : '') + (r0 + 1))
          const a1 = (t.absCol1 ? '$' : '') + indexToColLetters(c1) + (t.r1 === -1 ? '' : (t.absRow1 ? '$' : '') + (r1 + 1))
          out += a0 + ':' + a1
          break
        }
        case 'id': {
          if (/^[A-Z]$/.test(t.v)) {
            const nc = (t.v.charCodeAt(0) - 65) + colShift
            out += nc < 0 ? '#REF!' : indexToColLetters(nc)
          } else {
            out += t.v
          }
          break
        }
        case 'str':
          out += '"' + t.v.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'
          break
        case 'err':
          out += t.v
          break
        case 'num':
          out += String(t.v)
          break
        case 'op':
          out += t.v
          break
        case 'lp':
          out += '('
          break
        case 'rp':
          out += ')'
          break
        case 'comma':
          out += ','
          break
      }
    }
    return hadEq ? '=' + out : out
  } catch {
    return expr
  }
}

// ── Formula function catalogue (for Excel-style autocomplete) ────────────────
export interface FormulaFunctionInfo {
  /** Function name as typed in a formula, e.g. `sum`. */
  name: string
  /** Argument signature shown in the autocomplete hint, e.g. `…` or `x,y`. */
  args: string
  /** Short human-readable description (Chinese). */
  desc: string
}

/**
 * Every function recognised by BOTH the column and cell formula evaluators.
 * Powers the autocomplete dropdown in the DataViewer cell editor. The `name`
 * values correspond 1:1 to the keys of the internal `FUNCS` map above.
 */
export const FORMULA_FUNCTIONS: FormulaFunctionInfo[] = [
  { name: 'sin', args: 'x', desc: '正弦（弧度）' },
  { name: 'cos', args: 'x', desc: '余弦（弧度）' },
  { name: 'tan', args: 'x', desc: '正切（弧度）' },
  { name: 'asin', args: 'x', desc: '反正弦（弧度）' },
  { name: 'acos', args: 'x', desc: '反余弦（弧度）' },
  { name: 'atan', args: 'x', desc: '反正切（弧度）' },
  { name: 'sinh', args: 'x', desc: '双曲正弦' },
  { name: 'cosh', args: 'x', desc: '双曲余弦' },
  { name: 'tanh', args: 'x', desc: '双曲正切' },
  { name: 'exp', args: 'x', desc: 'e 的 x 次方' },
  { name: 'ln', args: 'x', desc: '自然对数' },
  { name: 'log', args: 'x', desc: '常用对数（以 10 为底）' },
  { name: 'log2', args: 'x', desc: '以 2 为底的对数' },
  { name: 'log10', args: 'x', desc: '以 10 为底的对数' },
  { name: 'sqrt', args: 'x', desc: '平方根' },
  { name: 'cbrt', args: 'x', desc: '立方根' },
  { name: 'abs', args: 'x', desc: '绝对值' },
  { name: 'sign', args: 'x', desc: '符号函数（−1 / 0 / 1）' },
  { name: 'floor', args: 'x', desc: '向下取整' },
  { name: 'ceil', args: 'x', desc: '向上取整' },
  { name: 'round', args: 'x', desc: '四舍五入到整数' },
  { name: 'pow', args: 'x,y', desc: 'x 的 y 次方' },
  { name: 'mod', args: 'x,y', desc: 'x 除以 y 的余数' },
  { name: 'hypot', args: 'x,y', desc: '欧氏距离 √(x²+y²)' },
  { name: 'atan2', args: 'y,x', desc: '点 (x,y) 的极角' },
  { name: 'sum', args: '…', desc: '求和' },
  { name: 'mean', args: '…', desc: '算术平均值' },
  { name: 'median', args: '…', desc: '中位数' },
  { name: 'std', args: '…', desc: '样本标准差' },
  { name: 'min', args: '…', desc: '最小值' },
  { name: 'max', args: '…', desc: '最大值' },
  { name: 'if', args: 'cond,true,false', desc: '条件判断（为真返 true，否则 false）' },
  { name: 'iferror', args: 'value,fallback', desc: '若 value 为错误则返回 fallback' },
  { name: 'and', args: '…', desc: '逻辑与（全部为真才为真）' },
  { name: 'or', args: '…', desc: '逻辑或（任一为真即为真）' },
  { name: 'not', args: 'x', desc: '逻辑非' },
  { name: 'left', args: 'text,n', desc: '返回文本左侧 n 个字符' },
  { name: 'right', args: 'text,n', desc: '返回文本右侧 n 个字符' },
  { name: 'mid', args: 'text,start,len', desc: '从 start 位起取 len 个字符' },
  { name: 'len', args: 'text', desc: '文本长度' },
  { name: 'trim', args: 'text', desc: '去除首尾及多余空格' },
  { name: 'upper', args: 'text', desc: '转大写' },
  { name: 'lower', args: 'text', desc: '转小写' },
  { name: 'concat', args: '…', desc: '连接所有参数为文本' },
  { name: 'value', args: 'text', desc: '将文本转为数值' },
  { name: 'text', args: 'value,format', desc: '按格式将数值格式化为文本' },
  { name: 'count', args: '…', desc: '统计数值单元格个数' },
  { name: 'counta', args: '…', desc: '统计非空单元格个数' },
  { name: 'countif', args: 'range,criteria', desc: '按条件计数' },
  { name: 'sumif', args: 'range,criteria,sum', desc: '按条件求和' },
  { name: 'averageif', args: 'range,criteria,avg', desc: '按条件求平均' },
]

/** Convert a 0-based column index to a spreadsheet column label
 *  (0 → A, 25 → Z, 26 → AA, 27 → AB, …). Inverse of `colLettersToIndex`. */
export function indexToColLetters(i: number): string {
  let s = ''
  let n = i + 1
  while (n > 0) {
    const rem = (n - 1) % 26
    s = String.fromCharCode(65 + rem) + s
    n = Math.floor((n - 1) / 26)
  }
  return s
}
