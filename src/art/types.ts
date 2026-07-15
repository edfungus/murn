import type { AudioFeatures } from '../audio/analyze.ts';
import type { Rng } from '../lib/rng.ts';
import type { Palette } from './palette.ts';

export type EngineContext = {
  size: number;
  palette: Palette;
  features: AudioFeatures;
  rng: Rng;
  /** Normalised 0..1 float derived from the seed, handy as a shader uniform. */
  seedFloat: number;
};

export type EngineId = 'domainWarp' | 'flowField' | 'reactionDiffusion' | 'metaballs';

export type Engine = {
  id: EngineId;
  name: string;
  blurb: string;
  render: (ctx: EngineContext) => Promise<ImageBitmap>;
};

export type DiscCanvas = HTMLCanvasElement | OffscreenCanvas;

export async function toBitmap(canvas: DiscCanvas): Promise<ImageBitmap> {
  return createImageBitmap(canvas as HTMLCanvasElement);
}
