/**
 * Gray-Scott reaction-diffusion — two chemicals, one feeding, one killing.
 *
 * Coral, leopard spots, fingerprint whorls. The most genuinely organic engine
 * because nothing here is drawn: the pattern is the settled state of a simulation
 * run for a couple thousand steps.
 *
 * The feed/kill pair is everything. Most of the (f, k) plane produces a dead grey
 * field, so we choose from curated presets that are known to live, and jitter only
 * slightly within each. See http://mrob.com/pub/comp/xmorphia/
 */

import { bindQuad, compile, createGl, createPingPong, drawQuad, setUniforms } from '../gl.ts';
import { HEADER, NOISE, PALETTE } from '../glsl.ts';
import { paletteToFloats } from '../palette.ts';
import { span, toBitmap, tune, type Engine, type EngineContext } from '../types.ts';

const SIM_SIZE = 640;

type Preset = { name: string; f: number; k: number; jitter: number };

/**
 * Each of these is a distinct, verified-alive corner of the (f, k) plane, and each
 * grows a completely different pattern — so these double as the engine's variants.
 */
const PRESETS: Preset[] = [
  { name: 'Coral', f: 0.0545, k: 0.062, jitter: 0.0012 },
  { name: 'Mitosis', f: 0.0367, k: 0.0649, jitter: 0.0008 },
  { name: 'Fingerprint', f: 0.037, k: 0.06, jitter: 0.001 },
  { name: 'Worms', f: 0.058, k: 0.065, jitter: 0.0012 },
  { name: 'Holes', f: 0.039, k: 0.058, jitter: 0.0008 },
  { name: 'Spots', f: 0.035, k: 0.065, jitter: 0.0008 },
  { name: 'Maze', f: 0.029, k: 0.057, jitter: 0.001 },
];

const SIM_FRAG = `${HEADER}
uniform sampler2D uState;
uniform vec2 uTexel;
uniform float uFeed;
uniform float uKill;
uniform float uDa;
uniform float uDb;

// Standard 3x3 discrete laplacian: corners 0.05, edges 0.2, centre -1.
vec2 laplacian(vec2 uv) {
  vec2 sum = texture(uState, uv).xy * -1.0;
  sum += texture(uState, uv + vec2(-uTexel.x, 0.0)).xy * 0.2;
  sum += texture(uState, uv + vec2( uTexel.x, 0.0)).xy * 0.2;
  sum += texture(uState, uv + vec2(0.0, -uTexel.y)).xy * 0.2;
  sum += texture(uState, uv + vec2(0.0,  uTexel.y)).xy * 0.2;
  sum += texture(uState, uv + vec2(-uTexel.x, -uTexel.y)).xy * 0.05;
  sum += texture(uState, uv + vec2( uTexel.x, -uTexel.y)).xy * 0.05;
  sum += texture(uState, uv + vec2(-uTexel.x,  uTexel.y)).xy * 0.05;
  sum += texture(uState, uv + vec2( uTexel.x,  uTexel.y)).xy * 0.05;
  return sum;
}

void main() {
  vec2 c = texture(uState, vUv).xy;
  vec2 l = laplacian(vUv);
  float A = c.x;
  float B = c.y;
  float reaction = A * B * B;

  float nA = A + (uDa * l.x - reaction + uFeed * (1.0 - A));
  float nB = B + (uDb * l.y + reaction - (uKill + uFeed) * B);

  fragColor = vec4(clamp(nA, 0.0, 1.0), clamp(nB, 0.0, 1.0), 0.0, 1.0);
}`;

const COLOR_FRAG = `${HEADER}
${NOISE}
${PALETTE}

uniform sampler2D uState;
uniform vec2 uTexel;
uniform float uSeed;
uniform float uWarp;
uniform float uGrain;
uniform float uSwirl;
uniform float uEdge;

// The sim runs below output resolution, so soften on the way up. NEAREST texels
// would otherwise show as visible stair-stepping on the pattern edges.
float sampleB(vec2 uv) {
  float b = texture(uState, uv).y * 0.4;
  b += texture(uState, uv + vec2(uTexel.x, 0.0)).y * 0.15;
  b += texture(uState, uv - vec2(uTexel.x, 0.0)).y * 0.15;
  b += texture(uState, uv + vec2(0.0, uTexel.y)).y * 0.15;
  b += texture(uState, uv - vec2(0.0, uTexel.y)).y * 0.15;
  return b;
}

void main() {
  vec2 uv = vUv;
  vec2 centered = uv - 0.5;
  float radius = length(centered);
  float angle = uSwirl * radius * radius;
  float s = sin(angle), c = cos(angle);
  vec2 look = mat2(c, -s, s, c) * centered + 0.5;

  // Warp the lookup so the pattern flows rather than sitting on a grid.
  look += vec2(
    fbm(uv * 3.0 + uSeed, 3, 2.0, 0.5),
    fbm(uv * 3.0 + uSeed + 4.1, 3, 2.0, 0.5)
  ) * uWarp;

  float b = sampleB(clamp(look, 0.0, 1.0));

  // B settles roughly in 0..0.4; stretch that onto the full palette ramp.
  float t = smoothstep(0.02, 0.34, b);
  vec3 col = paletteAt(t);

  // Edge lighting along the chemical boundaries gives the pattern relief.
  float dx = sampleB(clamp(look + vec2(uTexel.x * 2.0, 0.0), 0.0, 1.0)) - b;
  float dy = sampleB(clamp(look + vec2(0.0, uTexel.y * 2.0), 0.0, 1.0)) - b;
  float edge = clamp(length(vec2(dx, dy)) * uEdge, 0.0, 1.0);
  col += edge * 0.22;

  fragColor = vec4(finish(col, uv, uSeed, uGrain), 1.0);
}`;

