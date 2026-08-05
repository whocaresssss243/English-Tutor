# English Tutor — how it works

A live voice English tutor. The learner talks to "Mohi" in real time; Mohi
adapts to their level, corrects selectively, and remembers what they are working
on between conversations.

Review and audit findings for this product accumulate in
[`docs/AUDIT_LEDGER.md`](docs/AUDIT_LEDGER.md) — check it before any
launch/closure verdict, and fold new findings in there rather than leaving
them only in a PR description.

## The shape of the system

```
                    ┌─────────────────────────────────────────┐
  browser           │  Express (server.ts)  ← GEMINI_API_KEY   │
  ───────           │  /api/live-token   /api/evaluate         │
                    └─────────────────────────────────────────┘
       │  1. POST /api/live-token (Firebase ID token)
       │     ← short-lived, single-use, config-locked ephemeral token
       │
       │  2. WebSocket direct to Gemini Live using that token
       ▼
  ┌──────────────────────────────────────────────────────────┐
  │  mic → AudioWorklet → PCM16 → Live API                    │
  │  Live API → PCM16 → TutorAudioPlayer → speakers           │
  │  Live API → inputTranscription  (what the learner said)   │
  │  Live API → outputTranscription (what Mohi said)          │
  │  Live API → toolCall            (Mohi's silent notes)     │
  └──────────────────────────────────────────────────────────┘
       │  3. on end: POST /api/evaluate → ~5s → scorecard shown
       ▼
  learner model updated → users/{uid}/state/learner
```

**The API key never reaches the browser.** It is held only by `server.ts`, which
mints ephemeral tokens whose Live config (model, modality, tools, transcription,
system instruction) is locked server-side, via `liveConnectConstraints` alone —
setting that already locks every field named inside it. A stolen token can hold
one English tutoring conversation, once, within two minutes — nothing else.

Do **not** add `lockAdditionalFields` to that call. It's redundant (everything
that needs locking is already named in `liveConnectConstraints.config`) and,
specifically when combined with `tools` being present, the live API rejects the
request outright with `field_mask is invalid for BidiGenerateContentSetup`
(400). This broke every conversation on the first real deploy — see
`docs/AUDIT_LEDGER.md` F-007 for the isolation that found it. If you need to
re-add it for some new reason, test against a live token mint call first, not
just against the SDK's doc examples (which show it in isolation, never
combined with `tools`).

**The Live config also sets `thinkingConfig: { thinkingBudget: 0 }`**, on the
same principle as `EVALUATION_THINKING_BUDGET` below — but this one was
missing for a full session's worth of deploys before being noticed. Without
it, some responses' `outputAudioTranscription` leaked the model's raw internal
reasoning ("`<thought>`...") into the live on-screen transcript. Confirmed by
scripting a real Live connection with the assembled prompt against the actual
model. **Not confirmed fully fixed**: the leak recurred in 1 of 3 identical
test runs even with the budget at zero — see `docs/AUDIT_LEDGER.md` F-016.
If a learner ever reports the tutor "saying strange things" or the live
transcript showing text that isn't spoken dialogue, this is the first place
to look, and the fix likely needs to go further than a thinking budget alone
(e.g. filtering any transcription chunk that starts with `<thought`).

## The tutoring brain

Four pieces, in `src/pedagogy/`:

| File | Responsibility |
|---|---|
| `types.ts` | Domain types: learner model, error ledger, CEFR, metrics |
| `cefr.ts` | Band definitions and the register the tutor should speak in at each level |
| `srs.ts` | Spaced repetition over tracked errors (Leitner boxes) |
| `metrics.ts` | Deterministic transcript statistics — no LLM involved |
| `prompt.ts` | Assembles the system instruction from the learner's actual state |
| `tools.ts` | The tutor's silent note-taking functions |
| `evaluation.ts` | Post-session rubric, schema and normalisation |
| `learner.ts` | Load/save and the model-update maths |

### 1. It remembers

`users/{uid}/state/learner` holds a CEFR estimate, five smoothed skill scores, a
streak, topics already covered, and an **error ledger**. Read once at session
start, written once at session end.

### 2. Corrections are scheduled, not just shown

Every error becomes a ledger item in a Leitner box. Box intervals are 10 minutes
→ 1 day → 3 → 7 → 16 → 35 days. Items that come due are handed to the tutor with
an instruction to elicit them *naturally in conversation* — never as a quiz, and
never revealed to the learner. Produce it correctly and it moves up a box;
relapse and it drops two and returns quickly.

