import type { PreparedExpression3D, Viewport3D } from '../types';
import { parseParamRange, parseSurfaceDomainBounds } from './mathParser3d';
import { meshImplicit, type Bounds3D } from './implicitMesh';

export { meshImplicit };
export type { Bounds3D };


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
  /** Closed implicit surfaces: quads face outward, so back faces can be skipped when drawing. */
  closed?: boolean;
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

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export const surfaceResolution = (samples: number) => clamp(Math.round(Math.sqrt(samples) * 1.35), 6, 80);
export const parametricSurfaceResolution = (samples: number) => clamp(Math.round(Math.sqrt(samples) * 2.2), 8, 140);
export const curveResolution = (samples: number) => clamp(Math.round(samples * 4), 40, 16000);
export const implicitResolution = (samples: number) => clamp(Math.round(Math.sqrt(samples) * 3.8), 12, 100);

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

function buildImplicit(expr: PreparedExpression3D, b: Bounds3D, detail: number): ExpressionGeometry {
  const f = expr.implicitEvaluator;
  const bounds = implicitBounds(expr, b);
  if (!f || !bounds) return EMPTY;
  const mesh = meshImplicit(f, bounds, Math.max(10, Math.round(implicitResolution(expr.samples) * detail)));
  return { ...mesh, lines: new Uint32Array(0), lineCount: 0 };
}

const cache = new Map<string, ExpressionGeometry>();
const CACHE_LIMIT = 32;

function remember(key: string, geometry: ExpressionGeometry) {
  cache.set(key, geometry);
  if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
}

function cacheKey(expr: PreparedExpression3D, b: Bounds3D, detail: number): string {
  return [
    expr.kind, expr.normalizedInput, expr.samples,
    expr.domainXMin, expr.domainXMax, expr.domainYMin, expr.domainYMax,
    expr.paramMin, expr.paramMax, expr.param2Min, expr.param2Max,
    b.xMin, b.xMax, b.yMin, b.yMax, b.zMin, b.zMax, expr.kind === 'implicit' ? detail : 1
  ].join('|');
}

const toBounds = (viewport: Viewport3D | Bounds3D): Bounds3D => ({
  xMin: viewport.xMin, xMax: viewport.xMax,
  yMin: viewport.yMin, yMax: viewport.yMax,
  zMin: viewport.zMin, zMax: viewport.zMax
});

interface MeshJob {
  key: string;
  source: string;
  bounds: Bounds3D;
  resolution: number;
  onReady: () => void;
}

let worker: Worker | null | undefined;
let nextJobId = 1;
/** Per expression row: the job the worker is running, and the newest one waiting behind it. */
const running = new Map<string, { id: number; key: string }>();
const waiting = new Map<string, MeshJob>();
const callbacks = new Map<number, { slot: string; job: MeshJob }>();

function meshWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null
      : new Worker(new URL('./implicitMesh.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  worker?.addEventListener('message', (event: MessageEvent<{ id: number; mesh?: Omit<ExpressionGeometry, 'lines' | 'lineCount'> }>) => {
    const entry = callbacks.get(event.data.id);
    if (!entry) return;
    callbacks.delete(event.data.id);
    const { slot, job } = entry;
    if (running.get(slot)?.id === event.data.id) running.delete(slot);
    if (event.data.mesh) remember(job.key, { ...event.data.mesh, lines: new Uint32Array(0), lineCount: 0 });
    const next = waiting.get(slot);
    if (next) {
      waiting.delete(slot);
      dispatch(slot, next);
    }
    job.onReady();
  });
  return worker;
}

function dispatch(slot: string, job: MeshJob) {
  const id = nextJobId++;
  running.set(slot, { id, key: job.key });
  callbacks.set(id, { slot, job });
  meshWorker()!.postMessage({ id, source: job.source, bounds: job.bounds, resolution: job.resolution });
}

/**
 * Like geometryFor, but implicit surfaces are meshed in a Web Worker so typing, dragging the mesh
 * slider or changing bounds never blocks the page. Returns null while a mesh is being built and calls
 * `onReady` when it arrives; callers keep showing the previous mesh meanwhile. Superseded requests for
 * the same row are dropped, so only the newest one is built next.
 */
export function requestGeometry(
  expr: PreparedExpression3D,
  viewport: Viewport3D | Bounds3D,
  detail: number,
  onReady: () => void
): ExpressionGeometry | null {
  if (expr.kind !== 'implicit' || !expr.visible || expr.error || !expr.implicitSource || !meshWorker()) {
    return geometryFor(expr, viewport, detail);
  }
  const b = toBounds(viewport);
  const key = cacheKey(expr, b, detail);
  const cached = cache.get(key);
  if (cached) return cached;

  const bounds = implicitBounds(expr, b);
  if (!bounds) return EMPTY;
  const job: MeshJob = {
    key,
    source: expr.implicitSource,
    bounds,
    resolution: Math.max(10, Math.round(implicitResolution(expr.samples) * detail)),
    onReady
  };
  const current = running.get(expr.id);
  if (!current) dispatch(expr.id, job);
  else if (current.key !== key) waiting.set(expr.id, job);
  else waiting.delete(expr.id);
  return null;
}

/**
 * Build (or reuse) an expression's geometry; styling changes never invalidate it. `detail` below 1
 * gives a coarser implicit mesh, used while the view is moving.
 */
export function geometryFor(expr: PreparedExpression3D, viewport: Viewport3D | Bounds3D, detail = 1): ExpressionGeometry {
  if (!expr.visible || expr.error) return EMPTY;
  const b = toBounds(viewport);
  const key = cacheKey(expr, b, detail);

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

  remember(key, geometry);
  return geometry;
}
