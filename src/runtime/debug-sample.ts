/**
 * Pacing and summary helpers for the server-side state samplers in `godot_debug`.
 *
 * The bridge stays a dumb command server: sampling policy (how many polls, how
 * far apart, how to summarise) lives in TypeScript so `watch_property` and
 * `monitors` behave the same in every project.
 */

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Integer argument parsing with a fallback and hard bounds (never NaN). */
export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export interface Sample<T> {
  t_ms: number;
  value: T;
}

/**
 * Run `sample` `count` times spread evenly over `durationMs` and keep the real
 * elapsed time of every call. With one sample the duration is irrelevant.
 */
export async function sampleOver<T>(count: number, durationMs: number, sample: () => Promise<T>): Promise<Array<Sample<T>>> {
  const series: Array<Sample<T>> = [];
  const started = Date.now();
  for (let index = 0; index < count; index++) {
    const target = count === 1 ? 0 : Math.round((durationMs * index) / (count - 1));
    const wait = target - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    const value = await sample();
    series.push({ t_ms: Date.now() - started, value });
  }
  return series;
}

export interface Summary {
  min: number;
  p50: number;
  max: number;
}

/** Linear-interpolated percentile; p is 0..1. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

export function summarize(values: number[]): Summary {
  return { min: percentile(values, 0), p50: percentile(values, 0.5), max: percentile(values, 1) };
}
