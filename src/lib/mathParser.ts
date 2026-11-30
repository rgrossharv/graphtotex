import { all, create, type MathNode } from 'mathjs';
import type { Point, Viewport } from '../types';
import { compileRaw, compileSource, type RawFn } from './compileMath';
import { mayBeNonSmooth } from './maps';

const math = create(all, {});

const BLOCKED_NODE_TYPES = new Set([
  'AssignmentNode',
  'FunctionAssignmentNode',
  'AccessorNode',
  'IndexNode',
  'RangeNode',
  'ObjectNode',
  'ArrayNode',
  'BlockNode'
]);

const BASE_ALLOWED_SYMBOLS = new Set(['x', 'pi', 'e']);
const IMPLICIT_ALLOWED_SYMBOLS = new Set(['x', 'y', 'r', 'theta', 'pi', 'e']);
const POLAR_ALLOWED_SYMBOLS = new Set(['theta', 'pi', 'e']);

const ALLOWED_FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sqrt',
  'abs',
  'log',
  'log10',
  'exp'
]);

export interface PreparedMath {
  mode: 'explicit' | 'implicit' | 'polar' | 'map';
  normalizedInput: string;
  latex: string | null;
  error: string | null;
  evaluator: ((x: number) => number | null) | null;
  implicitEvaluator: ((x: number, y: number) => number | null) | null;
  /** r = f(θ) for polar rows. */
  polarEvaluator?: ((theta: number) => number | null) | null;
  /** Components of a map row (x, y) -> (f, g). */
  map?: PreparedMap | null;
  node: MathNode | null;
}

/** A map R^n -> R^n written as `(x, y) -> (f, g)` or `F(x, y, z) = (f, g, h)`. */
export interface PreparedMap {
  /** Fast component functions of the variables, NaN where undefined. */
  fns: RawFn[];
  /** JavaScript expressions for the components, so the validity check can run in a worker; null if any needs mathjs. */
  sources: string[] | null;
  /** Uses abs, mod, comparisons or conditionals, so it may have corners. */
  nonSmooth: boolean;
  latex: string;
}

