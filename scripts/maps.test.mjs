import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `export { classifyMap, mapGridLines, animationT, mapBlend } from './src/lib/maps';
      export { prepareMath } from './src/lib/mathParser';
      export { prepareMath3D } from './src/lib/mathParser3d';
      export { generateTikzExport } from './src/lib/tikzExport';
      export { generateTikzExport3D } from './src/lib/tikzExport3d';`,
    resolveDir: process.cwd()
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  packages: 'external'
});
const source = outputFiles[0].text.replace(/from "(mathjs|katex)"/g, (_, name) => `from ${JSON.stringify(import.meta.resolve(name))}`);
const { classifyMap, mapGridLines, animationT, mapBlend, prepareMath, prepareMath3D, generateTikzExport, generateTikzExport3D } =
  await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const view2 = [[-2, 2], [-1.7, 1.9]];
const check = (input, box = view2) => {
  const parsed = input.includes('z)') ? prepareMath3D(input) : prepareMath(input);
  assert.equal(parsed.error, null, input);
  return classifyMap(parsed.map.fns, box, parsed.map.nonSmooth);
};

test('map rows are parsed in every supported notation', () => {
  for (const input of ['(x, y) -> (x + sin(y), y)', 'F(x,y) = (x^3, y)', '(x,y) ↦ (y, x)', '(x, y) |-> (x + abs(y), y)', 'f(x, y) = [y, -x]']) {
    const parsed = prepareMath(input);
    assert.equal(parsed.mode, 'map', input);
    assert.equal(parsed.error, null, input);
    assert.equal(parsed.map.fns.length, 2);
    assert.ok(parsed.map.sources, 'fast sources for the worker');
  }
  assert.equal(prepareMath('(x, y) -> (x + abs(y), y)').map.nonSmooth, true);
  assert.equal(prepareMath('(x, y) -> (x + sin(y), y)').map.nonSmooth, false);
  assert.match(prepareMath('(x, y) -> (x)').error, /2 components/);
  assert.match(prepareMath('(x, y) -> (x + z, y)').error, /Unknown symbol "z"/);
  assert.match(prepareMath('(x, y) -> (x + sin(y), y)').latex, /\\mapsto/);
  const space = prepareMath3D('(x, y, z) -> (x, y + sin(x), z)');
  assert.equal(space.kind, 'map');
  assert.equal(space.map.fns.length, 3);
  assert.equal(prepareMath3D('r(t) = (cos(t), sin(t), t)').kind, 'curve', 'parametric curves are unaffected');
});

test('diffeomorphisms are recognised, with the Jacobian range', () => {
  assert.equal(check('(x, y) -> (x + 0.5sin(2y), y)').kind, 'diffeomorphism');
  const reflect = check('(x, y) -> (-x, y)');
  assert.equal(reflect.kind, 'diffeomorphism');
  assert.match(reflect.detail, /orientation-reversing/);
  // Tiny but nonzero det J is still a diffeomorphism.
  assert.equal(check('(x, y) -> (exp(x), y)', [[-10, 10], [-10, 10]]).kind, 'diffeomorphism');
  // abs whose argument never reaches 0 in view has no corner.
  assert.equal(check('(x, y) -> (x + abs(y + 5)/2, y)').kind, 'diffeomorphism');
  assert.equal(check('(x, y, z) -> (x cos(z/6) - y sin(z/6), x sin(z/6) + y cos(z/6), z)', [[-10, 10], [-10, 10], [-10, 10]]).kind, 'diffeomorphism');
});

