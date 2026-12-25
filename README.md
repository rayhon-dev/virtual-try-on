# Virtual Try-On 

A browser-only **2D virtual try-on** for outerwear. A user uploads a full-body photo and gets a
standard-pose avatar. They try on catalog garments, and the app:

- recommends the **best size** (S/M/L/XL) from body vs. garment measurements in cm;
- draws the garment on the avatar at its **real physical size**, so a size that is too small
  *looks* too small and a size that is too big *looks* too big;
- explains the fit per zone (chest, waist, shoulders, sleeve, length) with a verdict, a plain-language
  recommendation, on-body fit labels and a colour fit map.

**Key idea:** AI is used **once per user** (avatar) and **once per garment** (catalog preparation),
never per try-on. Trying on and switching sizes run locally in the browser, instantly and for free.


---

## Quick start (for anyone who downloads the project)

You need: **Python 3** (only to serve the files; any static web server works) and a recent **Chrome / Edge** browser.
No `npm install`, no build step.

```bash
git clone https://github.com/rayhon-dev/virtual-try-on.git
cd virtual-try-on
python3 -m http.server 8000
```

1. Open http://localhost:8000 (redirects to `dressing.html`). ES modules and MediaPipe do not load from `file://`,
   so a local server is required. While developing, keep DevTools → Network → **Disable cache** on (or run
   `npx http-server -p 8000 -c-1`), otherwise the browser may keep running old JS (hard refresh: Ctrl+Shift+R).
2. **Without any key** you can already: pick a demo model, try on the built-in garments, switch sizes, see the fit
   verdict, and use the admin page (`admin.html`) including "Measure from a photo" (no AI is used there).
3. **With a Gemini key** (below) you also get: avatar redraw from a user's photo, and automatic garment categories and
   size-chart reading in the admin.
4. Check that everything works: `for f in photoMeasure cameraGuide garmentAI sizeLabels chartBuilder trainingData; do node tests/$f.test.mjs; done`
   (Node 18+; all should print "passed").

The camera in "Take it with the camera" only works on `https://` or `localhost` (so on a phone it needs the site to
be served over HTTPS, e.g. GitHub Pages).

### Gemini API key (avatar generation, garment analysis)

Get a free key at https://aistudio.google.com/apikey, then copy `js/local-config.example.js` to `js/local-config.js`
and put the key there (`export const GEMINI_API_KEY = '...'`).
`js/local-config.js` is git-ignored. **Demo only:** the key is used from the browser; before any public
deployment it must move to a server-side proxy. Never put the key in chat, code or git, and never serve
this folder through a public tunnel while the file is inside it (`http.server` serves every file).

---

## How it works

### How to photograph a garment for "Measure from a photo"
1. Lay the garment **flat, smooth, neckline at the top**, on a floor/bed sheet of a **different colour** (not white).
2. Put a white **A4 sheet** next to it, **not touching** the garment (also not the sleeve end).
3. Hold the phone **straight above** (not tilted); the sheet should fill about **25-35%** of the picture and the whole
   garment must be in it. Light evenly, no shadows over the sheet.
4. In `admin.html` choose the garment type first (**Hoodie** cuts the hood off), load the photo, check the coloured points
   (drag any that are wrong; yellow messages tell which ones look suspicious), then press "Use these measurements".
   Sideways photo: "Rotate 90°". Size and step between sizes: the fields above the picture.

