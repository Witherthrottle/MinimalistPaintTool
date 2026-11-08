# Handoff: synthetic data → GRU → recommendation toolbar

Brief for a Claude Code session (or a person) picking up this repo. Read it all before changing anything.

## 1. The goal

The human-participant logging phase did not produce usable data. Instead:

1. **Generate** realistic tool-use interaction data with a simulated user ("the model").
2. **Train** the GRU next-tool predictor on that data.
3. **Ship** an adaptive recommendation toolbar driven by the trained GRU, and verify it works in the app.

Done means: a dataset file in the app's log format, a trained `js/models/gru_default.js` with reported top-1/top-3
accuracy on held-out data, the app running in `phase: 'adaptive'` showing GRU suggestions, and a short results note.

## 2. Overview of the project

A browser paint tool (plain HTML/CSS/JS, no build step, no framework) built for an HCI study on tool selection and
adaptive toolbars. Open `index.html` through any static server (`python -m http.server 8765`) — `file://` won't run it.

| File | What it does |
|---|---|
| `index.html` | Loads every script in order, with `?v=N` cache-busting (bump N when you ship). |
| `js/config.js` | `phase: 'logging'` (static UI, no predictions) or `'adaptive'` (suggestions on). Upload URL/token. |
| `js/tools-def.js` | 19 real tools in 5 clusters. **`MP.TOOL_IDS` order is the one-hot order of the model — never reorder, only append.** Per-tool defaults. |
| `js/main.js` | App core. `selectTool()` logs a `tool_change` event with `from`, `to`, `method`, `features` (8-dim context vector) etc. |
| `js/predictors.js` | `MP.FEATURES` (feature vector definition), `MP.PRIOR` (hand-made transition prior), predictors: random, frequency, Markov, GRU. `PredictionEngine` with modes `static`, `adaptive-generic`, `adaptive-personalized`. `MP.sequencesFromRecord()` turns a session log into training sequences. |
| `js/gru.js` | Single-layer GRU: inference, BPTT + Adam training, JSON (de)serialisation. Same code runs in browser and Node. |
| `js/models/gru_default.js` | Shipped generic GRU (`window.MP.DEFAULT_GRU`). Currently a placeholder trained on the synthetic prior. **Not currently loaded by `index.html`** — add a `<script>` tag for it before `predictors.js`. |
| `js/suggest.js` | The adaptive "Suggested" zone: top-k tools as a floating bar or radial menu near the pen, with stability rules (dwell time, pinned slots, hysteresis). |
| `js/ui.js` | Menubar, clustered toolbar with flyouts, options bar, panels. Also contains **deliberate clutter**: decoy menus/items/tools that look like real ones but only toast "not available" and log `clutter_click`. Do not remove it — it is the study manipulation that makes the adaptive toolbar worth having. |
| `js/study.js`, `js/study-account.js`, `js/tasks.js` | Study flow: participant accounts, 12 Phase 1 tasks, questionnaires (NASA-TLX, SUS), researcher settings (condition, predictor, k, style, model import/training). |
| `js/logger.js`, `js/uploader.js`, `server/*.php` | Event logging to IndexedDB, export JSON/CSV, upload to the Hostinger PHP endpoint. |
| `tools/train-gru.js` | Offline Node trainer using the same `gru.js`. |
| `DEPLOY.md` | Hostinger deployment (`git pull` in `public_html`). |

### Model input/output (the contract — keep it)

