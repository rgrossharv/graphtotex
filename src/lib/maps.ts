import type { MathNode } from 'mathjs';

/**
 * Maps F: R^n -> R^n (n = 2 or 3) written as `(x, y) -> (f, g)`: a numerical check of whether F is a
 * diffeomorphism or homeomorphism on a box, and the deformed grid lines used to animate it.
 */

export type MapFn = (...args: number[]) => number;
export type Box = Array<[number, number]>;

export type MapVerdictKind = 'diffeomorphism' | 'homeomorphism' | 'neither' | 'undefined';

export interface MapVerdict {
  kind: MapVerdictKind;
  /** One sentence for the row, e.g. why it is not a diffeomorphism and where. */
  detail: string;
}

const NON_SMOOTH_FUNCTIONS = new Set(['abs']);
const NON_SMOOTH_OPERATORS = new Set(['mod', 'factorial', 'equal', 'unequal', 'larger', 'largerEq', 'smaller', 'smallerEq', 'and', 'or', 'xor', 'not']);

/** True when the formulas use something that can have corners or jumps (abs, mod, comparisons, a ? b : c). */
export function mayBeNonSmooth(nodes: MathNode[]): boolean {
  return nodes.some((node) => node.filter((child) => {
    if (child.type === 'ConditionalNode') return true;
    if (child.type === 'FunctionNode') return NON_SMOOTH_FUNCTIONS.has((child as unknown as { fn: { name?: string } }).fn.name ?? '');
    if (child.type === 'OperatorNode') return NON_SMOOTH_OPERATORS.has((child as unknown as { fn: string }).fn);
    return false;
  }).length > 0);
}

const fmt = (value: number) => {
  if (Math.abs(value) < 1e-9) return '0';
  const rounded = Number(value.toPrecision(3));
  return String(rounded);
};
const point = (p: ArrayLike<number>) => `(${Array.from(p, fmt).join(', ')})`;

function evaluate(fns: MapFn[], p: ArrayLike<number>, out: Float64Array, offset = 0): boolean {
  const args = Array.from(p);
  let ok = true;
  for (let k = 0; k < fns.length; k += 1) {
    const value = fns[k](...args);
    out[offset + k] = value;
    if (!Number.isFinite(value)) ok = false;
  }
  return ok;
}

function distance(a: ArrayLike<number>, b: ArrayLike<number>, ao = 0, bo = 0, n = 2): number {
  let sum = 0;
  for (let k = 0; k < n; k += 1) sum += (a[ao + k] - b[bo + k]) ** 2;
  return Math.sqrt(sum);
}

function determinant(m: number[][]): number {
  if (m.length === 2) return m[0][0] * m[1][1] - m[0][1] * m[1][0];
  return m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
    - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
    + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
}

function jacobian(fns: MapFn[], p: number[], h: number): number[][] | null {
  const n = p.length;
  const plus = new Float64Array(n);
  const minus = new Float64Array(n);
  const columns: number[][] = [];
  for (let j = 0; j < n; j += 1) {
    const a = p.slice(); a[j] += h;
    const b = p.slice(); b[j] -= h;
    if (!evaluate(fns, a, plus) || !evaluate(fns, b, minus)) return null;
    columns.push(Array.from({ length: n }, (_, i) => (plus[i] - minus[i]) / (2 * h)));
  }
  // m[i][j] = dF_i / dx_j
  return Array.from({ length: n }, (_, i) => columns.map((column) => column[i]));
}

/**
 * Decide numerically whether F is a diffeomorphism or homeomorphism of the box onto its image.
 *
 * - Continuity: neighbouring samples whose images are unusually far apart are bisected; a continuous
 *   map's gap shrinks to nothing, a jump does not.
 * - One-to-one: the Jacobian determinant must not change sign (a fold), and the boundary's image must wind
 *   around every image point at most once (otherwise some points are covered twice).
 * - Smoothness: the Jacobian determinant must stay finite and away from zero (otherwise the inverse is
 *   not differentiable), and formulas with abs, mod, comparisons or conditionals are searched for corners.
 *
 * The box is compact, so a continuous one-to-one map is automatically a homeomorphism onto its image.
 * This is strong numerical evidence on the sampled box, not a proof.
 */
