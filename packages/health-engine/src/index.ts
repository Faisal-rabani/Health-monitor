import type { Metric } from '@watch/shared-types';
export * from './history';

export const algorithm = 'hr-summary/1.0.0';

// Caller supplies one deduplicated window of verified observations.
export function summarizeBpm(values: readonly number[]) {
  if (!values.length)
    return { source: 'unavailable', reason: 'No samples' } as const satisfies Metric;
  let min = Infinity,
    max = -Infinity,
    total = 0;
  for (const bpm of values) {
    if (!Number.isInteger(bpm) || bpm <= 0 || bpm > 65535) throw new RangeError('Invalid BPM');
    min = Math.min(min, bpm);
    max = Math.max(max, bpm);
    total += bpm;
  }
  const derived = (value: number): Metric => ({ source: 'derived', value, algorithm });
  return {
    source: 'derived',
    count: values.length,
    min: derived(min),
    max: derived(max),
    mean: derived(total / values.length),
  } as const;
}
export * from './journal';
export * from './insights';
