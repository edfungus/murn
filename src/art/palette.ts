/**
 * The signature layer.
 *
 * Everything here is a FIXED RULE. The audio and the seed may only nudge values
 * *within* the bands below — they can never change the structure. That's what makes
 * a shelf of these read as one artist's work:
 *
 *   1. The disc is always anchored on the BACKGROUND'S COMPLEMENT. The disc always
 *      pops off the background by the same amount, every time.
 *   2. Hues always fan out SYMMETRICALLY around that anchor. Never a random scatter.
 *   3. Lightness always lives in [0.42, 0.80] and chroma in [0.10, 0.21] — always
 *      vivid, never muddy, never pastel.
 *   4. There are always exactly 5 colours, ordered dark -> light.
 *
 * Change these numbers and you change your house style across every song at once.
 */

import { hexToRgb, luminance, oklchToRgbClamped, rgbToHex, rgbToOklch, type Oklch, type Rgb } from '../lib/color.ts';
import type { AudioFeatures } from '../audio/analyze.ts';
import type { Rng } from '../lib/rng.ts';

export const SIGNATURE = {
  colorCount: 5,
  lightness: { min: 0.42, max: 0.8 },
  chroma: { min: 0.1, max: 0.21 },
  /**
   * How far the hue fan can open, in degrees. Wide enough that a disc carries
   * several distinct colours (the fan is symmetric, so 170 is a split-complement
   * pair, not a random scatter) — a narrow fan reads as one flat hue.
   */
  spread: { min: 45, max: 175 },
  /**
   * The fan never closes below this fraction of the range, no matter how tonal the
   * track. Pure-tone songs would otherwise come out monochrome.
   */
  spreadFloor: 0.35,
  /** The disc anchor is always this far from the background hue. */
  complementOffset: 180,
} as const;

export type Palette = {
  colors: Rgb[];
  hexes: string[];
  /** Text colour that stays legible on the background. */
  ink: string;
  /** Whether the background is dark (drives ink choice). */
  darkBg: boolean;
  anchorHue: number;
  spread: number;
};

export function buildPalette(bgHex: string, features: AudioFeatures, rng: Rng): Palette {
  const bgRgb = hexToRgb(bgHex);
  const bg = rgbToOklch(bgRgb);

  // Rule 1: anchor on the complement. The song's key rotates it a little, so two
  // songs on the same background still differ — but only within a fifth of the wheel.
  const keyRotation = (features.dominantPitch / 12) * 60 - 30;
  const anchorHue = (bg.h + SIGNATURE.complementOffset + keyRotation + rng.range(-8, 8) + 360) % 360;

  // Rule 2: noisier tracks fan wider; pure tonal tracks stay tighter around the
  // anchor — but never below the floor, so nothing comes out single-hued.
  const openness =
    SIGNATURE.spreadFloor + (1 - SIGNATURE.spreadFloor) * mix(features.flatness, rng.next(), 0.7);
  const spread =
    SIGNATURE.spread.min + (SIGNATURE.spread.max - SIGNATURE.spread.min) * clamp01(openness);

  // Brighter tracks sit higher in the lightness band; bass-heavy ones sit lower.
  const brightness = mix(features.centroid, 1 - features.bands.low, 0.6);
  const punch = mix(features.rms, features.dynamics, 0.5);

  const n: number = SIGNATURE.colorCount;
  const colors: Rgb[] = [];

  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1); // 0..1 across the ramp

    // Rule 2: symmetric fan, -spread/2 .. +spread/2.
    const hue = anchorHue + (t - 0.5) * spread + rng.range(-4, 4);

    // Rule 3: lightness always climbs across the ramp, inside the fixed band.
    const lightBias = 0.15 + brightness * 0.35;
    const l = lerp(
      SIGNATURE.lightness.min,
      SIGNATURE.lightness.max,
      clamp01(t * (0.7 + lightBias) + rng.range(-0.06, 0.06)),
    );

    // Rule 3: chroma peaks in the middle of the ramp so the extremes don't clip
    // to grey. Punchy tracks push the whole curve up.
    const chromaCurve = 1 - Math.abs(t - 0.5) * 0.8;
    const c = lerp(
      SIGNATURE.chroma.min,
      SIGNATURE.chroma.max,
      clamp01(chromaCurve * (0.55 + punch * 0.45) + rng.range(-0.05, 0.05)),
    );

    colors.push(oklchToRgbClamped({ l, c, h: (hue + 360) % 360 } satisfies Oklch));
  }

  // Rule 4: always ordered dark -> light, so engines can rely on index 0 being the
  // shadow and index n-1 being the highlight.
  colors.sort((a, b) => rgbToOklch(a).l - rgbToOklch(b).l);

  const darkBg = luminance(bgRgb) < 0.35;
  return {
    colors,
    hexes: colors.map(rgbToHex),
    ink: darkBg ? '#ffffff' : '#0a0a0a',
    darkBg,
    anchorHue,
    spread,
  };
}

/** Flattens the palette into the vec3 array the shaders expect. */
export function paletteToFloats(palette: Palette): Float32Array {
  const out = new Float32Array(palette.colors.length * 3);
  palette.colors.forEach((c, i) => {
    out[i * 3] = c.r;
    out[i * 3 + 1] = c.g;
    out[i * 3 + 2] = c.b;
  });
  return out;
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: number, b: number, w: number) => a * w + b * (1 - w);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
