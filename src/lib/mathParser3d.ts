import { all, create, type MathNode } from 'mathjs';
import { normalizeInput, parseMapInput, type PreparedMap } from './mathParser';
import { compileRaw, compileSource, type RawFn } from './compileMath';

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

const CONSTANT_SYMBOLS = new Set(['pi', 'e']);
const PARAMETER_SYMBOLS = ['t', 'u', 'v', 's'];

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

/** What a 3D expression row draws. */
export type Expression3DKind = 'surface' | 'implicit' | 'curve' | 'parametric' | 'map';

export type { RawFn };

export interface PreparedSurfaceMath {
  kind: Expression3DKind;
  normalizedInput: string;
  latex: string | null;
  error: string | null;
  /** z = f(x, y) surfaces. */
  evaluator: ((x: number, y: number) => number | null) | null;
  /** F(x, y, z) whose zero set is the implicit surface. */
  implicitEvaluator: RawFn | null;
  /** Component functions of a parametric curve (one variable) or surface (two variables). */
  paramEvaluators: [RawFn, RawFn, RawFn] | null;
  paramVars: string[];
  /** z = f(x, y) for surfaces, lhs - rhs for implicit surfaces. */
  node: MathNode | null;
  paramNodes: [MathNode, MathNode, MathNode] | null;
  /** Components of a map row (x, y, z) -> (f, g, h). */
  map?: PreparedMap | null;
  /**
   * Body of a JavaScript function of (x, y, z) computing F for implicit surfaces, so a Web Worker can
   * compile and mesh it off the main thread. Null when the equation needs mathjs to evaluate.
   */
  implicitSource?: string | null;
  /** Default interval for each parameter when its range fields are blank (angle = [0, 2π]). */
  paramDefaults?: ParamDefault[];
}

/** angle: [0, 2π]; halfAngle: [0, π]; z: the view's z bounds; radius: 0 to the largest disk inside the x/y bounds. */
export type ParamDefault = 'angle' | 'halfAngle' | 'z' | 'radius';

const POLAR_3D_SYMBOLS = /\b(r|theta|rho|phi)\b/;

function emptyResult(normalizedInput: string, patch: Partial<PreparedSurfaceMath> = {}): PreparedSurfaceMath {
  return {
    kind: 'surface',
    normalizedInput,
    latex: null,
    error: null,
    evaluator: null,
    implicitEvaluator: null,
    paramEvaluators: null,
    paramVars: [],
    node: null,
    paramNodes: null,
    ...patch
  };
}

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

      if (isFunctionName || CONSTANT_SYMBOLS.has(name)) {
        return;
      }

      if (!allowedSymbols.has(name)) {
        const list = [...allowedSymbols, 'pi', 'e'].join(', ');
        error = `Unknown symbol "${name}". Use ${list} as symbols.`;
      }
    }
  });

  return error;
}

function freeSymbols(node: MathNode): Set<string> {
  const names = new Set<string>();
  node.traverse((child: MathNode, _path: string, parent: MathNode | null) => {
    if (child.type !== 'SymbolNode') return;
    const isFunctionName = parent?.type === 'FunctionNode' && (parent as unknown as { fn?: MathNode }).fn === child;
    const name = (child as unknown as { name: string }).name;
    if (!isFunctionName && !CONSTANT_SYMBOLS.has(name)) names.add(name);
  });
  return names;
}

function parseNode(input: string, allowed: string[]): { node: MathNode | null; error: string | null } {
  try {
    const node = math.parse(input);
    const error = validateNode(node, new Set(allowed));
    return error ? { node: null, error } : { node, error: null };
  } catch (error) {
    return { node: null, error: error instanceof Error ? error.message : 'Failed to parse expression.' };
  }
}

const tex = (node: MathNode) => node.toTex({ parenthesis: 'auto' });