This is the difference between being corrected and actually learning.

### 3. The tutor takes notes while it listens

Gemini Live can call functions mid-conversation (`NON_BLOCKING`, so nothing
pauses and the learner hears nothing). Mohi calls `note_error`,
`note_pronunciation`, `note_review_outcome` and `note_strength` as things happen.

This matters because **speech recognition repairs learner errors**: it is trained
to emit plausible English, so "he go to school yesterday" frequently arrives as
"he goes to school yesterday". An evaluator reading only a transcript grades a
cleaned-up version of the learner. The model that heard the audio does not have
that problem, and pronunciation exists only in that channel.

### 4. Scoring counts in code and judges in the model

`metrics.ts` computes word counts, mean length of utterance, longest utterance,
Guiraud lexical diversity, filler rate and talk-time ratio — exactly, every time.
Fluency is *derived arithmetically* from those and never asked of the LLM.

The LLM is left with what genuinely needs judgment: identifying errors, placing
the learner on the CEFR scale, and writing feedback. It runs at `temperature: 0`
against a rate-based rubric (errors per 100 words), so **session length does not
affect the score** — the previous absolute-deduction rubric meant a learner who
practised for twenty minutes scored far below one who practised for three, at
identical ability.

**The CEFR scale (`CEFR_PROFILES` in `cefr.ts`) is accurate but not what learners
see.** A separate presentational layer, `FRIENDLY_LEVELS`, maps each band to a
plain-language name and one-line description ("Building Confidence" instead of
"B1") — `LevelBadge` renders this by default, with the CEFR code kept as small
secondary text. Never let this layer influence scoring; it exists purely so
someone who has never heard of CEFR can read their own progress. Admin-facing
surfaces (`AdminPanel.tsx`) intentionally keep raw CEFR, since an operator
comparing learners benefits from the standard, exam-recognised scale.

### 5. Two evaluation calls per conversation, on two models with separate quotas

