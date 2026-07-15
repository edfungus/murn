/**
 * Extracts a perceptual "fingerprint" from a decoded track.
 *
 * The goal isn't musicological accuracy — it's a handful of stable, meaningful
 * numbers that (a) differ between songs, (b) stay the same for the same song, and
 * (c) map onto something a listener would recognise: brightness, density, pulse,
 * key. Those drive the art engines, so a dark slow track and a bright fast one
 * can't accidentally look alike.
 */

import { Fft, hannWindow } from '../lib/fft.ts';
import { hashString } from '../lib/rng.ts';

export type AudioFeatures = {
  duration: number;
  /** Overall loudness, 0..1-ish. */
  rms: number;
  /** Spectral centroid — perceived brightness. 0 = dark/bassy, 1 = bright/airy. */
  centroid: number;
  /** Frequency below which 85% of energy sits. 0..1. */
  rolloff: number;
  /** Tonal vs noisy. 0 = pure tone, 1 = white noise. */
  flatness: number;
  /** How much the loudness moves around. 0 = compressed/flat, 1 = very dynamic. */
  dynamics: number;
  /** Estimated tempo in BPM (60..180), or null if no clear pulse. */
  bpm: number | null;
  /** Confidence in the tempo estimate, 0..1. */
  bpmConfidence: number;
  /** Energy per pitch class (C, C#, D ... B), normalised so max = 1. */
  chroma: number[];
  /** Index into `chroma` of the strongest pitch class — a rough "key". */
  dominantPitch: number;
  /** Energy split across low/mid/high, sums to 1. */
  bands: { low: number; mid: number; high: number };
};

const FRAME = 2048;
const PITCH_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

export const pitchName = (i: number) => PITCH_NAMES[i] ?? '?';

export async function decodeAudioFile(file: File): Promise<AudioBuffer> {
  const bytes = await file.arrayBuffer();
  // A short OfflineAudioContext is just a decoder host here; it needs no user gesture,
  // unlike a live AudioContext.
  const ctx = new OfflineAudioContext(1, 1, 44100);
  return ctx.decodeAudioData(bytes);
}

function toMono(buffer: AudioBuffer): Float32Array {
  const n = buffer.length;
  const out = new Float32Array(n);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const data = buffer.getChannelData(ch);
    for (let i = 0; i < n; i++) out[i] += data[i];
  }
  if (buffer.numberOfChannels > 1) {
    for (let i = 0; i < n; i++) out[i] /= buffer.numberOfChannels;
  }
  return out;
}

export function analyzeAudio(buffer: AudioBuffer): AudioFeatures {
  const sr = buffer.sampleRate;
  const mono = toMono(buffer);
  const fft = new Fft(FRAME);
  const window = hannWindow(FRAME);
  const bins = FRAME / 2;
  const mags = new Float32Array(bins);
  const frame = new Float32Array(FRAME);

  // Bin -> Hz, precomputed once.
  const binHz = new Float32Array(bins);
  for (let i = 0; i < bins; i++) binHz[i] = (i * sr) / FRAME;

  // Sweep the whole track, but cap the work: hop grows with track length so we
  // always do ~2000 frames whether it's 30 seconds or 10 minutes.
  const targetFrames = 2000;
  const hop = Math.max(512, Math.floor((mono.length - FRAME) / targetFrames));

  let centroidSum = 0;
  let rolloffSum = 0;
  let flatnessSum = 0;
  let energySum = 0;
  let frames = 0;
  const rmsPerFrame: number[] = [];
  const chroma = new Float32Array(12);
  const bands = { low: 0, mid: 0, high: 0 };

  for (let start = 0; start + FRAME <= mono.length; start += hop) {
    for (let i = 0; i < FRAME; i++) frame[i] = mono[start + i] * window[i];
    fft.magnitudes(frame, mags);

    let total = 0;
    let weighted = 0;
    let logSum = 0;
    let rms = 0;
    for (let i = 1; i < bins; i++) {
      const m = mags[i];
      total += m;
      weighted += m * binHz[i];
      logSum += Math.log(m + 1e-10);
      rms += m * m;

      const hz = binHz[i];
      if (hz < 250) bands.low += m;
      else if (hz < 4000) bands.mid += m;
      else bands.high += m;
    }

    if (total > 1e-6) {
      centroidSum += weighted / total;

      // Rolloff: walk up until we've accumulated 85% of the energy.
      let acc = 0;
      let rolloffHz = 0;
      for (let i = 1; i < bins; i++) {
        acc += mags[i];
        if (acc >= total * 0.85) {
          rolloffHz = binHz[i];
          break;
        }
      }
      rolloffSum += rolloffHz;

      // Flatness = geometric mean / arithmetic mean.
      const geo = Math.exp(logSum / (bins - 1));
      flatnessSum += geo / (total / (bins - 1));

      // Chroma: fold every bin onto its pitch class, ignoring octave.
      for (let i = 1; i < bins; i++) {
        const hz = binHz[i];
        if (hz < 55 || hz > 4200) continue;
        const midi = 69 + 12 * Math.log2(hz / 440);
        chroma[((Math.round(midi) % 12) + 12) % 12] += mags[i];
      }
    }

    rmsPerFrame.push(Math.sqrt(rms / bins));
    energySum += Math.sqrt(rms / bins);
    frames++;
  }

  if (frames === 0) {
    throw new Error('Audio file is too short to analyse.');
  }

  const meanRms = energySum / frames;
  const variance =
    rmsPerFrame.reduce((acc, v) => acc + (v - meanRms) ** 2, 0) / Math.max(1, rmsPerFrame.length);
  const dynamics = meanRms > 1e-6 ? Math.min(1, Math.sqrt(variance) / meanRms) : 0;

  const bandTotal = bands.low + bands.mid + bands.high || 1;
  const chromaMax = Math.max(...chroma) || 1;
  const chromaNorm = Array.from(chroma, (v) => v / chromaMax);

  const nyquist = sr / 2;
  const { bpm, bpmConfidence } = estimateBpm(mono, sr, fft, window);

  return {
    duration: buffer.duration,
    rms: Math.min(1, meanRms * 8),
    centroid: clamp01(centroidSum / frames / (nyquist * 0.5)),
    rolloff: clamp01(rolloffSum / frames / nyquist),
    flatness: clamp01((flatnessSum / frames) * 4),
    dynamics,
    bpm,
    bpmConfidence,
    chroma: chromaNorm,
    dominantPitch: chromaNorm.indexOf(Math.max(...chromaNorm)),
    bands: {
      low: bands.low / bandTotal,
      mid: bands.mid / bandTotal,
      high: bands.high / bandTotal,
    },
  };
}

