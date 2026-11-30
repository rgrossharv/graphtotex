import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import ControlsBar from './components/ControlsBar';
import ControlsBar3D from './components/ControlsBar3D';
import ExpressionList from './components/ExpressionList';
import ExpressionList3D from './components/ExpressionList3D';
import GraphCanvas from './components/GraphCanvas';
import GraphCanvas3D from './components/GraphCanvas3D';
import GraphWorkspace from './components/GraphWorkspace';
import TikzModal, { type ExportAspectRatio } from './components/TikzModal';
import DiagramEditor from './components/DiagramEditor';
import MiscWorkspace from './components/MiscWorkspace';
import CiteGraphModal from './components/CiteGraphModal';
import { prepareMath } from './lib/mathParser';
import { prepareMath3D } from './lib/mathParser3d';
import { useMapVerdicts } from './lib/useMapVerdicts';
import { generateTikzExport } from './lib/tikzExport';
import { generateTikzExport3D } from './lib/tikzExport3d';
import { DEFAULT_VIEWPORT_3D, clampViewport3D, zoomCamera3D } from './lib/viewport3d';
import { clampViewport, DEFAULT_VIEWPORT, zoomAt } from './lib/viewport';
import { pageFromLocation, PAGES, type Page } from './lib/pages';
import { updatePageMetadata } from './lib/seo';
import { useTheme } from './hooks/useTheme';
import type {
  ExportAxisScales,
  Expression,
  Expression3D,
  GraphSettings,
  GraphSettings3D,
  PreparedExpression,
  PreparedExpression3D,
  Viewport,
  Viewport3D
} from './types';

const COLORS = ['#0f766e', '#ef4444', '#2563eb', '#d97706', '#7c3aed', '#0891b2', '#dc2626'];

let expressionCounter = 0;
let expression3DCounter = 0;

function nextExpressionId() {
  expressionCounter += 1;
  return `expr-${expressionCounter}`;
}

function nextExpression3DId() {
  expression3DCounter += 1;
  return `surface-${expression3DCounter}`;
}

function createExpression(input = '', patch: Partial<Expression> = {}): Expression {
  return {
    id: nextExpressionId(),
    rawInput: input,
    visible: true,
    color: COLORS[expressionCounter % COLORS.length],
    lineWidth: 1.25,
    dashed: false,
    samples: 500,
    domainMin: '',
    domainMax: '',
    ...patch
  };
}

function createExpression3D(input = '', patch: Partial<Expression3D> = {}): Expression3D {
  return {
    id: nextExpression3DId(),
    rawInput: input,
    visible: true,
    color: COLORS[expression3DCounter % COLORS.length],
    lineWidth: 1.8,
    dashed: false,
    samples: 190,
    domainXMin: '',
    domainXMax: '',
    domainYMin: '',
    domainYMax: '',
    paramMin: '',
    paramMax: '',
    param2Min: '',
    param2Max: '',
    ...patch
  };
}

const INITIAL_EXPRESSIONS: Expression[] = [createExpression('x^2'), createExpression('sin(x)')];
const INITIAL_EXPRESSIONS_3D: Expression3D[] = [createExpression3D('1.6sin(sqrt(x^2+y^2))')];

function exampleExpressions(key: string): Expression[] {
  switch (key) {
    case 'parabola':
      return [createExpression('x^2 - 2*x - 3'), createExpression('0.5*x + 2')];
    case 'sine':
      return [createExpression('sin(x)'), createExpression('cos(x)')];
    case 'crra':
      return [createExpression('(x^(1-1/10.5))/(1-(1/10.5))')];
    case 'mixed':
      return [createExpression('1/(x-1)'), createExpression('exp(0.2*x)')];
    case 'circle':
      return [createExpression('x^2 + y^2 = 2'), createExpression('x*y = 0.5')];
    case 'folium':
      return [createExpression('x^3 + y^3 = 3*x*y')];
    case 'heart':
      return [createExpression('(x^2 + y^2 - 1)^3 = x^2*y^3')];
    case 'lemniscate':
      return [createExpression('(x^2 + y^2)^2 = 3*(x^2 - y^2)')];
    case 'waves':
      return [createExpression('sin(4x) = cos(4y)')];
    case 'cardioid':
      return [createExpression('r = 1 + cos(theta)')];
    case 'rose':
      return [createExpression('r = 1.8cos(4theta)')];
    case 'spiral':
      return [createExpression('r = theta/6', { domainMin: '0', domainMax: '6pi' })];
    case 'map-twist':
      return [createExpression('(x, y) -> (x cos(2exp(-(x^2+y^2))) - y sin(2exp(-(x^2+y^2))), x sin(2exp(-(x^2+y^2))) + y cos(2exp(-(x^2+y^2))))')];
    case 'map-shear':
      return [createExpression('(x, y) -> (x + 0.4sin(3y), y + 0.2x)')];
    case 'map-cube':
      return [createExpression('(x, y) -> (x^3/2, y)')];
    case 'map-kink':
      return [createExpression('(x, y) -> (x + abs(y)/2, y)')];
    case 'map-square':
      return [createExpression('(x, y) -> ((x^2 - y^2)/2, x y)')];
    case 'polar-lemniscate':
      return [createExpression('r^2 = 3cos(2theta)')];
    default:
      return INITIAL_EXPRESSIONS;
  }
}

