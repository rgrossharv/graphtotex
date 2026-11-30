import type { ExportAxisScales, GraphSettings3D, PreparedExpression3D, Viewport3D } from '../types';
import { parseParamRange, parseSurfaceDomainBounds } from './mathParser3d';
import {
  curveResolution,
  implicitBounds,
  implicitResolution,
  meshImplicit,
  paramRange,
  parametricSurfaceResolution
} from './geometry3d';
import { linePositions, mapGridLines, type Box } from './maps';
import { formatNumber } from './formatting';
import { convertAstToTikz3D } from './tikzExpr3d';

interface TikzExport3DInput {
  expressions: PreparedExpression3D[];
  viewport: Viewport3D;
  settings: GraphSettings3D;
  scale?: number;
  aspectRatio?: number;
  equalAxes?: boolean;
  axisScales?: ExportAxisScales;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace('#', '');
  const full = cleaned.length === 3 ? cleaned.split('').map((c) => c + c).join('') : cleaned;

  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);

  return { r, g, b };
}

function tikzColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  return `{rgb,255:red,${r};green,${g};blue,${b}}`;
}

function colormapStyle(expr: PreparedExpression3D, index: number, opacity: string, fineMesh = false): string {
  const color = tikzColor(expr.color);
  const { r, g, b } = hexToRgb(expr.color);
  const lines = fineMesh
    ? 'draw opacity=0.3, line width=0.2pt'
    : `draw opacity=0.85, line width=${(expr.lineWidth * 0.45).toFixed(2)}pt${expr.dashed ? ', dashed' : ''}`;
  return `shader=faceted, colormap={surface${index}}{rgb255(0cm)=(${r},${g},${b}); rgb255(1cm)=(${r},${g},${b})}, faceted color=${color}, fill opacity=${opacity}, ${lines}, unbounded coords=jump`;
}

function restrictToView(viewport: Viewport3D): string {
  return `restrict x to domain=${formatNumber(viewport.xMin)}:${formatNumber(viewport.xMax)}, restrict y to domain=${formatNumber(viewport.yMin)}:${formatNumber(viewport.yMax)}, restrict z to domain=${formatNumber(viewport.zMin)}:${formatNumber(viewport.zMax)}`;
}

const inView = (viewport: Viewport3D, x: number, y: number, z: number) =>
  Number.isFinite(x + y + z) && x >= viewport.xMin && x <= viewport.xMax && y >= viewport.yMin
  && y <= viewport.yMax && z >= viewport.zMin && z <= viewport.zMax;

const label = (expr: PreparedExpression3D) => expr.rawInput.replace(/[\r\n]/g, ' ');

/** Implicit surfaces have no PGFPlots primitive, so the mesh is exported as rectangle patches. */
function implicitToTikz(expr: PreparedExpression3D, viewport: Viewport3D, index: number): string[] {
  const bounds = implicitBounds(expr, viewport);
  if (!expr.implicitEvaluator || !bounds) return [`% Skipped ${label(expr)}: domain is outside viewport.`];
  // A coarser mesh than the preview keeps LaTeX compile times reasonable.
  const mesh = meshImplicit(expr.implicitEvaluator, bounds, Math.min(28, implicitResolution(expr.samples)));
  if (!mesh.quadCount) return [`% Skipped implicit surface ${index + 1}: no points inside the visible bounds.`];

  const rows: string[] = [];
  for (let corner = 0; corner < mesh.quadCount * 4; corner += 1) {
    const v = mesh.quads[corner] * 3;
    rows.push(`  ${formatNumber(mesh.vertices[v])} ${formatNumber(mesh.vertices[v + 1])} ${formatNumber(mesh.vertices[v + 2])}\\\\`);
  }

  return [
    `% Implicit surface ${index + 1}: ${label(expr)}`,
    `\\addplot3[patch, patch type=rectangle, ${colormapStyle(expr, index, expr.dashed ? '0.35' : '0.75', true)}]`,
    'table[row sep=\\\\] {',
    '  x y z\\\\',
    ...rows,
    '};'
  ];
}

