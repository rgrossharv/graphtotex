import type { PreparedExpression3D, Viewport3D } from '../types';
import { parseParamRange, parseSurfaceDomainBounds } from './mathParser3d';

export interface Bounds3D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

/**
 * World-space geometry for one expression. It depends only on the expression and the viewport bounds,
 * never on the camera, so rotating or zooming the camera only re-projects it.
 */
export interface ExpressionGeometry {
  /** Shared xyz vertices; quads and lines index into them so each vertex is projected once per frame. */
  vertices: Float64Array;
  vertexCount: number;
  /** Four vertex indices per quad, in order around the face. */
  quads: Uint32Array;
  quadCount: number;
  /** Unit normal per quad (3 numbers each) for shaded surfaces, or null for unshaded ones. */
  normals: Float64Array | null;
  /** Two vertex indices per line segment. */
  lines: Uint32Array;
  lineCount: number;
}

const EMPTY: ExpressionGeometry = {
  vertices: new Float64Array(0),
  vertexCount: 0,
  quads: new Uint32Array(0),
  quadCount: 0,
  normals: null,
  lines: new Uint32Array(0),
  lineCount: 0
};

class GrowableIndices {
  data: Uint32Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Uint32Array(Math.max(4, capacity));
  }
  push(value: number) {
    if (this.length === this.data.length) {
      const next = new Uint32Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = value;
  }
  trimmed() {
    return this.data.slice(0, this.length);
  }
}

