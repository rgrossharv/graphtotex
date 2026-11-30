import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { ANIMATION_PERIOD } from './maps';

export interface GifOptions {
  /** Size of the source canvas in CSS pixels; the GIF is at most `maxWidth` wide. */
  width: number;
  height: number;
  maxWidth?: number;
  frames?: number;
  onProgress?: (fraction: number) => void;
}

/**
 * Record one full loop of the map animation as a looping GIF. `draw` renders the graph at a given
 * animation time into a canvas sized like the on-screen one (CSS size times devicePixelRatio); each frame
 * is then scaled down for the GIF. All frames share one palette so colours do not flicker.
 */
export async function recordGif(
  draw: (canvas: HTMLCanvasElement, timeMs: number) => void,
  { width, height, maxWidth = 720, frames = 60, onProgress }: GifOptions
): Promise<Blob> {
  const dpr = window.devicePixelRatio || 1;
  const source = document.createElement('canvas');
  source.width = Math.round(width * dpr);
  source.height = Math.round(height * dpr);
  const scale = Math.min(1, maxWidth / width);
  const output = document.createElement('canvas');
  output.width = Math.max(1, Math.round(width * scale));
  output.height = Math.max(1, Math.round(height * scale));
  const context = output.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Canvas is not available.');
  context.imageSmoothingQuality = 'high';

  const frameAt = (index: number) => {
    draw(source, (index / frames) * ANIMATION_PERIOD);
    context.clearRect(0, 0, output.width, output.height);
    context.drawImage(source, 0, 0, output.width, output.height);
    return context.getImageData(0, 0, output.width, output.height).data;
  };

  // Palette from a few frames spread over the loop.
  const samples = [0, Math.floor(frames / 4), Math.floor(frames / 2), Math.floor((3 * frames) / 4)].map(frameAt);
  const combined = new Uint8ClampedArray(samples.reduce((sum, data) => sum + data.length, 0));
  let offset = 0;
  for (const data of samples) {
    combined.set(data, offset);
    offset += data.length;
  }
  const palette = quantize(combined, 256);

  const gif = GIFEncoder();
  const delay = Math.round(ANIMATION_PERIOD / frames);
  for (let index = 0; index < frames; index += 1) {
    const data = frameAt(index);
    gif.writeFrame(applyPalette(data, palette), output.width, output.height, index === 0 ? { palette, delay, repeat: 0 } : { delay });
    onProgress?.((index + 1) / frames);
    // Let the page repaint between frames.
    await new Promise((resolve) => window.setTimeout(resolve, 0));
  }
  gif.finish();
  return new Blob([gif.bytes()], { type: 'image/gif' });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
