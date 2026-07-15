/**
 * MP4 export via WebCodecs (H.264 + AAC), muxed by Mediabunny.
 *
 * Encoding is hardware-accelerated, so a full track exports in seconds rather than
 * the minutes ffmpeg.wasm would take. The output is a plain MP4 that Instagram
 * accepts directly with no conversion step.
 */

import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';
import { drawFrame, type Composition } from '../render/compose.ts';

export type ExportOptions = {
  composition: Omit<Composition, 'size'>;
  audio: AudioBuffer;
  size: number;
  fps: number;
  bitrate: number;
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
};

/** Returns a human-readable reason if export can't run here, or null if it can. */
export async function checkSupport(size = 1080): Promise<string | null> {
  if (typeof VideoEncoder === 'undefined') {
    return 'This browser has no WebCodecs support. Use Chrome or Edge.';
  }
  // Check at the real output size — support is resolution-dependent.
  if (!(await canEncodeVideo('avc', { width: size, height: size }))) {
    return `H.264 encoding at ${size}x${size} is unavailable in this browser.`;
  }
  if (!(await canEncodeAudio('aac'))) {
    return 'AAC audio encoding is unavailable in this browser.';
  }
  return null;
}

export async function exportMp4({
  composition,
  audio,
  size,
  fps,
  bitrate,
  onProgress,
  signal,
}: ExportOptions): Promise<Blob> {
  const unsupported = await checkSupport(size);
  if (unsupported) throw new Error(unsupported);

  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Could not create a 2D drawing context.');

  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });

  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    bitrate,
    // A keyframe every 2s keeps scrubbing responsive without bloating the file.
    keyFrameInterval: 2,
  });
  output.addVideoTrack(videoSource, { frameRate: fps });

  const audioSource = new AudioBufferSource({ codec: 'aac', bitrate: 192_000 });
  output.addAudioTrack(audioSource);

  await output.start();

  try {
    // Audio goes in as one buffer; the muxer handles chunking and interleaving.
    await audioSource.add(audio);
    audioSource.close();

    const totalFrames = Math.max(1, Math.ceil(audio.duration * fps));
    const frameDuration = 1 / fps;

    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new DOMException('Export cancelled', 'AbortError');

      const t = i / fps;
      drawFrame(ctx, { ...composition, size, showPlaceholder: false }, t);

      // Awaiting respects encoder backpressure — without it we'd queue every frame
      // at once and blow up memory on a long track.
      await videoSource.add(t, frameDuration);

      if (i % 15 === 0) onProgress?.(i / totalFrames);
    }

    videoSource.close();
    await output.finalize();
    onProgress?.(1);

    const buffer = output.target.buffer;
    if (!buffer) throw new Error('Encoding finished but produced no data.');
    return new Blob([buffer], { type: 'video/mp4' });
  } catch (err) {
    // Free the encoders even if we bailed partway.
    await output.cancel().catch(() => {});
    throw err;
  }
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** "Midnight Drive" -> "midnight-drive.mp4" */
export function slugify(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${slug || 'murn'}.mp4`;
}
