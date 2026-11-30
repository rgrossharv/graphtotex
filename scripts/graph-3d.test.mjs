import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    contents: `export { generateTikzExport3D } from './src/lib/tikzExport3d';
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
const source = outputFiles[0].text.replace(/from "(mathjs|katex)"/g, (_, name) => `from ${JSON.stringify(import.meta.resolve(name))}`);
const { generateTikzExport3D, prepareMath3D, geometryFor } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const viewport = { xMin: -10, xMax: 10, yMin: -10, yMax: 10, zMin: -10, zMax: 10, yaw: 0.95, pitch: -0.55, distance: 3.35 };
const row = (rawInput, patch = {}) => ({
  id: 'e', rawInput, visible: true, color: '#0f766e', lineWidth: 1.8, dashed: false, samples: 190,
  domainXMin: '', domainXMax: '', domainYMin: '', domainYMax: '',
  paramMin: '', paramMax: '', param2Min: '', param2Max: '',
  ...patch, ...prepareMath3D(rawInput)
});

test('3D inputs are classified as surfaces, implicit surfaces, curves and parametric surfaces', () => {
  assert.equal(prepareMath3D('sin(x)*cos(y)').kind, 'surface');
  assert.equal(prepareMath3D('z = x^2 + y').kind, 'surface');
  assert.equal(prepareMath3D('x + y = z').kind, 'surface');
  assert.equal(prepareMath3D('x^2+y^2+z^2=1').kind, 'implicit');
  assert.equal(prepareMath3D('x^2+y^2=4').kind, 'implicit');
  assert.equal(prepareMath3D('z = x^2 + z').kind, 'implicit');
  for (const input of ['(cos(t), sin(t), t)', 'r(t) = (cos(t), sin(t), t)', '[cos(t), sin(t), t]', 'x=cos(t), y=sin(t), z=t']) {
    const parsed = prepareMath3D(input);
    assert.equal(parsed.kind, 'curve', input);
    assert.deepEqual(parsed.paramVars, ['t']);
    assert.equal(parsed.error, null);
  }
  const sphere = prepareMath3D('(cos(u)sin(v), sin(u)sin(v), cos(v))');
  assert.equal(sphere.kind, 'parametric');
  assert.deepEqual(sphere.paramVars, ['u', 'v']);
  assert.ok(Math.abs(sphere.paramEvaluators[2](0, Math.PI) + 1) < 1e-12);
  assert.match(prepareMath3D('x + z').error, /equation/);
  assert.match(prepareMath3D('(cos(t), sin(t), x)').error, /t for curves/);
  assert.ok(prepareMath3D('x^2 + w = 1').error);
});

test('compiled evaluators agree with mathjs semantics for undefined values', () => {
  const f = prepareMath3D('sqrt(x) + log(y)').evaluator;
  assert.equal(f(-1, 1), null);
  assert.equal(f(4, 1), 2);
  assert.equal(prepareMath3D('2x y').evaluator(3, 4), 24);
  assert.ok(Math.abs(prepareMath3D('log(8, 2) + e^0 + pi - pi').evaluator(0, 0) - 4) < 1e-12);
});

test('a unit sphere in a large view is meshed accurately thanks to the refinement pass', () => {
  const start = performance.now();
  const geometry = geometryFor(row('x^2+y^2+z^2=1'), viewport);
  const elapsed = performance.now() - start;
  assert.ok(geometry.quadCount > 1500, `quads: ${geometry.quadCount}`);
  let worst = 0;
  for (let offset = 0; offset < geometry.vertices.length; offset += 3) {
    const r = Math.hypot(geometry.vertices[offset], geometry.vertices[offset + 1], geometry.vertices[offset + 2]);
    worst = Math.max(worst, Math.abs(r - 1));
  }
  assert.ok(worst < 0.03, `max radial error ${worst}`);
  assert.ok(elapsed < 500, `meshing took ${elapsed.toFixed(1)}ms`);
});

test('poles do not produce spurious implicit sheets', () => {
  const geometry = geometryFor(row('z * x = 1'), viewport);
  for (let offset = 0; offset < geometry.vertices.length; offset += 3) {
    const x = geometry.vertices[offset];
    const z = geometry.vertices[offset + 2];
    assert.ok(Math.abs(x * z - 1) < 0.6, `vertex (${x}, ${z}) is far from xz = 1`);
  }
});

test('parametric curves and surfaces respect parameter ranges and clip to the view', () => {
  const helix = geometryFor(row('(cos(t), sin(t), t/2)', { paramMin: '0', paramMax: '4pi' }), viewport);
  const last = helix.lines[helix.lineCount * 2 - 1];
  assert.ok(Math.abs(helix.vertices[last * 3 + 2] - 2 * Math.PI) < 1e-9);
  const clipped = geometryFor(row('(0, 0, t)', { paramMin: '-20', paramMax: '20' }), viewport);
  assert.ok(clipped.lineCount > 10);
  for (const index of clipped.lines) assert.ok(Math.abs(clipped.vertices[index * 3 + 2]) <= 10);
  const torus = geometryFor(row('((6 + 2cos(v))cos(u), (6 + 2cos(v))sin(u), 2sin(v))'), viewport);
  assert.ok(torus.quadCount > 100 && torus.normals.length === torus.quadCount * 3);
  assert.ok(torus.vertexCount < torus.quadCount * 4, 'grid vertices are shared between quads');
});

test('a lower detail level gives a coarser cached implicit mesh for interaction', () => {
  const gyroid = row('sin(x)cos(y) + sin(y)cos(z) + sin(z)cos(x) = 0');
  const full = geometryFor(gyroid, viewport);
  const coarse = geometryFor(gyroid, viewport, 0.5);
  assert.ok(coarse.quadCount < full.quadCount * 0.4, `${coarse.quadCount} vs ${full.quadCount}`);
  assert.equal(geometryFor(gyroid, viewport, 0.5), coarse);
});

test('TikZ export covers implicit, parametric surface and curve rows', () => {
  const code = generateTikzExport3D({
    expressions: [
      row('x^2+y^2+z^2=25'),
      row('(5cos(u)sin(v), 5sin(u)sin(v), 5cos(v))', { param2Max: 'pi' }),
      row('(cos(t), sin(t), t)', { paramMax: '4pi' })
    ],
    viewport,
    settings: { showGrid: true, showAxes: true, showBox: false }
  });
  assert.match(code, /\\addplot3\[patch, patch type=rectangle,/);
  assert.match(code, /domain=0:6\.28\d*, y domain=0:3\.14\d*/);
  assert.match(code, /variable=\\t, domain=0:12\.56\d*, samples=\d+, samples y=0/);
  assert.match(code, /cos\(deg\(\\t\)\)/);
});

test('cylindrical, polar-height and spherical forms become parametric surfaces', () => {
  const cylinder = row('r = 1 + cos(θ)');
  assert.equal(cylinder.kind, 'parametric');
  assert.deepEqual(cylinder.paramVars, ['theta', 'z']);
  const cylinderMesh = geometryFor(cylinder, viewport);
  assert.ok(cylinderMesh.quadCount > 100);
  for (let o = 0; o < cylinderMesh.vertices.length; o += 3) {
    const [x, y, z] = cylinderMesh.vertices.slice(o, o + 3);
    if (Number.isNaN(z)) continue;
    const theta = Math.atan2(y, x);
    assert.ok(Math.abs(Math.hypot(x, y) - (1 + Math.cos(theta))) < 1e-9);
  }
  const zs = [...cylinderMesh.vertices].filter((_, i) => i % 3 === 2 && !Number.isNaN(cylinderMesh.vertices[i]));
  assert.equal(Math.min(...zs), -10, 'z spans the view by default');
  assert.equal(Math.max(...zs), 10);

  const bowl = row('z = r^2/10 + sin(theta)');
  assert.equal(bowl.kind, 'parametric');
  assert.deepEqual(bowl.paramDefaults, ['radius', 'angle']);

  const sphere = row('rho = 3');
  assert.deepEqual(sphere.paramVars, ['theta', 'phi']);
  const sphereMesh = geometryFor(sphere, viewport);
  for (let o = 0; o < sphereMesh.vertices.length; o += 3) {
    assert.ok(Math.abs(Math.hypot(...sphereMesh.vertices.slice(o, o + 3)) - 3) < 1e-9);
  }
  assert.match(prepareMath3D('1 + cos(theta)').error, /need an equation/);
});

test('implicit 3D equations can mix in r, theta, rho and phi', () => {
  const cone = row('phi = pi/4');
  assert.equal(cone.kind, 'implicit');
  assert.ok(Math.abs(cone.implicitEvaluator(1, 0, 1)) < 1e-12);
  const torus = row('(r - 6)^2 + z^2 = 4');
  assert.equal(torus.kind, 'implicit');
  assert.ok(geometryFor(torus, viewport).quadCount > 500);
});

test('TikZ export writes polar surfaces with their default ranges', () => {
  const code = generateTikzExport3D({
    expressions: [row('r = 1 + cos(theta)')],
    viewport,
    settings: { showGrid: false, showAxes: true, showBox: false }
  });
  assert.match(code, /domain=0:6\.28\d*, y domain=-10:10/);
  assert.match(code, /cos\(deg\(x\)\)/);
});

test('implicit vertices are snapped onto the surface', () => {
  for (const [input, residual] of [['x^2+y^2+z^2=25', (x, y, z) => Math.hypot(x, y, z) - 5],
    ['(sqrt(x^2+y^2)-6)^2+z^2=4', (x, y, z) => Math.hypot(Math.hypot(x, y) - 6, z) - 2]]) {
    const mesh = geometryFor(row(input), viewport);
    let worst = 0;
    for (let o = 0; o < mesh.vertices.length; o += 3) worst = Math.max(worst, Math.abs(residual(...mesh.vertices.slice(o, o + 3))));
    assert.ok(worst < 1e-4, `${input}: max distance from surface ${worst}`);
  }
});

test('closed implicit surfaces face outward so back faces can be culled; open ones are not culled', () => {
  const sphere = geometryFor(row('x^2+y^2+z^2=25'), viewport);
  assert.equal(sphere.closed, true);
  for (let q = 0; q < sphere.quadCount; q += 1) {
    const [a, b, c, d] = [0, 1, 2, 3].map((k) => sphere.quads[q * 4 + k] * 3);
    const v = (i) => sphere.vertices.slice(i, i + 3);
    const centre = [0, 1, 2].map((k) => (v(a)[k] + v(b)[k] + v(c)[k] + v(d)[k]) / 4);
    const n = sphere.normals.slice(q * 3, q * 3 + 3);
    assert.ok(n[0] * centre[0] + n[1] * centre[1] + n[2] * centre[2] > 0, 'normal points outward');
    const p = [0, 1, 2].map((k) => v(c)[k] - v(a)[k]);
    const r = [0, 1, 2].map((k) => v(d)[k] - v(b)[k]);
    const cross = [p[1] * r[2] - p[2] * r[1], p[2] * r[0] - p[0] * r[2], p[0] * r[1] - p[1] * r[0]];
    assert.ok(cross[0] * n[0] + cross[1] * n[1] + cross[2] * n[2] > 0, 'winding matches the normal');
  }
  assert.equal(geometryFor(row('sin(x)cos(y) + sin(y)cos(z) + sin(z)cos(x) = 0'), viewport).closed, false);
  assert.equal(geometryFor(row('x^2+y^2+z^2=400'), viewport).closed, false, 'a sphere cut by the box is open');
});

test('the worker source computes the same field as the main-thread evaluator', () => {
  for (const input of ['x^2+y^2+z^2=1', 'sin(x)cos(y) = z/3', '(r - 6)^2 + z^2 = 4', 'phi = pi/4 + 0*rho']) {
    const parsed = prepareMath3D(input);
    assert.ok(parsed.implicitSource, input);
    const f = new Function('x', 'y', 'z', `"use strict"; ${parsed.implicitSource}`);
    for (const [x, y, z] of [[0.3, -1.2, 2], [4, 0.5, -3], [-2, -2, 0.7]]) {
      assert.equal(f(x, y, z), parsed.implicitEvaluator(x, y, z), `${input} at ${x},${y},${z}`);
    }
  }
});

test('the lowest mesh setting gives a coarse but valid implicit mesh', () => {
  const coarse = geometryFor(row('x^2+y^2+z^2=25', { samples: 20 }), viewport);
  const fine = geometryFor(row('x^2+y^2+z^2=25'), viewport);
  assert.ok(coarse.quadCount > 50 && coarse.quadCount < fine.quadCount / 4, `${coarse.quadCount} vs ${fine.quadCount}`);
});
