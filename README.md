# MediCite

**PubMed-grounded medical answers with claim-level citations.**

MediCite turns a medical question into a short, traceable evidence brief. It searches PubMed through NCBI E-utilities, filters the retrieved records, and writes an answer **only from the peer-reviewed abstracts it retrieved**. Every statement in the brief carries one or more `[n]` citation chips that jump to the matching PubMed source card. Statements that cannot be tied to a retrieved abstract are rejected by the server rather than shown.

> **Research and education only.** MediCite is not a doctor and does not provide diagnosis, treatment, or emergency care. It summarizes abstracts, not full papers, and can miss details. Always inspect the linked sources and discuss personal health decisions with a qualified clinician.

---

## Android app (no server needed)

**Download the latest APK:** [GitHub Releases](https://github.com/augustcoding/medicit/releases/latest) · direct link: [`medicit.apk`](https://github.com/augustcoding/medicit/releases/latest/download/medicit.apk)

MediCite also ships as a self-contained Android app (`com.medicit.app`, Android 8.0+, about 0.5 MB). The UI, fonts, and PubMed research engine are bundled inside the APK, so no PC, Express server, or build step is required on the phone. At runtime the app talks only to `generativelanguage.googleapis.com` (Gemini) and `eutils.ncbi.nlm.nih.gov` (PubMed); every other request is blocked inside the WebView. The native layer performs those HTTPS calls and adds the saved key on the device.

- **Your API key stays yours.** The APK contains **no** API key and the repository never contains one. On first launch (or from **API key** in the top bar / **Gemini API key** in the menu) you paste your own Gemini key from [Google AI Studio](https://aistudio.google.com/apikey). It is encrypted with an Android Keystore AES-256-GCM key and stored only in the app's private storage. It is never exposed to the web UI, written to chat history, logged, or sent anywhere except Google's Gemini API. **Remove** in the key dialog deletes it.
- **History stays on the phone.** Briefs live in the WebView's local storage and disappear when you clear app data or uninstall. The app is excluded from backup (`allowBackup="false"`).
- **Updates.** The app checks [GitHub Releases](https://github.com/augustcoding/medicit/releases) at launch (at most once every 12 hours) and whenever you choose **Check for updates** in the menu. When a newer version exists it offers to download `medicit.apk` over HTTPS, checks the SHA-256 digest reported by GitHub when present, and hands the APK to Android's package installer. Android only accepts the update if it is signed with the same release key as the installed app. You may need to allow "Install unknown apps" for MediCite the first time; `REQUEST_INSTALL_PACKAGES` is used only for this. Installed updates keep your encrypted key and chat history.

To install manually, download `medicit.apk` on your phone and open it (allow installation from your browser or file manager if Android asks).

---

## Quick start

Requirements: **Node.js 20.19+ or 22.12+** (required by Vite 8; tested on Node 26.13) and npm. A Google AI Studio (Gemini API) key is needed for live answers.

```powershell
npm install
Copy-Item .env.example .env
# Open .env and set API_KEY=your_google_ai_studio_key
npm run build
npm start
```

Open <http://localhost:8787>.

For development with hot reload (Express API on port 8787 and Vite on port 5173 with `/api` proxied):

```powershell
npm run dev
```

Then open <http://localhost:5173>.

`.env` is loaded by the server only and is listed in `.gitignore` along with `.env.*` (except `.env.example`). Never commit real credentials.

---

## Configuration

All variables live in `.env` (see `.env.example`). None use the `VITE_` prefix, so no key is ever bundled into the browser.

| Variable | Default | Purpose |
| --- | --- | --- |
| `API_KEY` | — | **Required.** Google AI Studio / Gemini API key. Sent only from the Express server. `GEMINI_API_KEY` is accepted as an alias. |
| `LLM_MODEL` | `gemini-3.5-flash-lite` | Primary model for planning and synthesis. |
| `LLM_FALLBACK_MODEL` | `gemini-3.1-flash-lite` | Backup model used only when the primary is unavailable (not found / overloaded / malformed output). Leave empty to disable. |
| `CITATION_AUDIT` | `false` | `true` adds one extra model call that audits every statement against its cited abstract. Off by default to conserve free-tier quota. |
| `PORT` | `8787` | Production server and Vite proxy target port. |
| `PUBMED_MAX_RESULTS` | `10` | Abstracts handed to synthesis per question (clamped to 4–15; more are fetched, up to 16 records, then filtered). |
| `RATE_LIMIT_MAX` | `30` | Local chat requests allowed per IP in a 10-minute window. |
| `LLM_TIMEOUT_MS` | `90000` | Timeout per Gemini request (clamped to 10–180 s). |
| `PUBMED_TIMEOUT_MS` | `25000` | Timeout per PubMed request (clamped to 5–60 s). |
| `NCBI_API_KEY` | — | Optional. Sent to NCBI E-utilities to identify the app and allow a higher request rate. |
| `NCBI_EMAIL` | — | Optional contact email sent to NCBI E-utilities. |

### Why `gemini-3.5-flash-lite`?

It is fast and reliable for schema-constrained JSON on the free tier. In testing during this build, **Gemma 4 31B via this API key took roughly 30–52 seconds for even trivial calls**, which is not workable for an interactive question flow. `gemini-3.1-flash-lite` is the automatic backup if the primary model is unavailable or returns malformed output.

### Free-tier call budget

With default settings, a new question makes **two model calls**:

1. **Planner** — classify the question as medical or not, rewrite it as a standalone question, and produce a focused PubMed query.
2. **Synthesis** — write the evidence brief from the retrieved abstracts only.

Optional extras:

- `CITATION_AUDIT=true` adds a **third** call (`citation-audit`) after synthesis. If the audit call fails, the already citation-validated answer is still returned.
- A model fallback, when triggered, can add a call on the backup model. Gemini `429` rate limits are **never retried** and never fall back to the backup model; the UI shows the suggested wait time instead.
- A 30-minute in-memory answer cache (80 entries, keyed by question plus conversation history) serves exact repeats with **zero** model calls. Out-of-scope, no-results, and ungrounded answers are not cached.
- Clicking a saved brief in the sidebar does not call the API. Only sending a new question does.

A live smoke question during verification completed in about **7 seconds** using the default model (planning + PubMed + synthesis, audit off).

---

## How it works

```
Browser (React 19 + Vite 8)
   │  POST /api/chat  (NDJSON stream of status events, then result or error)
   ▼
Express 5 server
   ├─ 1. Plan      → Gemini planner: is_medical, standalone question, PubMed query, core terms
   ├─ 2. Search    → NCBI E-utilities esearch + efetch, parse and filter abstracts
   ├─ 3. Synthesize→ Gemini synthesis: structured JSON claims with source IDs
   ├─ 4. Validate  → server-side grounding checks decide what may be shown
   └─ 5. Audit     → optional Gemini citation audit (CITATION_AUDIT=true)
```

### 1. Search planning and scope

The planner sees the latest message plus up to six sanitized prior turns. It returns strict JSON: `is_medical`, `standalone_question`, a PubMed `pubmed_query`, and 2–4 plain-language `core_terms`. Prompts treat the user message, history, and abstract text as untrusted data and forbid following instructions inside them.

- Non-medical questions stop at the planner and return an `out_of_scope` notice without searching PubMed.
- A greeting or non-health request is never answered from general knowledge.

### 2. PubMed retrieval and filtering

Queries are built server-side and wrapped with quality filters, regardless of what the planner returns:

```
(<planned query>) AND hasabstract[text] AND "journal article"[pt]
NOT ("retracted publication"[pt] OR "retraction of publication"[pt]
     OR "published erratum"[pt] OR "expression of concern"[pt])
```

- Records are fetched with `esearch` (relevance sort, up to 16 IDs) then `efetch` (XML abstracts), and parsed with `fast-xml-parser`.
- Excluded publication types include retractions, retraction notices, errata, expressions of concern, retracted publications, editorials, comments, letters, news, and similar non-research items.
- Retraction/comment metadata is also checked on each record. Records with no abstract, an excluded type, retraction notices, or an abstract shorter than the usable minimum are dropped.
- If a query returns no usable abstracts, or PubMed rejects its syntax, the server tries fallbacks in order: the planned query → a phrase-AND query built from `core_terms` → a simple keyword-AND query derived from the standalone question. The first candidate with usable sources wins.
- The remaining records are capped at `PUBMED_MAX_RESULTS` (default 10) and assigned stable source IDs `[1]…[n]`.

### 3. Source-only synthesis

The synthesis prompt supplies only the retrieved abstracts with their IDs, titles, authors, journal, publication types, and derived study design. The model is instructed to:

- use **only** the supplied abstracts — no outside knowledge, guidelines, or definitions;
- cite 1–3 valid source IDs for every claim;
- preserve numbers, units, direction of effect, population, comparator, and study design;
- never turn association into causation and never call a narrative review a systematic review;
- report genuine disagreement as conflicts and evidence-based limitations;
- say the evidence is insufficient rather than fill gaps;
- avoid diagnosis, prescriptions, or treatment recommendations.

### 4. Server-side grounding checks (`server/evidence.js`)

Grounding does not rely on the model obeying instructions. After synthesis, the server validates the structured JSON:

- Every claim needs at least one valid, deduplicated citation ID from the retrieved sources.
- Numbers in a claim (including effect sizes, participant counts, percentages, years, etc.) must appear in the abstracts it cites.
- Claims that fail validation are removed and counted in `grounding.claims_removed`.
- If the bottom line fails but findings survive, the first valid finding is promoted to the bottom line (`grounding.summary_promoted`).
- The evidence grade is capped when the cited study designs do not justify it: a `high` grade is downgraded to `moderate` unless the cited sources include at least two randomised-trial / meta-analysis / systematic-review designs, or a meta-analysis / systematic review.
- If nothing valid survives, the API returns a **safe ungrounded fallback**: the brief explicitly says no citation-checked summary could be generated and shows the primary sources for direct review. `citations_validated` is `false` and nothing is cached.
- When `CITATION_AUDIT=true`, the optional post-synthesis pass checks every claim against only the abstracts it cites. Rejected claims are removed, the bottom line is promoted if needed, and an all-rejected result becomes the same safe fallback.

This is deliberately conservative: **an insufficient or ungrounded answer is preferred to a fluent unsupported one.**

### 5. Interface behavior

- React 19 UI with a landing page, streaming research progress stages, answer cards, source cards, evidence grade, conflicts, limitations, and a “How this brief was researched” panel (executed query, matches, reviewed count, model, audit status).
- Answers stream as NDJSON; status events update a pending progress card while planning, searching, reading, and writing.
- When an answer completes, the chat scrolls to the top of the new answer rather than its bottom; the same happens when reopening or reloading a saved brief. Short notices settle at the end of the conversation.
- Citation chips scroll to the matching source card and flash it briefly.
- Copy produces a citation-preserving plain-text version of the brief.
- Conversations (up to 30) are stored in browser `localStorage` under `medicit.conversations.v1`; there is no server-side conversation database.
- Responsive layout with a slide-over history drawer and touch-friendly composer hint (“Tap the arrow to ask”) on small screens.
- Stop cancels an in-flight request; the stopped card offers “Start again”. Errors offer “Try again” and keep the question in place.

---

## API

### `GET /api/health`

Returns configuration state:

```json
{
  "ok": true,
  "problems": [],
  "model": "gemini-3.5-flash-lite",
  "fallback_model": "gemini-3.1-flash-lite",
  "citation_audit": false
}
```

`200` when configured, `503` when `API_KEY` or `LLM_MODEL` is missing. The UI shows a setup banner when this fails.

### `POST /api/chat`

Request:

```json
{
  "message": "Does regular exercise lower blood pressure in adults?",
  "history": [
    { "role": "user", "content": "I am 55 and have hypertension." },
    { "role": "assistant", "content": "..." }
  ]
}
```

- `message`: required string, 2–1,500 characters after trimming.
- `history`: optional array; only `user`/`assistant` turns are kept, trimmed to 1,200 characters each, and reduced to the last 6 turns.

Validation failures return JSON errors (`400 BAD_REQUEST`, `413` for bodies over 64 kB, `503 CONFIG` when setup is missing, `429 LOCAL_RATE_LIMIT` or `LOCAL_BUSY`). A valid request returns `200 application/x-ndjson`:

```jsonl
{"type":"status","stage":"planning","message":"Understanding your question"}
{"type":"status","stage":"searching","message":"Searching PubMed for peer-reviewed literature","detail":"..."}
{"type":"status","stage":"reading","message":"Reading 10 retrieved abstracts","detail":"..."}
{"type":"status","stage":"synthesizing","message":"Writing a source-grounded answer"}
{"type":"result","result":{"kind":"answer", "...": "..."}}
```

Possible `result.kind` values: `answer`, `out_of_scope`, `no_results`.

- `answer` contains `answer` (bottom line, findings, conflicts, limitations, evidence grade and reason, `used_sources`, `citations_validated`), `sources`, `search`, `grounding`, and `meta`.
- `out_of_scope` and `no_results` contain a user-facing `message` and `meta`; `no_results` also includes `search` and an empty `sources` array.

If generation fails mid-stream, the final line is:

```json
{"type":"error","error":{"code":"MODEL_RATE_LIMITED","message":"...","retryAfterSeconds":37}}
```

Other error codes include `CONFIG`, `MODEL_UNAVAILABLE`, `MODEL_TIMEOUT`, `MODEL_ERROR`, `REFUSED`, `INCOMPLETE`, `PUBMED_TIMEOUT`, `PUBMED_QUERY`, `PUBMED_ERROR`, and `INTERNAL`. Internal error details and secrets are never sent to the client.

**Local limits:** 30 chat requests per 10 minutes per IP (`RATE_LIMIT_MAX`) and at most 3 concurrent generations; a fourth concurrent request gets `429 LOCAL_BUSY`. Both the rate-limit buckets and the answer cache are in memory and reset when the server restarts. Security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`) are set globally; `x-powered-by` is disabled.

---

## Project layout

```
server/
  index.js      Express app, NDJSON chat endpoint, rate limiting, static dist serving, error mapping
  config.js     .env loading, defaults, config validation
  llm-core.js / llm.js        Gemini REST client (structured JSON, fallbacks, error mapping, JSON salvage)
  prompts.js    Planner, synthesis, and optional audit prompts + response schemas
  pubmed-core.js / pubmed.js  PubMed query builders, safety filters, E-utilities search, XML parsing and filtering
  chat-core.js / chat.js      Orchestrator: cache, plan → search with fallbacks → synthesize → verify
  evidence.js   Plan/claim/citation/number validation, grading caps, audit application
  http.js, errors.js          Shared fetch timeout helper and client-safe error wording
src/
  App.jsx       App state, localStorage persistence, streaming requests, retry/stop, sidebar/modal wiring
  api.js        Server/Android branch: health check, NDJSON stream reader, or on-device engine
  engine/       On-device research engine used inside the Android WebView (shares the *-core.js modules)
  components/   Sidebar, Landing, ChatView, AnswerCard, Composer, MethodModal, Logo
  lib/helpers.js  Evidence metadata, examples, formatting, clipboard text builder
  assets/fonts/ Self-hosted Inter and Newsreader variable fonts (SIL OFL) — no Google Fonts requests
  styles/       Hand-written CSS (base, layout, landing, chat, answer, modal, responsive)
android/
  app/          Native Java shell: WebView + local asset server, Keystore-backed key dialog, HTTP bridge,
                GitHub Releases updater (AppUpdater.java). No third-party Android dependencies.
  gradlew*      Gradle wrapper + build scripts (release signing comes from gitignored keystore.properties)
scripts/
  release-android.mjs  Bump, build, sign, tag, push and publish the GitHub Release APK
tests/
  *.test.js     Node built-in test runner unit/integration tests (offline)
  fixtures.js   Shared PubMed XML and source fixtures
  e2e.mjs       Playwright end-to-end tests against a local, deterministic chat stub
```

The frontend is built to `dist/` by Vite; `npm start` serves `dist/` and the API from the same Express process. The Android build copies `dist/` into the APK as `assets/www`.

### Publishing a new Android version

Only the maintainer needs this; users update from inside the app.

Prerequisites (one-time):

- A release keystore kept **outside** the repository and `android/keystore.properties` (gitignored), or the environment variables `MEDICIT_KEYSTORE_FILE`, `MEDICIT_KEYSTORE_PASSWORD`, `MEDICIT_KEY_ALIAS`, `MEDICIT_KEY_PASSWORD`:

  ```properties
  storeFile=D:/DevTools/medicit-release/medicit-release.jks
  storePassword=…
  keyAlias=medicit
  keyPassword=…
  ```

  Back up the keystore and passwords somewhere safe. Android refuses to install an update signed with a different key, so losing them means users must uninstall and reinstall. Never commit the keystore or `android/keystore.properties`.
- GitHub CLI (`gh`) logged in with write access to `augustcoding/medicit`; JDK 17 and Android SDK (compileSdk 34, build-tools 34.x).

Then, from a clean `main` branch:

```powershell
npm run release:android -- 1.0.1
# or supply your own notes:
npm run release:android -- 1.0.1 --notes-file path\to\notes.md
```

The script refuses to run if `.env` is tracked, if any tracked file looks like it contains a Gemini API key, if the tree is dirty, or if signing is not configured. It bumps `medicitVersionCode` / `medicitVersionName` in `android/gradle.properties` and the version in `package.json`, builds the frontend and signed release APK, verifies the signature with `apksigner`, commits `Release v1.0.1`, tags `v1.0.1`, pushes, and publishes a GitHub Release with the APK attached as **`medicit.apk`**. Installed apps then discover it through **Check for updates** (or the next launch after the 12-hour check throttle). Local APK copies go to `release/` (gitignored). The script never reads or uploads `.env`.

---

## Testing

```powershell
npm test          # 74 unit/integration tests, no network calls
npm run test:e2e  # vite build + Playwright E2E, no Gemini or PubMed calls
```

### Unit and integration tests (`npm test`)

Run with `node --test` and stubbed HTTP/LLM boundaries:

- `tests/evidence.test.js` — plan normalization, claim/citation/number validation, evidence caps, bottom-line promotion, safe fallback, optional audit application.
- `tests/pubmed.test.js` — query wrapping and fallback builders, XML parsing (entities, markup stripping, authors, dates, DOI/PMCID, study design), filtering, `searchPubMed` success and error mapping.
- `tests/llm.test.js` — request shape, structured JSON, loose JSON salvage, fallback model behavior, 429 handling, capability downgrade retries, refusals/truncation/errors/aborts.
- `tests/chat.test.js` — status/result events, grounding and fallback result shapes, cache behavior, history passing, search fallbacks, optional citation audit.
- `tests/api.test.js` — public error mapping, history sanitization, validation and body limits, health endpoint, NDJSON streaming, error events, rate limits, concurrency cap, static fallback.

### End-to-end tests (`npm run test:e2e`)

`tests/e2e.mjs` builds the frontend, starts the real Express app in-process with an injected deterministic `runChat` (so it never uses the network or your API quota), and drives system Chrome/Edge through `playwright-core`:

- Desktop 1440×900: landing, method modal, streaming pending → answer, all answer sections, citation-chip jump/flash, abstract and search-details expansion, clipboard copy, reload persistence and top-of-answer scroll, follow-up history and out-of-scope notice, new/reopened brief, rate-limit error + retry, stop + start again.
- Mobile 390×844 (touch): responsive landing and touch hint, drawer open/close via button and backdrop, example-question flow, mobile answer at top with no horizontal overflow, saved brief drawer, modal fit, reload persistence.

Screenshots are written to `test-results/` (gitignored). Chrome is located automatically; set `CHROME_PATH` to override.

### What was verified vs. not

- Verified locally: `npm test` (74/74), `npm run test:e2e` (both desktop and mobile flows, headless Chrome), production build, and one live smoke question against the real server and Gemini API (grounded answer, `Moderate evidence`, 10 retrieved sources, ~7 s, 2 model calls).
- Not exercised automatically: paid-tier rate limits, `CITATION_AUDIT=true` against the live Gemini API (covered offline by unit tests), non-Chrome browsers/Safari, and deployment behind an external proxy or reverse proxy that rewrites client IPs (the app does not trust `X-Forwarded-For`).

---

## Limitations and privacy

- **Abstracts only.** MediCite does not read full texts, tables, supplements, or trial registries. Details absent from an abstract cannot appear in an answer, and a study may be misrepresented or incomplete in its abstract.
- **PubMed only.** Other databases, clinical guidelines, preprints, and institutional resources are out of scope.
- **Automated grounding has limits.** Citation presence, numeric checks, design-aware grading caps, and optional model auditing reduce unsupported statements but cannot prove a claim is true or eliminate error. Always check the linked sources.
- **No medical advice.** The tool reports what included studies found; it does not diagnose, prescribe, or replace professional care or emergency services.
- **Data flow.** The question and recent chat turns are sent from this server to Google’s Gemini API for planning/synthesis (and audit if enabled); search terms are sent to NCBI PubMed. Conversation history stays in the browser’s `localStorage`, not in a server database. Do not enter personal health information you would not share with those services.
- **Free-tier limits.** Quota exhaustion produces a clear wait message; nothing is queued or retried automatically. The server’s in-memory cache resets on restart. The local rate limit is per-IP but in-memory, so it is not a substitute for authentication or a shared production limiter.