- Each training example = one tool switch. Input = one-hot(`from` tool, 19 dims) ⊕ `MP.FEATURES.vector(ctx)` (8 dims):
  `layerCount, logZoom, selectionActive, secInTool, strokesInTool, lastStrokeLen, lastPressure, undoRecent`
  (normalised to roughly 0..1 / −1..1 — use `MP.FEATURES.vector()`, don't hand-normalise).
- Target = the `to` tool. A session = one sequence; the GRU hidden state carries across switches.
- Log format the trainer accepts: a session record `{ meta: {sessionId, ...}, events: [...] }`, an array of them,
  or `{ sessions: [...] }`. Only events with `type: 'tool_change'` and `from`, `to`, `features` are used.

## 3. Step 1 — generate synthetic data

Write `tools/simulate.js` (Node, loads `util.js`, `tools-def.js`, `predictors.js` the same way `train-gru.js` does)
that outputs `data/synthetic-sessions.json` in the log format above. Do **not** just resample `MP.PRIOR` — the
existing `--synthetic` mode already does that, and a GRU trained on it only learns a first-order Markov chain.
The data should contain structure a recurrent model can exploit and a Markov model can't. Suggested simulated user:

- **Task scripts** matching the 12 tasks in `js/tasks.js` (trace-and-color, scene from reference, fix messy sketch,
  layered illustration). Each script is a sequence of phases, e.g. *sketch* (pencil, eraser) → *ink* (pen, eraser)
  → *flat colour* (lasso/rectselect → bucket, eyedropper) → *shade* (brush, airbrush, smudge) → *adjust*
  (rectselect → move/transform). Phase decides which tools are likely.
- **Detours that return**: eyedropper/colorpicker/eraser usually go back to the tool used *before* them (needs memory).
- **Context that matters**: selection active → move/transform/bucket more likely; high zoom → pencil/eraser/smudge;
  many strokes in a drawing tool → eraser or colour detour; undo recently → eraser.
- **Individual differences**: 20–40 simulated "participants", each with their own tool preferences
  (e.g. pen-lover vs brush-lover, uses smudge or never does), noise level, and session length (40–150 switches).
- Realistic context values per switch: `msInTool`, `strokesInTool`, `lastStrokeLen`, `lastPressure`, `zoom`,
  `layerCount`, `selectionActive`, `undoRecent` → `features = MP.FEATURES.vector(ctx)` rounded to 4 dp.
- Seeded RNG so the dataset is reproducible. Write `meta: { sessionId, participantId, synthetic: true, task }`.
- Split by **participant** (not by switch) into train / test files so the evaluation isn't leaky.
- Optional realism check: drive the real app in a browser (Playwright/the browser pane) with scripted
  `app.selectTool(...)` calls to confirm the generated events match what the app itself logs.

Be explicit in the results note that this data is simulated, so accuracy numbers describe the simulator, not people.

## 4. Step 2 — train and evaluate the GRU

```bash
node tools/train-gru.js js/models/gru_default.js data/synthetic-train.json --epochs 40 --hidden 24 --lr 0.01
```

- Add a small `tools/evaluate.js` that scores **top-1 / top-3 accuracy on the held-out test file** for: frequency,
  Markov (`MP.countsFromRecords` + the Markov predictor) and the GRU. The GRU should beat Markov; if it doesn't,
  the simulator has no sequential structure — fix the simulator, not the model.
- Try a few `--hidden` (16/24/48) and epoch values; keep the best by test top-3. Report the table.
- Output stays `js/models/gru_default.js` (writes `window.MP.DEFAULT_GRU = {...}`). Keep `tools`/`featureNames`
  in the JSON identical to `MP.TOOL_IDS` / `MP.FEATURES.names`.

## 5. Step 3 — recommendation toolbar

Most of this already exists; the job is to switch it on and make it good.

1. `index.html`: add `<script src="js/models/gru_default.js?v=N"></script>` before `predictors.js`; bump all `?v=`.
2. `js/config.js`: `phase: 'adaptive'`.
3. Default researcher settings (`js/study.js`, ~line 70): `condition: 'adaptive-generic'`, `predictor: 'gru'`
   (check the exact id in `PredictionEngine.PREDICTORS`), `k: 3`, `style: 'bar'`.
4. Check `js/suggest.js` in the browser: suggestions appear near the pen, never change mid-stroke, pinned slots
   stay put, clicking a suggestion selects the tool and logs `method: 'suggestion'`.
5. Make sure suggestions only contain **real** tools (never the clutter decoys in `ui.js`).
6. The static quick bar (`staticBar` in config) is for the logging phase; hide it (`[]`) in adaptive mode so it
   doesn't compete with the suggestion bar.
7. Personalised mode (`adaptive-personalized`) fine-tunes the GRU on the current user's switches — verify it runs
   without errors after ~20 switches.

Verify in a browser: no console errors (a 404 for `js/config.local.js` is expected locally), suggestions change
sensibly as you switch tools (e.g. after lasso, move/bucket appear).

## 6. Deliverables

- `tools/simulate.js`, `tools/evaluate.js`, `data/synthetic-{train,test}.json` (or a script that regenerates them).
- Retrained `js/models/gru_default.js`.
- Adaptive toolbar enabled and verified.
- `RESULTS.md`: simulator design, dataset size, accuracy table (frequency / Markov / GRU, top-1 / top-3),
  chosen hyperparameters, screenshots of the suggestion bar, and the caveat that the data is synthetic.
- Commit on a branch and open a PR. Deploy is `git pull` on the Hostinger server (see `DEPLOY.md`).

## 7. Don'ts

- Don't reorder `MP.TOOL_IDS` or `MP.FEATURES.names` (breaks every saved model and log).
- Don't remove the clutter in `ui.js`.
- Don't commit `server/config.php` or `js/config.local.js` (server secrets, git-ignored).
- Don't present synthetic results as human data.
