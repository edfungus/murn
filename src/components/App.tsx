import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyzeAudio, decodeAudioFile, pitchName, type AudioFeatures } from '../audio/analyze.ts';
import {
  ENGINES,
  ENGINE_BY_ID,
  HARMONIES,
  NEUTRAL_TUNING,
  TUNING_SLIDERS,
  generateArt,
  type ArtResult,
  type EngineId,
  type HarmonyId,
  type Tuning,
} from '../art/index.ts';
import { checkSupport, downloadBlob, exportMp4, slugify } from '../export/encode.ts';
import { RPM, rpmFromSlider, rpmToSlider } from '../render/compose.ts';
import { useHistory } from '../lib/useHistory.ts';
import { Preview } from './Preview.tsx';

const DEFAULT_BG = '#5EEAD4';
const DEFAULT_DISC = '#F43F5E';
const EXPORT_SIZE = 1080;
const EXPORT_FPS = 30;
const EXPORT_BITRATE = 10_000_000;

type Status =
  | { kind: 'idle' }
  | { kind: 'analyzing' }
  | { kind: 'generating' }
  | { kind: 'exporting'; progress: number }
  | { kind: 'error'; message: string };

/**
 * Everything undo covers. The artwork is a pure function of these values (plus the
 * audio), so restoring them restores the exact picture — no bitmap snapshots needed.
 *
 * The loaded audio file is deliberately outside history: undoing back past a file
 * swap would mean re-decoding, and it isn't what you want when reaching for undo
 * after a reseed.
 */
type Doc = {
  title: string;
  artistMark: string;
  bgHex: string;
  harmony: HarmonyId;
  /** Anchor hue for the 'custom' harmony. Kept even when another harmony is active,
   *  so flipping away and back doesn't lose your pick. */
  discHex: string;
  engineId: EngineId;
  tuning: Tuning;
  reseed: number;
  rpm: number;
};

const INITIAL_DOC: Doc = {
  title: 'Untitled',
  artistMark: '',
  bgHex: DEFAULT_BG,
  harmony: 'complement',
  discHex: DEFAULT_DISC,
  engineId: 'domainWarp',
  tuning: NEUTRAL_TUNING,
  reseed: 0,
  rpm: RPM.default,
};

