/**
 * Domain warping — fbm(p + fbm(p + fbm(p))).
 *
 * Inigo Quilez's technique (https://iquilezles.org/articles/warp/). Feeding noise
 * back through itself as a coordinate offset produces the smoky, marbled, liquid
 * look that plain fbm never gets to. This is the closest engine to the reference.
 *
 * The variants change how the noise is folded before it's warped, which alters the
 * character far more than any parameter can: smooth billows vs sharp veins vs
 * cellular clumps.
 */

import { bindQuad, compile, createGl, drawQuad, setUniforms } from '../gl.ts';
import { HEADER, NOISE, PALETTE } from '../glsl.ts';
import { paletteToFloats } from '../palette.ts';
import { span, toBitmap, tune, type Engine, type EngineContext } from '../types.ts';

const FRAG = `${HEADER}
${NOISE}
${PALETTE}

uniform float uSeed;
uniform float uScale;
uniform float uWarp;
uniform float uSwirl;
uniform float uOctaves;
uniform float uGain;
uniform float uContrast;
uniform float uGrain;
uniform float uVariant;
uniform float uLayers;

// Each variant reshapes the basic noise before it gets warped.
//   0 smooth   — plain fbm, soft billows
//   1 ridged   — 1-|n|, sharp veins and creases
//   2 folded   — |n|, wispy smoke with dark seams
//   3 cellular — quantised into terraced bands
float shaped(vec2 p, int oct, float gain) {
  int v = int(uVariant);
  if (v == 1) {
    float sum = 0.0, amp = 1.0, norm = 0.0;
    vec2 q = p;
    for (int i = 0; i < 8; i++) {
      if (i >= oct) break;
      sum += amp * (1.0 - abs(snoise(q)));
      norm += amp;
      amp *= gain;
      q *= 2.0;
    }
    return (sum / norm) * 2.0 - 1.0;
  }
  if (v == 2) return abs(fbm(p, oct, 2.0, gain)) * 2.0 - 1.0;
  if (v == 3) {
    float n = fbm(p, oct, 2.0, gain);
    return floor(n * 5.0) / 5.0; // terracing
  }
  return fbm(p, oct, 2.0, gain);
}

void main() {
  vec2 uv = vUv;
  vec2 centered = uv - 0.5;

  // Rotate harder toward the rim. The texture then reads as something that has
  // been spun, which sells the record illusion once it actually turns.
  float radius = length(centered);
  float angle = uSwirl * radius * radius;
  float s = sin(angle), c = cos(angle);
  centered = mat2(c, -s, s, c) * centered;

  vec2 p = centered * uScale + uSeed * 13.7;
  int oct = int(uOctaves);

  // Chained warp layers: q warps r, r warps the final lookup. More layers means a
  // more dissolved, liquid result.
  vec2 q = vec2(
    shaped(p + vec2(0.0, 0.0), oct, uGain),
    shaped(p + vec2(5.2, 1.3), oct, uGain)
  );
  vec2 r = q;
  if (uLayers > 1.5) {
    r = vec2(
      shaped(p + uWarp * q + vec2(1.7, 9.2), oct, uGain),
      shaped(p + uWarp * q + vec2(8.3, 2.8), oct, uGain)
    );
  }
  if (uLayers > 2.5) {
    r = vec2(
      shaped(p + uWarp * r + vec2(3.1, 4.4), oct, uGain),
      shaped(p + uWarp * r + vec2(6.7, 1.9), oct, uGain)
    );
  }
  float f = shaped(p + uWarp * r, oct, uGain);

  float t = clamp((f * 0.5 + 0.5 - 0.5) * uContrast + 0.5, 0.0, 1.0);
  vec3 col = paletteAt(t);

  // Blend in colour keyed off the intermediate warp fields. This is what turns a
  // single gradient ramp into something that looks mixed rather than mapped.
  col = mix(col, paletteAt(clamp(length(q) * 0.7, 0.0, 1.0)), 0.35);
  col = mix(col, paletteAt(clamp(r.x * 0.5 + 0.5, 0.0, 1.0)), 0.25);

  // Lift the ridges so the marbling has some depth.
  float sheen = smoothstep(0.35, 0.75, length(r));
  col += sheen * 0.10;

  fragColor = vec4(finish(col, uv, uSeed, uGrain), 1.0);
}`;

export const domainWarp: Engine = {
  id: 'domainWarp',
  name: 'Domain warp',
  blurb: 'Smoky marbled fields. Noise fed through itself — the most liquid of the four.',
  variants: ['Smooth', 'Ridged', 'Folded', 'Terraced'],

  async render({ size, palette, features, rng, seedFloat, tuning, variant }: EngineContext) {
    const { gl, canvas } = createGl(size);
    const prog = compile(gl, FRAG);
    gl.useProgram(prog);
    bindQuad(gl, prog);

    // Brighter songs get finer detail; bassy songs get broad slow shapes.
    const detail = tune(features.centroid * 0.75 + rng.range(0, 0.2), tuning.detail);
    // Noisy/dynamic tracks warp harder, so they come out more turbulent.
    const turb = tune(
      features.flatness * 0.5 + features.dynamics * 0.3 + rng.range(0, 0.2),
      tuning.turbulence,
    );
    const complexity = tune(0.3 + features.bands.high * 0.4 + rng.range(0, 0.3), tuning.complexity);
    const contrast = tune(0.35 + features.dynamics * 0.4 + rng.range(0, 0.2), tuning.contrast);

    setUniforms(gl, prog, {
      uSeed: seedFloat,
      uScale: span(1.1, 7.0, detail),
      uWarp: span(0.8, 8.0, turb),
      uSwirl: rng.range(-4, 4) * (0.4 + features.rms),
      uOctaves: Math.round(span(2, 7, complexity)),
      uGain: span(0.35, 0.62, complexity),
      uContrast: span(0.7, 2.6, contrast),
      // More warp layers dissolve the structure further; picked from the seed so
      // reseeding restructures rather than only re-jittering.
      uLayers: rng.int(1, 3),
      uVariant: variant,
      uGrain: 0.035,
      uPalette: paletteToFloats(palette),
    });

    gl.viewport(0, 0, size, size);
    drawQuad(gl);
    return toBitmap(canvas);
  },
};
