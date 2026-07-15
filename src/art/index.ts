import { featureDigest, type AudioFeatures } from '../audio/analyze.ts';
import { hashString, makeRng, mixSeed } from '../lib/rng.ts';
import { buildPalette, type Palette } from './palette.ts';
import { domainWarp } from './engines/domainWarp.ts';
import { flowField } from './engines/flowField.ts';
import { metaballs } from './engines/metaballs.ts';
import { reactionDiffusion } from './engines/reactionDiffusion.ts';
import type { Engine, EngineId } from './types.ts';

export const ENGINES: Engine[] = [domainWarp, metaballs, flowField, reactionDiffusion];
export const ENGINE_BY_ID = Object.fromEntries(ENGINES.map((e) => [e.id, e])) as Record<
  EngineId,
  Engine
>;

export const DISC_SIZE = 1024;

/**
 * The fingerprint: title + background + the song's own acoustics, hashed together.
 *
 * Two different songs can't collide unless they're acoustically identical AND share
 * a title AND a background. The same song always regenerates identically. `reseed`
 * is the one thing the user turns to walk to a different outcome for the same song.
 */
export function fingerprintSeed(
  title: string,
  bgHex: string,
  features: AudioFeatures,
  reseed: number,
): number {
  const identity = hashString(`${title.trim().toLowerCase()}|${bgHex.toLowerCase()}`);
  return mixSeed(mixSeed(identity, featureDigest(features)), reseed >>> 0);
}

export type ArtRequest = {
  engineId: EngineId;
  title: string;
  bgHex: string;
  features: AudioFeatures;
  reseed: number;
  size?: number;
};

export type ArtResult = {
  bitmap: ImageBitmap;
  palette: Palette;
  seed: number;
};

export async function generateArt({
  engineId,
  title,
  bgHex,
  features,
  reseed,
  size = DISC_SIZE,
}: ArtRequest): Promise<ArtResult> {
  const seed = fingerprintSeed(title, bgHex, features, reseed);

  // Palette and engine draw from separate streams so that switching engines keeps
  // the colours identical — you're comparing techniques, not two random pictures.
  const palette = buildPalette(bgHex, features, makeRng(seed));
  const rng = makeRng(mixSeed(seed, hashString(engineId)));

  const engine = ENGINE_BY_ID[engineId];
  if (!engine) throw new Error(`Unknown engine: ${engineId}`);

  const bitmap = await engine.render({
    size,
    palette,
    features,
    rng,
    seedFloat: (seed % 100000) / 1000,
  });

  return { bitmap, palette, seed };
}

export type { Engine, EngineId } from './types.ts';
export type { Palette } from './palette.ts';