export function classifyMap(fns: MapFn[], box: Box, nonSmoothFormula: boolean): MapVerdict {
  const n = fns.length;
  const count = n === 2 ? 97 : 21;
  const steps = box.map(([min, max]) => (max - min) / (count - 1));
  const total = count ** n;
  const images = new Float64Array(total * n);
  const coords = (index: number): number[] => {
    const p: number[] = [];
    let rest = index;
    for (let k = 0; k < n; k += 1) {
      p.push(box[k][0] + (rest % count) * steps[k]);
      rest = Math.floor(rest / count);
    }
    return p;
  };
  const strides = Array.from({ length: n }, (_, k) => count ** k);
  const axisIndex = (index: number, k: number) => Math.floor(index / strides[k]) % count;

  for (let index = 0; index < total; index += 1) {
    const p = coords(index);
    if (!evaluate(fns, p, images, index * n)) {
      return { kind: 'undefined', detail: `F is undefined at ${point(p)}, so it is not a map of the whole visible region.` };
    }
  }

  // Image spacing between grid neighbours.
  const local = new Float64Array(total).fill(Infinity);
  const gaps: number[] = [];
  const pairs: Array<[number, number, number]> = [];
  for (let index = 0; index < total; index += 1) {
    for (let k = 0; k < n; k += 1) {
      if (axisIndex(index, k) === count - 1) continue;
      const other = index + strides[k];
      const d = distance(images, images, index * n, other * n, n);
      gaps.push(d);
      pairs.push([index, other, d]);
      if (d < local[index]) local[index] = d;
      if (d < local[other]) local[other] = d;
    }
  }
  const sortedGaps = gaps.slice().sort((a, b) => a - b);
  const medianGap = sortedGaps[Math.floor(sortedGaps.length / 2)] || 1;

  // Continuity: bisect unusually large gaps.
  const suspicious = pairs.filter(([, , d]) => d > 6 * medianGap).sort((a, b) => b[2] - a[2]).slice(0, 200);
  const fa = new Float64Array(n), fb = new Float64Array(n), fm = new Float64Array(n);
  for (const [i, j, d] of suspicious) {
    let a = coords(i), b = coords(j);
    evaluate(fns, a, fa);
    evaluate(fns, b, fb);
    for (let iteration = 0; iteration < 40; iteration += 1) {
      const m = a.map((value, k) => (value + b[k]) / 2);
      if (!evaluate(fns, m, fm)) return { kind: 'undefined', detail: `F is undefined at ${point(m)}.` };
      if (distance(fa, fm, 0, 0, n) >= distance(fm, fb, 0, 0, n)) { b = m; fb.set(fm); } else { a = m; fa.set(fm); }
    }
    if (distance(fa, fb, 0, 0, n) > d * 0.25) {
      const at = a.map((value, k) => (value + b[k]) / 2);
      return { kind: 'neither', detail: `Not continuous: F jumps near ${point(at)}, so it is not a homeomorphism.` };
    }
  }

  // Jacobian determinant: folds, zeros and blow-ups.
  const h = Math.min(...steps) * 1e-3;
  const dets = new Float64Array(total);
  let positive = -1, negative = -1;
  for (let index = 0; index < total; index += 1) {
    const m = jacobian(fns, coords(index), h);
    const det = m ? determinant(m) : Number.NaN;
    dets[index] = det;
  }
  const finiteAbs = Array.from(dets).filter(Number.isFinite).map(Math.abs).sort((a, b) => a - b);
  const typical = finiteAbs[Math.floor(finiteAbs.length / 2)] || 0;
  const zero = Math.max(typical * 1e-6, 1e-300);
  for (let index = 0; index < total; index += 1) {
    if (dets[index] > zero && positive < 0) positive = index;
    if (dets[index] < -zero && negative < 0) negative = index;
  }
  if (positive >= 0 && negative >= 0) {
    // Report the sign change between a positive and a negative sample along a line.
    let fold = coords(positive);
    for (let index = 0; index < total; index += 1) {
      for (let k = 0; k < n; k += 1) {
        if (axisIndex(index, k) === count - 1) continue;
        const other = index + strides[k];
        if (dets[index] * dets[other] < 0) {
          const a = coords(index), b = coords(other);
          fold = a.map((value, c) => (value + b[c]) / 2);
          index = total;
          break;
        }
      }
    }
    return { kind: 'neither', detail: `Not one-to-one: det J changes sign near ${point(fold)}, so F folds the region over itself.` };
  }

  // One-to-one, topologically: with no fold, the number of points mapping to q equals the winding number
  // (2D) or degree (3D) of the boundary's image around q. Anything covered twice proves F is not one-to-one.
  const covered = n === 2
    ? coveredTwice2D(images, count, coords)
    : coveredTwice3D(images, count, coords);
  if (covered) {
    return {
      kind: 'neither',
      detail: `Not one-to-one: points near ${point(covered.image)} are covered ${covered.times} times (one of them comes from ${point(covered.from)}).`
    };
  }

  // Homeomorphism from here on; now check smoothness of F and of its inverse.
  for (let index = 0; index < total; index += 1) {
    const det = dets[index];
    if (!Number.isFinite(det) || Math.abs(det) > typical * 1e6) {
      return { kind: 'homeomorphism', detail: `Homeomorphism, not a diffeomorphism: F is not differentiable at ${point(coords(index))}.` };
    }
  }
  // det J can vanish between samples (x^3 at x = 0 when 0 is not a sample), so refine each small local
  // minimum of |det J| with a short search before deciding.
  const absDet = (p: number[]) => {
    const m = jacobian(fns, p, h);
    return m ? Math.abs(determinant(m)) : Number.NaN;
  };
  const minima: number[] = [];
  for (let index = 0; index < total; index += 1) {
    const value = Math.abs(dets[index]);
    if (value > typical * 0.05) continue;
    let isMinimum = true;
    for (let k = 0; k < n && isMinimum; k += 1) {
      const a = axisIndex(index, k);
      if (a > 0 && Math.abs(dets[index - strides[k]]) < value) isMinimum = false;
      if (a < count - 1 && Math.abs(dets[index + strides[k]]) < value) isMinimum = false;
    }
    if (isMinimum) minima.push(index);
  }
  minima.sort((a, b) => Math.abs(dets[a]) - Math.abs(dets[b]));
  for (const index of minima.slice(0, 40)) {
    const p = coords(index);
    let best = Math.abs(dets[index]);
    for (let round = 0; round < 4; round += 1) {
      for (let k = 0; k < n; k += 1) {
        // Ternary search along axis k within one grid step.
        let lo = Math.max(box[k][0], p[k] - steps[k]), hi = Math.min(box[k][1], p[k] + steps[k]);
        for (let iteration = 0; iteration < 24; iteration += 1) {
          const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
          const q1 = p.slice(); q1[k] = m1;
          const q2 = p.slice(); q2[k] = m2;
          if (absDet(q1) <= absDet(q2)) hi = m2; else lo = m1;
        }
        const q = p.slice(); q[k] = (lo + hi) / 2;
        const value = absDet(q);
        if (value < best) { best = value; p[k] = q[k]; }
      }
    }
    if (best <= Math.max(zero, typical * 1e-6)) {
      return {
        kind: 'homeomorphism',
        detail: `Homeomorphism, not a diffeomorphism: det J = 0 at ${point(p)}, so the inverse is not differentiable there.`
      };
    }
  }

  if (nonSmoothFormula) {
    const corner = findCorner(fns, pairs, coords, steps, n);
    if (corner) {
      return { kind: 'homeomorphism', detail: `Homeomorphism, not a diffeomorphism: F has a corner near ${point(corner)}.` };
    }
  }

  const absDets = Array.from(dets, Math.abs);
  const lo = Math.min(...absDets), hi = Math.max(...absDets);
  const reversing = positive < 0;
  const range = hi - lo <= hi * 1e-6
    ? `det J = ${reversing ? '−' : ''}${fmt(hi)} everywhere`
    : `|det J| stays between ${fmt(lo)} and ${fmt(hi)}`;
  return {
    kind: 'diffeomorphism',
    detail: `Diffeomorphism on the visible region: ${range}${reversing ? ' (orientation-reversing)' : ''}.`
  };
}