export const reactionDiffusion: Engine = {
  id: 'reactionDiffusion',
  name: 'Reaction-diffusion',
  blurb: 'Coral, spots and whorls, grown by a chemical simulation. Slowest, most organic.',
  variants: PRESETS.map((p) => p.name),

  async render({ size, palette, features, rng, seedFloat, tuning, variant }: EngineContext) {
    const { gl, canvas } = createGl(size);

    const detail = tune(features.centroid * 0.6 + rng.range(0, 0.25), tuning.detail);
    const density = tune(0.3 + features.rms * 0.4 + rng.range(0, 0.25), tuning.complexity);
    const turb = tune(features.flatness * 0.5 + rng.range(0, 0.25), tuning.turbulence);
    const contrast = tune(0.45 + rng.range(0, 0.25), tuning.contrast);

    // Fewer steps leave the pattern mid-growth (wispy, unresolved); more let it
    // settle fully. A real structural difference, not just a parameter.
    const steps = Math.round(span(700, 3600, density));

    // Seed the simulation: A saturated everywhere, B injected in a few blobs.
    // Where those blobs land determines the whole final pattern.
    const seedData = new Float32Array(SIM_SIZE * SIM_SIZE * 4);
    for (let i = 0; i < SIM_SIZE * SIM_SIZE; i++) {
      seedData[i * 4] = 1;
      seedData[i * 4 + 3] = 1;
    }
    const blobCount = Math.round(span(3, 40, density));
    for (let n = 0; n < blobCount; n++) {
      const cx = rng.range(SIM_SIZE * 0.15, SIM_SIZE * 0.85);
      const cy = rng.range(SIM_SIZE * 0.15, SIM_SIZE * 0.85);
      const r = span(4, 30, 1 - detail) * rng.range(0.6, 1.4);
      for (let y = Math.max(0, cy - r); y < Math.min(SIM_SIZE, cy + r); y++) {
        for (let x = Math.max(0, cx - r); x < Math.min(SIM_SIZE, cx + r); x++) {
          if (Math.hypot(x - cx, y - cy) > r) continue;
          const idx = (Math.floor(y) * SIM_SIZE + Math.floor(x)) * 4;
          seedData[idx] = 0.5;
          seedData[idx + 1] = 0.94 + rng.range(0, 0.06);
        }
      }
    }

    const pp = createPingPong(gl, SIM_SIZE, seedData);
    const simProg = compile(gl, SIM_FRAG);
    const colorProg = compile(gl, COLOR_FRAG);

    gl.useProgram(simProg);
    bindQuad(gl, simProg);

    const preset = PRESETS[variant] ?? PRESETS[0];

    setUniforms(gl, simProg, {
      uTexel: [1 / SIM_SIZE, 1 / SIM_SIZE],
      uFeed: preset.f + rng.range(-preset.jitter, preset.jitter),
      uKill: preset.k + rng.range(-preset.jitter, preset.jitter),
      uDa: 1.0,
      // Db sets the pattern's scale: lower means finer, tighter structure.
      uDb: span(0.24, 0.48, 1 - detail) + rng.range(-0.015, 0.015),
    });
    gl.uniform1i(gl.getUniformLocation(simProg, 'uState'), 0);
    gl.activeTexture(gl.TEXTURE0);
    gl.viewport(0, 0, SIM_SIZE, SIM_SIZE);

    for (let step = 0; step < steps; step++) {
      gl.bindTexture(gl.TEXTURE_2D, pp.textures[pp.current]);
      gl.bindFramebuffer(gl.FRAMEBUFFER, pp.framebuffers[1 - pp.current]);
      drawQuad(gl);
      pp.swap();

      // Yield occasionally so a long sim doesn't lock the tab.
      if (step % 600 === 599) await new Promise((r) => setTimeout(r, 0));
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(colorProg);
    bindQuad(gl, colorProg);
    gl.uniform1i(gl.getUniformLocation(colorProg, 'uState'), 0);
    gl.bindTexture(gl.TEXTURE_2D, pp.textures[pp.current]);

    setUniforms(gl, colorProg, {
      uTexel: [1 / SIM_SIZE, 1 / SIM_SIZE],
      uSeed: seedFloat,
      uWarp: span(0.004, 0.14, turb),
      uSwirl: rng.range(-3, 3),
      uEdge: span(4, 26, contrast),
      uGrain: 0.03,
      uPalette: paletteToFloats(palette),
    });

    gl.viewport(0, 0, size, size);
    drawQuad(gl);
    return toBitmap(canvas);
  },
};