class GrowableArray {
  data: Float64Array;
  length = 0;
  constructor(capacity = 1024) {
    this.data = new Float64Array(capacity);
  }
  reserve(extra: number) {
    if (this.length + extra <= this.data.length) return;
    let size = this.data.length * 2;
    while (size < this.length + extra) size *= 2;
    const next = new Float64Array(size);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push3(a: number, b: number, c: number) {
    this.reserve(3);
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  trimmed() {
    return this.data.slice(0, this.length);
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const surfaceResolution = (samples: number) => clamp(Math.round(Math.sqrt(samples) * 1.35), 12, 80);
export const parametricSurfaceResolution = (samples: number) => clamp(Math.round(Math.sqrt(samples) * 2.2), 12, 140);
export const curveResolution = (samples: number) => clamp(Math.round(samples * 4), 64, 16000);
export const implicitResolution = (samples: number) => clamp(Math.round(Math.sqrt(samples) * 3.2), 16, 100);

function inBox(b: Bounds3D, x: number, y: number, z: number) {
  return x >= b.xMin && x <= b.xMax && y >= b.yMin && y <= b.yMax && z >= b.zMin && z <= b.zMax;
}

function computeNormals(vertices: Float64Array, quads: Uint32Array, quadCount: number): Float64Array {
  const normals = new Float64Array(quadCount * 3);
  for (let q = 0; q < quadCount; q += 1) {
    const a = quads[q * 4] * 3, b = quads[q * 4 + 1] * 3, c = quads[q * 4 + 2] * 3, d = quads[q * 4 + 3] * 3;
    // Cross product of the diagonals is robust for non-planar quads.
    const ax = vertices[c] - vertices[a], ay = vertices[c + 1] - vertices[a + 1], az = vertices[c + 2] - vertices[a + 2];
    const bx = vertices[d] - vertices[b], by = vertices[d + 1] - vertices[b + 1], bz = vertices[d + 2] - vertices[b + 2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const length = Math.hypot(nx, ny, nz) || 1;
    normals[q * 3] = nx / length;
    normals[q * 3 + 1] = ny / length;
    normals[q * 3 + 2] = nz / length;
  }
  return normals;
}

/** z = f(x, y), sampled on a grid and clipped to the z bounds. */
function buildExplicit(expr: PreparedExpression3D, b: Bounds3D): ExpressionGeometry {
  const f = expr.evaluator;
  if (!f) return EMPTY;
  const xDomain = parseSurfaceDomainBounds(expr.domainXMin, expr.domainXMax, b.xMin, b.xMax);
  const yDomain = parseSurfaceDomainBounds(expr.domainYMin, expr.domainYMax, b.yMin, b.yMax);
  const xMin = Math.max(xDomain.min, b.xMin);
  const xMax = Math.min(xDomain.max, b.xMax);
  const yMin = Math.max(yDomain.min, b.yMin);
  const yMax = Math.min(yDomain.max, b.yMax);
  if (xMax <= xMin || yMax <= yMin) return EMPTY;

  const n = surfaceResolution(expr.samples);
  const xs = (xMax - xMin) / n;
  const ys = (yMax - yMin) / n;
  const stride = n + 1;
  const vertices = new Float64Array(stride * stride * 3);

  for (let yi = 0; yi <= n; yi += 1) {
    for (let xi = 0; xi <= n; xi += 1) {
      const x = xMin + xi * xs;
      const y = yMin + yi * ys;
      const z = f(x, y);
      const o = (yi * stride + xi) * 3;
      vertices[o] = x;
      vertices[o + 1] = y;
      vertices[o + 2] = z === null || z < b.zMin || z > b.zMax ? Number.NaN : z;
    }
  }

  return gridGeometry(vertices, n, n, false);
}

/** Turn an (nu+1) x (nv+1) grid of vertices into quads plus wireframe lines; NaN vertices leave holes. */
function gridGeometry(vertices: Float64Array, nu: number, nv: number, shaded: boolean): ExpressionGeometry {
  const stride = nu + 1;
  const ok = (i: number, j: number) => !Number.isNaN(vertices[(j * stride + i) * 3 + 2]);
  const quads = new GrowableIndices(nu * nv * 4);
  const lines = new GrowableIndices((nu + 1) * (nv + 1) * 4);

  for (let j = 0; j < nv; j += 1) {
    for (let i = 0; i < nu; i += 1) {
      if (!ok(i, j) || !ok(i + 1, j) || !ok(i + 1, j + 1) || !ok(i, j + 1)) continue;
      const base = j * stride + i;
      quads.push(base);
      quads.push(base + 1);
      quads.push(base + stride + 1);
      quads.push(base + stride);
    }
  }

  for (let j = 0; j <= nv; j += 1) {
    for (let i = 0; i <= nu; i += 1) {
      if (!ok(i, j)) continue;
      const base = j * stride + i;
      if (i < nu && ok(i + 1, j)) { lines.push(base); lines.push(base + 1); }
      if (j < nv && ok(i, j + 1)) { lines.push(base); lines.push(base + stride); }
    }
  }

  const quadData = quads.trimmed();
  const quadCount = quadData.length / 4;
  const lineData = lines.trimmed();
  return {
    vertices,
    vertexCount: vertices.length / 3,
    quads: quadData,
    quadCount,
    normals: shaded ? computeNormals(vertices, quadData, quadCount) : null,
    lines: lineData,
    lineCount: lineData.length / 2
  };
}

/** A parametric row's interval for parameter 0 or 1, honouring defaults of polar forms. */
export function paramRange(expr: PreparedExpression3D, index: 0 | 1, b: Bounds3D): { min: number; max: number } {
  const kind = expr.paramDefaults?.[index] ?? 'angle';
  const fallback = kind === 'halfAngle' ? { min: 0, max: Math.PI }
    : kind === 'z' ? { min: b.zMin, max: b.zMax }
    : kind === 'radius' ? {
      min: 0,
      // The largest disk around the z axis that fits the x and y bounds, so the edge stays round.
      max: Math.min(Math.max(Math.abs(b.xMin), Math.abs(b.xMax)), Math.max(Math.abs(b.yMin), Math.abs(b.yMax)))
    }
    : { min: 0, max: 2 * Math.PI };
  return index === 0
    ? parseParamRange(expr.paramMin ?? '', expr.paramMax ?? '', fallback)
    : parseParamRange(expr.param2Min ?? '', expr.param2Max ?? '', fallback);
}

/** (x(u,v), y(u,v), z(u,v)) on a parameter grid. */
function buildParametricSurface(expr: PreparedExpression3D, b: Bounds3D): ExpressionGeometry {
  const fns = expr.paramEvaluators;
  if (!fns) return EMPTY;
  const uRange = paramRange(expr, 0, b);
  const vRange = paramRange(expr, 1, b);
  const n = parametricSurfaceResolution(expr.samples);
  const stride = n + 1;
  const pts = new Float64Array(stride * stride * 3);
  const du = (uRange.max - uRange.min) / n;
  const dv = (vRange.max - vRange.min) / n;

  for (let j = 0; j <= n; j += 1) {
    const v = vRange.min + j * dv;
    for (let i = 0; i <= n; i += 1) {
      const u = uRange.min + i * du;
      const x = fns[0](u, v);
      const y = fns[1](u, v);
      const z = fns[2](u, v);
      const o = (j * stride + i) * 3;
      const valid = Number.isFinite(x + y + z) && inBox(b, x, y, z);
      pts[o] = x;
      pts[o + 1] = y;
      pts[o + 2] = valid ? z : Number.NaN;
    }
  }

  return gridGeometry(pts, n, n, true);
}

/** (x(t), y(t), z(t)) as a polyline, broken where it leaves the box or jumps. */
function buildCurve(expr: PreparedExpression3D, b: Bounds3D): ExpressionGeometry {
  const fns = expr.paramEvaluators;
  if (!fns) return EMPTY;
  const range = parseParamRange(expr.paramMin ?? '', expr.paramMax ?? '');
  const n = curveResolution(expr.samples);
  const dt = (range.max - range.min) / n;
  const maxJump = Math.max(b.xMax - b.xMin, b.yMax - b.yMin, b.zMax - b.zMin) * 0.5;
  const vertices = new Float64Array((n + 1) * 3);
  const lines = new GrowableIndices(n * 2);
  let px = 0, py = 0, pz = 0;
  let hasPrevious = false;

  for (let index = 0; index <= n; index += 1) {
    const t = range.min + index * dt;
    const x = fns[0](t);
    const y = fns[1](t);
    const z = fns[2](t);
    vertices[index * 3] = x;
    vertices[index * 3 + 1] = y;
    vertices[index * 3 + 2] = z;
    const valid = Number.isFinite(x + y + z) && inBox(b, x, y, z);
    if (valid && hasPrevious && Math.abs(x - px) + Math.abs(y - py) + Math.abs(z - pz) < maxJump) {
      lines.push(index - 1);
      lines.push(index);
    }
    hasPrevious = valid;
    px = x; py = y; pz = z;
  }

  const data = lines.trimmed();
  return { ...EMPTY, vertices, vertexCount: n + 1, lines: data, lineCount: data.length / 2 };
}

/**
 * Surface nets over a regular grid: one vertex per cell the surface crosses (the mean of its edge
 * crossings) and one quad per crossed grid edge. Produces a smooth, well-shaped quad mesh with far
 * fewer faces than marching tetrahedra.
 */
function surfaceNets(
  f: (x: number, y: number, z: number) => number,
  b: Bounds3D,
  resolution: number
): { vertices: Float64Array; quads: Uint32Array; bbox: Bounds3D | null; cell: number[] } {
  const spans = [b.xMax - b.xMin, b.yMax - b.yMin, b.zMax - b.zMin];
  const maxSpan = Math.max(...spans);
  const [nx, ny, nz] = spans.map((span) => Math.max(2, Math.round((resolution * span) / maxSpan)));
  const dx = spans[0] / nx, dy = spans[1] / ny, dz = spans[2] / nz;
  const sx = nx + 1, sy = ny + 1, sz = nz + 1;
  const sxy = sx * sy;
  const total = sxy * sz;
  const values = new Float64Array(total);

  const xs = new Float64Array(sx);
  const ys = new Float64Array(sy);
  for (let i = 0; i < sx; i += 1) xs[i] = b.xMin + i * dx;
  for (let j = 0; j < sy; j += 1) ys[j] = b.yMin + j * dy;

  let offset = 0;
  for (let k = 0; k < sz; k += 1) {
    const z = b.zMin + k * dz;
    for (let j = 0; j < sy; j += 1) {
      const y = ys[j];
      for (let i = 0; i < sx; i += 1) values[offset++] = f(xs[i], y, z);
    }
  }

  // Valid crossings on grid edges, one array per axis indexed by the edge's lower point.
  // The midpoint test rejects sign changes caused by poles (e.g. 1/x) rather than zeros.
  const steps = [1, sx, sxy];
  const deltas = [[dx, 0, 0], [0, dy, 0], [0, 0, dz]];
  const crossing = [new Float32Array(total), new Float32Array(total), new Float32Array(total)];
  for (let axis = 0; axis < 3; axis += 1) {
    const step = steps[axis];
    const cross = crossing[axis];
    cross.fill(-1);
    const [ex, ey, ez] = deltas[axis];
    for (let k = 0; k < sz; k += 1) {
      if (axis === 2 && k === nz) continue;
      for (let j = 0; j < sy; j += 1) {
        if (axis === 1 && j === ny) continue;
        const row = k * sxy + j * sx;
        for (let i = 0; i < sx; i += 1) {
          if (axis === 0 && i === nx) continue;
          const index = row + i;
          const v0 = values[index];
          const v1 = values[index + step];
          if (!((v0 > 0) !== (v1 > 0)) || Number.isNaN(v0) || Number.isNaN(v1)) continue;
          const t = v0 / (v0 - v1);
          const mid = f(xs[i] + ex * 0.5, ys[j] + ey * 0.5, b.zMin + k * dz + ez * 0.5);
          if (!Number.isFinite(mid)) continue;
          // Near a real zero the midpoint moves toward 0; across a pole it grows past its own side.
          const sameSide = (mid > 0) === (v0 > 0) ? v0 : v1;
          if (Math.abs(mid) > 2 * Math.abs(sameSide) + 1e-12) continue;
          cross[index] = t;
        }
      }
    }
  }

  // One vertex per crossed cell.
  const cellIndex = new Int32Array(nx * ny * nz).fill(-1);
  const vertices = new GrowableArray(4096);
  let bxMin = Infinity, byMin = Infinity, bzMin = Infinity;
  let bxMax = -Infinity, byMax = -Infinity, bzMax = -Infinity;

  for (let k = 0; k < nz; k += 1) {
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const base = k * sxy + j * sx + i;
        let cx = 0, cy = 0, cz = 0, count = 0;
        for (let a = 0; a < 2; a += 1) {
          for (let c = 0; c < 2; c += 1) {
            let t = crossing[0][base + a * sx + c * sxy];
            if (t >= 0) { cx += i + t; cy += j + a; cz += k + c; count += 1; }
            t = crossing[1][base + a + c * sxy];
            if (t >= 0) { cx += i + a; cy += j + t; cz += k + c; count += 1; }
            t = crossing[2][base + a + c * sx];
            if (t >= 0) { cx += i + a; cy += j + c; cz += k + t; count += 1; }
          }
        }
        if (!count) continue;
        const x = b.xMin + (cx / count) * dx;
        const y = b.yMin + (cy / count) * dy;
        const z = b.zMin + (cz / count) * dz;
        cellIndex[k * nx * ny + j * nx + i] = vertices.length / 3;
        vertices.push3(x, y, z);
        if (x < bxMin) bxMin = x; if (x > bxMax) bxMax = x;
        if (y < byMin) byMin = y; if (y > byMax) byMax = y;
        if (z < bzMin) bzMin = z; if (z > bzMax) bzMax = z;
      }
    }
  }

  const quads = new GrowableIndices(Math.max(1024, vertices.length * 2));
  const cellAt = (i: number, j: number, k: number) => cellIndex[k * nx * ny + j * nx + i];
  const emit = (c0: number, c1: number, c2: number, c3: number) => {
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return;
    quads.push(c0);
    quads.push(c1);
    quads.push(c2);
    quads.push(c3);
  };

  for (let k = 0; k < sz; k += 1) {
    for (let j = 0; j < sy; j += 1) {
      for (let i = 0; i < sx; i += 1) {
        const index = k * sxy + j * sx + i;
        if (crossing[0][index] >= 0 && j > 0 && k > 0 && j < ny && k < nz && i < nx) {
          emit(cellAt(i, j - 1, k - 1), cellAt(i, j, k - 1), cellAt(i, j, k), cellAt(i, j - 1, k));
        }
        if (crossing[1][index] >= 0 && i > 0 && k > 0 && i < nx && k < nz && j < ny) {
          emit(cellAt(i - 1, j, k - 1), cellAt(i, j, k - 1), cellAt(i, j, k), cellAt(i - 1, j, k));
        }
        if (crossing[2][index] >= 0 && i > 0 && j > 0 && i < nx && j < ny && k < nz) {
          emit(cellAt(i - 1, j - 1, k), cellAt(i, j - 1, k), cellAt(i, j, k), cellAt(i - 1, j, k));
        }
      }
    }
  }

  const bbox = Number.isFinite(bxMin)
    ? { xMin: bxMin, xMax: bxMax, yMin: byMin, yMax: byMax, zMin: bzMin, zMax: bzMax }
    : null;
  return { vertices: vertices.trimmed(), quads: quads.trimmed(), bbox, cell: [dx, dy, dz] };
}

export function implicitBounds(expr: PreparedExpression3D, b: Bounds3D): Bounds3D | null {
  const xDomain = parseSurfaceDomainBounds(expr.domainXMin, expr.domainXMax, b.xMin, b.xMax);
  const yDomain = parseSurfaceDomainBounds(expr.domainYMin, expr.domainYMax, b.yMin, b.yMax);
  const bounds = {
    xMin: Math.max(xDomain.min, b.xMin),
    xMax: Math.min(xDomain.max, b.xMax),
    yMin: Math.max(yDomain.min, b.yMin),
    yMax: Math.min(yDomain.max, b.yMax),
    zMin: b.zMin,
    zMax: b.zMax
  };
  return bounds.xMax > bounds.xMin && bounds.yMax > bounds.yMin ? bounds : null;
}

/**
 * Mesh F(x, y, z) = 0. A first pass finds where the surface is; when it occupies a small part of the
 * box (a unit sphere in a [-10, 10]^3 view), a second pass spends the same budget on just that region.
 */
export function meshImplicit(
  f: (x: number, y: number, z: number) => number,
  bounds: Bounds3D,
  resolution: number
): ExpressionGeometry {
  let result = surfaceNets(f, bounds, resolution);

  if (result.bbox) {
    const pad = result.cell.map((size) => size * 1.5);
    const refined: Bounds3D = {
      xMin: Math.max(bounds.xMin, result.bbox.xMin - pad[0]),
      xMax: Math.min(bounds.xMax, result.bbox.xMax + pad[0]),
      yMin: Math.max(bounds.yMin, result.bbox.yMin - pad[1]),
      yMax: Math.min(bounds.yMax, result.bbox.yMax + pad[1]),
      zMin: Math.max(bounds.zMin, result.bbox.zMin - pad[2]),
      zMax: Math.min(bounds.zMax, result.bbox.zMax + pad[2])
    };
    const maxSpan = (box: Bounds3D) => Math.max(box.xMax - box.xMin, box.yMax - box.yMin, box.zMax - box.zMin);
    if (maxSpan(refined) < maxSpan(bounds) * 0.7) {
      const second = surfaceNets(f, refined, resolution);
      if (second.quads.length) result = second;
    }
  }

  const quadCount = result.quads.length / 4;
  return {
    vertices: result.vertices,
    vertexCount: result.vertices.length / 3,
    quads: result.quads,
    quadCount,
    normals: computeNormals(result.vertices, result.quads, quadCount),
    lines: new Uint32Array(0),
    lineCount: 0
  };
}

function buildImplicit(expr: PreparedExpression3D, b: Bounds3D, detail: number): ExpressionGeometry {
  const f = expr.implicitEvaluator;
  const bounds = implicitBounds(expr, b);
  if (!f || !bounds) return EMPTY;
  return meshImplicit(f, bounds, Math.max(10, Math.round(implicitResolution(expr.samples) * detail)));
}

const cache = new Map<string, ExpressionGeometry>();
const CACHE_LIMIT = 32;

/**
 * Build (or reuse) an expression's geometry; styling changes never invalidate it. `detail` below 1
 * gives a coarser implicit mesh, used while the view is moving.
 */
export function geometryFor(expr: PreparedExpression3D, viewport: Viewport3D | Bounds3D, detail = 1): ExpressionGeometry {
  if (!expr.visible || expr.error) return EMPTY;
  const b: Bounds3D = {
    xMin: viewport.xMin, xMax: viewport.xMax,
    yMin: viewport.yMin, yMax: viewport.yMax,
    zMin: viewport.zMin, zMax: viewport.zMax
  };
  const key = [
    expr.kind, expr.normalizedInput, expr.samples,
    expr.domainXMin, expr.domainXMax, expr.domainYMin, expr.domainYMax,
    expr.paramMin, expr.paramMax, expr.param2Min, expr.param2Max,
    b.xMin, b.xMax, b.yMin, b.yMax, b.zMin, b.zMax, expr.kind === 'implicit' ? detail : 1
  ].join('|');

  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }

  let geometry: ExpressionGeometry;
  switch (expr.kind) {
    case 'implicit': geometry = buildImplicit(expr, b, detail); break;
    case 'curve': geometry = buildCurve(expr, b); break;
    case 'parametric': geometry = buildParametricSurface(expr, b); break;
    default: geometry = buildExplicit(expr, b);
  }

  cache.set(key, geometry);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  return geometry;
}
