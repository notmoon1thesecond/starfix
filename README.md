# Starfix — position from the stars

**Live app: https://notmoon1thesecond.github.io/starfix/** (open in Safari → Share → Add to Home Screen)

An offline web app that works out **latitude and longitude from photos of the night sky**, using only an
iPhone: no GPS, no network, no extra hardware. It installs to the Home Screen and runs entirely on the
phone.

![Demo run](docs/demo-screenshot.png)

## How it works

1. **Plate solving: which stars are these?** Each photo is searched for stars (`lib/detect.js`). The
   pattern of the brightest stars is matched against ~5 000 catalog stars by triangle shape
   (`lib/plate.js`). The result is the camera's exact pointing direction in the sky, to a few arcseconds.
   There is no prior about where the phone is aimed (a "lost-in-space" solve), and focal length, lens
   distortion and mirrored selfie images are all estimated.
2. **Straight up: the zenith.** The phone's accelerometer says which way is "up" relative to the
   camera. Combined with step 1, that's the point in the sky directly overhead.
3. **Zenith → position.** The zenith's declination *is* your latitude. Its right ascension, compared
   with sidereal time from the photo's timestamp, *is* your longitude (`lib/astro.js`).

### The Moon and planets

Bright planets are added to the catalog at each photo's time, so they're recognised instead of
confusing the pattern matching. **The Moon is deliberately not used as a reference:** it's close enough
that where you see it shifts by up to ~1° depending on where you are (parallax). Instead, the area around
it (disc + parallax + glare, ~2.5°) is masked when judging a solution, photos show "Moon in frame
(masked)", and the result warns when a bright Moon is up, because it washes out fainter stars.

### The trick that makes a phone accurate enough

1° of error in "up" is 111 km on the ground, and a phone's tilt sensor plus camera misalignment are off
by tenths of a degree. But that error is **fixed to the phone**, while the true zenith is **fixed to the
sky**. Lay the phone flat and **turn it** between 4–6 shots. The error turns with the phone, and a
least-squares fit (`lib/locate.js`) separates the two, solving for your position *and* the phone's
error together. It's the same reversal idea surveyors use to remove instrument error.

| | Error (simulation) |
|---|---|
| Single shot, raw accelerometer | ~40 km |
| 5 rotated shots, self-calibrated | 0.15–0.4 km |

Simulation assumes a clean sensor (0.003° noise per reading). **Real-phone accuracy is not yet measured.**
The app has a "Compare with GPS" button and session export so field tests can measure it.

### Satellites: a second, independent fix

Stars are so far away that they look the same from anywhere on Earth. Only the vertical (the tilt sensor)
ties them to a place. **A low satellite is 400–2,000 km away, so where it appears against the stars
depends directly on where you stand**: moving 1 km shifts a satellite 600 km away by about 6′. The plate
solve measures that easily. Each satellite trail in a photo is therefore a position measurement that
doesn't touch the tilt sensor. Geodesists did this in the 1960s ("satellite triangulation"); Starfix does
it with a phone.

- **Detection** (`lib/streaks.js`): connected thin, straight components are joined into trails, and
  points are measured along each one. Star detection ignores the trail, so it can't turn into a row of
  fake "stars".
