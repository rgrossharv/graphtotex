import { useState } from 'react';
import { downloadBlob, recordGif } from '../lib/gifExport';

interface GifExportButtonProps {
  /** Draw the graph at an animation time into a canvas sized like the on-screen one. */
  draw: (canvas: HTMLCanvasElement, timeMs: number) => void;
  width: number;
  height: number;
  filename: string;
}

/** Records one loop of the map animation and downloads it as a GIF. */
export default function GifExportButton({ draw, width, height, filename }: GifExportButtonProps) {
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const record = async () => {
    setError(null);
    setProgress(0);
    try {
      const blob = await recordGif(draw, { width, height, onProgress: setProgress });
      downloadBlob(blob, filename);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not record the GIF.');
    } finally {
      setProgress(null);
    }
  };

  return (
    <div className="gif-export">
      <button className="graph-icon-button gif-export-button" onClick={record} disabled={progress !== null}
        title="Download one loop of the animation as a GIF" aria-label="Export animation as GIF">
        {progress === null ? 'GIF' : `${Math.round(progress * 100)}%`}
      </button>
      {error && <span className="gif-export-error" role="alert">{error}</span>}
    </div>
  );
}
