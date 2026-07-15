import type { AudioFeatures } from '../audio/analyze.ts';
import type { Rng } from '../lib/rng.ts';
import type { Palette } from './palette.ts';

/**
 * User overrides on top of the song-derived parameters.
 *
 * Each slider is a NUDGE in [-1, 1], not an absolute value: 0 means "whatever the
 * song asked for", +1 pushes to the top of the engine's range, -1 to the bottom.
 * That keeps the audio in charge by default while still letting you take over, and
 * gives every slider an obvious neutral to return to.
 */
export type Tuning = {
  /** Feature size — zoomed-out broad shapes vs fine detail. */
  detail: number;
  /** How much structure: octaves, blob count, particle density. */
  complexity: number;
  /** Warp, curl, distortion. The difference between calm and churning. */
  turbulence: number;
  /** Tonal separation between palette stops. */
  contrast: number;
  /** Index into the engine's `variants`, or -1 to let the seed choose. */
  variant: number;
};

export const NEUTRAL_TUNING: Tuning = {
  detail: 0,
  complexity: 0,
  turbulence: 0,
  contrast: 0,
  variant: -1,
};

export const TUNING_SLIDERS = [
  { key: 'detail', label: 'Detail', hint: 'Broad shapes ← → fine grain' },
  { key: 'complexity', label: 'Complexity', hint: 'Sparse ← → busy' },
  { key: 'turbulence', label: 'Turbulence', hint: 'Calm ← → churning' },
  { key: 'contrast', label: 'Contrast', hint: 'Flat ← → punchy' },
] as const satisfies readonly { key: keyof Tuning; label: string; hint: string }[];

/**
 * Applies a -1..1 nudge to a 0..1 song-derived base.
 *
 * Monotonic and closed over [0, 1]: 0 returns the base untouched, +1 reaches exactly
 * 1 and -1 exactly 0, so the sliders can always reach the range's extremes no matter
 * what the song asked for — and can never push a parameter out of bounds.
 */
export function tune(base: number, nudge: number): number {
  const b = Math.min(1, Math.max(0, base));
  return nudge >= 0 ? b + (1 - b) * nudge : b * (1 + nudge);
}

/** Maps a 0..1 value onto an engine's real parameter range. */
export const span = (min: number, max: number, t: number) => min + (max - min) * t;

export type EngineContext = {
  size: number;
  palette: Palette;
  features: AudioFeatures;
  rng: Rng;
  /** Normalised 0..1 float derived from the seed, handy as a shader uniform. */
  seedFloat: number;
  tuning: Tuning;
  /** Resolved index into the engine's `variants` — never -1. */
  variant: number;
};

export type EngineId = 'domainWarp' | 'flowField' | 'reactionDiffusion' | 'metaballs';

export type Engine = {
  id: EngineId;
  name: string;
  blurb: string;
  /**
   * Structurally different modes, not just different parameters — each changes the
   * maths enough to read as a separate technique.
   */
  variants: string[];
  render: (ctx: EngineContext) => Promise<ImageBitmap>;
};

export type DiscCanvas = HTMLCanvasElement | OffscreenCanvas;

export async function toBitmap(canvas: DiscCanvas): Promise<ImageBitmap> {
  return createImageBitmap(canvas as HTMLCanvasElement);
}