### 1. Admin adds a garment (`admin.html`, once per garment)
1. In Gemini (Pro), the shop photo is put on the **standard mannequin** ("step A", worn reference).
2. The worn reference is uploaded; MediaPipe Pose finds the mannequin's joints (`refPose`).
3. **Cut garment**: the garment is cut out of the worn reference in the browser (background, head,
   skin, the mannequin's white T-shirt and leggings are removed). Options: mannequin legs
   black/green, neckline closed/open V, light garment. It keeps the mannequin's frame, so no manual
   anchors or alignment are needed.
4. Clean-up tools: Magic Eraser, Brush Eraser, Restore Brush.
5. Garment data: category, type, design fit (fitted/regular/relaxed/oversized), sleeve type,
   length style (regular / long coat), stretch, "AI image looks like size", size chart (cm).
   - **AI fills it:** `garmentAI.js` asks Gemini once for the categories and can read a size-chart picture
     (OCR). The admin only checks and fixes. Without a chart the template chart is used (never invented cm).
   - **Measure from a photo (no AI):** photo of the real garment lying flat next to an A4 sheet →
     `photoMeasure.js` finds the sheet, straightens the picture (1 px = known mm), cuts the garment out,
     suggests the measuring points (shoulders, armpits, hem, cuff) and computes chest / length / shoulder /
     sleeve / hem. The admin drags the points if needed; lines show their length in cm and a warning appears
     when the chest is far from the hem (usually wrong armpit points). "Rotate 90°" fixes a sideways photo.
     "Take it with the camera" (phone, needs HTTPS or localhost) guides the distance/tilt and auto-captures.
6. Saved in the browser's IndexedDB.

### 2. User creates an avatar (`dressing.html`, once per user)
1. Photo check (`photoCheck.js`) → Gemini redraws the person in a standard pose: white T-shirt,
   black leggings, arms slightly away from the body, hair tied back, grey background, 3:4, body width
   preserved (prompt in `js/core/avatarGen.js`) → output check (`geminiValidate.js`).
2. MediaPipe Pose: 33 landmarks + person mask, height in pixels.
3. Measurements: the user enters height; the others are **estimated from the photo** and must be
   confirmed or corrected by the user.

### 3. Dressing room (every try-on, no AI)
1. **Fit engine** (`js/core/fitEngine.js`): per zone `ease = garment − body` (cm) is compared with the
   target range of the fit preference → tooTight / tight / good / loose / tooLoose → weighted score
   (the worst zone caps the score) → best size.
2. **Placement**: mannequin landmarks → user landmarks at real cm scale; sleeves rotated to the user's
   arms; sleeve length, hem and width change relative to the reference size (mild exaggeration).
3. **Compositing**: clean plate (T-shirt/arms around the garment), hole filling, defringe, edge
   softening, contact shadow, head redraw.
4. **Output**: verdict badge, recommendation relative to the garment's design fit, fit labels,
   fit map, size pills coloured by verdict. A far-too-small size is not stretched onto the body; a
   "too small" message is shown instead.

---

## Project structure

```
index.html            redirect to dressing.html
dressing.html         avatar creation + dressing room
admin.html            add garments (cut, size chart, save)
css/                  base.css (tokens), pages.css (layout), dressing.css, admin.css
js/pages/dressing.js  dressing room logic (placement, compositing, fit UI, grid mode)
js/pages/admin.js     admin logic (reference pose, cut garment, brushes, save)
js/core/fitEngine.js  size/fit calculation
js/core/avatarGen.js  Gemini avatar generation + prompt
js/core/geminiValidate.js, photoCheck.js   input/output checks
js/core/garmentImage.js   background removal, Magic Eraser
js/core/garmentStore.js   garments in IndexedDB
js/core/garmentAI.js      Gemini garment analysis + size-chart reading, chart building/validation
js/core/sizeLabels.js     size labels (S/M/L, numeric) helpers
js/core/photoMeasure.js   A4 detection, straightening, garment mask, measuring points (pure pixel code)
js/core/cameraGuide.js    live-camera checks (sheet size, tilt, cut-off) and auto-capture counter
js/core/chartBuilder.js   size chart tables from measured/known values
js/core/trainingData.js   saves photo + corrected points as training data (IndexedDB), JSON export
js/core/storage.js        body measurements (fields, validation, localStorage)
js/core/data.js           JSON loading
js/ui/catalogPanel.js     catalog helpers
data/fitRules.json        fit rules (zones, target ranges, penalties)
data/garments.json        built-in catalog
data/defaultCharts.json   size chart templates for the admin
lib/mediapipe/            MediaPipe Tasks Vision + pose model (local)
assets/garments/          built-in garment images
docs/                     personal notes (local only, git-ignored)
tests/                    unit tests (Node) + visual test pages
tools/                    import-catalog.mjs (publishing), model_api.py (3D experiment, optional)
assets/mannequins/        standard mannequin images
assets/3d-test/           3D experiment outputs (not used by the app)
```

Storage: garments → IndexedDB `vto-garments`; avatar → IndexedDB `FitCheckDressingDB`;
measurements → localStorage `fitcheck.body.v1`. Everything stays in the current browser.

---

## Tests

Node (no install needed): `for f in photoMeasure cameraGuide garmentAI sizeLabels chartBuilder trainingData; do node tests/$f.test.mjs; done`

- `tests/photoMeasure.test.mjs` (17 cases, synthetic photo with known geometry), `cameraGuide`, `garmentAI`,
  `sizeLabels`, `chartBuilder`, `trainingData`.
- `tests/fitEngine.test.html`: 32 fit engine cases (also runnable with Node via `runAll`).
- `tests/photoCheck.test.html`: photo validation.
- `tests/tryon-grid.html`: **visual test grid**. It renders every test avatar (7 body types in
  `tests/fixtures/avatars/`) × every garment in one table, in Best/S/M/L/XL, with optional fit map.
  It is read-only (`dressing.html?grid=1` never saves). Use it after every visual change.

---

## Why 2D "template fit" (and not 3D or per-try-on AI)

- **3D (tried first, Three.js):** looked unrealistic; real 3D garments need the brand's 3D pattern
  files, which most shops do not have.
- **2D warping of flat product photos (tried second):** looked pasted on, sleeves did not follow the
  arms, every garment needed manual anchor points.
- **AI image per try-on:** realistic but expensive and slow, and it does not show size differences.
- **Template fit (current):** works with any shop photo + size chart, AI only once per user/garment,
  realistic photo-based avatar, size differences visible in the picture and in the numbers.

## Measuring from a photo: accuracy (honest)

Tested on 6 real garments (T-shirt, blazer, puffer jacket, hoodie, cardigan, sweater) against a tape measure.

- **Plain garments (T-shirt, blazer):** fully automatic result within about 3 cm on every measure.
- **Harder garments (hoodie, cardigan, sweater, puffer):** the automatic points are wrong in places (errors of 9-13 cm
  on chest, shoulder, sleeve or ribbed hem). The admin page shows a yellow warning for each suspicious value
  (chest vs hem, shoulder vs chest, sleeve vs length); after the admin drags the flagged points (about a minute) every
  measure is within about 4 cm of the tape (most within 1-2 cm).
- With correctly placed points the geometry itself is accurate to 1-2 cm, so the remaining error is automatic point
  placement. The rules were tuned on only 6 garments: expect larger automatic errors on new types.
- **To remove the manual step** a keypoint model must be trained on labelled flat-lay garment photos (rough estimate: 200-300
  photos for a usable prototype, 500-1000 for reliable 1-2 cm). Every garment confirmed in the admin is kept as training data (photo + suggested and corrected points, this browser only,
  see "Training data" below).
- Best photo: sheet about 25-35% of the picture, camera straight above (tilt under 3%), contrasting floor, sheet not
  touching the garment. Puffy garments add parallax error. A hood is cut off (garment type Hoodie) because it does not
  decide the fit. Tried and rejected: Gemini placing the points (unstable between photos). Similar systems in the
  literature report about 1-3% error under controlled conditions.

## Training data (for a future automatic point finder)

In the admin, "Use these measurements in the chart" also keeps the straightened photo and the measuring points (what the
program suggested and what the admin corrected them to, plus how far each point was moved) in this browser's IndexedDB
(`vto-training`). The checkbox next to the button turns it off. Nothing is sent anywhere. "Export training data (N)"
downloads everything as one JSON file (`fitcheck-keypoints-v1`) to train a keypoint model later. Back it up from time
to time: clearing the browser data deletes it. Only keep garments whose points are correct.

## 3D experiment (not part of the app)

A 3D avatar + garment try-on was tried through an external model API (`tools/model_api.py`, viewer
`tests/viewer3d.html`, outputs in `assets/3d-test/`). The API token is read only from the
`MODEL_API_TOKEN` environment variable. Result: needs per-garment 3D generation, too slow/inconsistent for
the catalog, so the app stays 2D.

## Limitations

2D does not re-simulate folds for each body; results depend on a standard-pose avatar; demo size
charts are estimated (except one real garment); women's outerwear only for now; data is per browser
(no server); the API key is client-side (demo only); user photos are sent to Google.

## Roadmap

Server catalog + API proxy + privacy controls → men's mannequin → automated garment preparation in
the admin → multiple garments at once → mobile UI → bottoms → shop widget / marketplace integration.

## Publishing (so every visitor sees the garments)

Garments created in `admin.html` live only in that browser (IndexedDB). To publish them:

1. `admin.html` → **Export all garments for publishing** → `catalog-export.json` is downloaded.
2. `node tools/import-catalog.mjs path/to/catalog-export.json` → images go to `assets/garments/`,
   data to `data/garments.json`.
3. Commit, push, and serve the repo as a static site (e.g. GitHub Pages).

Visitors without a photo can pick a **demo model** (`data/demoAvatars.json`, `assets/demo-avatars/`).
On the public site there is no Gemini key, so an uploaded photo is used as-is (no AI redraw).