function parametricSurfaceToTikz(expr: PreparedExpression3D, viewport: Viewport3D, index: number): string[] {
  const fns = expr.paramEvaluators;
  if (!fns || !expr.paramNodes) return [];
  const [uName, vName] = expr.paramVars;
  const uRange = paramRange(expr, 0, viewport);
  const vRange = paramRange(expr, 1, viewport);
  const n = Math.min(40, parametricSurfaceResolution(expr.samples));
  const style = `surf, ${colormapStyle(expr, index, expr.dashed ? '0.2' : '0.45')}`;
  const comment = `% Parametric surface ${index + 1}: ${label(expr)}, ${uName} in [${formatNumber(uRange.min)}, ${formatNumber(uRange.max)}], ${vName} in [${formatNumber(vRange.min)}, ${formatNumber(vRange.max)}]`;

  const symbolic = expr.paramNodes.map((node) => convertAstToTikz3D(node, { [uName]: 'x', [vName]: 'y' }));
  if (symbolic.every((part) => part.ok && part.expression)) {
    return [comment,
      `\\addplot3[${style}, domain=${formatNumber(uRange.min)}:${formatNumber(uRange.max)}, y domain=${formatNumber(vRange.min)}:${formatNumber(vRange.max)}, samples=${n + 1}, samples y=${n + 1}, ${restrictToView(viewport)}]`,
      `({${symbolic[0].expression}}, {${symbolic[1].expression}}, {${symbolic[2].expression}});`
    ];
  }

  const rows: string[] = [];
  for (let j = 0; j <= n; j += 1) {
    const v = vRange.min + ((vRange.max - vRange.min) * j) / n;
    for (let i = 0; i <= n; i += 1) {
      const u = uRange.min + ((uRange.max - uRange.min) * i) / n;
      const [x, y, z] = fns.map((fn) => fn(u, v));
      rows.push(inView(viewport, x, y, z) ? `  ${formatNumber(x)} ${formatNumber(y)} ${formatNumber(z)}\\\\` : '  nan nan nan\\\\');
    }
  }
  return [comment,
    `\\addplot3[${style}, mesh/ordering=x varies, mesh/rows=${n + 1}, mesh/cols=${n + 1}]`,
    'table[row sep=\\\\] {', '  x y z\\\\', ...rows, '};'];
}

function curveToTikz(expr: PreparedExpression3D, viewport: Viewport3D, index: number): string[] {
  const fns = expr.paramEvaluators;
  if (!fns || !expr.paramNodes) return [];
  const [tName] = expr.paramVars;
  const range = parseParamRange(expr.paramMin ?? '', expr.paramMax ?? '');
  const n = Math.min(400, curveResolution(expr.samples));
  const style = `color=${tikzColor(expr.color)}, line width=${(expr.lineWidth * 0.6).toFixed(2)}pt${expr.dashed ? ', dashed' : ''}, mark=none, unbounded coords=jump, z buffer=none`;
  const comment = `% Curve ${index + 1}: ${label(expr)}, ${tName} in [${formatNumber(range.min)}, ${formatNumber(range.max)}]`;

  const symbolic = expr.paramNodes.map((node) => convertAstToTikz3D(node, { [tName]: '\\t' }));
  if (symbolic.every((part) => part.ok && part.expression)) {
    return [comment,
      `\\addplot3[${style}, variable=\\t, domain=${formatNumber(range.min)}:${formatNumber(range.max)}, samples=${n + 1}, samples y=0, ${restrictToView(viewport)}]`,
      `({${symbolic[0].expression}}, {${symbolic[1].expression}}, {${symbolic[2].expression}});`
    ];
  }

  const rows: string[] = [];
  for (let i = 0; i <= n; i += 1) {
    const t = range.min + ((range.max - range.min) * i) / n;
    const [x, y, z] = fns.map((fn) => fn(t));
    rows.push(inView(viewport, x, y, z) ? `  ${formatNumber(x)} ${formatNumber(y)} ${formatNumber(z)}\\\\` : '  nan nan nan\\\\');
  }
  return [comment, `\\addplot3[${style}]`, 'table[row sep=\\\\] {', '  x y z\\\\', ...rows, '};'];
}

