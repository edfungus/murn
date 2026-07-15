import { useEffect, useRef } from 'react';
import { drawFrame, type Composition } from '../render/compose.ts';

const PREVIEW_SIZE = 720;

type Props = {
  composition: Omit<Composition, 'size'>;
  /** When playing, the disc turns; when paused it holds at `time`. */
  playing: boolean;
  /** Current audio playback position, in seconds. */
  time: number;
};

/**
 * Live preview. Drives its own rAF loop while playing and reads the audio clock
 * through a ref, so React never re-renders per frame.
 */
export function Preview({ composition, playing, time }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const compRef = useRef(composition);
  const timeRef = useRef(time);
  const playingRef = useRef(playing);

  compRef.current = composition;
  timeRef.current = time;
  playingRef.current = playing;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return;

    let raf = 0;
    let last = performance.now();
    // Tracked separately from the audio clock: the disc should keep turning
    // smoothly between the coarse timeupdate events the audio element gives us.
    let displayTime = timeRef.current;

    const loop = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;

      if (playingRef.current) {
        displayTime += dt;
        // Re-anchor if we've drifted from the real audio position.
        if (Math.abs(displayTime - timeRef.current) > 0.25) displayTime = timeRef.current;
      } else {
        displayTime = timeRef.current;
      }

      drawFrame(ctx, { ...compRef.current, size: PREVIEW_SIZE }, displayTime);
      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, []);

  return (
    <canvas
      ref={canvasRef}
      className="preview"
      width={PREVIEW_SIZE}
      height={PREVIEW_SIZE}
      aria-label="Video preview"
    />
  );
}
