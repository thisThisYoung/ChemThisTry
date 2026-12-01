/**
 * Descriptive statistics for a numeric column. NaN / non-finite entries are
 * ignored when counting and aggregating (they count toward neither `n` nor any
 * statistic), which matches how blank cells behave in the data table.
 */

export interface DescriptiveStats {
  /** Count of finite (non-NaN) values. */
  n: number
  sum: number
  mean: number
  /** Sample standard deviation (denominator n−1). NaN when n < 2. */
  sd: number
  /** Standard error = sd / √n. NaN when n < 2. */
  se: number
  /** Relative standard deviation, %. sd / mean × 100. NaN when mean === 0. */
  rsd: number
  min: number
  max: number
  median: number
}

export function quantileSorted(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN
  if (sorted.length === 1) return sorted[0]
  const pos = (sorted.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  return sorted[base + 1] !== undefined
    ? sorted[base] + rest * (sorted[base + 1] - sorted[base])
    : sorted[base]
}

/** Box-plot five-number summary plus the arithmetic mean. Null when empty. */
export interface FiveNum {
  min: number
  q1: number
  median: number
  q3: number
  max: number
  mean: number
}

export function fiveNum(values: number[]): FiveNum | null {
  const valid = values.filter((v) => Number.isFinite(v))
  const n = valid.length
  if (n === 0) return null
  const s = valid.slice().sort((a, b) => a - b)
  const mean = valid.reduce((acc, x) => acc + x, 0) / n
  return {
    min: s[0],
    q1: quantileSorted(s, 0.25),
    median: quantileSorted(s, 0.5),
    q3: quantileSorted(s, 0.75),
    max: s[n - 1],
    mean,
  }
}

/** Histogram / binning strategy. 'fixed' requires an explicit bin count. */
export type BinMethod = 'sturges' | 'scott' | 'fd' | 'fixed'

/** Standard normal probability density at `x` for N(mean, sd²). */
export function normalPdf(x: number, mean: number, sd: number): number {
  if (!(sd > 0)) return 0
  const z = (x - mean) / sd
  return Math.exp(-0.5 * z * z) / (sd * Math.sqrt(2 * Math.PI))
}

/** Automatic bin count for a sample under the given method (clamped 4–50). */
export function autoBins(values: number[], method: BinMethod = 'sturges'): number {
  const valid = values.filter((v) => Number.isFinite(v))
  const n = valid.length
  if (n < 2) return 4
  const min = Math.min(...valid)
  const max = Math.max(...valid)
  const range = max - min
  if (range <= 0) return 4
  if (method === 'sturges') {
    return Math.min(50, Math.max(4, Math.ceil(Math.log2(n) + 1)))
  }
  const mean = valid.reduce((a, b) => a + b, 0) / n
  const sd = Math.sqrt(valid.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1))
  if (method === 'scott') {
    const h = (3.49 * sd) / Math.cbrt(n)
    return Math.min(50, Math.max(4, Math.ceil(range / (h || 1))))
  }
  // Freedman–Diaconis
  const sorted = valid.slice().sort((a, b) => a - b)
  const iqr = quantileSorted(sorted, 0.75) - quantileSorted(sorted, 0.25)
  if (!(iqr > 0)) return Math.min(50, Math.max(4, Math.ceil(Math.log2(n) + 1)))
  const h = (2 * iqr) / Math.cbrt(n)
  return Math.min(50, Math.max(4, Math.ceil(range / (h || 1))))
}

export interface HistBins {
  n: number
  minV: number
  maxV: number
  binWidth: number
  /** Bin centre x-coordinates (length = bin count). */
  centers: number[]
  /** Frequency count per bin (length = bin count). */
  counts: number[]
}

/** Bin finite values into a histogram. Pure / node-testable. */
export function binData(values: number[], bins?: number, method: BinMethod = 'sturges'): HistBins {
  const valid = values.filter((v) => Number.isFinite(v))
  const n = valid.length
  const minV = n ? Math.min(...valid) : 0
  const maxV = n ? Math.max(...valid) : 1
  let b = bins && bins > 0 ? Math.round(bins) : autoBins(valid, method)
  b = Math.min(100, Math.max(1, b))
  const binWidth = (maxV - minV) / b || 1
  const counts = new Array(b).fill(0)
  for (const v of valid) {
    const idx = Math.min(b - 1, Math.floor((v - minV) / binWidth))
    counts[idx]++
  }
  const centers: number[] = []
  for (let i = 0; i < b; i++) centers.push(minV + (i + 0.5) * binWidth)
  return { n, minV, maxV, binWidth, centers, counts }
}

export function describe(values: number[]): DescriptiveStats {
  const valid = values.filter((v) => Number.isFinite(v))
  const n = valid.length
  if (n === 0) {
    return { n: 0, sum: NaN, mean: NaN, sd: NaN, se: NaN, rsd: NaN, min: NaN, max: NaN, median: NaN }
  }
  const sum = valid.reduce((s, x) => s + x, 0)
  const mean = sum / n
  const sorted = valid.slice().sort((a, b) => a - b)
  const min = sorted[0]
  const max = sorted[sorted.length - 1]
  const median = quantileSorted(sorted, 0.5)
  if (n < 2) {
    return { n, sum, mean, sd: NaN, se: NaN, rsd: NaN, min, max, median }
  }
  const variance = valid.reduce((s, x) => s + (x - mean) ** 2, 0) / (n - 1)
  const sd = Math.sqrt(variance)
  const se = sd / Math.sqrt(n)
  const rsd = mean !== 0 ? (sd / mean) * 100 : NaN
  return { n, sum, mean, sd, se, rsd, min, max, median }
}
