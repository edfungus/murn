# murn

Turns an audio file into a square, Instagram-ready MP4 with a spinning record disc.
The disc artwork is generated from the song itself, so every track gets its own
picture — but they all come out looking like they belong to the same artist.

```bash
yarn install
yarn start        # http://localhost:5180
```

Chrome or Edge only. It leans on WebCodecs and WebGL2, which Safari and Firefox
don't fully support.

## How it works

**1. Fingerprint** (`src/audio/analyze.ts`) — the track is decoded and swept with an
FFT to pull out tempo, key centre, brightness (spectral centroid), texture
(flatness), dynamics, and the low/mid/high energy split. The panel shows you what it
heard. Those numbers, plus the title and background colour, are hashed into a seed.

Same song in, same picture out, every time. The **Reseed** button is the only thing
that moves it.

Because the art is a pure function of that state, **undo** (⌘Z / ⇧⌘Z, or the
buttons top-right) restores the exact previous artwork without storing any bitmaps —
so you can reseed and reroll freely and always get back the one you liked. Typing and
slider drags collapse into single history entries; reseeds and engine switches each
get their own. History is disabled mid-export.

**2. Palette** (`src/art/palette.ts`) — this is the part that makes them yours. The
rules never change:

- the disc is always anchored on the **complement of the background**
- hues always fan out **symmetrically** around that anchor
- lightness always sits in `[0.42, 0.80]`, chroma in `[0.10, 0.21]` — always vivid,
  never muddy, never pastel

The song only nudges values *within* those bands: its key rotates the anchor a little,
its texture opens or closes the fan, its punch drives saturation. Colour maths is done
in OKLCH, so equal numbers mean equal perceived lightness.

Want a different house style? Change `SIGNATURE` in that file and every song moves
together.

**3. Engines** (`src/art/engines/`) — four ways to draw the same palette. Switching
between them keeps the colours identical, so you're comparing techniques rather than
rerolling:

| Engine | Look | How |
| --- | --- | --- |
| Domain warp | Smoky, marbled, liquid | Fragment shader, `fbm(p + fbm(p + fbm(p)))` |
| Metaballs | Soft lava-lamp blobs | Fragment shader, gaussian fields |
| Flow field | Brushed paint, combed fur | 2D canvas, ~3k particles leaving trails |
| Reaction-diffusion | Coral, spots, whorls | WebGL ping-pong, 2400 Gray-Scott steps |

**4. Export** (`src/export/encode.ts`) — frames are drawn to an `OffscreenCanvas` and
fed to a hardware H.264 encoder via WebCodecs, muxed with AAC into an MP4 by
[Mediabunny](https://mediabunny.dev). A 20s track encodes in a few seconds. The file
uploads to Instagram as-is.

Preview and export call the same `drawFrame`, so what you see is what you get.

## Layout

The other half of the signature lives in `LAYOUT` (`src/render/compose.ts`) — disc
size, type placement, mark opacity. Constant across every video by design.

## Notes

- Instagram's feed caps video at 60s; Reels go to 90s. Longer tracks export in full,
  and Instagram will trim them.
- Output is 1080×1080 at 30fps, ~10 Mbps.
