/// <reference lib="webworker" />
import { meshImplicit, type Bounds3D } from './implicitMesh';

interface MeshRequest {
  id: number;
  /** Body of a function of (x, y, z), produced by the 3D parser from a validated equation. */
  source: string;
  bounds: Bounds3D;
  resolution: number;
}

const compiled = new Map<string, (x: number, y: number, z: number) => number>();

self.onmessage = (event: MessageEvent<MeshRequest>) => {
  const { id, source, bounds, resolution } = event.data;
  try {
    let f = compiled.get(source);
    if (!f) {
      // eslint-disable-next-line no-new-func
      f = new Function('x', 'y', 'z', `"use strict"; ${source}`) as (x: number, y: number, z: number) => number;
      compiled.set(source, f);
      if (compiled.size > 32) compiled.delete(compiled.keys().next().value as string);
    }
    const mesh = meshImplicit(f, bounds, resolution);
    (self as unknown as DedicatedWorkerGlobalScope).postMessage(
      { id, mesh },
      [mesh.vertices.buffer, mesh.quads.buffer, mesh.normals.buffer]
    );
  } catch (error) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