- **Identification** (`lib/sats.js`):
  - Every catalogued satellite that is sunlit and above the horizon is propagated with SGP4
    ([satellite.js](https://github.com/shashwatak/satellite-js)) and compared with the trail.
  - Hypotheses (single trails, then pairs of trails) are scored jointly.
  - An answer is accepted only if no clearly different answer fits almost as well.
  - A trail that matches nothing, such as an aircraft or a meteor, is left out.
- **Fit**: only the trail's *sideways* (cross-track) position is used. Along-track position depends on
  the photo clock and on the elements' along-track drift, so the fit leaves it free. The result is fused
  with the tilt fix by least squares, and "Satellites alone" is shown separately so you can compare the
  two.
- **Data**: CelesTrak's `visual` group (bright objects, including rocket bodies) plus its `active`
  group, about 15,900 element sets and 1 MB gzipped. The app downloads them while online, auto-refreshes
  every 12 h at most (and never more than once per 2 h, CelesTrak's limit), and keeps them in their own
  offline cache.
- **When**: satellites are only lit for roughly 2 h after dusk and before dawn (all night near midsummer).

| Simulation, real passes over New Haven, 18 Dec 2026 | Error |
|---|---|
| 5 shots, tilt only | 0.08 km |
| 5 shots, satellites only (6 trails) | 0.01 km |
| **1 shot**, raw tilt sensor | 100 km (or 400–1,400 km if the camera roll is guessed wrong) |
| **1 shot**, two crossing trails | 0.03 km |
| Photo clock 8 s wrong + elements drifted 6 km along-track | 0.22 km (the tilt-only fix is 3 km off) |

These assume perfect elements. **Real accuracy is set by element error, which is my assumption, not a
measurement:** about 0.5 km + 0.3 km/day sideways, plus about 2 km/day along-track. The along-track part
leaks in at ~5%: a satellite running late is seen later, and meanwhile the Earth has turned you
~0.35 km/s further. Expect roughly 0.5–1 km per trail with fresh data. One trail only constrains one
direction. Two trails crossing at a good angle pin the position down without any tilt reading.

## Use it

Pick the camera at the top of the app: **Selfie (front)** lets the phone lie flat; **Main (back)**
sees fainter stars but the phone has to lean up. Use one camera for the whole session.

**Main camera:** lean the phone against something solid, screen toward you, so the back camera looks
up at open sky ~40–70° high. Camera app → 1× → Night mode, 3 s timer → shoot (a volume button works;
touch gently). Record tilt (gently), then turn the whole setup ~70° to face new sky and lean it again;
4–6 shots. Turning the phone about the vertical is what separates the tilt sensor's offset, whichever
way the camera faces (simulated: 5 leaning shots, 0.12 km).

**Selfie camera:**

1. Somewhere dark, lay the phone **flat, screen up**.
2. Camera app → **front camera** → Night mode, 3 s timer → shoot. Don't pick the phone up.
3. Switch to Starfix → **Record tilt** (hands off for 5 s).
4. **Turn the phone ~70°** where it lies; repeat for 4–6 shots in total (aim for 180°+ of turning).
5. **Add photos** → **Compute position**.

Before going offline, let the app download satellite data (automatic when stale, or tap **Update
satellite data**). Trails in your photos are then used automatically.

**Run demo** synthesises a full session (5 star photos with real satellite passes, plus biased tilt
readings at a known location, on the evening of 18 Dec 2026) and runs the real pipeline on it, so you
can see the whole thing work without a night sky.

## Validation

`npm test` runs 42 tests:
- **Sky math** against astronomy-engine: apparent star places agree to < 2″ (~60 m).
- **Plate solver** on simulated skies: 60–90° fields of view, wrong focal guesses, mirrored images,
  light pollution, and pure noise, which must be *rejected*.
- **A real phone photo**: Nokia Lumia 1020, 4 s handheld, by Kenrick95 (CC BY-SA 4.0). It solves with
  64 stars and a 10⁻⁹⁴ false-match probability. Independent check: at the photo's EXIF time and GPS
  position, the solved image centre is 88.5° up, i.e. the photographer aimed straight up, as expected.
- **Backyard photos with trees**: simulated bare trees, town glow and lit twigs along the bottom of the
  frame. ≥ 75% of detections must be real stars, and the photo must solve. This came from the first real
  test: on two iPhone 16 photos (main camera, 1 s, ISO 4000, trees and a house in frame) almost every
  "star" the old detector found was a gap between branches or a lit roof edge, and neither photo solved.
  Now noise is measured on open sky only, patches with dark structure (branches, roof lines) are skipped,
  and a dot needs smooth sky around it. Both real photos solve (54 and 49 stars, Orion and Sirius),
  checked against the photos' own GPS and time: the camera was aimed 34–40° up, as it was.
- **Main camera, leaning phone**: 5 shots aimed ~55° up in 5 directions, 0.12 km.
- **End-to-end sessions**: New Haven, Sydney (mirrored selfies) and Reykjavik, each 0.15–0.41 km from truth.
- **The Moon in frame** (saturated disc + glare, offset by parallax): photos still solve to < 5″ and are flagged.
- **Satellites** (CelesTrak elements from 18 Dec 2026, real passes):
  - SGP4 geometry matches satellite.js look angles to 0.01°.
  - The trail detector is sub-pixel accurate (≤ 0.1 px off the line) and finds no trails in stars + noise.
  - Identification works against the full 15,877-object catalogue (every Starlink) in about 1 s.
  - A single shot with two trails is fixed to < 1 km, and a lone trail on an uncalibrated shot is
    refused rather than guessed.
  - The fix survives clock errors and element drift, and fake aircraft trails are rejected.

Plate-solve acceptance needs three independent tests to pass:
- a Poisson false-alarm probability (corrected for the number of hypotheses tried) below 10⁻⁴;
- most of the brightest detections are catalog stars;
- brighter detections match brighter stars (rank correlation).

## Run it

```
npm install            # astronomy-engine, exifr, satellite.js (vendored into web/vendor by `npm run vendor`)
npm test
npm run serve          # http://localhost:8765
```

An iPhone needs **HTTPS** for motion sensors and offline install. For a quick test,
`cloudflared tunnel --url http://localhost:8765` gives a temporary https link. The permanent copy is on
GitHub Pages (the `gh-pages` branch = the `web/` folder). Publish changes with `npm run deploy`.

## Layout

```
web/              the app (no build step)
  lib/astro.js      apparent star places, zenith <-> lat/lon, refraction, EXIF time
  lib/detect.js     star detection + centroids + local-sky photometry
  lib/plate.js      lost-in-space plate solver + camera model + acceptance tests
  lib/locate.js     self-calibrating position fit
  lib/streaks.js    satellite-trail detection
  lib/sats.js       element sets, SGP4 directions, trail identification + satellite position fit
  lib/pipeline.js   photo -> solution; session -> fix (with refraction iteration)
  lib/session.js    tilt statistics, photo/tilt pairing, formatting
  lib/sim.js        synthetic skies/sessions (tests + Demo mode)
  worker.js         heavy lifting off the UI thread
  app.js / index.html / style.css / sw.js (offline cache)
tools/            catalog build, vendoring, icons, dev server
test/             node:test suites + real-photo fixture
```

## Known limits / next steps

- **Not yet field-tested on an iPhone.** Real accelerometer noise and temperature drift will set the
  true accuracy.
- Accelerometer and photo are paired by time (closest reading within 5 min), so keep to one photo per
  tilt reading.
- Photo time comes from EXIF (`DateTimeOriginal` + offset, + half the exposure). The phone clock must be
  right: 1 s ≈ 0.46 km of longitude at the equator.
- Satellite fixes assume you're near sea level: being high up shifts low-elevation satellites. Mountain
  users should expect some extra error (not yet modelled).
- Satellite fixes need the photo's EXIF exposure time to be roughly right. How iPhone Night mode reports
  stacked exposures isn't verified yet; the timing gate is ±20 s to allow for it.
- Method 2 (water-pan artificial horizon, no accelerometer at all) shares this solver and comes next.

## Credits

Star catalog: [HYG Database](https://github.com/astronexus/HYG-Database) v4.1, CC BY-SA 4.0 (Hipparcos-derived).
Satellite elements: [CelesTrak](https://celestrak.org) (T.S. Kelso). Orbits: [satellite.js](https://github.com/shashwatak/satellite-js) (MIT).
Astronomy: [astronomy-engine](https://github.com/cosinekitty/astronomy) (MIT). EXIF: [exifr](https://github.com/MikeKovarik/exifr) (MIT).
Test photo: "Night sky, Esino Lario, Wikimania 2016" by Kenrick95, CC BY-SA 4.0.
