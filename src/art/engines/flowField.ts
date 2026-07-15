/**
 * Flow field — thousands of particles drifting along an invisible noise-driven
 * vector field, each leaving a faint trail.
 *
 * Done on a 2D canvas rather than the GPU: the look depends on thousands of
 * low-alpha strokes accumulating on top of each other, which is exactly what
 * canvas compositing does for free.
 */

import { Simplex } from '../../lib/simplex.ts';
import { rgbToHex } from '../../lib/color.ts';
import { toBitmap, type Engine, type EngineContext } from '../types.ts';

type Particle = { x: number; y: number; color: string; width: number; life: number };

export const flowField: Engine = {
  id: 'flowField',
  name: 'Flow field',
  blurb: 'Streaming particle trails. Reads like brushed paint or combed fur.',

  async render({ size, palette, features, rng, seedFloat }: EngineContext) {
    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(size, size)
        : Object.assign(document.createElement('canvas'), { width: size, height: size });
    const ctx = (canvas as HTMLCanvasElement).getContext('2d', {
      willReadFrequently: false,
    }) as CanvasRenderingContext2D;

    // Ground the canvas in the darkest palette stop — trails then read as light
    // painted onto a dark surface.
    const base = palette.colors[0];
    ctx.fillStyle = rgbToHex({ r: base.r * 0.5, g: base.g * 0.5, b: base.b * 0.5 });
    ctx.fillRect(0, 0, size, size);

    const noise = new Simplex(Math.floor(seedFloat * 0xffffffff));

    // Bright/airy songs get a fine, tight weave; bassy songs get broad sweeps.
    const fieldScale = (0.6 + features.centroid * 2.4 + rng.range(-0.1, 0.2)) / size;
    const curl = 1 + features.flatness * 3;
    const steps = 260;
    const speed = size * (0.0016 + features.rms * 0.0022);
    const count = Math.round(2200 + features.bands.mid * 2600 + rng.range(0, 600));

    // A slow rotational bias makes the strokes orbit the centre — again, this is
    // going to spin, so the texture should already know where its centre is.
    const spiral = rng.range(-0.9, 0.9) * (0.3 + features.dynamics);

    const particles: Particle[] = [];
    for (let i = 0; i < count; i++) {
      const angle = rng.range(0, Math.PI * 2);
      const dist = Math.sqrt(rng.next()) * size * 0.5;
      const stop = rng.int(1, palette.colors.length - 1);
      particles.push({
        x: size / 2 + Math.cos(angle) * dist,
        y: size / 2 + Math.sin(angle) * dist,
        color: rgbToHex(palette.colors[stop]),
        width: rng.range(0.6, 3.4),
        life: rng.range(0.4, 1),
      });
    }

    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';

    for (let step = 0; step < steps; step++) {
      for (const p of particles) {
        if (step > steps * p.life) continue;

        const n = noise.fbm(p.x * fieldScale, p.y * fieldScale, 3, 2, 0.5);
        let angle = n * Math.PI * curl;

        // Add the orbital component.
        const dx = p.x - size / 2;
        const dy = p.y - size / 2;
        angle += Math.atan2(dy, dx) * spiral;

        const nx = p.x + Math.cos(angle) * speed * size * 0.01;
        const ny = p.y + Math.sin(angle) * speed * size * 0.01;

        ctx.strokeStyle = p.color;
        ctx.globalAlpha = 0.035;
        ctx.lineWidth = p.width;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        ctx.stroke();

        p.x = nx;
        p.y = ny;

        // Recycle anything that wanders out of frame, so density stays even.
        if (p.x < 0 || p.x > size || p.y < 0 || p.y > size) {
          const a = rng.range(0, Math.PI * 2);
          const d = Math.sqrt(rng.next()) * size * 0.45;
          p.x = size / 2 + Math.cos(a) * d;
          p.y = size / 2 + Math.sin(a) * d;
        }
      }

      if (step % 80 === 79) await new Promise((r) => setTimeout(r, 0));
    }

    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // Soften the whole thing — individual strokes should dissolve into a field.
    const blurAmount = 2 + (1 - features.centroid) * 5;
    const tmp =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(size, size)
        : Object.assign(document.createElement('canvas'), { width: size, height: size });
    const tctx = (tmp as HTMLCanvasElement).getContext('2d') as CanvasRenderingContext2D;
    tctx.drawImage(canvas as HTMLCanvasElement, 0, 0);

    ctx.filter = `blur(${blurAmount.toFixed(1)}px)`;
    ctx.drawImage(tmp as HTMLCanvasElement, 0, 0);
    ctx.filter = 'none';

    // Bring back a little of the crisp original so it isn't uniformly mushy.
    ctx.globalAlpha = 0.45;
    ctx.drawImage(tmp as HTMLCanvasElement, 0, 0);
    ctx.globalAlpha = 1;

    addGrain(ctx, size, 10);
    return toBitmap(canvas);
  },
};

/** Matches the grain the GPU engines apply in `finish()`. */
function addGrain(ctx: CanvasRenderingContext2D, size: number, amount: number): void {
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const g = (Math.random() - 0.5) * amount;
    d[i] += g;
    d[i + 1] += g;
    d[i + 2] += g;
  }
  ctx.putImageData(img, 0, 0);
}
