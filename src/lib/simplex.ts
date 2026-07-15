/**
 * Seeded 2D simplex noise. Used by the flow-field engine on the CPU; the GPU
 * engines carry their own GLSL copy in art/glsl.ts.
 *
 * Standard Gustavson/Ashima construction, with the permutation table shuffled
 * from our own PRNG so a seed fully determines the field.
 */

import { makeRng } from './rng.ts';

const F2 = 0.5 * (Math.sqrt(3) - 1);
const G2 = (3 - Math.sqrt(3)) / 6;

const GRAD = [
  [1, 1],
  [-1, 1],
  [1, -1],
  [-1, -1],
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export class Simplex {
  private readonly perm = new Uint8Array(512);
  private readonly permMod8 = new Uint8Array(512);

  constructor(seed: number) {
    const rng = makeRng(seed);
    const p = new Uint8Array(256);
    for (let i = 0; i < 256; i++) p[i] = i;
    for (let i = 255; i > 0; i--) {
      const j = rng.int(0, i);
      [p[i], p[j]] = [p[j], p[i]];
    }
    for (let i = 0; i < 512; i++) {
      this.perm[i] = p[i & 255];
      this.permMod8[i] = this.perm[i] % 8;
    }
  }

  /** Noise value in roughly [-1, 1]. */
  noise2(xin: number, yin: number): number {
    const s = (xin + yin) * F2;
    const i = Math.floor(xin + s);
    const j = Math.floor(yin + s);
    const t = (i + j) * G2;

    const x0 = xin - (i - t);
    const y0 = yin - (j - t);

    const [i1, j1] = x0 > y0 ? [1, 0] : [0, 1];

    const x1 = x0 - i1 + G2;
    const y1 = y0 - j1 + G2;
    const x2 = x0 - 1 + 2 * G2;
    const y2 = y0 - 1 + 2 * G2;

    const ii = i & 255;
    const jj = j & 255;

    let n = 0;
    n += this.corner(x0, y0, this.permMod8[ii + this.perm[jj]]);
    n += this.corner(x1, y1, this.permMod8[ii + i1 + this.perm[jj + j1]]);
    n += this.corner(x2, y2, this.permMod8[ii + 1 + this.perm[jj + 1]]);
    return 70 * n;
  }

  private corner(x: number, y: number, gi: number): number {
    let t = 0.5 - x * x - y * y;
    if (t < 0) return 0;
    t *= t;
    const g = GRAD[gi];
    return t * t * (g[0] * x + g[1] * y);
  }

  /** Fractal Brownian motion — layered noise, the basis of every organic texture here. */
  fbm(x: number, y: number, octaves = 4, lacunarity = 2, gain = 0.5): number {
    let sum = 0;
    let amp = 1;
    let freq = 1;
    let norm = 0;
    for (let i = 0; i < octaves; i++) {
      sum += amp * this.noise2(x * freq, y * freq);
      norm += amp;
      amp *= gain;
      freq *= lacunarity;
    }
    return sum / norm;
  }
}
