# murn

Turns an audio file into a square, Instagram-ready MP4 with a spinning record disc.
The disc artwork is generated from the song itself, so every track gets its own
picture — but they all come out looking like they belong to the same artist.

**Live:** https://edfungus.github.io/murn/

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

- the disc is anchored on the background hue at the **harmony**'s exact interval
- hues always fan out **symmetrically** around that anchor
- lightness always sits in `[0.42, 0.80]`, chroma in `[0.10, 0.21]` — always vivid,
  never muddy, never pastel
- the disc always clears the background by `minLSeparation` in lightness

The song only nudges values *within* those bands: its key rotates the anchor a little,
its texture opens or closes the fan, its punch drives saturation. Colour maths is done
in OKLCH, so equal numbers mean equal perceived lightness.

**Disc colour** picks the harmony — how the disc relates to the background:

| Harmony | Interval | Feel |
| --- | --- | --- |
| Complement | 180° | Opposite the background. Maximum pop. |
| Split | 180°, wide fan | Straddles the complement. Pop, but multicoloured. |
| Triad | 120° | Bold but balanced. |
| Analogous | 44° | Neighbouring hues. Calm and supportive. |
| Mono | 0° | The background's own hue, separated by lightness. |
| Custom | your pick | Your hue, exactly — ignores the background. |

Close-hue harmonies get a tighter fan (or they'd wrap into the background) and lean on
the lightness-separation rule to stay readable.

**Custom** takes only the *hue* from your colour — rules 2-5 still own the fan,
lightness and chroma, so a hand-picked disc still belongs to the same family as the
rest of your songs. Pick a near-black navy and you get a vivid mid-lightness navy; pick
a garish pure green and it gets pulled back into the chroma band. The palette strip
under the picker shows what the rules actually produced.

Want a different house style? Change `SIGNATURE` in that file and every song moves
together.

**3. Engines** (`src/art/engines/`) — four ways to draw the same palette. Switching
between them keeps the colours identical, so you're comparing techniques rather than
rerolling:

| Engine | Look | How | Styles |
| --- | --- | --- | --- |
| Domain warp | Smoky, marbled, liquid | Fragment shader, `fbm(p + fbm(p + fbm(p)))` | Smooth, Ridged, Folded, Terraced |
| Metaballs | Soft lava-lamp blobs | Fragment shader, gaussian fields | Solid, Contour, Ripple, Voids |
| Flow field | Brushed paint, combed fur | 2D canvas, particles leaving trails | Silk, Weave, Vortex, Scatter |
| Reaction-diffusion | Coral, spots, whorls | WebGL ping-pong Gray-Scott | 7 feed/kill presets |

**Style** switches between *structurally* different modes — the maths changes, not just
the numbers, so Ridged and Terraced don't read as the same picture rerolled. On **Auto**
the seed picks, so reseeding walks through styles rather than only re-jittering one.

**Variation** exposes four knobs — Detail, Complexity, Turbulence, Contrast. They're
*nudges*, not absolutes: centre means "whatever the song asked for", +1 pushes to the
top of the engine's range and −1 to the bottom (`tune()` in `src/art/types.ts`). So the
audio stays in charge until you take over, and every slider has an obvious neutral.

**4. Export** (`src/export/encode.ts`) — frames are drawn to an `OffscreenCanvas` and
fed to a hardware H.264 encoder via WebCodecs, muxed with AAC into an MP4 by
[Mediabunny](https://mediabunny.dev). A 20s track encodes in a few seconds. The file
uploads to Instagram as-is.

Preview and export call the same `drawFrame`, so what you see is what you get.

## Layout

The other half of the signature lives in `LAYOUT` (`src/render/compose.ts`) — disc
size, type placement, mark opacity. Constant across every video by design.

## Deploy (GitHub Pages)

The whole app is client-side, so a static build is all Pages needs — no Actions
workflow, no backend.

```bash
yarn pages        # builds into docs/ (same as `yarn build`)
git add docs && git commit -m "Update Pages build" && git push
```

Then, once per repo, in **Settings → Pages**: set **Source** to *Deploy from a
branch*, branch `main`, folder `/docs`. Every time you push an updated `docs/`,
Pages redeploys it to https://edfungus.github.io/murn/.

`base` is set to `/murn/` in `vite.config.ts` so assets resolve under that path —
change it if you rename the repo or move to a custom domain.

## Notes

- Instagram's feed caps video at 60s; Reels go to 90s. Longer tracks export in full,
  and Instagram will trim them.
- Output is 1080×1080 at 30fps, ~10 Mbps.
- Disc speed is logarithmic — 4 rpm sits mid-slider, 10 is the ceiling, 1.6 the floor
  (`RPM` in `src/render/compose.ts`). Log spacing puts the fine control at the slow end,
  where small changes actually read.
