import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: { contents: `export { prepareMath, sampleExpression, sampleImplicitContours, samplePolar, parsePolarRange } from './src/lib/mathParser';`, resolveDir: process.cwd() },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  packages: 'external'
});
const source = outputFiles[0].text.replace(/from "mathjs"/g, `from ${JSON.stringify(import.meta.resolve('mathjs'))}`);
const { prepareMath, sampleExpression, sampleImplicitContours, samplePolar, parsePolarRange } = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const sample = (input, viewport, samples = 50) => {
  const parsed = prepareMath(input);
  assert.equal(parsed.error, null);
  return sampleExpression(parsed.evaluator, viewport.xMin, viewport.xMax, samples, viewport);
};
const crosses = (segments, x) => segments.some((segment) => segment[0].x < x && segment.at(-1).x > x);

test('tangent branches remain disconnected at every pole, including vertically zoomed-out views', () => {
  for (const ySpan of [4, 200, 20000]) {
    const viewport = { xMin: -10, xMax: 10, yMin: -ySpan / 2, yMax: ySpan / 2 };
    const segments = sample('tan(x)', viewport);
    assert.ok(segments.length >= 7);
    for (let k = -3; k <= 2; k++) assert.equal(crosses(segments, Math.PI / 2 + k * Math.PI), false, `no connection at pole ${k}, y span ${ySpan}`);
  }
});

test('shifted/scaled tangent, rational poles, and even-order poles keep their branches', () => {
  const viewport = { xMin: -2, xMax: 2, yMin: -1000, yMax: 1000 };
  for (const expression of ['1/(x-0.137)', '1/(x-0.137)^2']) {
    const segments = sample(expression, viewport, 33);
    assert.ok(segments.length >= 2);
    assert.equal(crosses(segments, 0.137), false);
  }
  const tangent = sample('3*tan(2*x-0.2)+5', viewport, 40);
  for (let k = -2; k <= 1; k++) {
    const pole = (Math.PI / 2 + k * Math.PI + 0.2) / 2;
    if (pole > viewport.xMin && pole < viewport.xMax) assert.equal(crosses(tangent, pole), false);
  }
});

test('steep continuous lines and vertical tangents are not mistaken for discontinuities', () => {
  const viewport = { xMin: -1, xMax: 1, yMin: -1, yMax: 1 };
  const line = sample('100000000*x', viewport, 32);
  assert.equal(line.length, 1);
  assert.ok(line[0][0].y < viewport.yMin && line[0].at(-1).y > viewport.yMax);
  const cusp = sample('sqrt(abs(x))', viewport, 32);
  assert.equal(cusp.length, 1);
  assert.ok(cusp[0].some((point) => point.x === 0 && point.y === 0));
});

test('real-valued domain boundaries are refined and invalid points never enter a path', () => {
  const viewport = { xMin: -2, xMax: 2, yMin: -3, yMax: 3 };
  for (const expression of ['sqrt(x)', 'log(x)']) {
    const segments = sample(expression, viewport, 33);
    assert.ok(segments.length);
    for (const point of segments.flat()) {
      assert.ok(Number.isFinite(point.x) && Number.isFinite(point.y));
      assert.ok(point.x >= 0);
      assert.ok(point.y >= -3.6 - 1e-9 && point.y <= 3.6 + 1e-9);
    }
  }
  assert.ok(sample('sqrt(x)', viewport, 33)[0][0].x < 1e-6);
});

test('adaptive sampling resolves curvature beyond a coarse uniform sample grid', () => {
  const viewport = { xMin: -2, xMax: 2, yMin: -2, yMax: 2 };
  const segments = sample('sin(20*x)', viewport, 32);
  assert.ok(segments.flat().length > 100);
  assert.equal(segments.length, 1);
  for (const segment of segments) for (let i = 1; i < segment.length; i++) {
    const a = segment[i - 1], b = segment[i];
    const midpoint = Math.sin(20 * (a.x + b.x) / 2);
    assert.ok(Math.abs(midpoint - (a.y + b.y) / 2) <= 4 * 0.45 / 750 + 1e-8);
  }
});

const contours = (input, viewport = { xMin: -10, xMax: 10, yMin: -7.5, yMax: 7.5 }, samples = 500) => {
  const parsed = prepareMath(input);
  assert.equal(parsed.error, null);
  assert.equal(parsed.mode, 'implicit');
  return sampleImplicitContours(parsed.implicitEvaluator, viewport, samples);
};

test('implicit circles come back as one closed, accurate polyline', () => {
  const paths = contours('x^2 + y^2 = 1');
  assert.equal(paths.length, 1);
  const [path] = paths;
  assert.ok(path.length > 60, `only ${path.length} points`);
  assert.deepEqual(path[0], path.at(-1));
  for (const point of path) assert.ok(Math.abs(Math.hypot(point.x, point.y) - 1) < 1e-6);
});

