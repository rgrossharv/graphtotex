/**
 * Meshing for implicit surfaces F(x, y, z) = 0. Kept free of other dependencies so it can run inside a
 * Web Worker as well as on the main thread.
 */

export interface Bounds3D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
}

export interface ImplicitMesh {
  vertices: Float64Array;
  vertexCount: number;
  /** Four vertex indices per quad. On closed surfaces each quad is wound counter-clockwise seen from outside. */
  quads: Uint32Array;
  quadCount: number;
  /** Unit normal per quad from the gradient of F; points outward on closed surfaces. */
  normals: Float64Array;
  /** True when the surface does not touch the sampled box, so back faces are always hidden. */
  closed: boolean;
}

type Field = (x: number, y: number, z: number) => number;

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
  push3(a: number, b: number, c: number) {
    if (this.length + 3 > this.data.length) {
      const next = new Float64Array(this.data.length * 2);
      next.set(this.data.subarray(0, this.length));
      this.data = next;
    }
    this.data[this.length++] = a;
    this.data[this.length++] = b;
    this.data[this.length++] = c;
  }
  trimmed() {
    return this.data.slice(0, this.length);
  }
}

interface NetsResult {
  vertices: Float64Array;
  quads: Uint32Array;
  bbox: Bounds3D | null;
  cell: [number, number, number];
  /** +1 or -1 when every boundary sample has that sign (the surface stays inside the box), else 0. */
  outsideSign: number;
}

/**
 * Surface nets over a regular grid: one vertex per cell the surface crosses (the mean of its edge
 * crossings) and one quad per crossed grid edge.
 */