`/api/evaluate/quick` and `/api/evaluate` are fired together the moment a
conversation ends (`App.tsx`'s `handleSessionEnd`). The learner waits only on
the quick one — a level, a sentence of feedback, one specific strength — while
the deep one (full rubric: errors, review outcomes, vocab, skills, per-skill
scores, next focus) keeps running in the background and fills the card in
underneath them, even after they've closed it.

This is only safe because the two calls draw from **separate quota pools**:

- `/api/evaluate/quick` always runs on `QUICK_MODEL`
  (`gemini-3.1-flash-lite`), thinking off entirely (`QUICK_THINKING_BUDGET` =
  0). This model has its own free-tier quota (500 requests/day, confirmed
  against the project's live quota config), so it never competes with the
  deep model's budget.
- `/api/evaluate` runs on `EVALUATION_MODEL` (`gemini-3-flash-preview`),
  thinking capped at `EVALUATION_THINKING_BUDGET` (1024) — ~5s against a real
  transcript. This model's free tier is **20 requests/day** (also confirmed
  against live quota config, not assumed from docs).

**Never remove either `thinkingConfig`.** `EVALUATION_MODEL` defaults to
*unbounded* reasoning: measured on a real 12-minute transcript, evaluation
took **217.5 seconds** that way versus 5.0s capped and 3.7s off, with no
measurable quality difference — same errors found, same CEFR band. That made
the app unusable in production (`docs/AUDIT_LEDGER.md` F-011). Assertions in
`scripts/verify-pedagogy.ts` ("Evaluation latency guards") pin both budgets;
they go red if either is ever unset, raised past a sane ceiling (deep), or
raised above zero (quick).

**Once `EVALUATION_MODEL` hits its 20/day quota, `/api/evaluate` transparently
falls back to `QUICK_MODEL`** for that request — same prompt, same
`EVALUATION_SCHEMA`, same full-rubric shape, just answered by the lighter
model — so conversations keep getting scored past 20/day instead of failing
outright. `server.ts` distinguishes this from the project-wide spend cap by
matching the verified, byte-identical spend-cap message text
(`isSpendCapError`); a spend-cap error is not retried on a different model,
because it blocks every model equally and a retry would just fail again for
nothing. Google does not publish a structured field separating "per-model
quota" from "spend cap" — both surface as the same 429 `RESOURCE_EXHAUSTED` —
so this message-text match is the best signal available; if Google changes the
wording, every 429 falls through to the fallback attempt, which is the safe
failure direction.

**KNOWN GAP:** `QUICK_MODEL`'s output quality and CEFR-placement consistency
against `EVALUATION_MODEL` have not been verified on a real transcript, and
the fallback path has never been exercised against a real per-model quota
error — the project's spend cap was already exhausted when this shipped,
which blocked both. This was the owner's explicit, informed call (`we can
just keep on using it for even more` conversations past 20/day, even
unverified, was preferred over stopping outright). If revisited once the
spend cap clears: benchmark `QUICK_MODEL` against `EVALUATION_MODEL` on the
same transcript, and confirm the fallback actually triggers on a real 429
from an exhausted `EVALUATION_MODEL` quota. See `docs/AUDIT_LEDGER.md` F-014.

Note that latency itself is not gated — it needs a live API call. Measure it by
hand against a *production-sized* transcript after any change to this prompt
or schema; a short test payload will not reveal this class of problem.

## Correction policy

Encoded in `prompt.ts`. The short version:

- **Recast is the default and is UNLIMITED** — reuse the correct form naturally
  in your own reply, essentially every time you hear a correctable error. No
  budget, no rationing.
- **Elicitation** for review-list items and errors the learner can likely fix
  themselves — let them self-correct rather than telling them.
- **Explicit correction with a repetition request is the only rationed
  technique** — at most one per ~90 seconds, never two turns in a row. Reserved
  for review items recast already failed on, or errors repeated several times
  in one conversation.
- **Ignore**: anything more than one CEFR band above the learner, self-corrected
  slips, intelligible accents, and everything in the first minute.
- **Talk time**: the learner should produce at least twice as many words as the
  tutor. Silence is not filled.

The scarcity language (budget, rationed) was originally stated as the section's
opening line, before recast was even introduced — a fast, low-latency live
model reasonably read that as governing correction activity in general and
under-corrected broadly. Confirmed only by a real conversation (see
`docs/AUDIT_LEDGER.md` F-009) — **nothing else in this repo can verify prompt
behavior**: not `tsc`, not the 59-check suite (learner-model arithmetic, not
model behavior), not a browser test. Treat "have a real conversation and judge
the output" as a required step after any change to this section, not optional.

## Running it

```bash
npm install
npm run dev          # Express + Vite on :3000
```

`GEMINI_API_KEY` must be set in `.env` (server-side only — see `.env.example`).

```bash
npm run typecheck    # tsc --noEmit
npm run build        # vite build
npm start            # production
```

### Server authentication

`/api/live-token` and `/api/evaluate` verify a Firebase ID token using the Admin
SDK via Application Default Credentials. On Cloud Run this needs no
configuration. Locally, run `gcloud auth application-default login` or set
`GOOGLE_APPLICATION_CREDENTIALS`. If the Admin SDK cannot initialise, the routes
refuse requests when `NODE_ENV=production`.

## Deploy order (this matters)

1. **`firestore.rules` first.** Session documents gained fields (`cefr`,
   `skills`, `metrics`, `errors`, `strengths`, `nextFocus`, `topic`) and the
   learner model lives at a new path. If the client ships first, every
   evaluation write is rejected and sessions sit on "Scoring…" forever.
2. Then the app.

### Deploying the rules

This project uses a **named** Firestore database
(`ai-studio-d4bcf9cc-0837-4618-b226-a236c65d0a34`, from
`firebase-applet-config.json`), not `(default)`. `firebase.json` declares it
explicitly:

```json
{ "firestore": [{ "database": "ai-studio-d4bcf9cc-...", "rules": "firestore.rules" }] }
```

**Do not run `firebase deploy --only firestore:rules`.** There is a
[known bug](https://github.com/firebase/firebase-tools/issues/10447) where
that subtarget can exit 0 and report success on a multi-database project
while deploying nothing at all. Use the unscoped form instead, which deploys
correctly:

```bash
firebase deploy --only firestore
```

Then verify it actually landed — an exit code alone is not proof, given the
bug above. Firebase Console → Firestore Database → select the
`ai-studio-d4bcf9cc-...` database from the dropdown (not the default one) →
Rules tab → confirm "Last published" is recent and the shown rules match
`firestore.rules` in this repo.

### Deploying the app itself — checklist

`gcloud run deploy <service-name> --source=. ...` creates a URL of the shape
`<service-name>-<project-number>.<region>.run.app`. That URL is **not**
automatically usable for sign-in — Firebase Auth checks the request's origin
against a project-wide allowlist, and a brand-new service name produces a
brand-new URL that will not be on it (see `docs/AUDIT_LEDGER.md` F-006 — this
happened on the first real deploy). Before or immediately after deploying a
service under a new name:

1. Firebase Console → Authentication → Settings → Authorized domains → Add
   domain → the exact `.run.app` URL the deploy printed.
2. This project's authorized-domains list is shared with several other apps
   under the same Firebase project. Only ever **add** a domain there — never
   script a bulk update to that list, since a mistake in the request body
   would silently break sign-in for everything else on it too.
3. **Also check the API key's own referrer restrictions** — a separate
   allowlist on a separate API (`apikeys.googleapis.com`, not
   `identitytoolkit.googleapis.com`), and just as easy to miss (see
   `docs/AUDIT_LEDGER.md` F-006b — it *was* missed, the first time). Google
   Cloud Console → APIs & Services → Credentials → the "Browser key" whose
   value matches `firebaseConfig.apiKey` (there are two similarly-named
   Browser keys on this project — match the full key string, or at least
   several characters from the *end*, not the start: every key of this type
   shares the same `AIzaSy` prefix, so the start never distinguishes them) →
   Website restrictions → Add an item → the same `.run.app` URL, wrapped as
   `*<url>/*` to match the existing entries' pattern. This key is shared with
   `biteaze.com` (real production traffic) — same rule as above, only ever
   add a row, never script a replacement of the list.

Both are one-time steps per service name — redeploying the *same* service
name (e.g. `gcloud run deploy english-tutor ...` again to ship new code)
reuses the same URL and does not need either repeated. If a *new* service
name is ever introduced, assume there may be more gating allowlists than
just these two and check rather than stopping at the first one found.

## Failure visibility

Places where a failure is deliberately *not* fatal to the surrounding flow,
and what tells the user about it instead — see `docs/AUDIT_LEDGER.md`
(F-001..F-003, F-005, F-008) for the full reasoning:

- **History fails to load**: shown as its own "could not load your progress"
  screen, never as an empty calendar — a read failure and a genuinely new
  account must not look the same.
- **A conversation's session record fails to create**: the conversation
  proceeds (aborting a working voice session over a Firestore hiccup would be
  worse), but a banner tells the learner this specific transcript won't be
  saved. Their overall level and streak are unaffected either way, since that
  update does not depend on the per-session record.
- **Settings edited mid-conversation**: the dialog now knows whether a
  session is actually live (`TutorScreen`'s `onLiveChange` prop) and warns
  that changes apply next time, rather than assuming one is never in progress.
- **Sign-in fails**: `loginWithGoogle` throws, and `App.tsx` renders
  `describeSignInError()` on the sign-in screen itself — with specific,
  actionable copy for a blocked popup, and deliberate silence when the
  learner simply cancelled. Previously every failure went to `console.error`,
  so a failed sign-in was indistinguishable from a dead button.

## Sign-in must stay popup-based

`signInWithPopup`, not `signInWithRedirect` — and this is load-bearing, not a
preference.

Firebase completes the redirect flow through a **cross-origin iframe** pointed
at `authDomain` (`gen-lang-client-...firebaseapp.com`), while this app is served
from `english-tutor-...run.app`. Chrome blocks that third-party storage access,
so `getRedirectResult()` resolves to **null with no error**, the session is
never finalised, and the learner loops back to the sign-in screen forever. This
shipped once (see `docs/AUDIT_LEDGER.md` F-012) and is
[documented by Google](https://firebase.google.com/docs/auth/web/redirect-best-practices),
whose primary recommendation for apps not on Firebase Hosting is exactly
`signInWithPopup`.

So: **do not "fix" a popup-blocked report by switching to redirect.** That
trades a visible, actionable error for a silent loop. If popups ever become
unacceptable, the real options both make the auth handler same-origin — proxy
`/__/auth/*` from `server.ts` to the Firebase authDomain, or self-host the
sign-in helper. Neither is needed while popup works.

More generally, when changing anything in this flow: diagram which **origins**
it traverses and mark each first- or third-party relative to the serving origin.
Any third-party hop is a hard dependency on third-party storage being allowed,
which is increasingly false by default.

## Data model

```
users/{uid}                        profile row for the admin view
users/{uid}/state/learner          the learner model (read at start, written at end)
sessions/{id}                      one conversation + its evaluation
sessions/{id}/messages/{id}        transcript turns
admins/{uid}                       admin flag
```
