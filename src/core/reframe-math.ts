/**
 * Small numeric helpers of the auto reframe (src/core/reframe.ts): optimal
 * assignment (Hungarian algorithm), box overlap, a 1-D gaussian filter and the
 * Ramer–Douglas–Peucker line simplification. Pure, no Node imports: the web
 * interface uses them too.
 */

/** A box `[x1, y1, x2, y2]` (any unit; the reframe uses fractions of the source frame). */
export type Box = [number, number, number, number];

/** Intersection over union of two boxes (0 when they do not touch). */
export function iou(a: readonly number[], b: readonly number[]): number {
  const w = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const h = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  const union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Minimum-cost assignment of rows to columns (Hungarian algorithm, O(n²m)).
 * `cost` is rows × cols (rectangular is fine). Returns, for each row, the
 * column it gets, or -1 when there are more rows than columns and the row got
 * none. Every column is used at most once and the total cost is minimal.
 */
export function hungarian(cost: readonly (readonly number[])[]): number[] {
  const rows = cost.length;
  if (!rows) return [];
  const cols = cost[0].length;
  if (!cols) return new Array(rows).fill(-1);
  // The classic formulation needs rows <= cols: solve the transpose otherwise.
  if (rows > cols) {
    const tr = Array.from({ length: cols }, (_, j) => Array.from({ length: rows }, (_, i) => cost[i][j]));
    const colToRow = hungarian(tr);
    const out = new Array(rows).fill(-1);
    colToRow.forEach((r, c) => {
      if (r >= 0) out[r] = c;
    });
    return out;
  }
  const n = rows;
  const m = cols;
  const INF = Number.POSITIVE_INFINITY;
  const u = new Float64Array(n + 1);
  const v = new Float64Array(m + 1);
  const p = new Int32Array(m + 1); // p[j]: row (1-based) assigned to column j
  const way = new Int32Array(m + 1);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Float64Array(m + 1).fill(INF);
    const used = new Uint8Array(m + 1);
    do {
      used[j0] = 1;
      const i0 = p[j0];
      let delta = INF;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1][j - 1] - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else minv[j] -= delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0);
  }
  const out = new Array(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) out[p[j] - 1] = j - 1;
  return out;
}

/**
 * Gaussian smoothing of a series (`sigma` in samples), edges extended with
 * their nearest value (scipy's `gaussian_filter1d(mode="nearest")`, kernel
 * truncated at 4 sigma).
 */
export function gaussianSmooth(values: readonly number[], sigma: number): number[] {
  const n = values.length;
  if (n === 0 || !(sigma > 0)) return [...values];
  const radius = Math.max(1, Math.ceil(4 * sigma));
  const kernel = new Float64Array(2 * radius + 1);
  let sum = 0;
  for (let k = -radius; k <= radius; k++) {
    const w = Math.exp((-0.5 * k * k) / (sigma * sigma));
    kernel[k + radius] = w;
    sum += w;
  }
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -radius; k <= radius; k++) {
      const j = Math.min(n - 1, Math.max(0, i + k));
      acc += values[j] * kernel[k + radius];
    }
    out[i] = acc / sum;
  }
  return out;
}

/**
 * Ramer–Douglas–Peucker: the indices of the points to keep so that the
 * polyline through them stays within `tolerance` (vertical distance, the
 * value's unit) of every point. The first and last points are always kept.
 */
export function rdp(ts: readonly number[], vs: readonly number[], tolerance: number): number[] {
  const n = ts.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1;
    let at = -1;
    const dt = ts[b] - ts[a];
    for (let i = a + 1; i < b; i++) {
      // Distance in value at the same time: what the linear interpolation gets wrong.
      const lin = dt > 0 ? vs[a] + ((vs[b] - vs[a]) * (ts[i] - ts[a])) / dt : vs[a];
      const d = Math.abs(vs[i] - lin);
      if (d > worst) {
        worst = d;
        at = i;
      }
    }
    if (at >= 0 && worst > tolerance) {
      keep[at] = 1;
      stack.push([a, at], [at, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Median of a non-empty list. */
export function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