function surfaceNets(f: Field, b: Bounds3D, resolution: number): NetsResult {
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

  let positiveBoundary = false;
  let negativeBoundary = false;
  let offset = 0;
  for (let k = 0; k < sz; k += 1) {
    const z = b.zMin + k * dz;
    const kEdge = k === 0 || k === nz;
    for (let j = 0; j < sy; j += 1) {
      const y = ys[j];
      const jEdge = kEdge || j === 0 || j === ny;
      for (let i = 0; i < sx; i += 1) {
        const value = f(xs[i], y, z);
        values[offset++] = value;
        if (jEdge || i === 0 || i === nx) {
          if (value > 0) positiveBoundary = true;
          else if (value < 0) negativeBoundary = true;
          else positiveBoundary = negativeBoundary = true; // Zero or undefined: treat as open.
        }
      }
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
          if ((v0 > 0) === (v1 > 0) || v0 !== v0 || v1 !== v1) continue;
          const mid = f(xs[i] + ex * 0.5, ys[j] + ey * 0.5, b.zMin + k * dz + ez * 0.5);
          if (!Number.isFinite(mid)) continue;
          // Near a real zero the midpoint moves toward 0; across a pole it grows past its own side.
          const sameSide = (mid > 0) === (v0 > 0) ? v0 : v1;
          if (Math.abs(mid) > 2 * Math.abs(sameSide) + 1e-12) continue;
          cross[index] = v0 / (v0 - v1);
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
  return {
    vertices: vertices.trimmed(),
    quads: quads.trimmed(),
    bbox,
    cell: [dx, dy, dz],
    outsideSign: positiveBoundary && !negativeBoundary ? 1 : negativeBoundary && !positiveBoundary ? -1 : 0
  };
}

/**
 * Move each vertex onto the surface with Newton steps along the gradient, and record the gradient
 * direction as its normal. Surface-nets vertices otherwise sit at the average of their cell's edge
 * crossings, which leaves visible dents, and facet normals shade unevenly.
 */
function polish(f: Field, vertices: Float64Array, cell: [number, number, number]): Float64Array {
  const count = vertices.length / 3;
  const normals = new Float64Array(vertices.length);
  const h = Math.min(...cell) * 0.05;
  const maxStep = Math.max(...cell) * 0.6;

  for (let v = 0; v < count; v += 1) {
    const o = v * 3;
    let x = vertices[o], y = vertices[o + 1], z = vertices[o + 2];
    let value = f(x, y, z);
    // Forward differences reuse F at the vertex: four evaluations instead of seven.
    const gx = (f(x + h, y, z) - value) / h;
    const gy = (f(x, y + h, z) - value) / h;
    const gz = (f(x, y, z + h) - value) / h;
    const g2 = gx * gx + gy * gy + gz * gz;
    if (!(g2 > 0) || !Number.isFinite(g2)) {
      normals[o] = Number.NaN;
      continue;
    }

    const x0 = x, y0 = y, z0 = z;
    for (let iteration = 0; iteration < 2 && Number.isFinite(value); iteration += 1) {
      const step = value / g2;
      const nx = x - step * gx, ny = y - step * gy, nz = z - step * gz;
      // Stay near the cell: large jumps mean a sharp feature or a singular point.
      if (Math.abs(nx - x0) > maxStep || Math.abs(ny - y0) > maxStep || Math.abs(nz - z0) > maxStep) break;
      x = nx; y = ny; z = nz;
      // Stop once the step is far below a pixel's worth of the cell.
      if (Math.abs(step) * Math.sqrt(g2) < h * 0.01) break;
      value = f(x, y, z);
    }
    vertices[o] = x; vertices[o + 1] = y; vertices[o + 2] = z;

    const length = Math.sqrt(g2);
    normals[o] = gx / length;
    normals[o + 1] = gy / length;
    normals[o + 2] = gz / length;
  }
  return normals;
}

/** Per-quad normals from the vertex gradients, and windings that agree with them. */
function quadNormals(vertices: Float64Array, quads: Uint32Array, vertexNormals: Float64Array, orientation: number): Float64Array {
  const quadCount = quads.length / 4;
  const normals = new Float64Array(quadCount * 3);
  for (let q = 0; q < quadCount; q += 1) {
    const ia = quads[q * 4] * 3, ib = quads[q * 4 + 1] * 3, ic = quads[q * 4 + 2] * 3, id = quads[q * 4 + 3] * 3;
    // Geometric normal from the diagonals, robust for non-planar quads.
    const ax = vertices[ic] - vertices[ia], ay = vertices[ic + 1] - vertices[ia + 1], az = vertices[ic + 2] - vertices[ia + 2];
    const bx = vertices[id] - vertices[ib], by = vertices[id + 1] - vertices[ib + 1], bz = vertices[id + 2] - vertices[ib + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;

    let nx = 0, ny = 0, nz = 0;
    for (const index of [ia, ib, ic, id]) {
      if (vertexNormals[index] !== vertexNormals[index]) continue;
      nx += vertexNormals[index]; ny += vertexNormals[index + 1]; nz += vertexNormals[index + 2];
    }
    let length = Math.hypot(nx, ny, nz);
    if (length < 1e-9) {
      // No usable gradient: fall back to the facet normal.
      nx = cx; ny = cy; nz = cz;
      length = Math.hypot(nx, ny, nz) || 1;
    } else if (orientation) {
      nx *= orientation; ny *= orientation; nz *= orientation;
    }
    nx /= length; ny /= length; nz /= length;

    if (cx * nx + cy * ny + cz * nz < 0) {
      // Reverse the winding so it matches the normal.
      const second = quads[q * 4 + 1];
      quads[q * 4 + 1] = quads[q * 4 + 3];
      quads[q * 4 + 3] = second;
    }
    normals[q * 3] = nx;
    normals[q * 3 + 1] = ny;
    normals[q * 3 + 2] = nz;
  }
  return normals;
}

const maxSpan = (box: Bounds3D) => Math.max(box.xMax - box.xMin, box.yMax - box.yMin, box.zMax - box.zMin);

/**
 * Mesh F(x, y, z) = 0 inside `bounds` at roughly `resolution` cells along the longest side.
 *
 * A half-resolution pass first finds where the surface is, so the full-resolution pass only covers that
 * region (a unit sphere in a [-10, 10]^3 view gets the whole budget). Vertices are then snapped onto the
 * surface and shaded from the gradient of F.
 */
export function meshImplicit(f: Field, bounds: Bounds3D, resolution: number): ImplicitMesh {
  let box = bounds;
  const coarse = surfaceNets(f, bounds, Math.max(10, Math.round(resolution / 2)));
  if (coarse.bbox) {
    const pad = coarse.cell.map((size) => size * 1.5);
    const refined: Bounds3D = {
      xMin: Math.max(bounds.xMin, coarse.bbox.xMin - pad[0]),
      xMax: Math.min(bounds.xMax, coarse.bbox.xMax + pad[0]),
      yMin: Math.max(bounds.yMin, coarse.bbox.yMin - pad[1]),
      yMax: Math.min(bounds.yMax, coarse.bbox.yMax + pad[1]),
      zMin: Math.max(bounds.zMin, coarse.bbox.zMin - pad[2]),
      zMax: Math.min(bounds.zMax, coarse.bbox.zMax + pad[2])
    };
    if (maxSpan(refined) < maxSpan(bounds) * 0.9) box = refined;
  }

  let result = surfaceNets(f, box, resolution);
  if (!result.quads.length && box !== bounds) result = surfaceNets(f, bounds, resolution);

  const vertexNormals = polish(f, result.vertices, result.cell);
  const quadCount = result.quads.length / 4;
  // Gradients point toward positive F; outward is the sign found on the box boundary.
  const normals = quadNormals(result.vertices, result.quads, vertexNormals, result.outsideSign);
  return {
    vertices: result.vertices,
    vertexCount: result.vertices.length / 3,
    quads: result.quads,
    quadCount,
    normals,
    closed: result.outsideSign !== 0 && quadCount > 0
  };
}
