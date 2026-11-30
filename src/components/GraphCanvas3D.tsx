import {
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent
} from 'react';
import type { GraphSettings3D, PreparedExpression3D, Viewport3D } from '../types';
import { requestGeometry, type ExpressionGeometry } from '../lib/geometry3d';
import { linePositions, mapBlend, mapGridLines, type Box } from '../lib/maps';
import GifExportButton from './GifExportButton';
import { buildTicks } from '../lib/viewport';
import { rotateViewport3D, scaleBounds3D, zoomCamera3D } from '../lib/viewport3d';

interface GraphCanvas3DProps {
  theme: 'light' | 'dark';
  expressions: PreparedExpression3D[];
  viewport: Viewport3D;
  settings: GraphSettings3D;
  onViewportChange: (next: Viewport3D) => void;
}

interface SegmentStyle {
  color: string;
  width: number;
  dashed: boolean;
}

/** Drawing style shared by many primitives; primitives refer to it by index so batching is a cheap compare. */
interface DrawStyle {
  fill: string | null;
  stroke: string | null;
  width: number;
  dashed: boolean;
}

/** One expression's cached geometry plus how to paint it. */
interface Layer {
  expr: PreparedExpression3D;
  geometry: ExpressionGeometry;
}

/** Shading steps: diffuse brightness levels times specular highlight levels. */
const DIFFUSE_LEVELS = 32;
const SPECULAR_LEVELS = 8;
const EMPTY_GEOMETRY: ExpressionGeometry = {
  vertices: new Float64Array(0), vertexCount: 0, quads: new Uint32Array(0), quadCount: 0,
  normals: null, lines: new Uint32Array(0), lineCount: 0
};
/** Above this many implicit quads, a coarser mesh is drawn while the view moves. */
const INTERACTIVE_QUAD_BUDGET = 14000;
// Light from the upper left, slightly toward the viewer, in view space (x right, y up, z toward camera).
const LIGHT = (() => {
  const v = [-0.35, 0.55, 0.76];
  const length = Math.hypot(v[0], v[1], v[2]);
  return v.map((c) => c / length);
})();
// Blinn half-vector between the light and the viewer (who looks along -z in view space).
const HALF = (() => {
  const v = [LIGHT[0], LIGHT[1], LIGHT[2] + 1];
  const length = Math.hypot(v[0], v[1], v[2]);
  return v.map((c) => c / length);
})();

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace('#', '');
  const full = cleaned.length === 3 ? cleaned.split('').map((c) => c + c).join('') : cleaned;

  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);

  return { r, g, b };
}