/**
 * Tempo via spectral flux + autocorrelation, measured on a 30s window from the
 * middle of the track — intros and fades are the least representative part of a song.
 */
function estimateBpm(
  mono: Float32Array,
  sr: number,
  fft: Fft,
  window: Float32Array,
): { bpm: number | null; bpmConfidence: number } {
  const hop = 512;
  const windowSamples = Math.min(mono.length, sr * 30);
  const offset = Math.max(0, Math.floor((mono.length - windowSamples) / 2));
  const bins = FRAME / 2;

  const frame = new Float32Array(FRAME);
  const mags = new Float32Array(bins);
  let prev = new Float32Array(bins);
  const flux: number[] = [];

  for (let s = offset; s + FRAME <= offset + windowSamples && s + FRAME <= mono.length; s += hop) {
    for (let i = 0; i < FRAME; i++) frame[i] = mono[s + i] * window[i];
    fft.magnitudes(frame, mags);

    // Only rising energy counts as an onset.
    let sum = 0;
    for (let i = 1; i < bins; i++) {
      const d = mags[i] - prev[i];
      if (d > 0) sum += d;
    }
    flux.push(sum);
    prev = mags.slice();
  }

  if (flux.length < 128) return { bpm: null, bpmConfidence: 0 };

  // Subtract a local mean so sustained loud passages don't swamp the beat.
  const smoothed = flux.map((v, i) => {
    const lo = Math.max(0, i - 8);
    const hi = Math.min(flux.length, i + 9);
    let mean = 0;
    for (let j = lo; j < hi; j++) mean += flux[j];
    return Math.max(0, v - mean / (hi - lo));
  });

  const framesPerSec = sr / hop;
  const minLag = Math.floor(framesPerSec * (60 / 180)); // 180 BPM
  const maxLag = Math.ceil(framesPerSec * (60 / 60)); // 60 BPM

  let bestLag = 0;
  let bestScore = 0;
  let scoreSum = 0;
  let scoreCount = 0;

  for (let lag = minLag; lag <= maxLag && lag < smoothed.length; lag++) {
    let score = 0;
    for (let i = 0; i + lag < smoothed.length; i++) score += smoothed[i] * smoothed[i + lag];
    score /= smoothed.length - lag;
    scoreSum += score;
    scoreCount++;
    if (score > bestScore) {
      bestScore = score;
      bestLag = lag;
    }
  }

  if (bestLag === 0 || bestScore <= 0) return { bpm: null, bpmConfidence: 0 };

  const meanScore = scoreSum / Math.max(1, scoreCount);
  // How far the winning lag stands above the average lag — a flat curve means no real pulse.
  const confidence = clamp01(meanScore > 0 ? (bestScore / meanScore - 1) / 2 : 0);
  return { bpm: (framesPerSec * 60) / bestLag, bpmConfidence: confidence };
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * Collapses the features into a stable string, quantised so that re-decoding the
 * same file (or trivial re-encodes) lands on the same digest and therefore the
 * same artwork.
 */
export function featureDigest(f: AudioFeatures): number {
  const q = (v: number, steps = 100) => Math.round(v * steps);
  const parts = [
    q(f.centroid),
    q(f.rolloff),
    q(f.flatness),
    q(f.rms),
    q(f.dynamics),
    f.bpm ? Math.round(f.bpm) : 0,
    f.dominantPitch,
    q(f.bands.low),
    q(f.bands.mid),
    q(f.bands.high),
    Math.round(f.duration),
    ...f.chroma.map((c) => q(c, 20)),
  ];
  return hashString(parts.join(':'));
}