function exampleExpressions3D(key: string): Expression3D[] {
  switch (key) {
    case 'paraboloid':
      return [createExpression3D('0.08*(x^2 + y^2)')];
    case 'saddle':
      return [createExpression3D('0.12*(x^2 - y^2)')];
    case 'ripples':
      return [createExpression3D('sin(sqrt(x^2 + y^2))')];
    case 'mixed':
      return [createExpression3D('sin(x)*cos(y)'), createExpression3D('0.03*(x^2 + y^2)')];
    case 'sphere':
      return [createExpression3D('x^2 + y^2 + z^2 = 25')];
    case 'implicit-torus':
      return [createExpression3D('(sqrt(x^2 + y^2) - 6)^2 + z^2 = 4')];
    case 'hyperboloid':
      return [createExpression3D('x^2 + y^2 - z^2 = 4')];
    case 'gyroid':
      return [createExpression3D('sin(x)cos(y) + sin(y)cos(z) + sin(z)cos(x) = 0')];
    case 'param-sphere':
      return [createExpression3D('(5cos(u)sin(v), 5sin(u)sin(v), 5cos(v))', { param2Max: 'pi' })];
    case 'param-torus':
      return [createExpression3D('((6 + 2cos(v))cos(u), (6 + 2cos(v))sin(u), 2sin(v))')];
    case 'helix':
      return [createExpression3D('(6cos(t), 6sin(t), t/2)', { paramMin: '-6pi', paramMax: '6pi', lineWidth: 2.5 })];
    case 'map3d-twist':
      return [createExpression3D('(x, y, z) -> (x cos(z/6) - y sin(z/6), x sin(z/6) + y cos(z/6), z)', { lineWidth: 1.4 })];
    case 'map3d-swirl':
      return [createExpression3D('(x, y, z) -> (x + 3sin(y/3), y + 3sin(z/3), z + 3sin(x/3))', { lineWidth: 1.4 })];
    case 'map3d-cube':
      return [createExpression3D('(x, y, z) -> (x^3/100, y, z)', { lineWidth: 1.4 })];
    case 'cardioid-cylinder':
      return [createExpression3D('r = 4 + 4cos(theta)', { param2Min: '-4', param2Max: '4' })];
    case 'polar-ripple':
      return [createExpression3D('z = 2cos(r) + sin(3theta)')];
    case 'spherical-flower':
      return [createExpression3D('rho = 5 + sin(4theta)sin(phi)^2 * 2')];
    case 'trefoil':
      return [createExpression3D('(2(sin(t) + 2sin(2t)), 2(cos(t) - 2cos(2t)), -2sin(3t))', { lineWidth: 2.5 })];
    default:
      return INITIAL_EXPRESSIONS_3D;
  }
}

function currentPage(): Page {
  if (typeof window === 'undefined') {
    return '2d';
  }
  return pageFromLocation(window.location);
}

