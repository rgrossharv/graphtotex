import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';
import { all, create } from 'mathjs';

const { outputFiles } = await build({
  stdin: {
    contents: `export { compileRaw, compileSource } from './src/lib/compileMath';
      export { prepareMath } from './src/lib/mathParser';
      export { prepareMath3D } from './src/lib/mathParser3d';
      export { geometryFor } from './src/lib/geometry3d';`,
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  packages: 'external'
});
const source = outputFiles[0].text.replace(/from "mathjs"/g, `from ${JSON.stringify(import.meta.resolve('mathjs'))}`);
const { compileRaw, compileSource, prepareMath, prepareMath3D, geometryFor } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const math = create(all, {});

const asNumber = (value) => typeof value === 'boolean' ? Number(value) : typeof value === 'number' ? value : Number.NaN;
const points = [[-3.5, 2], [3.5, -2], [7, 0], [0, 0], [2, 2], [1e-14, 0], [0.1 + 0.2, 0.3], [-0, 5], [Number.NaN, 1], [4, 4 + 1e-13], [-4, 4 + 1e-13], [Infinity, Infinity], [-Infinity, 3], [5, -0.5]];

test('operators the fast compiler handles agree with mathjs', () => {
  const expressions = [
    'x mod y', 'x % y', 'x > y', 'x >= y', 'x < y', 'x <= y', 'x == y', 'x != y',
    'x and y', 'x or y', 'x xor y', 'not x', 'x > 0 ? x : -x', '(x > 0) * x + (x <= 0) * y',
    'x^2 - y/2', '-x + +y', 'log(abs(x) + 1, 2)', 'x > y ? (x mod 3) : y'
  ];
  for (const expression of expressions) {
    const node = math.parse(expression);
    assert.ok(compileSource(node, ['x', 'y']), `${expression} should compile to JavaScript`);
    const fast = compileRaw(node, ['x', 'y']);
    const compiled = node.compile();
    for (const [x, y] of points) {
      let expected;
      try { expected = asNumber(compiled.evaluate({ x, y })); } catch { expected = Number.NaN; }
      const actual = fast(x, y);
      if (Number.isNaN(expected)) assert.ok(Number.isNaN(actual), `${expression} at (${x}, ${y}): expected NaN, got ${actual}`);
      else assert.ok(Object.is(actual, expected) || actual === expected, `${expression} at (${x}, ${y}): ${actual} vs mathjs ${expected}`);
    }
  }
});

test('anything without an exact JavaScript equivalent falls back to mathjs and still works', () => {
  const node = math.parse('x! + y');
  assert.equal(compileSource(node, ['x', 'y']), null);
  assert.equal(compileRaw(node, ['x', 'y'])(4, 1), 25);

  const curve = prepareMath('y = x! / 10');
  assert.equal(curve.error, null);
  assert.equal(curve.evaluator(3), 0.6);

  // 3D implicit surfaces that need mathjs have no worker source and are meshed on the main thread.
  const sphere = prepareMath3D('x^2 + y^2 + z^2 = 3!');
  assert.equal(sphere.error, null);
  assert.equal(sphere.implicitSource, null);
  const mesh = geometryFor({
    rawInput: '', visible: true, samples: 190, domainXMin: '', domainXMax: '', domainYMin: '', domainYMax: '', ...sphere
  }, { xMin: -5, xMax: 5, yMin: -5, yMax: 5, zMin: -5, zMax: 5 });
  assert.ok(mesh.quadCount > 100);
  for (let o = 0; o < mesh.vertices.length; o += 3) {
    assert.ok(Math.abs(Math.hypot(...mesh.vertices.slice(o, o + 3)) - Math.sqrt(6)) < 1e-3);
  }

  // The same surface written without factorial takes the fast path.
  assert.ok(prepareMath3D('x^2 + y^2 + z^2 = 6').implicitSource);
});
