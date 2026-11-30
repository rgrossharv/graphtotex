/// <reference lib="webworker" />
import { classifyMap, type Box, type MapFn } from './maps';

interface CheckRequest {
  id: number;
  /** JavaScript expressions for each component, produced by the parser from validated formulas. */
  sources: string[];
  vars: string[];
  box: Box;
  nonSmooth: boolean;
}

self.onmessage = (event: MessageEvent<CheckRequest>) => {
  const { id, sources, vars, box, nonSmooth } = event.data;
  try {
    // eslint-disable-next-line no-new-func
    const fns = sources.map((source) => new Function(...vars, `"use strict"; return ${source};`) as MapFn);
    const verdict = classifyMap(fns, box, nonSmooth);
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id, verdict });
  } catch (error) {
    (self as unknown as DedicatedWorkerGlobalScope).postMessage({
      id,
      verdict: { kind: 'undefined', detail: error instanceof Error ? error.message : String(error) }
    });
  }
};