function rgbaFromHex(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** Fill colours indexed by diffuse level * SPECULAR_LEVELS + specular level. */
function shadedFills(hex: string, alpha: number): string[] {
  const { r, g, b } = hexToRgb(hex);
  const fills: string[] = [];
  for (let d = 0; d < DIFFUSE_LEVELS; d += 1) {
    const factor = 0.3 + 0.8 * (d / (DIFFUSE_LEVELS - 1));
    for (let s = 0; s < SPECULAR_LEVELS; s += 1) {
      const highlight = 0.2 * (s / (SPECULAR_LEVELS - 1));
      const c = (value: number) => Math.min(255, Math.round(value * factor * (1 - highlight) + 255 * highlight));
      fills.push(`rgba(${c(r)}, ${c(g)}, ${c(b)}, ${alpha})`);
    }
  }
  return fills;
}

function normalizeWheelDelta(event: WheelEvent, height: number): number {
  const modeScale =
    event.deltaMode === WheelEvent.DOM_DELTA_LINE
      ? 16
      : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
        ? height
        : 1;

  const dominantDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
  return dominantDelta * modeScale;
}

/** Perspective camera; writes screen x, y and depth (larger = closer) into `out`. */
function createCamera(viewport: Viewport3D, width: number, height: number) {
  const xCenter = (viewport.xMin + viewport.xMax) / 2;
  const yCenter = (viewport.yMin + viewport.yMax) / 2;
  const zCenter = (viewport.zMin + viewport.zMax) / 2;

  const xSpan = Math.max(1e-9, viewport.xMax - viewport.xMin);
  const ySpan = Math.max(1e-9, viewport.yMax - viewport.yMin);
  const zSpan = Math.max(1e-9, viewport.zMax - viewport.zMin);

  const normalize = 2 / Math.max(xSpan, ySpan, zSpan);

  const cosYaw = Math.cos(viewport.yaw);
  const sinYaw = Math.sin(viewport.yaw);
  const cosPitch = Math.cos(viewport.pitch);
  const sinPitch = Math.sin(viewport.pitch);

  const cx = width / 2;
  const cy = height / 2;
  const scale = Math.min(width, height) * 0.68;
  const distance = viewport.distance;

  const project = (x: number, y: number, z: number, out: Float64Array, offset: number): boolean => {
    const nx = (x - xCenter) * normalize;
    const ny = (y - yCenter) * normalize;
    const nz = (z - zCenter) * normalize;

    const xYaw = nx * cosYaw - ny * sinYaw;
    const yYaw = nx * sinYaw + ny * cosYaw;

    const yRot = yYaw * cosPitch - nz * sinPitch;
    const zRot = yYaw * sinPitch + nz * cosPitch;

    const distanceFromCamera = distance - zRot;
    if (distanceFromCamera <= 0.08) {
      return false;
    }

    const perspective = scale / distanceFromCamera;
    out[offset] = cx + xYaw * perspective;
    out[offset + 1] = cy - yRot * perspective;
    out[offset + 2] = zRot;
    return true;
  };

  /**
   * Shade index for a world-space unit normal: diffuse level * SPECULAR_LEVELS + specular level.
   * Normals are turned toward the viewer first, so either side of a surface is lit.
   */
  const shade = (nx: number, ny: number, nz: number): number => {
    const xYaw = nx * cosYaw - ny * sinYaw;
    const yYaw = nx * sinYaw + ny * cosYaw;
    let vx = xYaw;
    let vy = yYaw * cosPitch - nz * sinPitch;
    let vz = yYaw * sinPitch + nz * cosPitch;
    if (vz < 0) { vx = -vx; vy = -vy; vz = -vz; }
    const diffuse = Math.max(0, vx * LIGHT[0] + vy * LIGHT[1] + vz * LIGHT[2]);
    const specular = Math.max(0, vx * HALF[0] + vy * HALF[1] + vz * HALF[2]) ** 8;
    return Math.round(diffuse * (DIFFUSE_LEVELS - 1)) * SPECULAR_LEVELS
      + Math.min(SPECULAR_LEVELS - 1, Math.round(specular * (SPECULAR_LEVELS - 1)));
  };

  return { project, shade };
}

/** Projected vertices for a frame: screen x, screen y, depth (NaN when behind the camera). */
class ScreenBuffer {
  data = new Float64Array(3 * 4096);
  count = 0;

  reserve(extra: number) {
    if ((this.count + extra) * 3 <= this.data.length) return;
    let size = this.data.length * 2;
    while (size < (this.count + extra) * 3) size *= 2;
    const next = new Float64Array(size);
    next.set(this.data.subarray(0, this.count * 3));
    this.data = next;
  }
}

const INDEX_BITS = 2 ** 21;
const DEPTH_STEPS = 2 ** 31;

/**
 * A depth-sortable list of primitives that reference vertices in a ScreenBuffer. Everything lives in
 * typed arrays so tens of thousands of faces per frame cost no per-face allocations.
 */
class DrawList {
  depth = new Float64Array(1024);
  first = new Uint32Array(1024);
  /** 2 for a segment, 4 for a quad. */
  size = new Uint8Array(1024);
  style = new Uint32Array(1024);
  verts = new Uint32Array(4096);
  count = 0;
  used = 0;
  minDepth = Infinity;
  maxDepth = -Infinity;

  private grow() {
    const capacity = this.depth.length * 2;
    const grow = <T extends Float64Array | Uint32Array | Uint8Array>(array: T): T => {
      const next = new (array.constructor as { new (n: number): T })(capacity);
      next.set(array);
      return next;
    };
    this.depth = grow(this.depth);
    this.first = grow(this.first);
    this.size = grow(this.size);
    this.style = grow(this.style);
  }

  add2(a: number, b: number, depth: number, style: number) {
    this.push(depth, style, 2);
    this.verts[this.used++] = a;
    this.verts[this.used++] = b;
  }

  add4(a: number, b: number, c: number, d: number, depth: number, style: number) {
    this.push(depth, style, 4);
    this.verts[this.used++] = a;
    this.verts[this.used++] = b;
    this.verts[this.used++] = c;
    this.verts[this.used++] = d;
  }

  private push(depth: number, style: number, size: number) {
    if (this.count === this.depth.length) this.grow();
    if (this.used + size > this.verts.length) {
      const next = new Uint32Array(this.verts.length * 2);
      next.set(this.verts);
      this.verts = next;
    }
    this.depth[this.count] = depth;
    this.first[this.count] = this.used;
    this.size[this.count] = size;
    this.style[this.count] = style;
    this.count += 1;
    if (depth < this.minDepth) this.minDepth = depth;
    if (depth > this.maxDepth) this.maxDepth = depth;
  }

  /** Back-to-front order. Packs (quantised depth, index) into one float so the sort is native and comparator-free. */
  sortedOrder(): Uint32Array {
    const order = new Uint32Array(this.count);
    if (this.count >= INDEX_BITS) {
      for (let index = 0; index < this.count; index += 1) order[index] = index;
      const depth = this.depth;
      return order.sort((a, b) => depth[a] - depth[b]);
    }
    const keys = new Float64Array(this.count);
    const scale = (DEPTH_STEPS - 1) / Math.max(1e-12, this.maxDepth - this.minDepth);
    for (let index = 0; index < this.count; index += 1) {
      keys[index] = Math.floor((this.depth[index] - this.minDepth) * scale) * INDEX_BITS + index;
    }
    keys.sort();
    for (let index = 0; index < this.count; index += 1) order[index] = keys[index] % INDEX_BITS;
    return order;
  }
}

function paint(ctx: CanvasRenderingContext2D, list: DrawList, screen: Float64Array, styles: DrawStyle[], dpr: number) {
  const order = list.sortedOrder();
  const verts = list.verts;
  let current = -1;
  let open = false;

  const flush = () => {
    if (!open) return;
    const style = styles[current];
    if (style.fill) ctx.fill();
    if (style.stroke) ctx.stroke();
    open = false;
  };

  for (let n = 0; n < order.length; n += 1) {
    const index = order[n];
    const styleIndex = list.style[index];
    if (styleIndex !== current) {
      flush();
      current = styleIndex;
      const style = styles[styleIndex];
      if (style.fill) ctx.fillStyle = style.fill;
      if (style.stroke) {
        ctx.strokeStyle = style.stroke;
        ctx.lineWidth = style.width;
        ctx.setLineDash(style.dashed ? [8 * dpr, 6 * dpr] : []);
      }
    }
    if (!open) {
      ctx.beginPath();
      open = true;
    }
    const first = list.first[index];
    const size = list.size[index];
    let v = verts[first] * 3;
    ctx.moveTo(screen[v], screen[v + 1]);
    for (let p = 1; p < size; p += 1) {
      v = verts[first + p] * 3;
      ctx.lineTo(screen[v], screen[v + 1]);
    }
    if (size > 2) ctx.closePath();
  }

  flush();
  ctx.setLineDash([]);
}

interface DrawOptions {
  /** Animation clock in milliseconds, for map rows. */
  now?: number;
  /** Element whose CSS colours to use (an off-screen canvas has none of its own). */
  styleFrom?: Element;
  /** Animate every map row, even paused ones (for GIF export). */
  animateMaps?: boolean;
}

function drawGraph3D(
  canvas: HTMLCanvasElement,
  layers: Layer[],
  viewport: Viewport3D,
  settings: GraphSettings3D,
  { now = performance.now(), styleFrom = canvas, animateMaps = false }: DrawOptions = {}
) {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return;
  }

  const palette = getComputedStyle(styleFrom);
  const color = (name: string) => palette.getPropertyValue(name).trim();
  const width = canvas.width;
  const height = canvas.height;
  const dpr = window.devicePixelRatio || 1;

  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = color('--canvas-bg');
  ctx.fillRect(0, 0, width, height);

  const { project, shade } = createCamera(viewport, width, height);
  const styles: DrawStyle[] = [];
  const addStyle = (style: DrawStyle) => styles.push(style) - 1;
  const lineStyle = ({ color: stroke, width: lineWidth, dashed }: SegmentStyle) =>
    addStyle({ fill: null, stroke, width: lineWidth, dashed });

  // Translucent surfaces (z = f(x, y)) are painted first; everything else is depth-sorted together on top
  // so curves, wireframes, axes and opaque surfaces occlude each other correctly.
  const screen = new ScreenBuffer();
  const translucent = new DrawList();
  const sorted = new DrawList();

  const projectVertex = (x: number, y: number, z: number) => {
    screen.reserve(1);
    const offset = screen.count * 3;
    if (!project(x, y, z, screen.data, offset)) screen.data[offset + 2] = Number.NaN;
    return screen.count++;
  };

  // Long guide lines are split so the depth sort can place each piece in front of or behind surfaces.
  const pushGuide = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, style: number, pieces: number) => {
    let previous = projectVertex(ax, ay, az);
    for (let piece = 1; piece <= pieces; piece += 1) {
      const t = piece / pieces;
      const next = projectVertex(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t);
      const d0 = screen.data[previous * 3 + 2];
      const d1 = screen.data[next * 3 + 2];
      if (d0 === d0 && d1 === d1) sorted.add2(previous, next, (d0 + d1) * 0.5, style);
      previous = next;
    }
  };

  if (settings.showGrid) {
    const gridStyle = lineStyle({ color: color('--graph-grid'), width: 1 * dpr, dashed: false });
    buildTicks(viewport.xMin, viewport.xMax, 10).forEach((xTick) => {
      pushGuide(xTick, viewport.yMin, 0, xTick, viewport.yMax, 0, gridStyle, 16);
    });
    buildTicks(viewport.yMin, viewport.yMax, 10).forEach((yTick) => {
      pushGuide(viewport.xMin, yTick, 0, viewport.xMax, yTick, 0, gridStyle, 16);
    });
  }

  if (settings.showBox) {
    const boxStyle = lineStyle({ color: color('--graph-box'), width: 1 * dpr, dashed: true });
    const xs = [viewport.xMin, viewport.xMax];
    const ys = [viewport.yMin, viewport.yMax];
    const zs = [viewport.zMin, viewport.zMax];
    for (let corner = 0; corner < 8; corner += 1) {
      const x = xs[corner & 1], y = ys[(corner >> 1) & 1], z = zs[(corner >> 2) & 1];
      if (!(corner & 1)) pushGuide(x, y, z, xs[1], y, z, boxStyle, 8);
      if (!(corner & 2)) pushGuide(x, y, z, x, ys[1], z, boxStyle, 8);
      if (!(corner & 4)) pushGuide(x, y, z, x, y, zs[1], boxStyle, 8);
    }
  }

  if (settings.showAxes) {
    const axisWidth = 1.8 * dpr;
    pushGuide(viewport.xMin, 0, 0, viewport.xMax, 0, 0, lineStyle({ color: color('--graph-x'), width: axisWidth, dashed: false }), 64);
    pushGuide(0, viewport.yMin, 0, 0, viewport.yMax, 0, lineStyle({ color: color('--graph-y'), width: axisWidth, dashed: false }), 64);
    pushGuide(0, 0, viewport.zMin, 0, 0, viewport.zMax, lineStyle({ color: color('--graph-z'), width: axisWidth, dashed: false }), 64);
  }

  layers.forEach(({ expr, geometry }) => {
    if (expr.kind === 'map') {
      if (!expr.visible || expr.error || !expr.map) return;
      // A 5 x 5 x 5 lattice of the box's grid lines, carried along by F_t = (1 - t) id + t F. Lines that
      // ran along x, y and z get different strengths so the three families stay distinguishable.
      const box: Box = [[viewport.xMin, viewport.xMax], [viewport.yMin, viewport.yMax], [viewport.zMin, viewport.zMax]];
      const positions = box.map(([min, max]) => linePositions(min, max, 5));
      const t = mapBlend(expr, now, animateMaps);
      const families = [1, 0.7, 0.45].map((alpha) => lineStyle({
        color: rgbaFromHex(expr.color, alpha), width: expr.lineWidth * dpr, dashed: expr.dashed
      }));
      for (const line of mapGridLines(expr.map.fns, box, positions, t, 60)) {
        let previous = -1;
        for (let p = 0; p < line.points.length; p += 3) {
          const next = projectVertex(line.points[p], line.points[p + 1], line.points[p + 2]);
          if (previous >= 0) {
            const d0 = screen.data[previous * 3 + 2], d1 = screen.data[next * 3 + 2];
            if (d0 === d0 && d1 === d1) sorted.add2(previous, next, (d0 + d1) * 0.5, families[line.axis]);
          }
          previous = next;
        }
      }
      return;
    }
    const { vertices, vertexCount, quads, quadCount, normals, lines, lineCount } = geometry;
    if (!quadCount && !lineCount) return;

    // Project every shared vertex once.
    screen.reserve(vertexCount);
    const base = screen.count;
    const data = screen.data;
    for (let v = 0; v < vertexCount; v += 1) {
      const o = (base + v) * 3;
      if (!project(vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2], data, o)) data[o + 2] = Number.NaN;
    }
    screen.count += vertexCount;

    // On closed surfaces quads are wound counter-clockwise seen from outside, which is clockwise in
    // screen space (y points down); anything else faces away and is always hidden, so skip it.
    const cull = geometry.closed === true;
    const addQuads = (list: DrawList, styleFor: (q: number) => number) => {
      for (let q = 0; q < quadCount; q += 1) {
        const a = base + quads[q * 4], b = base + quads[q * 4 + 1];
        const c = base + quads[q * 4 + 2], d = base + quads[q * 4 + 3];
        const depth = data[a * 3 + 2] + data[b * 3 + 2] + data[c * 3 + 2] + data[d * 3 + 2];
        if (depth !== depth) continue;
        if (cull) {
          const ax = data[a * 3], ay = data[a * 3 + 1], bx = data[b * 3], by = data[b * 3 + 1];
          const cx = data[c * 3], cy = data[c * 3 + 1], dx = data[d * 3], dy = data[d * 3 + 1];
          // Twice the signed area, from the cross product of the diagonals.
          if ((cx - ax) * (dy - by) - (cy - ay) * (dx - bx) >= 0) continue;
        }
        list.add4(a, b, c, d, depth * 0.25, styleFor(q));
      }
    };

    if (expr.kind === 'surface') {
      const fill = addStyle({ fill: rgbaFromHex(expr.color, expr.dashed ? 0.14 : 0.24), stroke: null, width: 0, dashed: false });
      addQuads(translucent, () => fill);
    } else if (quadCount && normals) {
      // Shaded surfaces. Parametric faces are outlined with the wireframe. Implicit surfaces are opaque
      // and stroked in their own fill colour, which hides anti-aliasing seams between neighbouring quads.
      const implicit = expr.kind === 'implicit';
      const alpha = implicit ? (expr.dashed ? 0.55 : 1) : (expr.dashed ? 0.3 : 0.62);
      const firstStyle = styles.length;
      shadedFills(expr.color, alpha).forEach((fill) => addStyle(implicit
        ? { fill, stroke: fill, width: 0.75 * dpr, dashed: false }
        : { fill, stroke: expr.color, width: expr.lineWidth * 0.6 * dpr, dashed: expr.dashed }));
      addQuads(sorted, (q) => firstStyle + shade(normals[q * 3], normals[q * 3 + 1], normals[q * 3 + 2]));
      return;
    }

    const wire = lineStyle({ color: expr.color, width: expr.lineWidth * dpr, dashed: expr.dashed });
    for (let l = 0; l < lineCount; l += 1) {
      const a = base + lines[l * 2];
      const b = base + lines[l * 2 + 1];
      const depth = data[a * 3 + 2] + data[b * 3 + 2];
      if (depth === depth) sorted.add2(a, b, depth * 0.5, wire);
    }
  });

  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  paint(ctx, translucent, screen.data, styles, dpr);
  paint(ctx, sorted, screen.data, styles, dpr);

  if (settings.showAxes) {
    ctx.fillStyle = color('--text');
    ctx.font = `${12 * dpr}px Manrope, sans-serif`;
    const out = new Float64Array(3);
    const labels: Array<[string, number, number, number, number]> = [
      ['x', viewport.xMax, 0, 0, 4],
      ['y', 0, viewport.yMax, 0, 4],
      ['z', 0, 0, viewport.zMax, -4]
    ];
    labels.forEach(([text, x, y, z, dy]) => {
      if (project(x, y, z, out, 0)) ctx.fillText(text, out[0] + 4 * dpr, out[1] + dy * dpr);
    });
  }
}