test('implicit loops smaller than a coarse cell are still found', () => {
  const paths = contours('(x - 0.13)^2 + (y + 0.21)^2 = 0.0025');
  assert.equal(paths.length, 1);
  for (const point of paths[0]) assert.ok(Math.abs(Math.hypot(point.x - 0.13, point.y + 0.21) - 0.05) < 1e-6);
});

test('implicit hyperbolas, lines in y and crossing curves', () => {
  const hyperbola = contours('x*y = 1');
  assert.equal(hyperbola.length, 2, 'two branches, never joined across the asymptotes');
  for (const point of hyperbola.flat()) assert.ok(Math.abs(point.x * point.y - 1) < 1e-6);
  const parabola = contours('x = y^2');
  assert.equal(parabola.length, 1);
  const cross = contours('x^2 = y^2');
  assert.ok(cross.flat().every((point) => Math.abs(Math.abs(point.x) - Math.abs(point.y)) < 1e-6));
});

test('poles are not traced as implicit curves', () => {
  for (const input of ['1/x = 0', 'tan(y) = x/1000']) {
    const parsed = prepareMath(input);
    const paths = sampleImplicitContours(parsed.implicitEvaluator, { xMin: -3, xMax: 3, yMin: -3, yMax: 3 }, 500);
    for (const point of paths.flat()) assert.ok(Math.abs(parsed.implicitEvaluator(point.x, point.y)) < 1e-3, `${input} at ${point.x},${point.y}`);
  }
});

test('dense implicit plots stay fast', () => {
  const parsed = prepareMath('sin(x*y) = cos(x) + 0.2');
  const start = performance.now();
  const paths = sampleImplicitContours(parsed.implicitEvaluator, { xMin: -10, xMax: 10, yMin: -7.5, yMax: 7.5 }, 500);
  const elapsed = performance.now() - start;
  assert.ok(paths.length > 10);
  assert.ok(elapsed < 250, `took ${elapsed.toFixed(1)}ms`);
});

const polar = (input, range = ['', ''], viewport = { xMin: -3, xMax: 3, yMin: -2.25, yMax: 2.25 }) => {
  const parsed = prepareMath(input);
  assert.equal(parsed.error, null, input);
  assert.equal(parsed.mode, 'polar', input);
  const { min, max } = parsePolarRange(...range);
  return samplePolar(parsed.polarEvaluator, min, max, 500, viewport);
};

test('polar equations r = f(theta) are recognised, including Greek letters', () => {
  for (const input of ['r = 1 + cos(theta)', '1 + cos(θ) = r', 'r=2', 'r = θ/π']) assert.equal(prepareMath(input).mode, 'polar', input);
  assert.match(prepareMath('r = 1 + cos(theta)').latex, /\\theta/);
  assert.match(prepareMath('1 + cos(theta)').error, /r = 1 \+ cos\(theta\)/);
  assert.ok(prepareMath('r = x + theta').mode !== 'polar');
});

test('a cardioid is one smooth closed path on the curve', () => {
  const paths = polar('r = 1 + cos(theta)');
  assert.equal(paths.length, 1);
  const [path] = paths;
  assert.ok(path.length > 100);
  for (const { x, y } of path) {
    const r = Math.hypot(x, y);
    const theta = Math.atan2(y, x);
    assert.ok(Math.abs(r - (1 + Math.cos(theta))) < 1e-9);
  }
  assert.ok(Math.hypot(path[0].x - path.at(-1).x, path[0].y - path.at(-1).y) < 1e-9);
});

test('polar ranges accept pi expressions and spirals follow them', () => {
  assert.deepEqual(parsePolarRange('', ''), { min: 0, max: 2 * Math.PI });
  assert.deepEqual(parsePolarRange('-pi', '4π'), { min: -Math.PI, max: 4 * Math.PI });
  const spiral = polar('r = theta/6', ['0', '6pi'], { xMin: -4, xMax: 4, yMin: -4, yMax: 4 });
  const last = spiral.at(-1).at(-1);
  assert.ok(Math.abs(Math.hypot(last.x, last.y) - Math.PI) < 1e-9);
});

test('polar poles break the path instead of drawing across', () => {
  // r = 1/cos(theta) is the line x = 1, with poles at theta = pi/2 and 3pi/2.
  const paths = polar('r = 1/cos(theta)');
  assert.ok(paths.length >= 2);
  for (const { x } of paths.flat()) assert.ok(Math.abs(x - 1) < 1e-9);
});

test('implicit equations can use r and theta', () => {
  const parsed = prepareMath('r^2 = 4cos(2theta)');
  assert.equal(parsed.mode, 'implicit');
  const paths = sampleImplicitContours(parsed.implicitEvaluator, { xMin: -3, xMax: 3, yMin: -2.25, yMax: 2.25 }, 500);
  assert.ok(paths.length >= 1);
  for (const { x, y } of paths.flat()) assert.ok(Math.abs((x * x + y * y) ** 2 - 4 * (x * x - y * y)) < 1e-4);
});
