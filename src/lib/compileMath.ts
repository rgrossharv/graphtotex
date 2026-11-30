import type { MathNode } from 'mathjs';

/** A compiled function that returns NaN (never null) where it is undefined: the fast path for sampling. */
export type RawFn = (...args: number[]) => number;

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }

  if (value && typeof value === 'object' && 're' in value && 'im' in value) {
    const maybeComplex = value as { re: number; im: number };
    if (Number.isFinite(maybeComplex.re) && Math.abs(maybeComplex.im) < 1e-10) {
      return maybeComplex.re;
    }
  }

  return null;
}

const JS_FUNCTIONS: Record<string, string> = {
  sin: 'Math.sin',
  cos: 'Math.cos',
  tan: 'Math.tan',
  asin: 'Math.asin',
  acos: 'Math.acos',
  atan: 'Math.atan',
  sqrt: 'Math.sqrt',
  abs: 'Math.abs',
  exp: 'Math.exp',
  log10: 'Math.log10'
};

/** Translate a validated mathjs tree into plain JavaScript. Returns null for anything unexpected. */
function toJs(node: MathNode, vars: Set<string>): string | null {
  switch (node.type) {
    case 'ParenthesisNode':
      return toJs((node as unknown as { content: MathNode }).content, vars);
    case 'ConstantNode': {
      const value = (node as unknown as { value: unknown }).value;
      return typeof value === 'number' && Number.isFinite(value) ? `(${value})` : null;
    }
    case 'SymbolNode': {
      const name = (node as unknown as { name: string }).name;
      if (vars.has(name)) return name;
      if (name === 'pi') return 'Math.PI';
      if (name === 'e') return 'Math.E';
      return null;
    }
    case 'OperatorNode': {
      const op = node as unknown as { fn: string; args: MathNode[] };
      const args = op.args.map((arg) => toJs(arg, vars));
      if (args.some((arg) => arg === null)) return null;
      const [a, b] = args as string[];
      switch (op.fn) {
        case 'unaryMinus': return `(-${a})`;
        case 'unaryPlus': return `(+${a})`;
        case 'add': return args.length === 2 ? `(${a}+${b})` : null;
        case 'subtract': return args.length === 2 ? `(${a}-${b})` : null;
        case 'multiply': return args.length === 2 ? `(${a}*${b})` : null;
        case 'divide': return args.length === 2 ? `(${a}/${b})` : null;
        case 'pow': return args.length === 2 ? `Math.pow(${a},${b})` : null;
        default: return null;
      }
    }
    case 'FunctionNode': {
      const fn = node as unknown as { fn: { name?: string }; args: MathNode[] };
      const name = fn.fn.name ?? '';
      const args = fn.args.map((arg) => toJs(arg, vars));
      if (args.some((arg) => arg === null)) return null;
      if (name === 'log') {
        if (args.length === 1) return `Math.log(${args[0]})`;
        if (args.length === 2) return `(Math.log(${args[0]})/Math.log(${args[1]}))`;
        return null;
      }
      const jsName = JS_FUNCTIONS[name];
      return jsName && args.length === 1 ? `${jsName}(${args[0]})` : null;
    }
    default:
      return null;
  }
}

/**
 * Compile a validated node into a fast function of `vars`. Native JavaScript is roughly two orders of
 * magnitude faster than mathjs evaluation, which matters for implicit surfaces (~10^5–10^6 samples).
 * Results that are not finite real numbers come back as NaN.
 */
export function compileRaw(node: MathNode, vars: string[]): RawFn {
  const source = toJs(node, new Set(vars));
  if (source) {
    try {
      // eslint-disable-next-line no-new-func
      const fn = new Function(...vars, `"use strict"; return ${source};`) as RawFn;
      fn(...vars.map(() => 0.5));
      return fn;
    } catch {
      // Fall through to mathjs.
    }
  }

  const compiled = node.compile();
  return (...args: number[]) => {
    const scope: Record<string, number> = {};
    vars.forEach((name, index) => { scope[name] = args[index]; });
    try {
      return toFiniteNumber(compiled.evaluate(scope)) ?? Number.NaN;
    } catch {
      return Number.NaN;
    }
  };
}

