/**
 * Domain warping — fbm(p + fbm(p + fbm(p))).
 *
 * Inigo Quilez's technique (https://iquilezles.org/articles/warp/). Feeding noise
 * back through itself as a coordinate offset produces the smoky, marbled, liquid
 * look that plain fbm never gets to. This is the closest engine to the reference.
 */

import { bindQuad, compile, createGl, drawQuad, setUniforms } from '../gl.ts';
import { HEADER, NOISE, PALETTE } from '../glsl.ts';
import { paletteToFloats } from '../palette.ts';
import { toBitmap, type Engine, type EngineContext } from '../types.ts';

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

  // Three chained layers: q warps r, r warps the final lookup.
  vec2 q = vec2(
    fbm(p + vec2(0.0, 0.0), oct, 2.0, uGain),
    fbm(p + vec2(5.2, 1.3), oct, 2.0, uGain)
  );
  vec2 r = vec2(
    fbm(p + uWarp * q + vec2(1.7, 9.2), oct, 2.0, uGain),
    fbm(p + uWarp * q + vec2(8.3, 2.8), oct, 2.0, uGain)
  );
  float f = fbm(p + uWarp * r, oct, 2.0, uGain);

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

  async render({ size, palette, features, rng, seedFloat }: EngineContext) {
    const { gl, canvas } = createGl(size);
    const prog = compile(gl, FRAG);
    gl.useProgram(prog);
    bindQuad(gl, prog);

    // Brighter songs get finer detail; bassy songs get broad slow shapes.
    const scale = 1.4 + features.centroid * 3.2 + rng.range(-0.3, 0.3);
    // Noisy/dynamic tracks warp harder, so they come out more turbulent.
    const warp = 2.0 + features.flatness * 3.5 + features.dynamics * 2.0 + rng.range(-0.5, 0.8);

    setUniforms(gl, prog, {
      uSeed: seedFloat,
      uScale: scale,
      uWarp: warp,
      uSwirl: rng.range(-3.5, 3.5) * (0.4 + features.rms),
      uOctaves: rng.int(4, 6),
      uGain: 0.45 + features.bands.high * 0.25 + rng.range(-0.04, 0.04),
      uContrast: 1.0 + features.dynamics * 0.9,
      uGrain: 0.035,
      uPalette: paletteToFloats(palette),
    });

    gl.viewport(0, 0, size, size);
    drawQuad(gl);
    return toBitmap(canvas);
  },
};
