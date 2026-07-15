/**
 * Draws one frame. Called for the live preview and again for every exported frame,
 * so preview and export can't drift apart.
 *
 * The LAYOUT constants below are the other half of the signature (palette.ts is the
 * first half). Disc size, type placement and mark opacity stay identical across
 * every song — that's the part people recognise before they read the title.
 */

export const LAYOUT = {
  /** Disc diameter as a fraction of the frame. */
  discScale: 0.72,
  /** Disc centre, as fractions of the frame. Sits slightly high to leave room for type. */
  discCenter: { x: 0.5, y: 0.47 },
  margin: 0.058,
  titleSize: 0.052,
  markSize: 0.024,
  markOpacity: 0.38,
} as const;

/**
 * Disc speed is logarithmic: 4 rpm sits at the slider's midpoint and 10 is the
 * ceiling, which forces the floor to 1.6 (since 1.6 x 10 = 4^2). A linear slider
 * can't put 4 in the middle of a range topping out at 10 without going negative,
 * and log spacing also gives the fine control down at the slow end, where small
 * changes actually read.
 */
export const RPM = { min: 1.6, max: 10, default: 4 } as const;

/** Slider position (0..1) -> rpm. */
export const rpmFromSlider = (t: number) => RPM.min * (RPM.max / RPM.min) ** t;

/** rpm -> slider position (0..1). */
export const rpmToSlider = (rpm: number) =>
  Math.log(rpm / RPM.min) / Math.log(RPM.max / RPM.min);

export type Composition = {
  size: number;
  bgHex: string;
  title: string;
  artistMark: string;
  disc: ImageBitmap | null;
  ink: string;
  rpm: number;
  /** Set false for the export pass — the placeholder is a UI affordance, not artwork. */
  showPlaceholder?: boolean;
};

const FONT_STACK = `'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif`;

export function drawFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  comp: Composition,
  timeSeconds: number,
): void {
  const { size } = comp;

  ctx.save();
  ctx.fillStyle = comp.bgHex;
  ctx.fillRect(0, 0, size, size);

  const cx = size * LAYOUT.discCenter.x;
  const cy = size * LAYOUT.discCenter.y;
  const radius = (size * LAYOUT.discScale) / 2;

  // Rotate the whole disc. rpm/60 revolutions per second.
  const angle = (comp.rpm / 60) * timeSeconds * Math.PI * 2;

  if (comp.disc) {
    ctx.save();
    // Contact shadow — lifts the disc off the background just enough to read as an object.
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = size * 0.03;
    ctx.shadowOffsetY = size * 0.006;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0,0,0,1)';
    ctx.fill();
    ctx.restore();

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.clip();

    ctx.translate(cx, cy);
    ctx.rotate(angle);
    // The square texture is drawn oversized so its corners never rotate into view
    // inside the circular clip.
    const d = radius * 2 * Math.SQRT2;
    ctx.drawImage(comp.disc, -d / 2, -d / 2, d, d);
    ctx.restore();
  } else if (comp.showPlaceholder !== false) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(128,128,128,0.18)';
    ctx.fill();
    ctx.setLineDash([size * 0.012, size * 0.012]);
    ctx.strokeStyle = 'rgba(128,128,128,0.45)';
    ctx.lineWidth = size * 0.004;
    ctx.stroke();
    ctx.restore();
  }

  const margin = size * LAYOUT.margin;

  if (comp.title.trim()) {
    ctx.save();
    ctx.font = `700 ${size * LAYOUT.titleSize}px ${FONT_STACK}`;
    ctx.fillStyle = comp.ink;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(comp.title, margin, size - margin);
    ctx.restore();
  }

  if (comp.artistMark.trim()) {
    ctx.save();
    ctx.font = `600 ${size * LAYOUT.markSize}px ${FONT_STACK}`;
    ctx.fillStyle = comp.ink;
    ctx.globalAlpha = LAYOUT.markOpacity;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    if ('letterSpacing' in ctx) {
      (ctx as CanvasRenderingContext2D).letterSpacing = `${size * 0.0022}px`;
    }
    ctx.fillText(comp.artistMark.toUpperCase(), size - margin, size - margin);
    ctx.restore();
  }

  ctx.restore();
}
