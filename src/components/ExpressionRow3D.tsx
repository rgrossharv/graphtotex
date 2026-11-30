import { useMemo, useState } from 'react';
import type { Expression3D, PreparedExpression3D } from '../types';
import { renderMathPreview } from '../lib/formatting';
import GraphIcon from './GraphIcon';
import MapControls from './MapControls';

type ParamField = 'paramMin' | 'paramMax' | 'param2Min' | 'param2Max';

const GREEK: Record<string, string> = { theta: 'θ', phi: 'φ', rho: 'ρ' };

const KIND_NOUN: Record<PreparedExpression3D['kind'], string> = {
  surface: 'surface',
  implicit: 'implicit surface',
  curve: 'curve',
  parametric: 'parametric surface',
  map: 'map'
};

interface ExpressionRow3DProps {
  expression: PreparedExpression3D;
  index: number;
  total: number;
  onChange: (id: string, patch: Partial<Expression3D>) => void;
  onRemove: (id: string) => void;
  onMoveUp: (id: string) => void;
  onMoveDown: (id: string) => void;
}

export default function ExpressionRow3D({
  expression,
  index,
  total,
  onChange,
  onRemove,
  onMoveUp,
  onMoveDown
}: ExpressionRow3DProps) {
  const [showSettings, setShowSettings] = useState(false);
  const isParametric = expression.kind === 'curve' || expression.kind === 'parametric';
  const paramNames = (expression.paramVars.length ? expression.paramVars : ['t']).map((name) => GREEK[name] ?? name);
  const placeholders = (index: number): [string, string] => {
    switch (expression.paramDefaults?.[index]) {
      case 'halfAngle': return ['0', 'pi'];
      case 'z': return ['z min', 'z max'];
      case 'radius': return ['0', 'auto'];
      default: return ['0', '2pi'];
    }
  };
  const noun = KIND_NOUN[expression.kind] ?? 'surface';

  const previewHtml = useMemo(
    () => renderMathPreview(expression.latex, expression.normalizedInput || expression.rawInput),
    [expression.latex, expression.normalizedInput, expression.rawInput]
  );

  return (
    <div className={`expr-row${expression.error ? ' has-error' : ''}`}>
      <div className="expr-gutter">
        <span className="expr-number">{index + 1}</span>
        <button className={`swatch${expression.visible ? '' : ' is-hidden'}`} style={{ color: expression.color }}
          onClick={() => onChange(expression.id, { visible: !expression.visible })}
          title={expression.visible ? `Hide ${noun}` : `Show ${noun}`}
          aria-label={expression.visible ? `Hide surface ${index + 1}` : `Show surface ${index + 1}`}
          aria-pressed={expression.visible} />
      </div>
      <div className="expr-topline">
        <input
          id={expression.id}
          className="expr-input"
          aria-label={`Surface ${index + 1}`}
          autoComplete="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder="z=f(x,y), x^2+y^2+z^2=1, (cos(t), sin(t), t), r=1+cos(theta)"
          value={expression.rawInput}
          onChange={(event) => onChange(expression.id, { rawInput: event.target.value })}
        />
        <div className="expr-actions">
          <button className="icon-btn" onClick={() => setShowSettings((v) => !v)} title={`${noun[0].toUpperCase()}${noun.slice(1)} settings`}
            aria-label={`Settings for surface ${index + 1}`} aria-expanded={showSettings} aria-controls={`${expression.id}-settings`}>
            <GraphIcon name="settings" />
          </button>
          <button className="icon-btn danger" onClick={() => onRemove(expression.id)} disabled={total <= 1}
            title="Delete surface" aria-label={`Delete surface ${index + 1}`}>
            <GraphIcon name="close" />
          </button>
        </div>
      </div>

      <div className="expr-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />

      {expression.error && <div className="expr-error">{expression.error}</div>}

      {expression.kind === 'map' && expression.map && !expression.error && (
        <MapControls id={expression.id} label={`map ${index + 1}`} playing={expression.mapPlaying !== false}
          t={expression.mapT ?? 1} verdict={expression.mapVerdict} onChange={(patch) => onChange(expression.id, patch)} />
      )}

      {showSettings && (
        <div className="expr-settings" id={`${expression.id}-settings`}>
          <div className="expr-reorder">
            <span>Order</span>
            <button className="icon-btn" onClick={() => onMoveUp(expression.id)} disabled={index === 0} title="Move up" aria-label="Move surface up"><GraphIcon name="up" /></button>
            <button className="icon-btn" onClick={() => onMoveDown(expression.id)} disabled={index === total - 1} title="Move down" aria-label="Move surface down"><GraphIcon name="down" /></button>
          </div>
          {isParametric ? (
            <>
              {[
                [`${paramNames[0]} min`, 'paramMin', placeholders(0)[0]],
                [`${paramNames[0]} max`, 'paramMax', placeholders(0)[1]],
                ...(paramNames.length > 1 ? [
                  [`${paramNames[1]} min`, 'param2Min', placeholders(1)[0]],
                  [`${paramNames[1]} max`, 'param2Max', placeholders(1)[1]]
                ] : [])
              ].map(([label, field, placeholder]) => (
                <label key={field}>
                  {label}
                  <input
                    type="text"
                    spellCheck={false}
                    value={(expression[field as ParamField] as string | undefined) ?? ''}
                    onChange={(event) => onChange(expression.id, { [field]: event.target.value })}
                    placeholder={placeholder}
                  />
                </label>
              ))}
            </>
          ) : (
            <>
            <label>
              x min
              <input
                type="number"
                value={expression.domainXMin}
                onChange={(event) => onChange(expression.id, { domainXMin: event.target.value })}
                placeholder="auto"
              />
            </label>
            <label>
              x max
              <input
                type="number"
                value={expression.domainXMax}
                onChange={(event) => onChange(expression.id, { domainXMax: event.target.value })}
                placeholder="auto"
              />
            </label>
            <label>
              y min
              <input
                type="number"
                value={expression.domainYMin}
                onChange={(event) => onChange(expression.id, { domainYMin: event.target.value })}
                placeholder="auto"
              />
            </label>
            <label>
              y max
              <input
                type="number"
                value={expression.domainYMax}
                onChange={(event) => onChange(expression.id, { domainYMax: event.target.value })}
                placeholder="auto"
              />
            </label>
            </>
          )}
          <label>
            {expression.kind === 'curve' ? 'Samples' : 'Mesh'} ({expression.samples})
            <input
              type="range"
              min={20}
              max={4200}
              step={10}
              value={expression.samples}
              onChange={(event) =>
                onChange(expression.id, {
                  samples: Number.parseInt(event.target.value, 10)
                })
              }
            />
          </label>
          <label>
            Thickness ({expression.lineWidth.toFixed(1)} px)
            <input
              type="range"
              min={0.5}
              max={4}
              step={0.5}
              value={expression.lineWidth}
              onChange={(event) =>
                onChange(expression.id, {
                  lineWidth: Number.parseFloat(event.target.value)
                })
              }
            />
          </label>
          <label>
            Color
            <input
              type="color"
              value={expression.color}
              onChange={(event) => onChange(expression.id, { color: event.target.value })}
            />
          </label>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={expression.dashed}
              onChange={(event) => onChange(expression.id, { dashed: event.target.checked })}
            />
            {expression.kind === 'curve' ? 'Dashed' : 'Dashed wireframe'}
          </label>
        </div>
      )}
    </div>
  );
}
