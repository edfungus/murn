/**
 * Metaballs — overlapping gaussian blobs blended into a single soft field.
 *
 * The cleanest, most "album cover" of the four. A noise warp on the sample
 * coordinate keeps the blobs from looking like the perfect circles they are.
 *
 * The variants reinterpret the same field rather than moving the blobs: as solid
 * colour, as contour rings, as a metallic ripple, or inverted into voids.
 */

import { bindQuad, compile, createGl, drawQuad, setUniforms } from '../gl.ts';
import { HEADER, NOISE, PALETTE } from '../glsl.ts';
import { paletteToFloats } from '../palette.ts';
import { span, toBitmap, tune, type Engine, type EngineContext } from '../types.ts';

const MAX_BLOBS = 40;

const FRAG = `${HEADER}
${NOISE}
${PALETTE}

// xy = centre, z = radius, w = palette position
uniform vec4 uBlobs[${MAX_BLOBS}];
uniform float uBlobCount;
uniform float uSeed;
uniform float uWarp;
uniform float uWarpScale;
uniform float uFalloff;
uniform float uGrain;
uniform float uVariant;
uniform float uRings;

void main() {
  vec2 uv = vUv;

  // Warping the lookup instead of the blobs themselves means every blob is
  // distorted coherently, like they're all suspended in the same moving fluid.
  vec2 p = uv + vec2(
    fbm(uv * uWarpScale + uSeed, 4, 2.0, 0.5),
    fbm(uv * uWarpScale + uSeed + 7.3, 4, 2.0, 0.5)
  ) * uWarp;

  float total = 0.0;
  float colorAcc = 0.0;
  int count = int(uBlobCount);

  for (int i = 0; i < ${MAX_BLOBS}; i++) {
    if (i >= count) break;
    vec4 b = uBlobs[i];
    float d = distance(p, b.xy);
    // Gaussian falloff: no hard edge anywhere, which is the whole point.
    float w = exp(-(d * d) / (b.z * b.z * uFalloff));
    total += w;
    colorAcc += w * b.w;
  }

  float t = total > 0.0001 ? colorAcc / total : 0.5;
  int v = int(uVariant);

  //  0 solid    — colour straight from the blended field
  //  1 contour  — the field sliced into topographic rings
  //  2 ripple   — sinusoidal banding, oil-on-water
  //  3 voids    — inverted, so the blobs read as holes
  if (v == 1) {
    float bands = fract(total * uRings);
    float edge = smoothstep(0.0, 0.08, bands) * smoothstep(1.0, 0.92, bands);
    t = mix(t, fract(total * uRings), 0.65);
    t = clamp(t * 0.8 + edge * 0.2, 0.0, 1.0);
  } else if (v == 2) {
    t = clamp(0.5 + 0.5 * sin(total * uRings * 3.14159 + t * 6.28318), 0.0, 1.0);
  } else if (v == 3) {
    t = clamp(1.0 - t, 0.0, 1.0);
    total = max(0.0, 2.2 - total);
  }

  vec3 col = paletteAt(t);

  // Sink the empty regions toward the darkest palette stop so the blobs read as
  // floating in something rather than pasted on.
  vec3 deep = uPalette[0] * 0.55;
  col = mix(deep, col, smoothstep(0.05, 0.75, total));

  // A touch of bloom where blobs pile up.
  col += smoothstep(1.6, 3.2, total) * 0.16;

  fragColor = vec4(finish(col, uv, uSeed, uGrain), 1.0);
}`;

export const metaballs: Engine = {
  id: 'metaballs',
  name: 'Metaballs',
  blurb: 'Soft lava-lamp blobs. The cleanest and most album-cover of the set.',
  variants: ['Solid', 'Contour', 'Ripple', 'Voids'],

  async render({ size, palette, features, rng, seedFloat, tuning, variant }: EngineContext) {
    const { gl, canvas } = createGl(size);
    const prog = compile(gl, FRAG);
    gl.useProgram(prog);
    bindQuad(gl, prog);

    // Busier songs get more, smaller blobs; sparse songs get a few big ones.
    const density = tune(
      features.rms * 0.35 + features.bands.mid * 0.35 + rng.range(0, 0.25),
      tuning.complexity,
    );
    const detail = tune(features.centroid * 0.6 + rng.range(0, 0.3), tuning.detail);
    const turb = tune(features.flatness * 0.6 + rng.range(0, 0.25), tuning.turbulence);
    const contrast = tune(0.4 + rng.range(0, 0.3), tuning.contrast);

    const count = Math.round(span(3, MAX_BLOBS, density));
    // Radius shrinks as count grows, so density changes coverage rather than
    // turning the disc into a solid slab.
    const radiusScale = span(1.35, 0.42, density);

    const blobs = new Float32Array(MAX_BLOBS * 4);
    for (let i = 0; i < count; i++) {
      // Bias toward the middle — blobs at the very edge get clipped by the disc mask.
      const angle = rng.range(0, Math.PI * 2);
      const dist = Math.sqrt(rng.next()) * 0.42;
      blobs[i * 4] = 0.5 + Math.cos(angle) * dist;
      blobs[i * 4 + 1] = 0.5 + Math.sin(angle) * dist;
      blobs[i * 4 + 2] = rng.range(0.08, 0.3) * radiusScale;
      // Chroma decides which palette stops actually show up, so the song's key
      // is visible in which colours dominate.
      blobs[i * 4 + 3] = clamp01(
        features.chroma[(features.dominantPitch + i * 5) % 12] * 0.7 + rng.range(0, 0.45),
      );
    }

    gl.uniform4fv(gl.getUniformLocation(prog, 'uBlobs'), blobs);
    setUniforms(gl, prog, {
      uBlobCount: count,
      uSeed: seedFloat,
      uWarp: span(0.02, 0.4, turb),
      uWarpScale: span(1.0, 7.0, detail),
      uFalloff: span(0.3, 1.4, 1 - contrast),
      uRings: span(1.5, 9.0, detail),
      uVariant: variant,
      uGrain: 0.03,
      uPalette: paletteToFloats(palette),
    });

    gl.viewport(0, 0, size, size);
    drawQuad(gl);
    return toBitmap(canvas);
  },
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