export default function App({ initialPage }: { initialPage?: Page }) {
  const { theme, toggleTheme } = useTheme();
  const [page, setPage] = useState<Page>(() => initialPage ?? currentPage());

  const [expressions, setExpressions] = useState<Expression[]>(INITIAL_EXPRESSIONS);
  const [viewport, setViewport] = useState<Viewport>(DEFAULT_VIEWPORT);
  const [settings, setSettings] = useState<GraphSettings>({
    showGrid: true,
    showAxes: true,
    showTicks: true
  });

  const [expressions3D, setExpressions3D] = useState<Expression3D[]>(INITIAL_EXPRESSIONS_3D);
  const [viewport3D, setViewport3D] = useState<Viewport3D>(DEFAULT_VIEWPORT_3D);
  const [settings3D, setSettings3D] = useState<GraphSettings3D>({
    showGrid: true,
    showAxes: true,
    showBox: false
  });

  const [isTikzOpen, setIsTikzOpen] = useState(false);
  const [isCiteOpen, setIsCiteOpen] = useState(false);
  const [tikzMode, setTikzMode] = useState<'2d' | '3d'>('2d');
  const [exportScale, setExportScale] = useState(1.2);
  const [exportAspectRatios, setExportAspectRatios] = useState<Record<'2d' | '3d', ExportAspectRatio>>({ '2d': 1, '3d': 'equal' });
  const [exportAxisScales, setExportAxisScales] = useState<Record<'2d' | '3d', ExportAxisScales>>({
    '2d': { x: 1, y: 1, z: 1 },
    '3d': { x: 1, y: 1, z: 1 }
  });
  const [exportView, setExportView] = useState({ viewport: DEFAULT_VIEWPORT, viewport3D: DEFAULT_VIEWPORT_3D, screenAspectRatio: 1 });
  const exportAspectRatio = typeof exportAspectRatios['2d'] === 'number' ? exportAspectRatios['2d'] : exportView.screenAspectRatio;
  const exportAspectRatio3D = typeof exportAspectRatios['3d'] === 'number' ? exportAspectRatios['3d']
    : exportAspectRatios['3d'] === 'screen' ? exportView.screenAspectRatio : undefined;
  const exportEqualAxes = exportAspectRatios['3d'] === 'equal';
  const exportAxisScales2D = exportAspectRatios['2d'] === 'custom' ? exportAxisScales['2d'] : undefined;
  const exportAxisScales3D = exportAspectRatios['3d'] === 'custom' ? exportAxisScales['3d'] : undefined;

  const openTikzExport = (mode: '2d' | '3d') => {
    const bounds = document.querySelector('.graph-frame canvas')?.getBoundingClientRect();
    setExportView({
      viewport: { ...viewport },
      viewport3D: { ...viewport3D },
      screenAspectRatio: bounds && bounds.width > 0 && bounds.height > 0 ? bounds.width / bounds.height : 1
    });
    setTikzMode(mode);
    setIsTikzOpen(true);
  };

  useEffect(() => {
    const onLocationChange = () => {
      const nextPage = currentPage();
      // Keep old bookmarks working while consolidating them under crawlable URLs.
      if (['#2d', '#3d', '#diagram', '#misc'].includes(window.location.hash)) {
        window.history.replaceState(null, '', `${PAGES[nextPage].path}${window.location.search}`);
      }
      setPage(nextPage);
      updatePageMetadata(nextPage);
    };
    onLocationChange();
    window.addEventListener('hashchange', onLocationChange);
    window.addEventListener('popstate', onLocationChange);
    return () => {
      window.removeEventListener('hashchange', onLocationChange);
      window.removeEventListener('popstate', onLocationChange);
    };
  }, []);

  const preparedExpressions = useMemo<PreparedExpression[]>(
    () =>
      expressions.map((expr) => {
        return { ...expr, ...prepareMath(expr.rawInput) };
      }),
    [expressions]
  );

  const preparedExpressions3D = useMemo<PreparedExpression3D[]>(
    () =>
      expressions3D.map((expr) => {
        return { ...expr, ...prepareMath3D(expr.rawInput) };
      }),
    [expressions3D]
  );

  // Map rows are checked for being diffeomorphisms / homeomorphisms of the visible region.
  const mapVerdicts = useMapVerdicts(preparedExpressions, [[viewport.xMin, viewport.xMax], [viewport.yMin, viewport.yMax]]);
  const mapVerdicts3D = useMapVerdicts(preparedExpressions3D,
    [[viewport3D.xMin, viewport3D.xMax], [viewport3D.yMin, viewport3D.yMax], [viewport3D.zMin, viewport3D.zMax]]);
  const listedExpressions = preparedExpressions.map((expr) =>
    expr.mode === 'map' ? { ...expr, mapVerdict: mapVerdicts.get(expr.id) ?? null } : expr);
  const listedExpressions3D = preparedExpressions3D.map((expr) =>
    expr.kind === 'map' ? { ...expr, mapVerdict: mapVerdicts3D.get(expr.id) ?? null } : expr);

  // Exports are generated only while the export dialog shows them, not on every keystroke.
  const tikzCode = useMemo(
    () => !isTikzOpen || tikzMode !== '2d' ? '' :
      generateTikzExport({
        expressions: preparedExpressions,
        viewport: exportView.viewport,
        settings,
        scale: exportScale,
        aspectRatio: exportAspectRatio,
        axisScales: exportAxisScales2D
      }),
    [isTikzOpen, tikzMode, preparedExpressions, settings, exportView.viewport, exportScale, exportAspectRatio, exportAxisScales2D]
  );

  const tikzCode3D = useMemo(
    () => !isTikzOpen || tikzMode !== '3d' ? '' :
      generateTikzExport3D({
        expressions: preparedExpressions3D,
        viewport: exportView.viewport3D,
        settings: settings3D,
        scale: exportScale,
        aspectRatio: exportAspectRatio3D,
        equalAxes: exportEqualAxes,
        axisScales: exportAxisScales3D
      }),
    [isTikzOpen, tikzMode, preparedExpressions3D, settings3D, exportView.viewport3D, exportScale, exportAspectRatio3D, exportEqualAxes, exportAxisScales3D]
  );

  const updateExpression = (id: string, patch: Partial<Expression>) => {
    setExpressions((prev) => prev.map((expr) => (expr.id === id ? { ...expr, ...patch } : expr)));
  };

  const addExpression = () => {
    const expression = createExpression('');
    setExpressions((prev) => [...prev, expression]);
    requestAnimationFrame(() => document.getElementById(expression.id)?.focus());
  };

  const resetView = () => {
    const graph = document.querySelector('.graph-frame');
    const bounds = graph?.getBoundingClientRect();
    const aspect = bounds?.width ? bounds.height / bounds.width : 1;
    setViewport({ ...DEFAULT_VIEWPORT, yMin: DEFAULT_VIEWPORT.yMin * aspect, yMax: DEFAULT_VIEWPORT.yMax * aspect });
  };

  const removeExpression = (id: string) => {
    setExpressions((prev) => (prev.length <= 1 ? prev : prev.filter((expr) => expr.id !== id)));
  };

  const moveExpression = (id: string, direction: -1 | 1) => {
    setExpressions((prev) => {
      const index = prev.findIndex((expr) => expr.id === id);
      if (index < 0) {
        return prev;
      }

      const target = index + direction;
      if (target < 0 || target >= prev.length) {
        return prev;
      }

      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const updateExpression3D = (id: string, patch: Partial<Expression3D>) => {
    setExpressions3D((prev) => prev.map((expr) => (expr.id === id ? { ...expr, ...patch } : expr)));
  };

  const addExpression3D = () => {
    const expression = createExpression3D('');
    setExpressions3D((prev) => [...prev, expression]);
    requestAnimationFrame(() => document.getElementById(expression.id)?.focus());
  };

  const removeExpression3D = (id: string) => {
    setExpressions3D((prev) => (prev.length <= 1 ? prev : prev.filter((expr) => expr.id !== id)));
  };

  const moveExpression3D = (id: string, direction: -1 | 1) => {
    setExpressions3D((prev) => {
      const index = prev.findIndex((expr) => expr.id === id);
      if (index < 0) {
        return prev;
      }

      const target = index + direction;
      if (target < 0 || target >= prev.length) {
        return prev;
      }

      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const navigateTo = (event: MouseEvent<HTMLAnchorElement>, nextPage: Page) => {
    // Let the browser handle modified clicks and opening workspaces in new tabs.
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const nextUrl = `${PAGES[nextPage].path}${window.location.search}`;
    if (`${window.location.pathname}${window.location.search}${window.location.hash}` !== nextUrl) {
      window.history.pushState(null, '', nextUrl);
    }
    setPage(nextPage);
    updatePageMetadata(nextPage);
  };

  return (
    <div className="app-shell">
      <header className="top-header">
        <div>
          <h1>GraphToTeX</h1>
          <p>
            {page === '2d'
              ? 'Interactive graphing calculator with direct TikZ export.'
              : page === '3d' ? 'Interactive 3D surface graphing workspace with live controls.'
              : page === 'misc' ? 'Calculators, calculus, linear algebra, and TeX conversion tools.'
              : 'Build commutative diagrams with LaTeX labels and direct TikZ export.'}
          </p>
        </div>
        <div className="header-actions">
          <div className="page-switch" role="navigation" aria-label="Page selection">
            {(Object.entries(PAGES) as [Page, typeof PAGES[Page]][]).map(([key, metadata]) => (
              <a key={key} href={metadata.path} className={page === key ? 'is-active' : ''}
                aria-current={page === key ? 'page' : undefined} onClick={(event) => navigateTo(event, key)}>
                {key === '2d' ? '2D' : key === '3d' ? '3D' : metadata.label}
              </a>
            ))}
          </div>
          <button type="button" className="theme-toggle" onClick={toggleTheme}
            role="switch" aria-label="Dark mode" aria-checked={theme === 'dark'} title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
            <span className="theme-toggle-thumb" aria-hidden="true" />
          </button>
        </div>
      </header>

      {page === '2d' ? (
        <GraphWorkspace mode="2d" onAdd={addExpression} onExport={() => openTikzExport('2d')}
          onReset={resetView}
          onZoom={(factor) => setViewport((prev) => zoomAt(prev, (prev.xMin + prev.xMax) / 2, (prev.yMin + prev.yMax) / 2, factor))}
          controls={
            <ControlsBar
              viewport={viewport}
              settings={settings}
              onLoadExample={(example) => setExpressions(exampleExpressions(example))}
              onSettingsChange={(patch) => setSettings((prev) => ({ ...prev, ...patch }))}
              onViewportSubmit={(next) => setViewport(clampViewport(next))}
            />
          }
          expressions={
            <ExpressionList
              expressions={listedExpressions}
              onChange={updateExpression}
              onRemove={removeExpression}
              onMoveUp={(id) => moveExpression(id, -1)}
              onMoveDown={(id) => moveExpression(id, 1)}
            />
          }>
            <GraphCanvas
              theme={theme}
              expressions={preparedExpressions}
              viewport={viewport}
              settings={settings}
              onViewportChange={(next) => setViewport(clampViewport(next))}
            />
        </GraphWorkspace>
      ) : page === '3d' ? (
        <GraphWorkspace mode="3d" onAdd={addExpression3D} onExport={() => openTikzExport('3d')}
          onReset={() => setViewport3D(DEFAULT_VIEWPORT_3D)}
          onZoom={(factor) => setViewport3D((prev) => zoomCamera3D(prev, factor))}
          controls={
            <ControlsBar3D
              viewport={viewport3D}
              settings={settings3D}
              onLoadExample={(example) => setExpressions3D(exampleExpressions3D(example))}
              onSettingsChange={(patch) => setSettings3D((prev) => ({ ...prev, ...patch }))}
              onViewportSubmit={(next) => setViewport3D(clampViewport3D(next))}
            />
          }
          expressions={
            <ExpressionList3D
              expressions={listedExpressions3D}
              onChange={updateExpression3D}
              onRemove={removeExpression3D}
              onMoveUp={(id) => moveExpression3D(id, -1)}
              onMoveDown={(id) => moveExpression3D(id, 1)}
            />
          }>
            <GraphCanvas3D
              theme={theme}
              expressions={preparedExpressions3D}
              viewport={viewport3D}
              settings={settings3D}
              onViewportChange={(next) => setViewport3D(clampViewport3D(next))}
            />
        </GraphWorkspace>
      ) : page === 'misc' ? <MiscWorkspace /> : <DiagramEditor />}

      <footer className="app-footer">
        <span>{page === 'misc' ? 'Math tools for LaTeX' : page === 'diagram' ? 'Made for Math 221 at Harvard University' : 'Made for Econ1011b at Harvard University'}</span>
        <a className="software-license" href="https://github.com/rgrossharv/graphtotex/blob/main/LICENSE" target="_blank" rel="noreferrer">Public domain software</a>
        <a href="https://github.com/rgrossharv/graphtotex" target="_blank" rel="noreferrer">
          GraphToTeX Repository
        </a>
        <button className="cite-graph-trigger" onClick={() => setIsCiteOpen(true)}>Cite GraphToTeX</button>
      </footer>

      <CiteGraphModal isOpen={isCiteOpen} onClose={() => setIsCiteOpen(false)} />

      <TikzModal
        isOpen={isTikzOpen}
        variant={tikzMode}
        tikzCode={tikzMode === '2d' ? tikzCode : tikzCode3D}
        scale={exportScale}
        onScaleChange={setExportScale}
        aspectRatio={exportAspectRatios[tikzMode]}
        screenAspectRatio={exportView.screenAspectRatio}
        onAspectRatioChange={(aspectRatio) => setExportAspectRatios((prev) => ({ ...prev, [tikzMode]: aspectRatio }))}
        axisScales={exportAxisScales[tikzMode]}
        onAxisScalesChange={(axisScales) => setExportAxisScales((prev) => ({ ...prev, [tikzMode]: axisScales }))}
        onClose={() => setIsTikzOpen(false)}
      />
    </div>
  );
}