export default function GraphCanvas3D({ theme, expressions, viewport, settings, onViewportChange }: GraphCanvas3DProps) {
  const frameRef = useRef<HTMLDivElement | null>(null);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 640, height: 640 });

  const viewportRef = useRef(viewport);
  const onChangeRef = useRef(onViewportChange);
  viewportRef.current = viewport;
  onChangeRef.current = onViewportChange;
  const dragRef = useRef<{ pointerId: number; x: number; y: number; moved: boolean } | null>(null);

  // While the view is moving, very dense implicit meshes are swapped for a coarser one; full detail
  // returns shortly after the motion stops.
  const [moving, setMoving] = useState(false);
  const settleTimerRef = useRef<number | null>(null);
  const markMoving = (settleAfter: number | null) => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
    settleTimerRef.current = null;
    setMoving(true);
    if (settleAfter !== null) {
      settleTimerRef.current = window.setTimeout(() => {
        settleTimerRef.current = null;
        setMoving(false);
      }, settleAfter);
    }
  };
  const markMovingRef = useRef(markMoving);
  markMovingRef.current = markMoving;
  useEffect(() => () => {
    if (settleTimerRef.current !== null) window.clearTimeout(settleTimerRef.current);
  }, []);

  // Geometry depends on the expressions and the bounding box only, so camera moves reuse it.
  // Implicit surfaces are meshed in a worker: while a new mesh is built the last one stays on screen,
  // and `meshesReady` re-runs this when it arrives.
  const fullQuadCounts = useRef(new Map<string, number>());
  const lastShown = useRef(new Map<string, ExpressionGeometry>());
  const [meshVersion, meshesReady] = useReducer((count: number) => count + 1, 0);
  const { xMin, xMax, yMin, yMax, zMin, zMax } = viewport;
  const layers = useMemo<Layer[]>(() => {
    const bounds = { xMin, xMax, yMin, yMax, zMin, zMax };
    return expressions.map((expr) => {
      const known = fullQuadCounts.current.get(expr.id);
      let detail = 1;
      if (moving && expr.kind === 'implicit' && known && known > INTERACTIVE_QUAD_BUDGET) {
        // Quad count grows with the square of the resolution.
        detail = Math.max(0.2, Math.floor(Math.sqrt(INTERACTIVE_QUAD_BUDGET / known) * 20) / 20);
      }
      const geometry = requestGeometry(expr, bounds, detail, meshesReady);
      if (!geometry) {
        const previous = lastShown.current.get(expr.id);
        return { expr, geometry: previous ?? EMPTY_GEOMETRY };
      }
      if (detail === 1) fullQuadCounts.current.set(expr.id, geometry.quadCount);
      lastShown.current.set(expr.id, geometry);
      return { expr, geometry };
    });
    // meshVersion: a worker mesh arrived and the cache can now answer.
  }, [expressions, xMin, xMax, yMin, yMax, zMin, zMax, moving, meshVersion]);

  useEffect(() => {
    const frame = frameRef.current;
    if (!frame) {
      return;
    }

    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = Math.max(1, Math.round(entry.contentRect.width));
        const height = Math.max(1, Math.round(entry.contentRect.height));
        setSize((prev) => (prev.width === width && prev.height === height ? prev : { width, height }));
      }
    });

    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    canvas.style.width = `${size.width}px`;
    canvas.style.height = `${size.height}px`;
  }, [size]);

  // Coalesce redraws to at most one per animation frame, however fast the viewport changes.
  const latestRef = useRef({ layers, viewport, settings });
  latestRef.current = { layers, viewport, settings };
  const frameRequestRef = useRef<number | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || frameRequestRef.current !== null) {
      return;
    }

    frameRequestRef.current = requestAnimationFrame(() => {
      frameRequestRef.current = null;
      const latest = latestRef.current;
      drawGraph3D(canvas, latest.layers, latest.viewport, latest.settings);
    });
  }, [layers, settings, size, viewport, theme]);

  // Map rows animate: redraw every frame while any of them is playing.
  const mapRows = expressions.filter((expression) => expression.kind === 'map' && expression.visible && !expression.error && expression.map);
  const animating = mapRows.some((expression) => expression.mapPlaying !== false);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!animating || !canvas) return undefined;
    let frame = 0;
    const tick = () => {
      const latest = latestRef.current;
      drawGraph3D(canvas, latest.layers, latest.viewport, latest.settings);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [animating]);

  const drawGifFrame = (target: HTMLCanvasElement, time: number) => {
    const latest = latestRef.current;
    drawGraph3D(target, latest.layers, latest.viewport, latest.settings,
      { now: time, styleFrom: canvasRef.current ?? target, animateMaps: true });
  };

  useEffect(() => () => {
    if (frameRequestRef.current !== null) cancelAnimationFrame(frameRequestRef.current);
    frameRequestRef.current = null;
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }

    // Registered natively so preventDefault works (React wheel listeners are passive).
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      markMovingRef.current(180);

      const current = viewportRef.current;
      const normalizedDelta = Math.max(-220, Math.min(220, normalizeWheelDelta(event, canvas.clientHeight)));
      const factor = Math.exp(normalizedDelta * 0.00155);

      if (event.shiftKey) {
        onChangeRef.current(scaleBounds3D(current, factor, { x: true }));
      } else if (event.altKey) {
        onChangeRef.current(scaleBounds3D(current, factor, { y: true }));
      } else if (event.ctrlKey || event.metaKey) {
        onChangeRef.current(scaleBounds3D(current, factor, { z: true }));
      } else {
        onChangeRef.current(zoomCamera3D(current, factor));
      }
    };

    canvas.addEventListener('wheel', onWheel, { passive: false });
    return () => canvas.removeEventListener('wheel', onWheel);
  }, []);

  const onPointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) {
      return;
    }

    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.moved) {
      drag.moved = true;
      markMoving(null);
    }
    const next = rotateViewport3D(viewportRef.current, dx * 0.009, -dy * 0.009);
    viewportRef.current = next;
    onChangeRef.current(next);
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const drag = dragRef.current;
    if (drag?.pointerId === event.pointerId) {
      dragRef.current = null;
      if (drag.moved) markMoving(120);
    }
  };

  return (
    <div className="graph-frame" ref={frameRef}>
      <div
        className="graph-wrap graph-wrap-3d"
        ref={wrapperRef}
        style={{ width: `${size.width}px`, height: `${size.height}px` }}
      >
        <canvas ref={canvasRef} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp} style={{ touchAction: 'none' }}
          aria-label="3D graph of the visible surfaces" aria-describedby="surface-description surface-expressions">
          <p id="surface-description">Interactive 3D surface graphing calculator for functions of x and y. Plot surfaces such
            as sin(x)*cos(y), rotate and zoom the view, and adjust axis bounds, domains, and colors.
            Use Export TikZ 3D to copy or download PGFPlots code for LaTeX.</p>
          <p id="surface-expressions">Visible surfaces: {expressions.filter((expression) => expression.visible && !expression.error)
            .map((expression) => expression.rawInput).join('; ') || 'none'}.</p>
        </canvas>
        {mapRows.length > 0 && (
          <GifExportButton draw={drawGifFrame} width={size.width} height={size.height} filename="graph-3d-animation.gif" />
        )}
      </div>
    </div>
  );
}