/** The box's 5 x 5 x 5 lattice of grid lines carried along by the map, at the row's blend t. */
function mapToTikz(expr: PreparedExpression3D, viewport: Viewport3D, index: number): string[] {
  if (!expr.map) return [];
  const t = expr.mapT ?? 1;
  const box: Box = [[viewport.xMin, viewport.xMax], [viewport.yMin, viewport.yMax], [viewport.zMin, viewport.zMax]];
  const lines = mapGridLines(expr.map.fns, box, box.map(([min, max]) => linePositions(min, max, 5)), t, 60);
  const style = `color=${tikzColor(expr.color)}, line width=${(expr.lineWidth * 0.6).toFixed(2)}pt${expr.dashed ? ', dashed' : ''}, mark=none, z buffer=none`;
  return [
    `% Map ${index + 1}: ${label(expr)}, image of the box's grid at t = ${formatNumber(t)}${expr.mapVerdict ? ` (${expr.mapVerdict.kind})` : ''}.`,
    ...lines.map((line) => {
      const points: string[] = [];
      for (let p = 0; p < line.points.length; p += 3) {
        points.push(`(${formatNumber(line.points[p])},${formatNumber(line.points[p + 1])},${formatNumber(line.points[p + 2])})`);
      }
      return `\\addplot3[${style}, opacity=${[1, 0.7, 0.45][line.axis]}] coordinates {${points.join(' ')}};`;
    })
  ];
}

function surfaceToTikz(expr: PreparedExpression3D, viewport: Viewport3D, index: number): string[] {
  if (!expr.visible || expr.error) {
    return [];
  }
  if (expr.kind === 'implicit') return implicitToTikz(expr, viewport, index);
  if (expr.kind === 'map') return mapToTikz(expr, viewport, index);
  if (expr.kind === 'parametric') return parametricSurfaceToTikz(expr, viewport, index);
  if (expr.kind === 'curve') return curveToTikz(expr, viewport, index);
  if (!expr.evaluator) {
    return [];
  }

  const xDomain = parseSurfaceDomainBounds(expr.domainXMin, expr.domainXMax, viewport.xMin, viewport.xMax);
  const yDomain = parseSurfaceDomainBounds(expr.domainYMin, expr.domainYMax, viewport.yMin, viewport.yMax);

  const xMin = Math.max(xDomain.min, viewport.xMin);
  const xMax = Math.min(xDomain.max, viewport.xMax);
  const yMin = Math.max(yDomain.min, viewport.yMin);
  const yMax = Math.min(yDomain.max, viewport.yMax);

  if (xMax <= xMin || yMax <= yMin) {
    return [`% Skipped ${expr.rawInput}: domain is outside viewport.`];
  }

  const symbolic = convertAstToTikz3D(expr.node);
  const sampleDensity = Math.max(12, Math.min(80, Math.round(Math.sqrt(expr.samples) * 1.35)));
  const color = tikzColor(expr.color);
  const { r, g, b } = hexToRgb(expr.color);
  const style = `surf, shader=faceted, colormap={surface${index}}{rgb255(0cm)=(${r},${g},${b}); rgb255(1cm)=(${r},${g},${b})}, faceted color=${color}, fill opacity=${expr.dashed ? '0.14' : '0.24'}, draw opacity=0.85, line width=${(expr.lineWidth * 0.45).toFixed(2)}pt${expr.dashed ? ', dashed' : ''}, unbounded coords=jump`;
  const comment = `% Surface ${index + 1}: z = ${expr.rawInput.replace(/[\r\n]/g, ' ')}`;

  const cols = sampleDensity;
  const rows = cols;
  const dx = (xMax - xMin) / cols;
  const dy = (yMax - yMin) / rows;

  const dataLines: string[] = [];
  let hasHoles = false;
  let validPoints = 0;

  for (let yi = 0; yi <= rows; yi += 1) {
    const y = yMin + yi * dy;

    for (let xi = 0; xi <= cols; xi += 1) {
      const x = xMin + xi * dx;
      const z = expr.evaluator(x, y);

      const zText =
        z === null || !Number.isFinite(z) || Math.abs(z) > 1e7 || z < viewport.zMin || z > viewport.zMax
          ? 'nan'
          : formatNumber(z);
      if (zText === 'nan') hasHoles = true;
      else validPoints++;

      dataLines.push(`${formatNumber(x)} ${formatNumber(y)} ${zText}`);
    }

  }

  if (!validPoints) return [`% Skipped surface ${index + 1}: no finite points inside the visible bounds.`];

  if (symbolic.ok && symbolic.expression && !hasHoles) {
    return [comment,
      `\\addplot3[${style}, domain=${formatNumber(xMin)}:${formatNumber(xMax)}, y domain=${formatNumber(yMin)}:${formatNumber(yMax)}, samples=${sampleDensity + 1}, samples y=${sampleDensity + 1}]`,
      `{${symbolic.expression}};`
    ];
  }

  return [
    comment,
    `% Sampled coordinates: ${hasHoles ? 'preserves undefined values and visible z limits' : symbolic.reason ?? 'symbolic conversion unavailable'}.`,
    `\\addplot3[${style}, mesh/ordering=x varies, mesh/rows=${rows + 1}, mesh/cols=${cols + 1}]`,
    'table[row sep=\\\\] {',
    '  x y z\\\\',
    ...dataLines.map((line) => `  ${line}\\\\`),
    '};'
  ];
}