export function App() {
  const { state: doc, set, undo, redo, canUndo, canRedo } = useHistory<Doc>(INITIAL_DOC);
  const { title, artistMark, bgHex, harmony, discHex, engineId, tuning, reseed, rpm } = doc;

  const [audioFile, setAudioFile] = useState<File | null>(null);
  const [audioBuffer, setAudioBuffer] = useState<AudioBuffer | null>(null);
  const [features, setFeatures] = useState<AudioFeatures | null>(null);
  const [art, setArt] = useState<ArtResult | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const [supportError, setSupportError] = useState<string | null>(null);

  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);

  const audioRef = useRef<HTMLAudioElement>(null);
  const audioUrl = useMemo(() => (audioFile ? URL.createObjectURL(audioFile) : null), [audioFile]);
  const abortRef = useRef<AbortController | null>(null);
  // Guards against a slow generation landing after a newer one has already finished.
  const genToken = useRef(0);
  // The encoder draws the current bitmap on every frame, and regenerating closes it.
  // Inputs are disabled mid-export, but this makes the invariant explicit.
  const exportingRef = useRef(false);

  useEffect(() => {
    checkSupport(EXPORT_SIZE).then(setSupportError);
  }, []);

  useEffect(() => () => { if (audioUrl) URL.revokeObjectURL(audioUrl); }, [audioUrl]);

  // ⌘Z / ⌘⇧Z. This deliberately overrides the browser's native text-field undo:
  // the title lives in our history too, so one stack covers every control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.key.toLowerCase() !== 'z') return;
      // Mid-export the encoder is drawing the current artwork; don't move under it.
      if (exportingRef.current) return;
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [undo, redo]);

  const onFile = useCallback(async (file: File) => {
    setStatus({ kind: 'analyzing' });
    setArt(null);
    setPlaying(false);
    setTime(0);
    try {
      const buffer = await decodeAudioFile(file);
      // Yield so the "Analysing" state paints before we block on the FFT sweep.
      await new Promise((r) => setTimeout(r, 0));
      const f = analyzeAudio(buffer);
      setAudioFile(file);
      setAudioBuffer(buffer);
      setFeatures(f);
      if (title === 'Untitled' || !title.trim()) {
        set({ title: file.name.replace(/\.[^.]+$/, '') });
      }
      setStatus({ kind: 'idle' });
    } catch (err) {
      setStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Could not read that audio file.',
      });
    }
  }, [title, set]);

  // Regenerate whenever anything the fingerprint depends on changes.
  useEffect(() => {
    if (!features || exportingRef.current) return;
    const token = ++genToken.current;
    let cancelled = false;

    // Debounce so typing a title doesn't kick off a render per keystroke.
    const timer = setTimeout(async () => {
      setStatus({ kind: 'generating' });
      try {
        const result = await generateArt({
          engineId,
          title,
          bgHex,
          harmony,
          discHex,
          tuning,
          features,
          reseed,
        });
        if (cancelled || token !== genToken.current) {
          result.bitmap.close();
          return;
        }
        setArt((prev) => {
          prev?.bitmap.close();
          return result;
        });
        setStatus({ kind: 'idle' });
      } catch (err) {
        if (cancelled || token !== genToken.current) return;
        setStatus({
          kind: 'error',
          message: err instanceof Error ? err.message : 'Artwork generation failed.',
        });
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // discHex only matters to the 'custom' harmony; listing it unconditionally would
    // regenerate on every picker drag even when nothing downstream reads it.
  }, [features, engineId, title, bgHex, harmony, harmony === 'custom' ? discHex : '', tuning, reseed]);

  const composition = useMemo(
    () => ({
      bgHex,
      title,
      artistMark,
      disc: art?.bitmap ?? null,
      ink: art?.palette.ink ?? '#0a0a0a',
      rpm,
    }),
    [bgHex, title, artistMark, art, rpm],
  );

  // `tuning` is nested, so history compares it by reference — rebuilding it with an
  // unchanged value would push an entry that undoes to nothing visible. These guards
  // keep every history entry a real change.
  const selectEngine = (id: EngineId) => {
    if (engineId === id) return;
    // Variant indices don't carry across engines (7 presets vs 4 modes), so drop
    // back to auto rather than pointing at a style the new engine doesn't have.
    set({ engineId: id, tuning: { ...tuning, variant: -1 } });
  };

  const selectVariant = (v: number) => {
    if (tuning.variant === v) return;
    set({ tuning: { ...tuning, variant: v } });
  };

  const setTune = (key: keyof Tuning, value: number) => {
    if (tuning[key] === value) return;
    set({ tuning: { ...tuning, [key]: value } }, key);
  };

  // Which style Auto landed on, so the chip can show it rather than just "Auto".
  const variantName =
    art && ENGINE_BY_ID[engineId].variants[art.variant]
      ? ENGINE_BY_ID[engineId].variants[art.variant]
      : '';

  const togglePlay = useCallback(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().then(() => setPlaying(true)).catch(() => {});
    } else {
      el.pause();
      setPlaying(false);
    }
  }, []);

  const onExport = useCallback(async () => {
    if (!audioBuffer || !art) return;
    audioRef.current?.pause();
    setPlaying(false);

    const controller = new AbortController();
    abortRef.current = controller;
    exportingRef.current = true;
    setStatus({ kind: 'exporting', progress: 0 });

    try {
      const blob = await exportMp4({
        composition,
        audio: audioBuffer,
        size: EXPORT_SIZE,
        fps: EXPORT_FPS,
        bitrate: EXPORT_BITRATE,
        signal: controller.signal,
        onProgress: (progress) => setStatus({ kind: 'exporting', progress }),
      });
      downloadBlob(blob, slugify(title));
      setStatus({ kind: 'idle' });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setStatus({ kind: 'idle' });
        return;
      }
      setStatus({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Export failed.',
      });
    } finally {
      abortRef.current = null;
      exportingRef.current = false;
    }
  }, [audioBuffer, art, composition, title]);

  const busy = status.kind === 'analyzing' || status.kind === 'generating';
  const exporting = status.kind === 'exporting';

  return (
    <div className="app">
      <header className="topbar">
        <div className="logo">
          <span className="logo-dot" />
          murn
        </div>
        <p className="tagline">Spinning record videos, fingerprinted from your audio.</p>
        <div className="history">
          <button
            className="btn small"
            type="button"
            onClick={undo}
            disabled={!canUndo || exporting}
            title="Undo (⌘Z)"
          >
            ↶ Undo
          </button>
          <button
            className="btn small"
            type="button"
            onClick={redo}
            disabled={!canRedo || exporting}
            title="Redo (⇧⌘Z)"
          >
            Redo ↷
          </button>
        </div>
      </header>

      <main className="layout">
        <section className="stage">
          <Preview composition={composition} playing={playing} time={time} />

          <div className="transport">
            <button
              className="btn"
              onClick={togglePlay}
              disabled={!audioUrl || exporting}
              type="button"
            >
              {playing ? 'Pause' : 'Play'}
            </button>
            <span className="time">
              {fmt(time)} / {fmt(audioBuffer?.duration ?? 0)}
            </span>
            {busy && <span className="pill">{status.kind === 'analyzing' ? 'Analysing audio…' : 'Generating…'}</span>}
          </div>

          {audioUrl && (
            <audio
              ref={audioRef}
              src={audioUrl}
              onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
              onEnded={() => setPlaying(false)}
              hidden
            />
          )}
        </section>

        <aside className="panel">
          {supportError && <div className="alert">{supportError}</div>}
          {status.kind === 'error' && <div className="alert">{status.message}</div>}

          <Field label="Audio" hint="MP3, WAV, FLAC or M4A. The whole track becomes the video.">
            <label className="file">
              <input
                type="file"
                accept="audio/*,.mp3,.wav,.flac,.m4a"
                disabled={exporting}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void onFile(f);
                }}
              />
              <span>{audioFile ? audioFile.name : 'Choose a file…'}</span>
            </label>
          </Field>

          <Field label="Title" hint="Bottom left. Also feeds the fingerprint.">
            <input
              className="input"
              value={title}
              disabled={exporting}
              onChange={(e) => set({ title: e.target.value }, 'title')}
            />
          </Field>

          <Field label="Artist mark" hint="Bottom right, low opacity. Keep it the same on every song.">
            <input
              className="input"
              value={artistMark}
              placeholder="your name"
              disabled={exporting}
              onChange={(e) => set({ artistMark: e.target.value }, 'mark')}
            />
          </Field>

          <Field label="Background colour" hint="The disc palette is derived from this colour — see Disc colour below.">
            <div className="color-row">
              <input
                type="color"
                className="swatch"
                value={bgHex}
                disabled={exporting}
                onChange={(e) => set({ bgHex: e.target.value }, 'bg')}
              />
              <input
                className="input mono"
                value={bgHex.toUpperCase()}
                disabled={exporting}
                onChange={(e) => {
                  const v = e.target.value.trim();
                  if (/^#?[0-9a-fA-F]{0,6}$/.test(v)) {
                    set({ bgHex: v.startsWith('#') ? v : `#${v}` }, 'bg');
                  }
                }}
              />
            </div>
          </Field>

          <Field
            label="Disc colour"
            hint={HARMONIES.find((h) => h.id === harmony)?.blurb ?? ''}
          >
            <div className="chips">
              {HARMONIES.map((h) => (
                <button
                  key={h.id}
                  type="button"
                  className={`chip ${harmony === h.id ? 'active' : ''}`}
                  onClick={() => harmony !== h.id && set({ harmony: h.id })}
                  disabled={exporting}
                  title={h.blurb}
                >
                  {h.name}
                </button>
              ))}
            </div>

            {harmony === 'custom' && (
              <div className="color-row">
                <input
                  type="color"
                  className="swatch"
                  value={discHex}
                  disabled={exporting}
                  onChange={(e) => set({ discHex: e.target.value }, 'disc')}
                />
                <input
                  className="input mono"
                  value={discHex.toUpperCase()}
                  disabled={exporting}
                  onChange={(e) => {
                    const v = e.target.value.trim();
                    if (/^#?[0-9a-fA-F]{0,6}$/.test(v)) {
                      set({ discHex: v.startsWith('#') ? v : `#${v}` }, 'disc');
                    }
                  }}
                />
              </div>
            )}

            {/* What the rules actually produced. Makes Custom legible: you can see
                your hue arriving while lightness and chroma get normalised. */}
            {art && (
              <div className="palette" title={art.palette.hexes.join('  ')}>
                {art.palette.hexes.map((hex, i) => (
                  <span key={`${hex}-${i}`} style={{ background: hex }} />
                ))}
              </div>
            )}
          </Field>

          <Field label="Technique" hint="Same song, same colours — only the method changes.">
            <div className="engines">
              {ENGINES.map((e) => (
                <button
                  key={e.id}
                  type="button"
                  className={`engine ${engineId === e.id ? 'active' : ''}`}
                  onClick={() => selectEngine(e.id)}
                  disabled={!features || exporting}
                  title={e.blurb}
                >
                  <strong>{e.name}</strong>
                  <span>{e.blurb}</span>
                </button>
              ))}
            </div>
          </Field>

          <Field label="Style" hint="Structurally different looks, not just different numbers.">
            <div className="chips">
              <button
                type="button"
                className={`chip ${tuning.variant < 0 ? 'active' : ''}`}
                onClick={() => selectVariant(-1)}
                disabled={!features || exporting}
                title="Let the seed pick — reseeding walks through the styles."
              >
                Auto{tuning.variant < 0 && art ? ` · ${variantName}` : ''}
              </button>
              {ENGINE_BY_ID[engineId].variants.map((name, i) => (
                <button
                  key={name}
                  type="button"
                  className={`chip ${tuning.variant === i ? 'active' : ''}`}
                  onClick={() => selectVariant(i)}
                  disabled={!features || exporting}
                >
                  {name}
                </button>
              ))}
            </div>
          </Field>

          <Field
            label="Variation"
            hint="Centre means “whatever the song asked for”. Drag to take over."
          >
            <div className="tuning">
              {TUNING_SLIDERS.map((s) => (
                <div className="tune-row" key={s.key}>
                  <label title={s.hint}>{s.label}</label>
                  <input
                    type="range"
                    min={-100}
                    max={100}
                    value={Math.round(tuning[s.key] * 100)}
                    disabled={!features || exporting}
                    onChange={(e) => setTune(s.key, Number(e.target.value) / 100)}
                    className={`range ${tuning[s.key] === 0 ? 'neutral' : ''}`}
                  />
                  <code>{tuning[s.key] === 0 ? 'song' : fmtNudge(tuning[s.key])}</code>
                </div>
              ))}
              <button
                type="button"
                className="btn small"
                disabled={!features || exporting || isNeutral(tuning)}
                onClick={() => set({ tuning: { ...NEUTRAL_TUNING, variant: tuning.variant } })}
              >
                Reset to song
              </button>
            </div>
          </Field>

          <Field label="Seed" hint="Same song, same settings — a different roll of the dice.">
            <div className="seed-row">
              <button
                className="btn wide"
                type="button"
                onClick={() => set({ reseed: reseed + 1 })}
                disabled={!features || busy || exporting}
              >
                Reseed ↻
              </button>
              <code className="seed">
                {art ? art.seed.toString(16).padStart(8, '0').slice(0, 8) : '—'}
              </code>
            </div>
          </Field>

          <Field
            label={`Disc speed — ${rpm.toFixed(1)} rpm`}
            hint={`Logarithmic: ${RPM.default} rpm sits mid-slider, ${RPM.max} is the ceiling.`}
          >
            <input
              type="range"
              min={0}
              max={100}
              value={Math.round(rpmToSlider(rpm) * 100)}
              disabled={exporting}
              onChange={(e) =>
                set({ rpm: round1(rpmFromSlider(Number(e.target.value) / 100)) }, 'rpm')
              }
              className="range"
            />
          </Field>

          {features && <Fingerprint features={features} />}

          <div className="export">
            {exporting ? (
              <>
                <div className="progress">
                  <div className="bar" style={{ width: `${status.progress * 100}%` }} />
                </div>
                <div className="export-row">
                  <span className="pill">Encoding {Math.round(status.progress * 100)}%</span>
                  <button className="btn" type="button" onClick={() => abortRef.current?.abort()}>
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <button
                className="btn primary"
                type="button"
                onClick={onExport}
                disabled={!audioBuffer || !art || busy || !!supportError}
              >
                Export MP4 · {EXPORT_SIZE}×{EXPORT_SIZE}
                {audioBuffer ? ` · ${fmt(audioBuffer.duration)}` : ''}
              </button>
            )}
          </div>
        </aside>
      </main>
    </div>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="field">
      <label className="label">{label}</label>
      {children}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

/** Shows what the analyser actually heard, so the art doesn't feel arbitrary. */
function Fingerprint({ features }: { features: AudioFeatures }) {
  const rows: [string, string][] = [
    ['Tempo', features.bpm ? `${Math.round(features.bpm)} bpm` : 'no clear pulse'],
    ['Key centre', pitchName(features.dominantPitch)],
    ['Brightness', bar(features.centroid)],
    ['Texture', bar(features.flatness)],
    ['Dynamics', bar(features.dynamics)],
    ['Low / mid / high', `${pct(features.bands.low)} · ${pct(features.bands.mid)} · ${pct(features.bands.high)}`],
  ];
  return (
    <div className="fingerprint">
      <div className="label">Fingerprint</div>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

const bar = (v: number) => '▮'.repeat(Math.max(1, Math.round(v * 8))).padEnd(8, '▯');
const pct = (v: number) => `${Math.round(v * 100)}%`;
const round1 = (v: number) => Math.round(v * 10) / 10;
const fmtNudge = (v: number) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`;
const isNeutral = (t: Tuning) =>
  TUNING_SLIDERS.every((s) => t[s.key] === 0);

function fmt(seconds: number): string {
  const s = Math.floor(seconds % 60);
  const m = Math.floor(seconds / 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}
