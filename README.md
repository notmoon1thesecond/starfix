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

## Use it

1. Somewhere dark, lay the phone **flat, screen up**.
2. Camera app → **front camera** → Night mode, 3 s timer → shoot. Don't pick the phone up.
3. Switch to Starfix → **Record tilt** (hands off for 5 s).
4. **Turn the phone ~70°** where it lies; repeat for 4–6 shots in total (aim for 180°+ of turning).
5. **Add photos** → **Compute position**.

**Run demo** synthesises a full session (5 star photos plus biased tilt readings at a known location)
and runs the real pipeline on it, so you can see the whole thing work without a night sky.

## Validation

`npm test` runs 29 tests:
- **Sky math** against astronomy-engine: apparent star places agree to < 2″ (~60 m).
- **Plate solver** on simulated skies: 60–90° fields of view, wrong focal guesses, mirrored images,
  light pollution, and pure noise, which must be *rejected*.
- **A real phone photo**: Nokia Lumia 1020, 4 s handheld, by Kenrick95 (CC BY-SA 4.0). It solves with
  64 stars and a 10⁻⁹⁴ false-match probability. Independent check: at the photo's EXIF time and GPS
  position, the solved image centre is 88.5° up, i.e. the photographer aimed straight up, as expected.
- **End-to-end sessions**: New Haven, Sydney (mirrored selfies) and Reykjavik, each 0.15–0.41 km from truth.
- **The Moon in frame** (saturated disc + glare, offset by parallax): photos still solve to < 5″ and are flagged.

Plate-solve acceptance needs three independent tests to pass:
- a Poisson false-alarm probability (corrected for the number of hypotheses tried) below 10⁻⁴;
- most of the brightest detections are catalog stars;
- brighter detections match brighter stars (rank correlation).

## Run it

```
npm install            # astronomy-engine + exifr (vendored into web/vendor by `npm run vendor`)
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
- Method 2 (water-pan artificial horizon, no accelerometer at all) shares this solver and comes next.

## Credits

Star catalog: [HYG Database](https://github.com/astronexus/HYG-Database) v4.1, CC BY-SA 4.0 (Hipparcos-derived).
Astronomy: [astronomy-engine](https://github.com/cosinekitty/astronomy) (MIT). EXIF: [exifr](https://github.com/MikeKovarik/exifr) (MIT).
Test photo: "Night sky, Esino Lario, Wikimania 2016" by Kenrick95, CC BY-SA 4.0.