function boxLines(viewport: Viewport3D): string[] {
  const corners = [
    [viewport.xMin, viewport.yMin, viewport.zMin], [viewport.xMax, viewport.yMin, viewport.zMin],
    [viewport.xMin, viewport.yMax, viewport.zMin], [viewport.xMax, viewport.yMax, viewport.zMin],
    [viewport.xMin, viewport.yMin, viewport.zMax], [viewport.xMax, viewport.yMin, viewport.zMax],
    [viewport.xMin, viewport.yMax, viewport.zMax], [viewport.xMax, viewport.yMax, viewport.zMax]
  ];
  return corners.flatMap((corner, index) => [1, 2, 4].filter((bit) => (index & bit) === 0).map((bit) =>
    `\\addplot3[gray!45, thin, mark=none, forget plot] coordinates {(${corner.map(formatNumber).join(',')}) (${corners[index | bit].map(formatNumber).join(',')})};`
  ));
}

export function generateTikzExport3D({ expressions, viewport, settings, scale = 1.2, aspectRatio = 1, equalAxes = true, axisScales }: TikzExport3DInput): string {
  // Convert the preview's xy projection into PGFPlots' xz projection.
  const azimuth = ((-viewport.yaw * 180 / Math.PI) % 360 + 360) % 360;
  const elevation = 90 + viewport.pitch * 180 / Math.PI;

  const axisLines = settings.showAxes ? 'middle' : 'none';
  const grid = settings.showGrid ? 'both' : 'none';

  const header = [
    '% GraphToTeX 3D export (pgfplots)',
    '% Required packages: \\usepackage{pgfplots} and \\pgfplotsset{compat=1.18}',
    '% PGFPlots uses orthographic projection; the browser preview uses perspective.',
    '\\begin{center}',
    '\\begin{tikzpicture}',
    `\\begin{axis}[view={${formatNumber(azimuth)}}{${formatNumber(elevation)}}, grid=${grid}, axis lines=${axisLines}, z buffer=sort,`,
    `  xmin=${formatNumber(viewport.xMin)}, xmax=${formatNumber(viewport.xMax)},`,
    `  ymin=${formatNumber(viewport.yMin)}, ymax=${formatNumber(viewport.yMax)},`,
    `  zmin=${formatNumber(viewport.zMin)}, zmax=${formatNumber(viewport.zMax)},`,
    `  width=${formatNumber(9 * scale)}cm, height=${formatNumber((aspectRatio ? 9 / aspectRatio : 7) * scale)}cm, scale only axis,`,
    // The starred ratio keeps the selected bounds while changing unit lengths.
    ...(axisScales ? [`  unit vector ratio*=${formatNumber(axisScales.x)} ${formatNumber(axisScales.y)} ${formatNumber(axisScales.z)},`]
      : equalAxes ? ['  axis equal image,'] : []),
    settings.showAxes ? '  xlabel={$x$}, ylabel={$y$}, zlabel={$z$},' : '  xticklabels=\\empty, yticklabels=\\empty, zticklabels=\\empty, tick style={draw=none},',
    '  enlargelimits=false, clip=true, clip mode=individual]'
  ];

  const body: string[] = [];

  expressions.forEach((expr, index) => {
    body.push(...surfaceToTikz(expr, viewport, index));
  });

  if (body.length === 0) {
    body.push('% No visible valid surfaces or curves to export.');
  }

  if (settings.showBox) body.push('% Bounding box', ...boxLines(viewport));
  const footer = ['\\end{axis}', '\\end{tikzpicture}', '\\end{center}'];

  return [...header, ...body, ...footer].join('\n');
}