interface Covering { image: number[]; from: number[]; times: number }

/** Winding number of the image of the box's boundary around the image of each interior sample. */
function coveredTwice2D(images: Float64Array, count: number, coords: (index: number) => number[]): Covering | null {
  const boundary: number[] = [];
  const at = (i: number, j: number) => j * count + i;
  for (let i = 0; i < count - 1; i += 1) boundary.push(at(i, 0));
  for (let j = 0; j < count - 1; j += 1) boundary.push(at(count - 1, j));
  for (let i = count - 1; i > 0; i -= 1) boundary.push(at(i, count - 1));
  for (let j = count - 1; j > 0; j -= 1) boundary.push(at(0, j));
  const bx = boundary.map((index) => images[index * 2]);
  const by = boundary.map((index) => images[index * 2 + 1]);
  const m = boundary.length;

  for (let j = 1; j < count - 1; j += 1) {
    for (let i = 1; i < count - 1; i += 1) {
      const index = at(i, j);
      const qx = images[index * 2], qy = images[index * 2 + 1];
      let angle = 0;
      for (let k = 0; k < m; k += 1) {
        const ax = bx[k] - qx, ay = by[k] - qy;
        const cx = bx[(k + 1) % m] - qx, cy = by[(k + 1) % m] - qy;
        angle += Math.atan2(ax * cy - ay * cx, ax * cx + ay * cy);
      }
      const times = Math.abs(Math.round(angle / (2 * Math.PI)));
      if (times >= 2) return { image: [qx, qy], from: coords(index), times };
    }
  }
  return null;
}

