import { useEffect, useState } from 'react';
import type { PreparedMap } from './mathParser';
import { classifyMap, type Box, type MapVerdict } from './maps';

interface MapRow {
  id: string;
  visible: boolean;
  error: string | null;
  map?: PreparedMap | null;
}

let worker: Worker | null | undefined;
let nextId = 1;
const results = new Map<string, MapVerdict>();
const pending = new Map<number, string>();
/** Checks running now, by key. */
const inFlight = new Set<string>();
const listeners = new Set<() => void>();

function checkWorker(): Worker | null {
  if (worker !== undefined) return worker;
  try {
    worker = typeof Worker === 'undefined' ? null
      : new Worker(new URL('./mapCheck.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    worker = null;
  }
  worker?.addEventListener('message', (event: MessageEvent<{ id: number; verdict: MapVerdict }>) => {
    const key = pending.get(event.data.id);
    pending.delete(event.data.id);
    if (key === undefined) return;
    inFlight.delete(key);
    results.set(key, event.data.verdict);
    if (results.size > 64) results.delete(results.keys().next().value as string);
    listeners.forEach((listener) => listener());
  });
  return worker;
}

const VARS = ['x', 'y', 'z'];

/**
 * Validity verdicts for map rows on `box` (the visible region), by row id. A row maps to null while its
 * check is running. Checks wait until the view has been still for a moment and run in a Web Worker
 * when the formulas compile to JavaScript (on the main thread otherwise).
 */
export function useMapVerdicts(rows: MapRow[], box: Box): Map<string, MapVerdict | null> {
  const [, setVersion] = useState(0);
  const boxKey = box.map(([min, max]) => `${min},${max}`).join(';');
  const [settledBox, setSettledBox] = useState({ key: boxKey, box });

  useEffect(() => {
    if (settledBox.key === boxKey) return undefined;
    const timer = window.setTimeout(() => setSettledBox({ key: boxKey, box }), 250);
    return () => window.clearTimeout(timer);
    // box is described by boxKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxKey, settledBox.key]);

  useEffect(() => {
    const listener = () => setVersion((version) => version + 1);
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, []);

  const verdicts = new Map<string, MapVerdict | null>();
  const jobs: Array<{ key: string; row: MapRow; map: PreparedMap }> = [];
  for (const row of rows) {
    if (!row.map || row.error || !row.visible) continue;
    const key = `${row.map.sources?.join('|') ?? row.id}|${row.map.nonSmooth}|${settledBox.key}`;
    const result = results.get(key);
    verdicts.set(row.id, result ?? null);
    if (!result && !inFlight.has(key)) jobs.push({ key, row, map: row.map });
  }

  const jobKey = jobs.map((job) => job.key).join('\n');
  useEffect(() => {
    for (const { key, map } of jobs) {
      if (inFlight.has(key)) continue;
      inFlight.add(key);
      const dims = map.fns.length;
      const box = settledBox.box.slice(0, dims) as Box;
      const target = map.sources ? checkWorker() : null;
      if (target && map.sources) {
        const id = nextId++;
        pending.set(id, key);
        target.postMessage({ id, sources: map.sources, vars: VARS.slice(0, dims), box, nonSmooth: map.nonSmooth });
      } else {
        // Formulas that need mathjs: check on the main thread, after this render.
        window.setTimeout(() => {
          inFlight.delete(key);
          results.set(key, classifyMap(map.fns, box, map.nonSmooth));
          listeners.forEach((listener) => listener());
        }, 0);
      }
    }
    // jobKey lists exactly the jobs above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobKey]);

  return verdicts;
}