function splitTuple(text: string): string[] | null {
  const trimmed = text.trim();
  const open = trimmed[0];
  const close = open === '(' ? ')' : open === '[' ? ']' : null;
  if (!close || !trimmed.endsWith(close)) return null;
  const parts: string[] = [];
  let depth = 0;
  let start = 1;
  for (let index = 1; index < trimmed.length - 1; index += 1) {
    const char = trimmed[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') {
      depth -= 1;
      if (depth < 0) return null;
    } else if (char === ',' && depth === 0) {
      parts.push(trimmed.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(trimmed.slice(start, -1));
  return parts.map((part) => part.trim());
}

/**
 * Recognise a map in `vars` (['x', 'y'] or ['x', 'y', 'z']): `(x, y) -> (f, g)` or `F(x, y) = (f, g)`.
 * Returns null when the input is not written as a map, or { error } when it is but cannot be used.
 */
export function parseMapInput(input: string, vars: string[]): { map: PreparedMap | null; error: string | null } | null {
  const list = vars.join('\\s*,\\s*');
  const head = new RegExp(`^(?:[A-Za-z]\\w*\\s*\\(\\s*${list}\\s*\\)\\s*=|\\(\\s*${list}\\s*\\)\\s*->)\\s*(.+)$`);
  const match = input.match(head);
  if (!match) return null;
  const parts = splitTuple(match[1]);
  if (!parts || parts.length !== vars.length || parts.some((part) => !part)) {
    return { map: null, error: `A map needs ${vars.length} components, e.g. (${vars.join(', ')}) -> (${vars.map((v, i) => (i === 0 ? `${v} + sin(${vars[1]})` : v)).join(', ')}).` };
  }
  const nodes: MathNode[] = [];
  for (const part of parts) {
    try {
      const node = math.parse(part);
      const error = validateNode(node, new Set([...vars, 'pi', 'e']));
      if (error) return { map: null, error };
      nodes.push(node);
    } catch (error) {
      return { map: null, error: error instanceof Error ? error.message : 'Failed to parse the map.' };
    }
  }
  const sources = nodes.map((node) => compileSource(node, vars));
  return {
    error: null,
    map: {
      fns: nodes.map((node) => compileRaw(node, vars)),
      sources: sources.every((source) => source !== null) ? sources as string[] : null,
      nonSmooth: mayBeNonSmooth(nodes),
      latex: `\\left(${vars.join(', ')}\\right) \\mapsto \\left(${nodes.map((node) => node.toTex({ parenthesis: 'auto' })).join(',\\ ')}\\right)`
    }
  };
}

export function normalizeInput(raw: string): string {
  const trimmed = raw.trim();
  return trimmed
    .replace(/\*\*/g, '^')
    .replace(/\bln\s*\(/g, 'log(')
    .replace(/θ|ϑ/g, 'theta')
    .replace(/[φϕ]/g, 'phi')
    .replace(/ρ/g, 'rho')
    .replace(/π/g, 'pi')
    .replace(/↦|\|->|⟼|→/g, '->');
}

const POLAR_SYMBOLS = /\b(r|theta)\b/;

function validateNode(node: MathNode, allowedSymbols: Set<string>): string | null {
  let error: string | null = null;

  node.traverse((child: MathNode, _path: string, parent: MathNode | null) => {
    if (error) {
      return;
    }

    if (BLOCKED_NODE_TYPES.has(child.type)) {
      error = `Unsupported expression feature: ${child.type}`;
      return;
    }

    if (child.type === 'FunctionNode') {
      const fnNode = child as unknown as {
        fn?: { type: string; name?: string };
      };
      const fnName = fnNode.fn?.name;
      if (!fnName || !ALLOWED_FUNCTIONS.has(fnName)) {
        error = `Unsupported function "${fnName ?? 'unknown'}".`;
      }
      return;
    }

    if (child.type === 'SymbolNode') {
      const name = (child as unknown as { name: string }).name;
      const isFunctionName =
        parent?.type === 'FunctionNode' &&
        (parent as unknown as { fn?: MathNode }).fn === child;

      if (isFunctionName) {
        return;
      }

      if (!allowedSymbols.has(name)) {
        const allowedList = [...allowedSymbols].join(', ');
        error = `Unknown symbol "${name}". Use ${allowedList} as symbols.`;
      }
    }
  });

  return error;
}

function prepareExplicit(input: string): PreparedMath {
  try {
    const node = math.parse(input);
    const validationError = validateNode(node, BASE_ALLOWED_SYMBOLS);

    if (validationError) {
      return {
        mode: 'explicit',
        normalizedInput: input,
        latex: null,
        error: validationError,
        evaluator: null,
        implicitEvaluator: null,
        node: null
      };
    }

    const raw = compileRaw(node, ['x']);
    const latex = node.toTex({ parenthesis: 'auto' });

    const evaluator = (x: number): number | null => {
      const value = raw(x);
      return Number.isFinite(value) ? value : null;
    };

    return {
      mode: 'explicit',
      normalizedInput: input,
      latex,
      error: null,
      evaluator,
      implicitEvaluator: null,
      node
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to parse expression.';
    return {
      mode: 'explicit',
      normalizedInput: input,
      latex: null,
      error: message,
      evaluator: null,
      implicitEvaluator: null,
      node: null
    };
  }
}

function preparePolar(input: string, body: string): PreparedMath {
  const fail = (error: string): PreparedMath => ({
    mode: 'polar', normalizedInput: input, latex: input, error,
    evaluator: null, implicitEvaluator: null, polarEvaluator: null, node: null
  });
  try {
    const node = math.parse(body);
    const validationError = validateNode(node, POLAR_ALLOWED_SYMBOLS);
    if (validationError) return fail(validationError);
    const raw = compileRaw(node, ['theta']);
    return {
      mode: 'polar',
      normalizedInput: input,
      latex: `r = ${node.toTex({ parenthesis: 'auto' })}`,
      error: null,
      evaluator: null,
      implicitEvaluator: null,
      polarEvaluator: (theta: number) => {
        const value = raw(theta);
        return Number.isFinite(value) ? value : null;
      },
      node
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Failed to parse expression.');
  }
}

function prepareImplicit(input: string, left: string, right: string): PreparedMath {
  try {
    const node = math.parse(`(${left}) - (${right})`);
    const validationError = validateNode(node, IMPLICIT_ALLOWED_SYMBOLS);

    if (validationError) {
      return {
        mode: 'implicit',
        normalizedInput: input,
        latex: input,
        error: validationError,
        evaluator: null,
        implicitEvaluator: null,
        node: null
      };
    }

    // Equations may mix Cartesian and polar coordinates: r = sqrt(x^2 + y^2), theta = atan2(y, x).
    const polar = POLAR_SYMBOLS.test(`${left} ${right}`);
    const raw = compileRaw(node, polar ? ['x', 'y', 'r', 'theta'] : ['x', 'y']);
    const implicitEvaluator = polar
      ? (x: number, y: number): number | null => {
        const value = raw(x, y, Math.hypot(x, y), Math.atan2(y, x));
        return Number.isFinite(value) ? value : null;
      }
      : (x: number, y: number): number | null => {
        const value = raw(x, y);
        return Number.isFinite(value) ? value : null;
      };

    let latex = input;
    try {
      const tex = (side: string) => math.parse(side).toTex({ parenthesis: 'auto' });
      latex = `${tex(left)} = ${tex(right)}`;
    } catch {
      // Keep the raw text as the preview.
    }

    return {
      mode: 'implicit',
      normalizedInput: input,
      latex,
      error: null,
      evaluator: null,
      implicitEvaluator,
      node
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Failed to parse expression.';
    return {
      mode: 'implicit',
      normalizedInput: input,
      latex: input,
      error: message,
      evaluator: null,
      implicitEvaluator: null,
      node: null
    };
  }
}

export function prepareMath(rawInput: string): PreparedMath {
  const normalizedInput = normalizeInput(rawInput);

  if (!normalizedInput) {
    return {
      mode: 'explicit',
      normalizedInput,
      latex: null,
      error: null,
      evaluator: null,
      implicitEvaluator: null,
      node: null
    };
  }

  const mapped = parseMapInput(normalizedInput, ['x', 'y']);
  if (mapped) {
    return {
      mode: 'map',
      normalizedInput,
      latex: mapped.map?.latex ?? normalizedInput,
      error: mapped.error,
      evaluator: null,
      implicitEvaluator: null,
      map: mapped.map,
      node: null
    };
  }

  const equalityParts = normalizedInput.split('=');

  if (equalityParts.length === 2) {
    const left = equalityParts[0].trim();
    const right = equalityParts[1].trim();

    if (!left || !right) {
      return {
        mode: 'implicit',
        normalizedInput,
        latex: normalizedInput,
        error: 'Both sides of the equation must be non-empty.',
        evaluator: null,
        implicitEvaluator: null,
        node: null
      };
    }

    const rightUsesY = /\by\b/.test(right);
    const leftUsesY = /\by\b/.test(left);

    // r = f(theta) is traced directly in theta, so spirals and multi-turn curves work.
    const polarBody = left === 'r' ? right : right === 'r' ? left : null;
    if (polarBody !== null && !/\b(x|y|r)\b/.test(polarBody)) {
      return preparePolar(normalizedInput, polarBody);
    }

    if (left === 'y' && !rightUsesY) {
      return prepareExplicit(right);
    }

    if (right === 'y' && !leftUsesY) {
      return prepareExplicit(left);
    }

    return prepareImplicit(normalizedInput, left, right);
  }

  if (equalityParts.length > 2) {
    return {
      mode: 'implicit',
      normalizedInput,
      latex: normalizedInput,
      error: 'Use exactly one equals sign in an equation.',
      evaluator: null,
      implicitEvaluator: null,
      node: null
    };
  }

  if (POLAR_SYMBOLS.test(normalizedInput)) {
    return {
      mode: 'polar',
      normalizedInput,
      latex: normalizedInput,
      error: 'Polar curves need an equation, e.g. r = 1 + cos(theta).',
      evaluator: null,
      implicitEvaluator: null,
      node: null
    };
  }

  return prepareExplicit(normalizedInput);
}

/** Evaluate a constant such as `2pi` or `-pi/2`; returns the fallback if blank or invalid. */
export function parseConstantBound(text: string, fallback: number): number {
  const input = normalizeInput(text ?? '');
  if (!input) return fallback;
  try {
    const node = math.parse(input);
    if (validateNode(node, new Set(['pi', 'e']))) return fallback;
    const value = compileRaw(node, [])();
    return Number.isFinite(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

/** θ interval for a polar row; blank fields mean [0, 2π]. */
export function parsePolarRange(minText: string, maxText: string): { min: number; max: number } {
  const min = parseConstantBound(minText, 0);
  const max = parseConstantBound(maxText, 2 * Math.PI);
  if (max === min) return { min, max: min + 1e-6 };
  return max > min ? { min, max } : { min: max, max: min };
}

/**
 * Sample r = f(θ) as screen-space polylines. Intervals are split until each piece is short and
 * nearly straight on screen; poles and undefined stretches break the path.
 */
export function samplePolar(
  f: (theta: number) => number | null,
  thetaMin: number,
  thetaMax: number,
  samples: number,
  viewport: Viewport,
  resolution = { width: 1000, height: 750 }
): Point[][] {
  const xScale = resolution.width / Math.max(1e-12, viewport.xMax - viewport.xMin);
  const yScale = resolution.height / Math.max(1e-12, viewport.yMax - viewport.yMin);
  const xPad = (viewport.xMax - viewport.xMin) * 4;
  const yPad = (viewport.yMax - viewport.yMin) * 4;
  const far = (p: Point) => p.x < viewport.xMin - xPad || p.x > viewport.xMax + xPad
    || p.y < viewport.yMin - yPad || p.y > viewport.yMax + yPad;
  const evaluate = (theta: number): Point | null => {
    const r = f(theta);
    return r === null ? null : { x: r * Math.cos(theta), y: r * Math.sin(theta) };
  };
  const screenDistance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * xScale, (a.y - b.y) * yScale);

  const paths: Point[][] = [];
  let current: Point[] = [];
  const finish = () => {
    if (current.length > 1) paths.push(current);
    current = [];
  };
  const append = (a: Point, b: Point) => {
    if (far(a) || far(b)) { finish(); return; }
    if (!current.length) current.push(a);
    current.push(b);
  };

  let budget = Math.max(4096, Math.min(40000, samples * 16));
  const refine = (t0: number, a: Point | null, t1: number, b: Point | null, depth: number) => {
    const tm = (t0 + t1) / 2;
    const m = evaluate(tm);
    const canRefine = depth < 16 && budget > 0;
    if (!a || !b || !m) {
      if (canRefine && (a || b || m)) {
        budget -= 1;
        refine(t0, a, tm, m, depth + 1);
        refine(tm, m, t1, b, depth + 1);
      } else finish();
      return;
    }
    const chord = screenDistance(a, b);
    // Distance from the midpoint to the chord, in pixels.
    const ex = (b.x - a.x) * xScale, ey = (b.y - a.y) * yScale;
    const mx = (m.x - a.x) * xScale, my = (m.y - a.y) * yScale;
    const deviation = chord > 1e-9 ? Math.abs(ex * my - ey * mx) / chord : Math.hypot(mx, my);
    if ((deviation > 0.35 || chord > 10) && !(far(a) && far(b) && far(m))) {
      if (canRefine) {
        budget -= 1;
        refine(t0, a, tm, m, depth + 1);
        refine(tm, m, t1, b, depth + 1);
      } else if (deviation > 0.35 && chord > 40) {
        // Still jumping after many splits: a pole. Break rather than draw across it.
        finish();
      } else {
        append(a, m);
        append(m, b);
      }
      return;
    }
    append(a, b);
  };

  const count = Math.max(64, Math.min(4000, Math.round(samples)));
  let t0 = thetaMin;
  let a = evaluate(t0);
  for (let i = 1; i <= count; i += 1) {
    const t1 = thetaMin + (i / count) * (thetaMax - thetaMin);
    const b = evaluate(t1);
    refine(t0, a, t1, b, 0);
    t0 = t1;
    a = b;
  }
  finish();
  return paths;
}

export function parseDomainBounds(
  domainMin: string,
  domainMax: string,
  viewport: Viewport
): { xMin: number; xMax: number } {
  const parsedMin = Number.parseFloat(domainMin);
  const parsedMax = Number.parseFloat(domainMax);

  const xMin = Number.isFinite(parsedMin) ? parsedMin : viewport.xMin;
  const xMax = Number.isFinite(parsedMax) ? parsedMax : viewport.xMax;

  if (xMax <= xMin) {
    return { xMin: Math.min(xMin, xMax), xMax: Math.max(xMin, xMax) + 1e-6 };
  }

  return { xMin, xMax };
}

export function sampleExpression(
  evaluator: (x: number) => number | null,
  xMin: number,
  xMax: number,
  samples: number,
  viewport: Viewport,
  maxAbsY = 1e6,
  resolution = { width: 1000, height: 750 }
): Point[][] {
  const clampedSamples = Math.max(32, Math.min(5000, Math.round(samples)));
  const segments: Point[][] = [];
  let currentSegment: Point[] = [];
  const ySpan = Math.max(1e-6, viewport.yMax - viewport.yMin);
  const clipMin = Math.max(viewport.yMin - ySpan * 0.1, Math.min(viewport.yMin, -maxAbsY));
  const clipMax = Math.min(viewport.yMax + ySpan * 0.1, Math.max(viewport.yMax, maxAbsY));
  const tolerance = ySpan * 0.45 / Math.max(1, resolution.height);
  let refinementsLeft = Math.max(2048, Math.min(20000, clampedSamples * 8));
  const finishSegment = () => {
    if (currentSegment.length > 1) segments.push(currentSegment);
    currentSegment = [];
  };
  const evaluate = (x: number): Point | null => {
    const y = evaluator(x);
    return y === null || !Number.isFinite(y) ? null : { x, y };
  };
  const appendEdge = (a: Point, b: Point) => {
    // Clip in world coordinates before sending points to canvas or TikZ. Very
    // steep continuous lines still reach the canvas edges without huge coordinates.
    const scale = Math.max(1, Math.abs(a.y), Math.abs(b.y));
    const delta = b.y / scale - a.y / scale;
    let enter = 0, exit = 1;
    if (delta === 0) {
      if (a.y < clipMin || a.y > clipMax) { finishSegment(); return; }
    } else {
      const first = (clipMin / scale - a.y / scale) / delta;
      const second = (clipMax / scale - a.y / scale) / delta;
      enter = Math.max(0, Math.min(first, second));
      exit = Math.min(1, Math.max(first, second));
      if (enter > exit) { finishSegment(); return; }
    }
    const interpolate = (t: number): Point => t === 0 ? a : t === 1 ? b : ({
      x: a.x + (b.x - a.x) * t,
      y: Math.max(clipMin, Math.min(clipMax, (a.y / scale * (1 - t) + b.y / scale * t) * scale))
    });
    const start = interpolate(enter), end = interpolate(exit);
    const previous = currentSegment[currentSegment.length - 1];
    if (previous && (Math.abs(previous.x - start.x) > (xMax - xMin) * 1e-12 || Math.abs(previous.y - start.y) > ySpan * 1e-10)) finishSegment();
    if (!currentSegment.length) currentSegment.push(start);
    currentSegment.push(end);
    if (exit < 1) finishSegment();
  };
  const refine = (aX: number, a: Point | null, bX: number, b: Point | null, depth: number) => {
    const middleX = aX + (bX - aX) / 2;
    if (middleX === aX || middleX === bX) { finishSegment(); return; }
    const middle = evaluate(middleX);
    const canRefine = depth < 18 && refinementsLeft > 0;
    if (!a || !b || !middle) {
      // Refine a domain boundary when at least one sample is defined.
      if (canRefine && (a || b || middle)) {
        refinementsLeft--;
        refine(aX, a, middleX, middle, depth + 1);
        refine(middleX, middle, bX, b, depth + 1);
      } else finishSegment();
      return;
    }
    const roundoff = Math.max(1, Math.abs(a.y), Math.abs(b.y), Math.abs(middle.y)) * 1e-12;
    const turns = middle.y < Math.min(a.y, b.y) - roundoff || middle.y > Math.max(a.y, b.y) + roundoff;
    const offscreen = Math.min(a.y, b.y, middle.y) > clipMax || Math.max(a.y, b.y, middle.y) < clipMin;
    if (offscreen && !turns) { finishSegment(); return; }
    const error = Math.abs(middle.y - (a.y / 2 + b.y / 2));
    const pixelSpan = (bX - aX) / Math.max(1e-12, xMax - xMin) * resolution.width;
    if (turns || error > tolerance || pixelSpan > 12) {
      if (canRefine) {
        refinementsLeft--;
        refine(aX, a, middleX, middle, depth + 1);
        refine(middleX, middle, bX, b, depth + 1);
      } else {
        // A pole continues to turn or diverge as the interval shrinks. Break
        // the path instead of drawing a false line through the asymptote.
        finishSegment();
      }
      return;
    }
    appendEdge(a, b);
  };
  let aX = xMin;
  let a = evaluate(aX);
  for (let i = 1; i <= clampedSamples; i++) {
    const bX = xMin + i / clampedSamples * (xMax - xMin);
    const b = evaluate(bX);
    refine(aX, a, bX, b, 0);
    aX = bX; a = b;
  }
  finishSegment();
  return segments;
}

interface SegmentPoint {
  x: number;
  y: number;
}

function edgeIntersection(
  x1: number,
  y1: number,
  v1: number,
  x2: number,
  y2: number,
  v2: number,
  evaluator: (x: number, y: number) => number | null
): SegmentPoint | null {
  if (!Number.isFinite(v1) || !Number.isFinite(v2)) {
    return null;
  }

  if (v1 === 0 && v2 === 0) {
    return null;
  }

  if (v1 === 0) {
    return { x: x1, y: y1 };
  }

  if (v2 === 0) {
    return { x: x2, y: y2 };
  }

  if ((v1 > 0 && v2 > 0) || (v1 < 0 && v2 < 0)) {
    return null;
  }

  const t = v1 / (v1 - v2);
  if (!Number.isFinite(t) || t < 0 || t > 1) {
    return null;
  }

  // A sign change can also be a pole (e.g. 1/x = 0). Refine the root and
  // require a smaller residual before accepting an intersection.
  let low = 0, high = 1, lowValue = v1;
  let best: SegmentPoint | null = null;
  let bestResidual = Infinity;
  const baseline = Math.min(Math.abs(v1), Math.abs(v2));
  for (let iteration = 0; iteration < 18; iteration++) {
    const fraction = iteration === 0 ? t : (low + high) / 2;
    const point = { x: x1 + fraction * (x2 - x1), y: y1 + fraction * (y2 - y1) };
    const value = evaluator(point.x, point.y);
    if (value === null || !Number.isFinite(value)) return null;
    const residual = Math.abs(value);
    if (residual < bestResidual) { best = point; bestResidual = residual; }
    if (residual === 0 || residual <= baseline * 1e-6) return point;
    if ((value > 0) === (lowValue > 0)) { low = fraction; lowValue = value; }
    else high = fraction;
  }
  return bestResidual <= baseline * 0.02 ? best : null;
}

/**
 * Root on a short edge by the Illinois (modified secant) method. A smooth crossing converges in two or
 * three evaluations; anything that does not (a pole, a jump) returns null so the caller can fall back
 * to the slower bisection test that rejects poles.
 */
function fastCrossing(
  x1: number, y1: number, v1: number,
  x2: number, y2: number, v2: number,
  f: (x: number, y: number) => number
): Point | null {
  if (v1 === 0) return { x: x1, y: y1 };
  if (v2 === 0) return { x: x2, y: y2 };
  const scale = Math.max(Math.abs(v1), Math.abs(v2));
  let a = 0, fa = v1, b = 1, fb = v2, side = 0;
  for (let iteration = 0; iteration < 4; iteration += 1) {
    const t = (a * fb - b * fa) / (fb - fa);
    const x = x1 + t * (x2 - x1);
    const y = y1 + t * (y2 - y1);
    const value = f(x, y);
    if (value !== value) return null;
    // A real root shrinks the residual quickly; a pole leaves it large after the first step.
    if (iteration === 0 && Math.abs(value) > scale * 0.5) return null;
    if (Math.abs(value) <= scale * 1e-10) return { x, y };
    if ((value > 0) === (fa > 0)) {
      a = t; fa = value;
      if (side === -1) fb /= 2;
      side = -1;
    } else {
      b = t; fb = value;
      if (side === 1) fa /= 2;
      side = 1;
    }
  }
  const t = (a * fb - b * fa) / (fb - fa);
  const x = x1 + t * (x2 - x1);
  const y = y1 + t * (y2 - y1);
  const value = f(x, y);
  return value === value && Math.abs(value) <= scale * 1e-4 ? { x, y } : null;
}

/**
 * Trace F(x, y) = 0 as joined polylines.
 *
 * A coarse grid finds the cells the curve can pass through: cells whose corners change sign, or whose
 * centre value is small next to how much F varies across the cell (which catches loops too small to
 * cross a corner). Only those cells are refined, to roughly two pixels, on one global fine grid. Every
 * crossing is keyed by its fine-grid edge, so pieces from neighbouring cells join exactly and dash
 * patterns run along whole curves.
 */
export function sampleImplicitContours(
  evaluator: (x: number, y: number) => number | null,
  viewport: Viewport,
  samples: number,
  maxAbsValue = 1e8,
  resolution = { width: 1000, height: 750 }
): Point[][] {
  const nx = Math.max(30, Math.min(180, Math.round(Math.sqrt(Math.max(1, samples)) * 2.2)));
  const xSpan = viewport.xMax - viewport.xMin;
  const ySpan = viewport.yMax - viewport.yMin;
  if (!(xSpan > 0) || !(ySpan > 0)) return [];
  // Square-ish coarse cells in screen space.
  const aspect = (resolution.height / Math.max(1, resolution.width));
  const ny = Math.max(8, Math.round(nx * aspect));
  const dx = xSpan / nx;
  const dy = ySpan / ny;

  const f = (x: number, y: number): number => {
    const value = evaluator(x, y);
    return value === null || !Number.isFinite(value) || Math.abs(value) > maxAbsValue ? Number.NaN : value;
  };

  const coarse = new Float64Array((nx + 1) * (ny + 1));
  for (let j = 0; j <= ny; j += 1) {
    for (let i = 0; i <= nx; i += 1) coarse[j * (nx + 1) + i] = f(viewport.xMin + i * dx, viewport.yMin + j * dy);
  }

  // Fine cells of two to four pixels, at most 64 per coarse cell side.
  const coarsePixels = Math.max(resolution.width / nx, resolution.height / ny);
  const levels = Math.max(0, Math.min(6, Math.floor(Math.log2(coarsePixels / 2))));
  const sub = 2 ** levels;
  const NX = nx * sub;
  const fdx = dx / sub;
  const fdy = dy / sub;

  const crossings = new Map<number, Point | null>();
  // Each crossing is identified by the fine-grid edge it lies on: 2 * (point index) + (0 horizontal, 1 vertical).
  const crossingOn = (gi: number, gj: number, vertical: boolean, v1: number, v2: number): Point | null => {
    const id = 2 * (gj * (NX + 1) + gi) + (vertical ? 1 : 0);
    const cached = crossings.get(id);
    if (cached !== undefined) return cached;
    const x1 = viewport.xMin + gi * fdx;
    const y1 = viewport.yMin + gj * fdy;
    const x2 = vertical ? x1 : x1 + fdx;
    const y2 = vertical ? y1 + fdy : y1;
    const point = fastCrossing(x1, y1, v1, x2, y2, v2, f) ?? edgeIntersection(x1, y1, v1, x2, y2, v2, evaluator);
    crossings.set(id, point);
    return point;
  };
  const edgeId = (gi: number, gj: number, vertical: boolean) => 2 * (gj * (NX + 1) + gi) + (vertical ? 1 : 0);

  const segments: Array<[number, number]> = [];
  const positive = (v: number) => v > 0;
  const local = new Float64Array((sub + 1) * (sub + 1));

  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const c00 = coarse[j * (nx + 1) + i];
      const c10 = coarse[j * (nx + 1) + i + 1];
      const c01 = coarse[(j + 1) * (nx + 1) + i];
      const c11 = coarse[(j + 1) * (nx + 1) + i + 1];
      const corners = [c00, c10, c01, c11];
      const finite = corners.filter((v) => v === v);
      if (!finite.length) continue;

      let active = finite.length < 4 || finite.some((v) => positive(v) !== positive(finite[0]));
      if (!active) {
        const centre = f(viewport.xMin + (i + 0.5) * dx, viewport.yMin + (j + 0.5) * dy);
        if (centre !== centre || positive(centre) !== positive(finite[0])) active = true;
        else {
          let variation = 0;
          for (const v of finite) variation = Math.max(variation, Math.abs(v - centre));
          active = Math.abs(centre) <= variation * 1.5;
        }
      }
      if (!active) continue;

      // Sample this cell's fine grid. Shared borders are re-evaluated identically by neighbours.
      const gi0 = i * sub;
      const gj0 = j * sub;
      for (let b = 0; b <= sub; b += 1) {
        for (let a = 0; a <= sub; a += 1) {
          local[b * (sub + 1) + a] = a === 0 && b === 0 ? c00 : a === sub && b === 0 ? c10
            : a === 0 && b === sub ? c01 : a === sub && b === sub ? c11
            : f(viewport.xMin + (gi0 + a) * fdx, viewport.yMin + (gj0 + b) * fdy);
        }
      }

      for (let b = 0; b < sub; b += 1) {
        for (let a = 0; a < sub; a += 1) {
          const v00 = local[b * (sub + 1) + a];
          const v10 = local[b * (sub + 1) + a + 1];
          const v01 = local[(b + 1) * (sub + 1) + a];
          const v11 = local[(b + 1) * (sub + 1) + a + 1];
          if (v00 !== v00 || v10 !== v10 || v01 !== v01 || v11 !== v11) continue;
          const p00 = positive(v00), p10 = positive(v10), p01 = positive(v01), p11 = positive(v11);
          if (p00 === p10 && p00 === p01 && p00 === p11) continue;

          const gi = gi0 + a;
          const gj = gj0 + b;
          const found: number[] = [];
          // Bottom, right, top, left, in order around the cell.
          if (p00 !== p10 && crossingOn(gi, gj, false, v00, v10)) found.push(edgeId(gi, gj, false));
          if (p10 !== p11 && crossingOn(gi + 1, gj, true, v10, v11)) found.push(edgeId(gi + 1, gj, true));
          if (p01 !== p11 && crossingOn(gi, gj + 1, false, v01, v11)) found.push(edgeId(gi, gj + 1, false));
          if (p00 !== p01 && crossingOn(gi, gj, true, v00, v01)) found.push(edgeId(gi, gj, true));

          if (found.length === 2) {
            segments.push([found[0], found[1]]);
          } else if (found.length === 4) {
            // Saddle: the centre's sign decides which corners the two curves separate.
            const centre = f(viewport.xMin + (gi + 0.5) * fdx, viewport.yMin + (gj + 0.5) * fdy);
            if (centre !== centre) continue;
            if (positive(centre) === p00) {
              segments.push([found[0], found[1]]);
              segments.push([found[2], found[3]]);
            } else {
              segments.push([found[0], found[3]]);
              segments.push([found[1], found[2]]);
            }
          }
        }
      }
    }
  }

  // Stitch segments that share a crossing into polylines.
  const byCrossing = new Map<number, number[]>();
  segments.forEach(([a, b], index) => {
    for (const id of [a, b]) {
      const list = byCrossing.get(id);
      if (list) list.push(index);
      else byCrossing.set(id, [index]);
    }
  });
  const used = new Uint8Array(segments.length);
  const paths: Point[][] = [];
  const extend = (path: number[], from: number) => {
    let current = from;
    for (;;) {
      const next = (byCrossing.get(current) ?? []).find((index) => !used[index]);
      if (next === undefined) return;
      used[next] = 1;
      const [a, b] = segments[next];
      current = a === current ? b : a;
      path.push(current);
    }
  };

  // Open curves first (start at an end), then closed loops.
  const ends = [...byCrossing.entries()].filter(([, list]) => list.length === 1).map(([id]) => id);
  const starts = [...ends, ...segments.map(([a]) => a)];
  for (const start of starts) {
    const first = (byCrossing.get(start) ?? []).find((index) => !used[index]);
    if (first === undefined) continue;
    const ids = [start];
    extend(ids, start);
    if (ids.length > 1) paths.push(ids.map((id) => crossings.get(id)!));
  }

  return paths;
}
