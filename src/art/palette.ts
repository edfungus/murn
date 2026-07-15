/**
 * The signature layer.
 *
 * Everything here is a FIXED RULE. The audio and the seed may only nudge values
 * *within* the bands below — they can never change the structure. That's what makes
 * a shelf of these read as one artist's work:
 *
 *   1. The disc is anchored on the background hue, offset by the chosen HARMONY.
 *      Whichever harmony you pick, the relationship is exact, not eyeballed.
 *   2. Hues always fan out SYMMETRICALLY around that anchor. Never a random scatter.
 *   3. Lightness always lives in [0.42, 0.80] and chroma in [0.10, 0.21] — always
 *      vivid, never muddy, never pastel.
 *   4. There are always exactly 5 colours, ordered dark -> light.
 *   5. The disc always separates from the background in lightness by at least
 *      MIN_L_SEPARATION, so close-hue harmonies stay readable.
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
   * How far the hue fan can open, in degrees, before the harmony scales it. Wide
   * enough that a disc carries several distinct colours (the fan is symmetric, so
   * 175 is a split-complement pair, not a random scatter).
   */
  spread: { min: 45, max: 175 },
  /**
   * The fan never closes below this fraction of the range, no matter how tonal the
   * track. Pure-tone songs would otherwise come out monochrome.
   */
  spreadFloor: 0.35,
  /**
   * Minimum lightness gap between the disc's midpoint and the background. Mono and
   * analogous share the background's hue region, so lightness is the only thing
   * keeping the disc from dissolving into it.
   */
  minLSeparation: 0.17,
} as const;

/**
 * How the disc hue relates to the background. Each is an exact interval on the hue
 * wheel plus how wide the fan is allowed to open — close-hue harmonies need a
 * tighter fan or they wrap round and collide with the background.
 */
export type HarmonyId = 'complement' | 'split' | 'triad' | 'analogous' | 'mono' | 'custom';

export type Harmony = {
  id: HarmonyId;
  name: string;
  blurb: string;
  /** Degrees from the background hue. Ignored when `custom` is set. */
  offset: number;
  /** Multiplier on SIGNATURE.spread. */
  spreadScale: number;
  /**
   * Takes its anchor hue from an explicit colour instead of the background, and
   * skips the key rotation so the picked hue lands exactly where you put it.
   */
  custom?: boolean;
};

export const HARMONIES: Harmony[] = [
  {
    id: 'complement',
    name: 'Complement',
    blurb: 'Opposite the background. Maximum pop.',
    offset: 180,
    spreadScale: 0.5,
  },
  {
    id: 'split',
    name: 'Split',
    blurb: 'Straddles the complement. Pop, but multicoloured.',
    offset: 180,
    spreadScale: 1,
  },
  {
    id: 'triad',
    name: 'Triad',
    blurb: 'A third of the wheel away. Bold but balanced.',
    offset: 120,
    spreadScale: 0.7,
  },
  {
    id: 'analogous',
    name: 'Analogous',
    blurb: 'Neighbouring hues. Calm and supportive.',
    offset: 44,
    spreadScale: 0.42,
  },
  {
    id: 'mono',
    name: 'Mono',
    blurb: "The background's own hue, separated by lightness.",
    offset: 0,
    spreadScale: 0.2,
  },
  {
    id: 'custom',
    name: 'Custom',
    blurb: 'Your hue, exactly. Lightness and saturation still follow the house rules.',
    offset: 0,
    spreadScale: 0.5,
    custom: true,
  },
];

export const HARMONY_BY_ID = Object.fromEntries(HARMONIES.map((h) => [h.id, h])) as Record<
  HarmonyId,
  Harmony
>;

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

export function buildPalette(
  bgHex: string,
  harmonyId: HarmonyId,
  discHex: string,
  features: AudioFeatures,
  rng: Rng,
): Palette {
  const bgRgb = hexToRgb(bgHex);
  const bg = rgbToOklch(bgRgb);
  const harmony = HARMONY_BY_ID[harmonyId] ?? HARMONY_BY_ID.complement;

  // Rule 1: anchor at the harmony's exact interval from the background. The song's
  // key rotates it a little, so two songs on the same background still differ — but
  // only within a fifth of the wheel, so the relationship still reads as intentional.
  //
  // Both draws happen unconditionally, even when Custom ignores them: the rng stream
  // has to stay aligned across harmonies so switching one changes the hue and nothing
  // else about the picture.
  const keyRotation = (features.dominantPitch / 12) * 60 - 30;
  const jitter = rng.range(-8, 8);

  // Custom takes the hue you picked verbatim — no key rotation, no jitter. Nudging
  // a hand-picked colour would defeat the point of picking it. Only the hue is used;
  // rules 2-5 still own the fan, lightness and chroma, so a custom disc still belongs
  // to the same family as the rest.
  const anchorHue = harmony.custom
    ? rgbToOklch(hexToRgb(discHex)).h
    : (bg.h + harmony.offset + keyRotation + jitter + 360) % 360;

  // Rule 2: noisier tracks fan wider; pure tonal tracks stay tighter around the
  // anchor — but never below the floor, so nothing comes out single-hued. The
  // harmony caps it: a wide fan on Mono would wrap into the background's hue.
  const openness =
    SIGNATURE.spreadFloor + (1 - SIGNATURE.spreadFloor) * mix(features.flatness, rng.next(), 0.7);
  const spread =
    (SIGNATURE.spread.min + (SIGNATURE.spread.max - SIGNATURE.spread.min) * clamp01(openness)) *
    harmony.spreadScale;

  // Brighter tracks sit higher in the lightness band; bass-heavy ones sit lower.
  const brightness = mix(features.centroid, 1 - features.bands.low, 0.6);
  const punch = mix(features.rms, features.dynamics, 0.5);

  // Rule 5: guarantee lightness separation from the background. Mono shares the
  // background's hue entirely, so without this the disc would vanish into it.
  const band = separateFromBackground(bg.l);

  const n: number = SIGNATURE.colorCount;
  const colors: Rgb[] = [];

  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1); // 0..1 across the ramp

    // Rule 2: symmetric fan, -spread/2 .. +spread/2.
    const hue = anchorHue + (t - 0.5) * spread + rng.range(-4, 4);

    // Rule 3: lightness always climbs across the ramp, inside the band.
    const lightBias = 0.15 + brightness * 0.35;
    const l = lerp(band.min, band.max, clamp01(t * (0.7 + lightBias) + rng.range(-0.06, 0.06)));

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

/**
 * Slides the fixed lightness band away from the background until the disc's midpoint
 * clears it by `minLSeparation`, keeping the band's width intact. Without this, a
 * mid-lightness background under the Mono harmony gives a disc you can barely see.
 */
function separateFromBackground(bgL: number): { min: number; max: number } {
  const { min, max } = SIGNATURE.lightness;
  const width = max - min;
  const mid = (min + max) / 2;
  const gap = mid - bgL;

  if (Math.abs(gap) >= SIGNATURE.minLSeparation) return { min, max };

  // Push whichever way there's more headroom, so we don't shove the band off 0 or 1.
  const dir = bgL > 0.5 ? -1 : 1;
  const targetMid = bgL + dir * SIGNATURE.minLSeparation;
  const clampedMid = Math.min(1 - width / 2, Math.max(width / 2, targetMid));
  return { min: clampedMid - width / 2, max: clampedMid + width / 2 };
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const mix = (a: number, b: number, w: number) => a * w + b * (1 - w);
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