/** Split on commas that are not nested in brackets. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (char === ',' && depth === 0) {
      parts.push(text.slice(start, index).trim());
      start = index + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
}

/** Returns the three components when the input is a parametric tuple such as (cos(t), sin(t), t). */
function parametricComponents(input: string): string[] | null {
  // Drop a leading name like r(t) = or (x, y, z) = .
  const text = input
    .replace(/^[A-Za-z]\w*\s*\(\s*[a-z](\s*,\s*[a-z])*\s*\)\s*=\s*(?=[([])/, '')
    .replace(/^\(\s*x\s*,\s*y\s*,\s*z\s*\)\s*=\s*/, '');

  const open = text[0];
  const close = open === '(' ? ')' : open === '[' ? ']' : null;
  if (close && text.endsWith(close)) {
    let depth = 0;
    let matchesEnd = true;
    for (let index = 0; index < text.length; index += 1) {
      const char = text[index];
      if (char === '(' || char === '[') depth += 1;
      else if (char === ')' || char === ']') depth -= 1;
      if (depth === 0 && index < text.length - 1) {
        matchesEnd = false;
        break;
      }
    }
    if (matchesEnd) {
      const parts = splitTopLevel(text.slice(1, -1));
      if (parts.length === 3) return parts;
    }
  }

  // x = ..., y = ..., z = ...
  const parts = splitTopLevel(text);
  if (parts.length === 3) {
    const named: Record<string, string> = {};
    for (const part of parts) {
      const match = part.match(/^([xyz])\s*=\s*(.+)$/);
      if (!match) return null;
      named[match[1]] = match[2];
    }
    if (named.x && named.y && named.z) return [named.x, named.y, named.z];
    return null;
  }

  return null;
}

function prepareParametric(normalizedInput: string, components: string[]): PreparedSurfaceMath {
  const parsed = components.map((part) => parseNode(part, PARAMETER_SYMBOLS));
  const failed = parsed.find((entry) => entry.error || !entry.node);
  if (failed) {
    const error = failed.error ?? 'Each component needs an expression.';
    return emptyResult(normalizedInput, { kind: 'curve', error: error.replace(/Use .* as symbols\./, 'Parametric plots use t for curves, or u and v for surfaces.') });
  }

  const nodes = parsed.map((entry) => entry.node!) as [MathNode, MathNode, MathNode];
  const used = new Set<string>();
  nodes.forEach((node) => freeSymbols(node).forEach((name) => used.add(name)));

  let vars: string[];
  if (used.has('u') && used.has('v')) vars = ['u', 'v'];
  else if (used.has('s') && used.has('t')) vars = ['s', 't'];
  else if (used.size <= 1) vars = [used.size ? [...used][0] : 't'];
  else {
    return emptyResult(normalizedInput, {
      kind: 'parametric',
      error: 'Use one parameter (t) for a curve, or u and v for a surface.'
    });
  }

  const extra = [...used].filter((name) => !vars.includes(name));
  if (extra.length) {
    return emptyResult(normalizedInput, {
      kind: vars.length === 1 ? 'curve' : 'parametric',
      error: `Unexpected parameter "${extra[0]}" alongside ${vars.join(' and ')}.`
    });
  }

  const kind: Expression3DKind = vars.length === 1 ? 'curve' : 'parametric';
  const paramEvaluators = nodes.map((node) => compileRaw(node, vars)) as [RawFn, RawFn, RawFn];
  const latex = `\\left(${nodes.map(tex).join(',\\ ')}\\right)`;

  return emptyResult(normalizedInput, { kind, latex, paramEvaluators, paramVars: vars, paramNodes: nodes });
}

function prepareExplicit(normalizedInput: string, body: string): PreparedSurfaceMath {
  const { node, error } = parseNode(body, ['x', 'y']);
  if (!node || error) {
    return emptyResult(normalizedInput, { error: error ?? 'Failed to parse expression.' });
  }

  const raw = compileRaw(node, ['x', 'y']);
  const evaluator = (x: number, y: number): number | null => {
    const value = raw(x, y);
    return Number.isFinite(value) ? value : null;
  };

  return emptyResult(normalizedInput, { latex: `z = ${tex(node)}`, evaluator, node });
}

/**
 * Cylindrical and spherical forms that can be traced as parametric surfaces:
 * r = f(theta, z), z = f(r, theta) and rho = f(theta, phi).
 */
function preparePolar3D(normalizedInput: string, left: string, right: string): PreparedSurfaceMath | null {
  const forms: Array<{
    lhs: string;
    forbidden: RegExp;
    requires?: RegExp;
    vars: [string, string];
    defaults: ParamDefault[];
    components: (body: string) => [string, string, string];
  }> = [
    {
      lhs: 'r', forbidden: /\b(x|y|r|rho|phi)\b/, vars: ['theta', 'z'], defaults: ['angle', 'z'],
      components: (f) => [`(${f}) * cos(theta)`, `(${f}) * sin(theta)`, 'z']
    },
    {
      lhs: 'rho', forbidden: /\b(x|y|z|r|rho)\b/, vars: ['theta', 'phi'], defaults: ['angle', 'halfAngle'],
      components: (f) => [`(${f}) * sin(phi) * cos(theta)`, `(${f}) * sin(phi) * sin(theta)`, `(${f}) * cos(phi)`]
    },
    {
      lhs: 'z', forbidden: /\b(x|y|z|rho|phi)\b/, requires: /\b(r|theta)\b/, vars: ['r', 'theta'], defaults: ['radius', 'angle'],
      components: (f) => ['r * cos(theta)', 'r * sin(theta)', `(${f})`]
    }
  ];

  for (const [lhs, body] of [[left, right], [right, left]]) {
    const form = forms.find((candidate) => candidate.lhs === lhs);
    if (!form || form.forbidden.test(body) || (form.requires && !form.requires.test(body))) continue;
    const parsed = parseNode(body, form.vars);
    if (!parsed.node || parsed.error) {
      return emptyResult(normalizedInput, { kind: 'parametric', latex: normalizedInput, error: parsed.error ?? 'Failed to parse expression.' });
    }
    const nodes = form.components(body).map((part) => math.parse(part)) as [MathNode, MathNode, MathNode];
    const lhsTex = lhs === 'r' ? 'r' : lhs === 'rho' ? '\\rho' : 'z';
    return emptyResult(normalizedInput, {
      kind: 'parametric',
      latex: `${lhsTex} = ${tex(parsed.node)}`,
      paramEvaluators: nodes.map((node) => compileRaw(node, form.vars)) as [RawFn, RawFn, RawFn],
      paramVars: form.vars,
      paramNodes: nodes,
      paramDefaults: form.defaults
    });
  }
  return null;
}

function prepareImplicit(normalizedInput: string, left: string, right: string): PreparedSurfaceMath {
  const symbols = ['x', 'y', 'z', 'r', 'theta', 'rho', 'phi'];
  const lhs = parseNode(left, symbols);
  const rhs = parseNode(right, symbols);
  const error = lhs.error ?? rhs.error;
  if (error || !lhs.node || !rhs.node) {
    return emptyResult(normalizedInput, { kind: 'implicit', latex: normalizedInput, error: error ?? 'Failed to parse equation.' });
  }

  const node = math.parse(`(${left}) - (${right})`);
  const polar = POLAR_3D_SYMBOLS.test(`${left} ${right}`);
  const expression = compileSource(node, polar ? symbols : ['x', 'y', 'z']);
  const implicitSource = expression === null ? null : polar
    ? `const rho = Math.hypot(x, y, z); const r = Math.hypot(x, y); const theta = Math.atan2(y, x); const phi = rho > 0 ? Math.acos(z / rho) : 0; return ${expression};`
    : `return ${expression};`;
  let implicitEvaluator: RawFn;
  if (polar) {
    // Mixed coordinates: r and theta are cylindrical, rho and phi spherical (phi measured from +z).
    const raw = compileRaw(node, symbols);
    implicitEvaluator = (x: number, y: number, z: number) => {
      const rho = Math.hypot(x, y, z);
      return raw(x, y, z, Math.hypot(x, y), Math.atan2(y, x), rho, rho > 0 ? Math.acos(z / rho) : 0);
    };
  } else {
    implicitEvaluator = compileRaw(node, ['x', 'y', 'z']);
  }
  return emptyResult(normalizedInput, {
    kind: 'implicit',
    latex: `${tex(lhs.node)} = ${tex(rhs.node)}`,
    implicitEvaluator,
    implicitSource,
    node
  });
}

/**
 * Parse one 3D row. Supported forms:
 * - `f(x, y)` or `z = f(x, y)`: an explicit surface
 * - any other equation in x, y, z such as `x^2 + y^2 + z^2 = 1`: an implicit surface
 * - `(x(t), y(t), z(t))`: a parametric curve
 * - `(x(u,v), y(u,v), z(u,v))`: a parametric surface
 */
export function prepareMath3D(rawInput: string): PreparedSurfaceMath {
  const normalizedInput = normalizeInput(rawInput);

  if (!normalizedInput) {
    return emptyResult(normalizedInput);
  }

  const mapped = parseMapInput(normalizedInput, ['x', 'y', 'z']);
  if (mapped) {
    return emptyResult(normalizedInput, {
      kind: 'map',
      latex: mapped.map?.latex ?? normalizedInput,
      error: mapped.error,
      map: mapped.map
    });
  }

  const components = parametricComponents(normalizedInput);
  if (components) {
    return prepareParametric(normalizedInput, components);
  }

  const sides = normalizedInput.split('=');

  if (sides.length > 2) {
    return emptyResult(normalizedInput, { kind: 'implicit', latex: normalizedInput, error: 'Use a single equals sign.' });
  }

  if (sides.length === 2) {
    const left = sides[0].trim();
    const right = sides[1].trim();

    if (!left || !right) {
      return emptyResult(normalizedInput, { kind: 'implicit', latex: normalizedInput, error: 'Both sides of the equation must be non-empty.' });
    }

    const polar = preparePolar3D(normalizedInput, left, right);
    if (polar) return polar;
    if (left === 'z' && !/\bz\b/.test(right)) return prepareExplicit(normalizedInput, right);
    if (right === 'z' && !/\bz\b/.test(left)) return prepareExplicit(normalizedInput, left);
    return prepareImplicit(normalizedInput, left, right);
  }

  if (POLAR_3D_SYMBOLS.test(normalizedInput)) {
    return emptyResult(normalizedInput, {
      kind: 'parametric',
      latex: normalizedInput,
      error: 'Polar forms need an equation: r = f(theta, z), z = f(r, theta) or rho = f(theta, phi).'
    });
  }

  if (/\bz\b/.test(normalizedInput)) {
    return emptyResult(normalizedInput, {
      latex: normalizedInput,
      error: 'Expressions that use z need an equation, e.g. x^2 + y^2 + z^2 = 1.'
    });
  }

  return prepareExplicit(normalizedInput, normalizedInput);
}

/** Evaluate a constant bound such as `2pi` or `pi/2`; returns the fallback if blank or invalid. */
export function parseConstant(text: string, fallback: number): number {
  const trimmed = normalizeInput(text ?? '').replace(/π/g, 'pi');
  if (!trimmed) return fallback;
  const { node, error } = parseNode(trimmed, []);
  if (!node || error) return fallback;
  const value = compileRaw(node, [])();
  return Number.isFinite(value) ? value : fallback;
}

export const DEFAULT_PARAM_RANGE = { min: 0, max: 2 * Math.PI };

/** Parameter interval for a parametric row; blank fields fall back to [0, 2π] unless told otherwise. */
export function parseParamRange(
  minText: string,
  maxText: string,
  fallback: { min: number; max: number } = DEFAULT_PARAM_RANGE
): { min: number; max: number } {
  const min = parseConstant(minText, fallback.min);
  const max = parseConstant(maxText, fallback.max);
  if (max === min) return { min, max: min + 1e-6 };
  return max > min ? { min, max } : { min: max, max: min };
}

export function parseSurfaceDomainBounds(
  domainMin: string,
  domainMax: string,
  fallbackMin: number,
  fallbackMax: number
): { min: number; max: number } {
  const parsedMin = Number.parseFloat(domainMin);
  const parsedMax = Number.parseFloat(domainMax);

  const min = Number.isFinite(parsedMin) ? parsedMin : fallbackMin;
  const max = Number.isFinite(parsedMax) ? parsedMax : fallbackMax;

  if (max <= min) {
    return { min: Math.min(min, max), max: Math.max(min, max) + 1e-6 };
  }

  return { min, max };
}
