# Virtual Try-On 

A **2D virtual try-on** for outerwear (browser front end + Django back end). A user makes a
standard-pose avatar and saves it in their profile. They try on catalog garments, and the app:

- recommends the **best size** (S/M/L/XL) from body vs. garment measurements in cm;
- draws the garment on the avatar at its **real physical size**, so a size that is too small
  *looks* too small and a size that is too big *looks* too big;
- explains the fit per zone (chest, waist, shoulders, sleeve, length) with a verdict, a plain-language
  recommendation, on-body fit labels and a colour fit map.

**Key idea:** AI is used **once per user** (avatar) and **once per garment** (catalog preparation),
never per try-on. Trying on and switching sizes run locally in the browser, instantly and for free.


---

## Quick start (for anyone who downloads the project)

You need: **Python 3** and a recent **Chrome / Edge** browser. No `npm`, no build step.

```bash
git clone https://github.com/rayhon-dev/virtual-try-on.git
cd virtual-try-on/backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env            # edit it yourself; git-ignored
python manage.py migrate
python manage.py seed_demo      # 4 demo garments (2 women, 2 men); without it the dressing room is empty
python manage.py createsuperuser
python manage.py runserver 8000
```

1. Open http://localhost:8000 (the dressing room). Django serves the frontend and the API on one origin, so
   there is nothing else to start. Details, API and permissions: [backend/README.md](backend/README.md).