test('homeomorphisms that are not diffeomorphisms say why', () => {
  // det J vanishes on x = 0 even when 0 is not a sample point.
  const cube = check('(x, y) -> (x^3, y)', [[-1.987, 2.013], [-1.7, 1.9]]);
  assert.equal(cube.kind, 'homeomorphism');
  assert.match(cube.detail, /det J = 0 at \(-?[0-9.e-]+, /);
  const kink = check('(x, y) -> (x + abs(y)/2, y)');
  assert.equal(kink.kind, 'homeomorphism');
  assert.match(kink.detail, /corner near \([^,]+, 0\)/);
  assert.equal(check('(x, y, z) -> (x^3/100, y, z)', [[-10, 10], [-10, 10], [-9.7, 10]]).kind, 'homeomorphism');
});

test('maps that are not homeomorphisms are caught: folds, double covers, jumps, gaps', () => {
  assert.match(check('(x, y) -> (x^2, y)').detail, /folds/);
  const square = check('(x, y) -> (x^2 - y^2, 2x y)');
  assert.equal(square.kind, 'neither');
  assert.match(square.detail, /covered 2 times/);
  // e^z has det J > 0 everywhere but wraps a tall strip around twice.
  assert.equal(check('(x, y) -> (exp(x) cos(y), exp(x) sin(y))', [[-1, 1], [-4, 4.3]]).kind, 'neither');
  assert.equal(check('(x, y) -> (exp(x) cos(y), exp(x) sin(y))', [[-1, 1], [-1.5, 1.5]]).kind, 'diffeomorphism');
  assert.match(check('(x, y) -> (x + (x > 0.3), y)').detail, /jumps/);
  assert.equal(check('(x, y) -> (log(x), y)').kind, 'undefined');
  assert.equal(check('(x, y, z) -> ((x^2 - y^2)/10, 2x y/10, z)', [[-10, 10], [-9, 10.3], [-10, 10]]).kind, 'neither');
});

test('the animation blends from the grid (t = 0) to its image under F (t = 1)', () => {
  const { map } = prepareMath('(x, y) -> (x + sin(y), y^3 + y)');
  const box = [[-2, 2], [-1, 1]];
  const positions = [[-2, 0, 2], [-1, 0, 1]];
  const start = mapGridLines(map.fns, box, positions, 0, 20);
  const end = mapGridLines(map.fns, box, positions, 1, 20);
  assert.equal(start.length, 6);
  for (let l = 0; l < start.length; l += 1) {
    for (let p = 0; p < start[l].points.length; p += 2) {
      const [x, y] = [start[l].points[p], start[l].points[p + 1]];
      assert.ok(Math.abs(end[l].points[p] - (x + Math.sin(y))) < 1e-12);
      assert.ok(Math.abs(end[l].points[p + 1] - (y ** 3 + y)) < 1e-12);
    }
  }
  assert.equal(animationT(0), 0);
  assert.ok(Math.abs(animationT(2000) - 1) < 1e-12);
  assert.equal(mapBlend({ mapPlaying: false, mapT: 0.3 }, 1234), 0.3);
  assert.equal(mapBlend({ mapPlaying: false }, 1234), 1);
  assert.equal(mapBlend({ mapPlaying: false, mapT: 0.3 }, 2000, true), animationT(2000));
});

test('worker sources compute exactly what the main thread computes', () => {
  for (const input of ['(x, y) -> (x + abs(y)/2, y mod 3)', '(x, y, z) -> (x cos(z/6) - y sin(z/6), x > y ? z : -z, z^3)']) {
    const parsed = input.includes('z)') ? prepareMath3D(input) : prepareMath(input);
    const vars = parsed.map.fns.length === 2 ? ['x', 'y'] : ['x', 'y', 'z'];
    parsed.map.sources.forEach((code, k) => {
      const f = new Function(...vars, `"use strict"; return ${code};`);
      for (const p of [[0.3, -1.2, 2], [4, 0.5, -3]]) assert.equal(f(...p), parsed.map.fns[k](...p));
    });
  }
});

test('TikZ export draws the mapped grid at the row blend', () => {
  const style = { visible: true, color: '#0f766e', lineWidth: 1.25, dashed: false, samples: 500, domainMin: '', domainMax: '' };
  const code2 = generateTikzExport({
    expressions: [{ ...style, rawInput: '(x, y) -> (x + 0.4sin(3y), y)', mapT: 0.5, ...prepareMath('(x, y) -> (x + 0.4sin(3y), y)') }],
    viewport: { xMin: -2, xMax: 2, yMin: -2, yMax: 2 },
    settings: { showGrid: true, showAxes: true, showTicks: true }
  });
  assert.match(code2, /% Map .* at t = 0\.5/);
  assert.ok((code2.match(/plot coordinates/g) ?? []).length >= 10);
  const code3 = generateTikzExport3D({
    expressions: [{ ...style, rawInput: '', domainXMin: '', domainXMax: '', domainYMin: '', domainYMax: '', ...prepareMath3D('(x, y, z) -> (x, y + sin(x), z)') }],
    viewport: { xMin: -10, xMax: 10, yMin: -10, yMax: 10, zMin: -10, zMax: 10, yaw: 0.95, pitch: -0.55, distance: 3.35 },
    settings: { showGrid: false, showAxes: true, showBox: false }
  });
  assert.equal((code3.match(/\\addplot3\[[^\]]*z buffer=none[^\]]*\] coordinates/g) ?? []).length, 75);
});
