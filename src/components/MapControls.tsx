import type { MapVerdict } from '../lib/maps';

interface MapControlsProps {
  id: string;
  label: string;
  playing: boolean;
  t: number;
  /** null while the check runs. */
  verdict: MapVerdict | null | undefined;
  onChange: (patch: { mapPlaying?: boolean; mapT?: number }) => void;
}

const BADGES: Record<MapVerdict['kind'], { text: string; className: string }> = {
  diffeomorphism: { text: 'Diffeomorphism', className: 'is-diffeomorphism' },
  homeomorphism: { text: 'Homeomorphism', className: 'is-homeomorphism' },
  neither: { text: 'Not a homeomorphism', className: 'is-neither' },
  undefined: { text: 'Not defined everywhere', className: 'is-neither' }
};

/** Play/pause and blend slider for a map row, with the result of the validity check. */
export default function MapControls({ id, label, playing, t, verdict, onChange }: MapControlsProps) {
  const badge = verdict ? BADGES[verdict.kind] : null;
  return (
    <div className="map-controls">
      <div className="map-playback">
        <button className="map-play-button" onClick={() => onChange({ mapPlaying: !playing })}
          aria-pressed={playing} aria-label={playing ? `Pause ${label}` : `Play ${label}`}>
          {playing ? 'Pause' : 'Play'}
        </button>
        <label className="map-t">
          <span>t = {playing ? 'animating' : t.toFixed(2)}</span>
          <input type="range" min={0} max={1} step={0.01} value={t} id={`${id}-t`}
            aria-label={`Blend from identity (0) to the map (1) for ${label}`}
            onChange={(event) => onChange({ mapPlaying: false, mapT: Number.parseFloat(event.target.value) })} />
        </label>
      </div>
      <div className={`map-verdict ${badge?.className ?? 'is-checking'}`} role="status">
        <strong>{badge?.text ?? 'Checking…'}</strong>
        {verdict && <span>{verdict.detail}</span>}
      </div>
    </div>
  );
}