/** Degree of the image of the box's boundary surface around images of interior samples, via solid angles. */
function coveredTwice3D(images: Float64Array, count: number, coords: (index: number) => number[]): Covering | null {
  const at = (i: number, j: number, k: number) => (k * count + j) * count + i;
  const triangles: number[] = [];
  const last = count - 1;
  // Each face of the cube, triangulated with outward-facing orientation.
  const face = (corner: (u: number, v: number) => number, flip: boolean) => {
    for (let v = 0; v < last; v += 1) {
      for (let u = 0; u < last; u += 1) {
        const a = corner(u, v), b = corner(u + 1, v), c = corner(u + 1, v + 1), d = corner(u, v + 1);
        if (flip) triangles.push(a, c, b, a, d, c);
        else triangles.push(a, b, c, a, c, d);
      }
    }
  };
  face((u, v) => at(u, v, last), false); // z = max, normal +z
  face((u, v) => at(u, v, 0), true); // z = min, normal -z
  face((u, v) => at(last, u, v), false); // x = max, normal +x
  face((u, v) => at(0, u, v), true); // x = min, normal -x
  face((u, v) => at(v, last, u), false); // y = max, normal +y
  face((u, v) => at(v, 0, u), true); // y = min, normal -y

  const stride = Math.max(1, Math.floor(count / 7));
  for (let k = 1; k < last; k += stride) {
    for (let j = 1; j < last; j += stride) {
      for (let i = 1; i < last; i += stride) {
        const index = at(i, j, k);
        const qx = images[index * 3], qy = images[index * 3 + 1], qz = images[index * 3 + 2];
        let solid = 0;
        for (let t = 0; t < triangles.length; t += 3) {
          const p = triangles[t] * 3, q = triangles[t + 1] * 3, r = triangles[t + 2] * 3;
          const ax = images[p] - qx, ay = images[p + 1] - qy, az = images[p + 2] - qz;
          const bx = images[q] - qx, by = images[q + 1] - qy, bz = images[q + 2] - qz;
          const cx = images[r] - qx, cy = images[r + 1] - qy, cz = images[r + 2] - qz;
          const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz), lc = Math.hypot(cx, cy, cz);
          const triple = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
          const denominator = la * lb * lc + (ax * bx + ay * by + az * bz) * lc
            + (ax * cx + ay * cy + az * cz) * lb + (bx * cx + by * cy + bz * cz) * la;
          solid += 2 * Math.atan2(triple, denominator);
        }
        const times = Math.abs(Math.round(solid / (4 * Math.PI)));
        if (times >= 2) return { image: [qx, qy, qz], from: coords(index), times };
      }
    }
  }
  return null;
}

