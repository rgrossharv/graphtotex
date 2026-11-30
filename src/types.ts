import type { MathNode } from 'mathjs';

export interface Viewport {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
}

export interface Viewport3D {
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
  zMin: number;
  zMax: number;
  yaw: number;
  pitch: number;
  distance: number;
}

export interface GraphSettings {
  showGrid: boolean;
  showAxes: boolean;
  showTicks: boolean;
}

export interface GraphSettings3D {
  showGrid: boolean;
  showAxes: boolean;
  showBox: boolean;
}

export interface ExportAxisScales {
  x: number;
  y: number;
  z: number;
}

export interface Expression {
  id: string;
  rawInput: string;
  visible: boolean;
  color: string;
  lineWidth: number;
  dashed: boolean;
  samples: number;
  domainMin: string;
  domainMax: string;
}

export interface Expression3D {
  id: string;
  rawInput: string;
  visible: boolean;
  color: string;
  lineWidth: number;
  dashed: boolean;
  samples: number;
  domainXMin: string;
  domainXMax: string;
  domainYMin: string;
  domainYMax: string;
  /** Parameter interval for t (curves) or u (surfaces); blank means 0. */
  paramMin?: string;
  /** Blank means 2π. */
  paramMax?: string;
  /** Interval for the second surface parameter v. */
  param2Min?: string;
  param2Max?: string;
}

export interface PreparedExpression extends Expression {
  mode: 'explicit' | 'implicit' | 'polar';
  normalizedInput: string;
  latex: string | null;
  error: string | null;
  evaluator: ((x: number) => number | null) | null;
  implicitEvaluator: ((x: number, y: number) => number | null) | null;
  /** r = f(θ) for polar rows. */
  polarEvaluator?: ((theta: number) => number | null) | null;
  node: MathNode | null;
}

export interface PreparedExpression3D extends Expression3D {
  kind: 'surface' | 'implicit' | 'curve' | 'parametric';
  normalizedInput: string;
  latex: string | null;
  error: string | null;
  evaluator: ((x: number, y: number) => number | null) | null;
  implicitEvaluator: ((x: number, y: number, z: number) => number) | null;
  paramEvaluators: [(...args: number[]) => number, (...args: number[]) => number, (...args: number[]) => number] | null;
  paramVars: string[];
  node: MathNode | null;
  paramNodes: [MathNode, MathNode, MathNode] | null;
  paramDefaults?: Array<'angle' | 'halfAngle' | 'z' | 'radius'>;
  /** Function body of (x, y, z) for implicit surfaces, meshed in a Web Worker. */
  implicitSource?: string | null;
}

export interface Point {
  x: number;
  y: number;
}