2. Pages: `login.html` -> `profile.html` (make the avatar, enter or measure the body, then "Go to the dressing room") -> `dressing.html`
   (shows the user's own avatar). `admin.html` is the garment studio (admins only).
   **Guests** can pick a demo model, try on the catalogue and switch sizes. **Logged-in users** (register on
   `login.html`) keep their own avatar and measurements in the profile. **Staff** (`createsuperuser`, or tick "staff" in
   `/admin/`) can open `admin.html` to add garments.
   Garments live in the database (not in git), so a fresh copy starts empty: `seed_demo` loads the demo set from `backend/seed/`
   (safe to run again). To change the set, on the computer that has the garments: `python manage.py export_catalog <garment-id> ...`
   (or `--all`) rewrites `backend/seed/`; commit that folder. `backend/seed/` holds only garment records and cut-out pictures, no user data.
3. Garment AI (categories, size-chart reading) needs a free Gemini key in `backend/.env` (`GEMINI_API_KEY`), see below.
   Without it everything else works, including "Measure from a photo" (no AI).
4. Tests: `cd backend && python manage.py test` and, from the project folder,
   `for f in tests/*.test.mjs; do node $f | tail -1; done` (Node 18+; all should say "passed").

The camera in "Take it with the camera" only works on `https://` or `localhost`; on a phone the site must be served over HTTPS.

### Gemini key (garment analysis, size-chart reading)

Get a free key at https://aistudio.google.com/apikey and write it into `backend/.env` yourself (`GEMINI_API_KEY=...`);
restart the server. The browser never sees the key: `admin.js` asks `POST /api/ai/gemini/`, the server adds the key.
Staff only, 100 requests/hour per user. Never put the key in chat, code or git.

**Avatars.** Generating an avatar from a user's photo through the API needs a paid image model, so it is off
(`AVATAR_AI_ENABLED=0`). Instead the profile offers "copy the prompt" -> the user makes the avatar in the Gemini app by hand ->
uploads the ready picture; MediaPipe checks it in the browser. The user's own photo is never uploaded to this site.
(`js/local-config.js` with a key is only used by the old direct avatar generation and can be left out.)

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
6. Saved to the server catalogue (`POST /api/garments/`, staff only), visible to every user.

### 2. User creates an avatar (`dressing.html`, once per user, needs login)
1. The user copies the prompt (`PROMPT` in `js/core/avatarGen.js`), makes the avatar in the Gemini app (white T-shirt,
   black leggings, arms slightly away from the body, grey background, 3:4) and uploads it. Photo check (`photoCheck.js`)
   runs in the browser. Direct generation from a photo (`AVATAR_AI_ENABLED=1`) still exists but is off.
   The picture is saved in the profile (`PUT /api/me/avatar/`, private).
2. MediaPipe Pose: 33 landmarks + person mask, height in pixels.
3. Measurements: the user enters height; the others are **estimated from the photo** and must be
   confirmed or corrected by the user, then saved in the profile (`PATCH /api/me/profile/`).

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
js/core/api.js            fetch wrapper (session cookie, CSRF), login/register
js/core/authBar.js        login / logout bar on every page
js/core/garmentCatalog.js garment catalogue from the API
js/core/profileStore.js   profile + avatar API, browser-cache owner check
js/core/garmentAI.js      Gemini garment analysis + size-chart reading, chart building/validation
js/core/sizeLabels.js     size labels (S/M/L, numeric) helpers
js/core/photoMeasure.js   A4 detection, straightening, garment mask, measuring points (pure pixel code)
js/core/cameraGuide.js    live-camera checks (sheet size, tilt, cut-off) and auto-capture counter
js/core/chartBuilder.js   size chart tables from measured/known values
js/core/trainingData.js   saves photo + corrected points as training data (IndexedDB), JSON export
js/core/bodyMeasure.js    body measurements from front + side photos (silhouette, checks, calls the model)
js/core/bodyModel.js      trained ridge regression: silhouette widths/depths + height/weight/gender -> chest/waist/hip/shoulder
js/core/bodyModelData.js  GENERATED coefficients of that model (tools/bodym/export_js.py), do not edit by hand
js/core/chartCalibration.js  size chart length/shoulder made to agree with the garment photo (at load time)
js/core/fitMetrics.js     try-on quality metrics (hem, collar, shoulder, sleeve errors in cm) for tests/tryon-grid.html
js/core/storage.js        body measurements (fields, validation, localStorage)
js/core/data.js           JSON loading
js/ui/catalogPanel.js     catalog helpers
data/fitRules.json        fit rules (zones, target ranges, penalties)
data/garments.json        old built-in catalog without pictures (size charts used by the fit-engine tests and `manage.py import_catalog`; the app reads the API)
data/defaultCharts.json   size chart templates for the admin
lib/mediapipe/            MediaPipe Tasks Vision + pose model (local)
assets/                   logo, demo avatars (6 standard avatars), mannequins, pose guides
tests/                    unit tests (Node) + visual test pages
tools/bodym/              training of the body-measurement model (Python)
```

Storage: garments, profiles and avatars live on the server (SQLite + `backend/media`, `backend/private_media`).
The browser keeps only a cache of the logged-in user's avatar (IndexedDB `FitCheckDressingDB`) and measurements
(localStorage `fitcheck.body.v1`); the cache is wiped when another account logs in. Training data stays local (`vto-training`).

---

## Tests

Node (no install needed): `for f in tests/*.test.mjs; do node $f | tail -1; done`; Django: `cd backend && python manage.py test`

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

## Why 2D

A 3D avatar + garment try-on was tried with an external model API: it needs per-garment 3D generation, which is too slow and
inconsistent for the catalog, so the app stays 2D (the experiment files were removed on 29 Dec 2026).

## Limitations

2D does not re-simulate folds for each body; results depend on a standard-pose avatar; demo size
charts are estimated (except one real garment); runs locally only (deployment is a later step, see backend/README.md);
the avatar is made by hand in the Gemini app (the user's photo goes to Google there, not to this site).

## Roadmap

Deployment → body measurements from two photos (front + side, in the browser) → men's mannequin → automated garment preparation in
the admin → multiple garments at once → mobile UI → bottoms → shop widget / marketplace integration.

## Publishing garments

Garments are added by staff in `admin.html` and saved on the server; every user sees them at once.

## Garment fit: chart agrees with the photo (29 Dec 2026)

The garment picture is drawn from its photo, but the "fits / too small" verdict comes from the size chart, which was
estimated by AI. They disagreed (hem up to 14 cm). `js/core/chartCalibration.js` fixes this at load time (nothing is saved):
the reference size's chart **length** is replaced by the length read from the image itself (collar to the lowest pixel in the
centre columns); other sizes keep their difference. Saved hem anchors are not trusted for this (one sweater had them on the cuffs).
Also: the hem target of the test metric counts from the shoulder-joint line (chart length minus collar rise), the expected
shoulder comes from the photo anchors, the collar centre is measured between the collar's two ends, and the garment width
below the armpit follows the avatar body (never narrower, at most +12 %). The avatar's own T-shirt is hidden within 8 cm of the garment.
Check with `tests/tryon-grid.html` (hem error went from 10-15 cm to under 1 cm on 6 avatars x 2 garments).
Collar and hem (29 Dec 2026): (1) the garment is rotated by the shoulder-line angle only at the shoulders and fades to no rotation at hip level,
so the hem hangs level on avatars with uneven shoulders (sleeves keep the full angle). (2) The size factor (XXL vs the reference size) is damped
to 30 % around the neck, so the neck opening is not stretched sideways on big sizes. (3) The collar top is read from the garment image and, if it
stands higher than a person's collar would (crew neck: at most ~4.5 cm above the shoulder joints, stand collar: 60 % of the way to the mouth), the
whole neck area is moved down with its shape kept (`collarDropCm`, at most 6 cm; the console prints `[collar]` numbers). (4) On a long jacket the
sleeve/torso boundary may not run inside the garment's own hem edge (hem corners were rounded like a sleeve). Not yet confirmed on all garments by eye.
Known open: sleeve gap ~5.5 cm on the pink sweater (probably its wide sleeve design), best-size label "XL too big" on the plus avatar,
short-sleeve cuff anchors.
Cleanup (29 Dec 2026): the old non-template "warp" drawing path (~420 lines of `dressing.js`) was removed, every garment is drawn by the
template fit. The optional MLS mode (`?fit=mls`, off by default, tested in `tests/mlsWarp.test.mjs`) was kept.
Size verdict: the shoulder zone no longer penalises looseness on an `estimated` chart (its shoulder is a guess; 46-57 cm vs 32-44 cm on the photo),
and the waist zone is skipped when the size chart is `estimated` (the waist of such a chart is guessed from the chest).

## Body measurements: trained model (29 Dec 2026)

The two-photo measurement uses a ridge regression trained on the public BodyM dataset (silhouettes + height + weight + gender -> tape
measurements) instead of the ellipse formula (width x depth at one row -> circumference, error 6-11 cm). One small formula per gender and
measurement (chest, waist, hip, shoulder); inputs: body width (front) and depth (side) in cm at 19 heights (20-56 % of the height below the head top)
plus height, weight and BMI; the coefficients are in `js/core/bodyModelData.js` (about 11 KB). **Nothing is trained in the browser or per user**:
training ran once (Python); the app only evaluates the formula (milliseconds, photos never leave the browser).
On BodyM test people the mean error is about 2.2-3.8 cm for chest/waist/hip and 0.8 cm for the shoulders.
**Real phone photos (2 women, 29 Dec 2026):** chest and shoulder good; the model pulls toward the average, so waist/hip of a slim person came out about
+6 cm wider and of a fuller person 6-7 cm narrower. Arm and torso length are not predicted by the model (rough formulas, low confidence).
No correction coefficient yet (errors have opposite signs): measure 8-14 more people (height, weight, tape chest/waist/hip/shoulder) first and
compare with `tests/body-benchmark.html`.
Pipeline (Python, `.venv-ml` with numpy + pillow; BodyM in `data/bodym/`, NOT in git: ~146 MB, listed in `.gitignore`):
`tools/bodym/extract.py` -> `fit.py` -> `export_js.py` (writes `js/core/bodyModelData.js`); `make_fixture.py` + `tests/bodyModel.test.mjs`
check that the browser code gives the same numbers as Python. BodyM: https://github.com/amazon-science/body-measurement (check its license before redistributing).
The side photo is accepted when one landmark of each left/right pair is visible (the far side is hidden in a pure profile).

## Body measurements from two photos (first version)

The profile page has no automatic guess from the avatar picture any more: the measurement form starts empty and is filled either by hand or
by "Measure from 2 photos". (The old single-picture estimate, `estimateMeasurementsFromPhoto` in `dressing.js`, is still used for demo models.) The "Use Demo Model" button and `assets/avatars2d` were removed (the 6 standard avatars replace them).
On a first real test the old avatar estimate was 3-4 cm off, the first two-photo version up to 15-27 cm off (arms merged with the torso);
the arm-cutting version (v2) has not been measured yet. Use `tests/body-benchmark.html` to compare predictions with a tape measure.

On `profile.html` (card on the right): "Measure from 2 photos". Front + side photo, whole body, fitted clothes, height
entered first. MediaPipe (pose + body outline) runs in the browser; `js/core/bodyMeasure.js` (pure maths, no DOM) turns the
body width (front) and depth (side) at chest / waist / hip level into circumferences (ellipse formula) and the joint span into
shoulder width. It refuses photos that are not full-body, not frontal / not sideways, and warns about tilted shoulders, leaning,
low contrast and arms merged with the torso. The photos never leave the browser; the numbers fill the form, the user corrects
them, and the profile stores them with `source: photo` and a confidence per value.

The ellipse formula described here is the first version; it now runs only when the trained model is unavailable and in the benchmark page.

## Next steps (planned, not done yet)

**Quality of the try-on**
- **Admin "Check fit" (first priority):** when a garment is saved, dress it automatically on ~8-15 standard avatars (the `tryon-grid` metrics), show a
  contact sheet, compare the saved anchors with the picture (hem / collar / cuff points) and block publishing while a result is red. A person still
  confirms the contact sheet: some defects (a flat collar) are fine by the numbers and wrong by eye.
- **Avatar rules check on upload:** arms away from the body, level shoulders, tight white T-shirt, neck visible; ask for a new photo with the reason.
- **More test avatars:** from 8 to 15-20 (different build, height, neck length, arm angle, skin colour, men and women) for `tests/tryon-grid.html`;
  a change is accepted only if the whole grid stays within the limits (hem, collar, shoulder).
- Regenerate the 6 standard avatars with the tight-white-T-shirt prompt; check the cuff anchors of short-sleeve garments (`checkAnchors` only repairs long sleeves).
- Sleeve gap and cuff metrics on wide / drop-shoulder garments (today partly a metric question, not a drawing error).
- Garment cutting: replace the colour heuristics by a clothes segmentation model (SegFormer-clothes, u2net_cloth_seg or SAM).
  Known small leftovers: a tiny dot at the sweater collar, a notch at a cuff; the hand brush fixes them. The newest edge rules
  (rim peeling, outline smoothing) were checked only on a pink sweater and a black T-shirt: test striped, denim, white and
  contrast-trim garments.

**Body measurements**
- Measure 8-14 more people (height, weight, tape chest / waist / hip / shoulder), compare with `tests/body-benchmark.html`, then decide on a small
  correction (tune on part of the people, check on the rest) or a retraining on phone silhouettes.
- Learning over time: with the user's consent store only the 41 model inputs + the tape values they typed (no photos), retrain from time to time on the
  server or locally; a new model replaces the old one only if it is better on people it never saw. The model is never trained in the user's browser.
- Statistics without pictures: send only numbers (garment id, avatar type, hem / collar error) to see which garments often fail.

**Production**
- Deployment (HTTPS, real DB, Redis for throttling).