/** Look for a jump in a directional derivative between grid neighbours (a corner such as abs(x) at 0). */
function findCorner(
  fns: MapFn[],
  pairs: Array<[number, number, number]>,
  coords: (index: number) => number[],
  steps: number[],
  n: number
): number[] | null {
  const derivative = (p: number[], axis: number, h: number): Float64Array | null => {
    const a = p.slice(); a[axis] += h;
    const b = p.slice(); b[axis] -= h;
    const fa = new Float64Array(n), fb = new Float64Array(n);
    if (!evaluate(fns, a, fa) || !evaluate(fns, b, fb)) return null;
    return fa.map((value, k) => (value - fb[k]) / (2 * h));
  };
  const jumps: Array<{ a: number[]; b: number[]; axis: number; size: number }> = [];
  for (const [i, j] of pairs) {
    const a = coords(i), b = coords(j);
    const axis = a.findIndex((value, k) => value !== b[k]);
    const h = steps[axis] * 1e-3;
    const da = derivative(a, axis, h), db = derivative(b, axis, h);
    if (!da || !db) continue;
    jumps.push({ a, b, axis, size: distance(da, db, 0, 0, n) });
  }
  const sizes = jumps.map((jump) => jump.size).sort((x, y) => x - y);
  const medianJump = sizes[Math.floor(sizes.length / 2)] || 0;
  const candidates = jumps.filter((jump) => jump.size > 1e-6 && jump.size > 4 * medianJump)
    .sort((x, y) => y.size - x.size).slice(0, 100);
  for (const { a: start, b: end, axis, size } of candidates) {
    let a = start, b = end;
    for (let iteration = 0; iteration < 30; iteration += 1) {
      const m = a.map((value, k) => (value + b[k]) / 2);
      const width = Math.abs(b[axis] - a[axis]);
      const h = width * 1e-3;
      const da = derivative(a, axis, h), dm = derivative(m, axis, h), db = derivative(b, axis, h);
      if (!da || !dm || !db) break;
      if (distance(da, dm, 0, 0, n) >= distance(dm, db, 0, 0, n)) b = m; else a = m;
    }
    const width = Math.abs(b[axis] - a[axis]);
    const da = derivative(a, axis, width * 1e-3), db = derivative(b, axis, width * 1e-3);
    // A smooth derivative's change shrinks with the interval; a corner's stays put.
    if (da && db && distance(da, db, 0, 0, n) > size * 0.25) return a.map((value, k) => (value + b[k]) / 2);
  }
  return null;
}

/** The blend t to draw: animated unless the row is paused (then its slider value, default 1). */
export function mapBlend(row: { mapPlaying?: boolean; mapT?: number }, now: number, forceAnimate = false): number {
  return forceAnimate || row.mapPlaying !== false ? animationT(now) : row.mapT ?? 1;
}

/** Length of one identity -> F -> identity loop, in milliseconds. */
export const ANIMATION_PERIOD = 4000;

/** Ease 0 -> 1 -> 0 over `period` milliseconds. */
export function animationT(now: number, period = ANIMATION_PERIOD): number {
  return (1 - Math.cos((2 * Math.PI * (now % period)) / period)) / 2;
}

/** F_t(p) = (1 - t) p + t F(p): the straight-line blend from the identity to F. */
function blend(fns: MapFn[], p: number[], t: number, out: Float64Array): boolean {
  if (!evaluate(fns, p, out)) return false;
  for (let k = 0; k < p.length; k += 1) out[k] = (1 - t) * p[k] + t * out[k];
  return true;
}

/** One deformed grid line: the axis it ran along before mapping, and its points (n numbers each). */
export interface MapLine {
  axis: number;
  points: Float64Array;
}

/**
 * Images under F_t of grid lines across the box: lines parallel to each axis at the given positions,
 * each sampled `samples` times. Returns polylines as flat coordinate arrays (n numbers per point),
 * broken where F is undefined or jumps.
 */
export function mapGridLines(fns: MapFn[], box: Box, positions: number[][], t: number, samples: number): MapLine[] {
  const n = fns.length;
  const lines: MapLine[] = [];
  const out = new Float64Array(n);
  const spans = box.map(([min, max]) => max - min);
  const jump = Math.max(...spans) * 2;

  const trace = (axis: number, fixed: number[]) => {
    let current: number[] = [];
    let previous: number[] | null = null;
    const finish = () => {
      if (current.length >= 2 * n) lines.push({ axis, points: Float64Array.from(current) });
      current = [];
    };
    for (let s = 0; s <= samples; s += 1) {
      const p = fixed.slice();
      p[axis] = box[axis][0] + (spans[axis] * s) / samples;
      if (!blend(fns, p, t, out)) { finish(); previous = null; continue; }
      const image = Array.from(out);
      if (previous && distance(previous, image, 0, 0, n) > jump) finish();
      current.push(...image);
      previous = image;
    }
    finish();
  };

  for (let axis = 0; axis < n; axis += 1) {
    const others = Array.from({ length: n }, (_, k) => k).filter((k) => k !== axis);
    const combos: number[][] = others.length === 1
      ? positions[others[0]].map((value) => [value])
      : positions[others[0]].flatMap((a) => positions[others[1]].map((b) => [a, b]));
    for (const combo of combos) {
      const fixed = new Array(n).fill(0);
      others.forEach((k, index) => { fixed[k] = combo[index]; });
      trace(axis, fixed);
    }
  }
  return lines;
}

/** Evenly spaced positions across [min, max], including both ends. */
export function linePositions(min: number, max: number, count: number): number[] {
  return Array.from({ length: count }, (_, index) => min + ((max - min) * index) / (count - 1));
}
