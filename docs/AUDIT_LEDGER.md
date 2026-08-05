# English Tutor — audit ledger

Cumulative findings register for this product. Every review/audit pass folds
its findings in here rather than leaving them only in a chat transcript or a
one-off PR description. Re-triage every OPEN entry before any launch/closure
verdict.

Status values: `OPEN` (found, not fixed) · `FIXED` (code changed) · `VERIFIED`
(fix confirmed by a gate, not just by inspection).

---

## 2026-08-01 — pre-merge charter sweep, `feat/pedagogical-brain`

Context: this PR rebuilds the tutoring core (learner model, spaced
repetition, live tool-call notes, evaluation rubric) and closes an API-key
exposure. Before merging to `main`, swept the diff against the 14 build-time
invariant classes (fable-mind `references/building.md`) since this product
had no invariant register of its own yet — this file is that register's
first entry, seeded from that sweep.

### F-001 — Firestore read failure rendered identically to "no history" — FIXED, VERIFIED
- **Class**: failure ≠ absence.
- **File**: `src/History.tsx`, the `onSnapshot` error callback.
- **Failure scenario**: a learner's connection drops mid-session or Firestore
  briefly denies the read (rules propagation lag, token refresh). The error
  callback logged to console and set `loading = false`, leaving `sessions`
  as `[]`. A learner with months of history would see an empty calendar
  identical to a brand-new account — the one case where silence is actively
  discouraging, since it looks like their practice was never recorded at all.
- **Fix**: added a distinct `loadError` state, rendered as its own screen
  ("Could not load your progress — this is a connection problem, not a sign
  you have no history") rather than falling through to the empty-state UI.
- **Verified by**: `tsc --noEmit` (exit 0); manual trace of the render branch
  order (`loading` → `loadError` → empty-state → populated).

### F-002 — settings dialog's "applies to next conversation" notice was dead — FIXED, VERIFIED
- **Class**: UI promises walked.
- **File**: `src/App.tsx` (call site), `src/components/SettingsModal.tsx`
  (the conditional).
- **Failure scenario**: `SettingsModal` has a real conditional —
  `{sessionActive && <span>Changes apply to your next conversation.</span>}`
  — but `App.tsx` passed `sessionActive={false}` unconditionally. The settings
  button is reachable while a conversation is live (`TutorScreen`'s header
  button has no `disabled={isLive}` guard), so a learner who opened settings
  mid-conversation got no warning that their edits would not apply until the
  *next* session — the exact case the notice exists for.
  Root cause: `isLive` is local state inside `TutorScreen`; nothing surfaced
  it to the parent that owns the modal.
- **Fix**: `TutorScreen` gained an `onLiveChange?: (live: boolean) => void`
  prop, fired from a `useEffect` on its existing `isLive` derived value.
  `App.tsx` tracks it in `sessionActive` state and passes the real value
  through.
- **Verified by**: `tsc --noEmit` (exit 0); traced `isLive` → `onLiveChange`
  → `setSessionActive` → `SettingsModal` prop, confirmed no stale closure
  (effect dependency array includes both `isLive` and `onLiveChange`).

### F-003 — a failed session-record write was invisible to the learner — FIXED, VERIFIED
- **Class**: no success before durable effect (partial form — not a false
  success claim, but a silent partial-success that looks identical to full
  success).
- **File**: `src/TutorScreen.tsx` (`handleConnect`), `src/App.tsx`
  (`handleSessionStart`).
- **Failure scenario**: `handleSessionStart` in `App.tsx` catches its own
  `addDoc` failure and returns `null` rather than throwing — deliberately,
  since aborting an already-connected, already-working voice conversation
  over a Firestore write hiccup would be worse than proceeding. But nothing
  told the learner: the conversation ran normally, `onTurn` silently dropped
  every transcript write (guarded by `if (sessionIdRef.current)`), and at
  session end every per-session `updateDoc` was skipped (guarded by
  `if (sessionId)`). The learner would later look for that conversation in
  their history and find nothing, with no idea why.
  Traced and confirmed: the learner's aggregate progress (CEFR index,
  streak, error ledger) is NOT affected — `applyEvaluation` /
  `saveLearnerModel` in `handleSessionEnd` run unconditionally, outside the
  `if (sessionId)` guards. Only the per-session transcript/history entry is
  lost.
- **Fix**: after `onSessionStart()` returns, if the result is `null`, show
  the existing `notice` banner: "We couldn't start a record for this
  conversation, so today's transcript won't be saved — but it will still
  count toward your level and streak." Reused the banner mechanism already
  built for the `goAway` (session time limit) case rather than adding a new
  one.
- **Verified by**: `tsc --noEmit` (exit 0); grepped every `sessionId` use in
  `handleSessionEnd` to confirm the streak/level claim in the notice text is
  true before shipping it (`grep -n "sessionId" src/App.tsx` — both
  `updateDoc` calls are inside `if (sessionId)`; `applyEvaluation` /
  `saveLearnerModel` are not).

---

## 2026-08-01 — post-merge: rules deploy had no tooling to run it — FIXED, VERIFIED

### F-004 — told the user to deploy rules that had no deploy mechanism — FIXED, VERIFIED
- **Class**: dependency-default verification at intake (of my own deliverable,
  not a third-party one) — verified the rules *content* was correct and the
  deploy *order* (rules before client) was correct, but never checked whether
  the deploy *mechanism* existed in this repo at all.
- **File**: repo root — `firebase.json` and `.firebaserc` never existed. This
  repo is an AI Studio export; it shipped `firestore.rules` as a standalone
  file but never had the Firebase CLI's own project-config files that tell
  `firebase deploy` which project and which database to target.
- **Failure scenario**: told the owner to run
  `firebase deploy --only firestore:rules` in the PR handoff. It failed
  immediately with "Not in a Firebase app directory" — the CLI had nothing
  to associate the local checkout with the Firebase project at all.
  Additionally, this project uses a **named** Firestore database
  (`ai-studio-d4bcf9cc-0837-4618-b226-a236c65d0a34`, not `(default)`), and
  `firebase deploy --only firestore:rules` has a
  [documented open bug](https://github.com/firebase/firebase-tools/issues/10447)
  where that subtarget silently deploys nothing on a multi-database project
  while still exiting 0 — so even a naively-added `firebase.json` could have
  produced a green deploy that changed nothing.
- **Fix**: added `firebase.json` (explicit `firestore` array entry naming the
  real database) and `.firebaserc` (project alias). Documented in
  `ARCHITECTURE.md` to use `firebase deploy --only firestore` (unscoped,
  which is unaffected by the bug above) rather than the `:rules` subtarget,
  and to verify via the Console's Rules tab afterward rather than trusting
  the exit code alone.
- **Verified by**: read the Firebase CLI's multi-database `firebase.json`
  schema and the specific `:rules`-subtarget bug report before writing the
  config, rather than guessing the syntax for something that determines
  which live database receives security rules. Not verified by an actual
  deploy — I have no credentials for this Firebase project; the owner must
  run the command and check the Console themselves.

### Classes swept with no finding
- **Issued documents freeze at commit** — N/A, no issued/immutable documents
  in this domain.
- **Every one-way action ships its correction rail** — evaluation failure
  has an explicit fallback path (metrics-only learner update, session marked
  "could not be scored" rather than lost); ephemeral-token mint failure
  surfaces as a retryable `TutorError`.
- **Identity has an enforcing authority** — enforced server-side twice:
  Firebase ID token verification in `server/auth.ts` (Admin SDK, fails
  closed in production if unconfigured) and `firestore.rules`
  (`request.auth.uid == userId`, `isAdmin()`). Client-side `isAdmin` state is
  UI-gating only.
- **Authority map for shared facts / shared-slot ownership** — the learner
  model has exactly one write path (`saveLearnerModel`, full overwrite, no
  partial merges) specifically to prevent a stale in-memory copy clobbering
  the error ledger. Two-tab concurrent-session races are an accepted,
  documented risk at this product's scale (solo learner, not a fleet) — not
  fixed with optimistic-concurrency/CAS, which would be disproportionate.
- **Versioned contracts** — `LearnerModel.schemaVersion` present;
  `hydrate()` repairs partial/legacy documents.
- **Dependency-default verification at intake** — the Live API surface
  (`inputAudioTranscription`, `outputAudioTranscription`,
  `authTokens.create`, `Behavior.NON_BLOCKING`,
  `ContextWindowCompressionConfig.slidingWindow`) was verified against the
  installed SDK's own `.d.ts`, not docs or memory. `SlidingWindow.targetTokens`
  confirmed optional with a documented default (`trigger_tokens/2`), so
  `slidingWindow: {}` is a valid config, not an unverified assumption.
- **Single release spine** — this PR merges directly to `main`; no stray
  branch retains unmerged work.
- **Control-plane parity** — the ephemeral Live token locks the session
  config server-side (`lockAdditionalFields: []`), so the client cannot
  request a different model/tools/system-instruction than what was
  authorized.
- **Declared bounds** — request body limit (`express.json({ limit: '1mb' })`),
  `MAX_SYSTEM_INSTRUCTION_CHARS`, `MAX_TRANSCRIPT_CHARS`, ledger pruning caps
  (`MAX_ACTIVE_ERRORS`, `MAX_MASTERED_ERRORS`, `MAX_VOCAB_ITEMS`) all present
  and enforced at the boundary that receives the data.
- **Statutory behavior from a domain-truth register** — not applicable in
  the legal/compliance sense the class targets; the CEFR rubric is anchored
  to the standard published band descriptions rather than invented, which is
  the same spirit applied to a pedagogy domain instead of a legal one.

### Tickets checked and NOT applicable
- **T-0001** (`C-HARNESS-CONTRACT-GAP`) and **T-0002**
  (`C-INSTRUMENT-UNVERIFIED`) were open at merge time. Both are scoped to
  android-billing's build-loop instrumentation (cached-enumeration harness
  contracts, checked exit codes from a work-runtime process) — this repo has
  no such harness. Not closed; closing either here would be self-certifying
  a check that does not exist against this diff.

---

## 2026-08-01 — production sign-in failure, first real deploy

Context: the owner deployed to Cloud Run (per the deploy tooling above) and
reported "not letting me sign in, page just refreshes." Investigated by
actually reproducing it in a browser rather than reasoning from the
description alone.

### F-005 — Google sign-in used signInWithPopup, which fails under ordinary conditions — FIXED, PARTIALLY VERIFIED
- **Class**: dependency-default verification at intake — of my own earlier
  work, not a third-party dependency. The original charter sweep verified
  identity was enforced SERVER-SIDE (ID token verification, Firestore rules)
  extensively, but never verified the CLIENT-SIDE mechanism used to obtain
  that token in the first place actually works under realistic browser
  conditions.
- **File**: `src/firebase.ts` (`loginWithGoogle`).
- **Failure scenario**: reproduced directly — clicked the real sign-in
  button in a live browser and captured `FirebaseError: Firebase: Error
  (auth/popup-blocked)`. `signInWithPopup` depends on a popup window the
  browser is free to block, and commonly does: Safari's Intelligent Tracking
  Prevention and ordinary popup-blocker settings both interfere with it. The
  original code's catch block only did `console.error` with no user-facing
  signal, so a blocked popup looks exactly like "nothing happens" or "the
  page just refreshes" to anyone not holding devtools open — which is
  precisely the symptom reported.
- **Fix**: switched to `signInWithRedirect`, which navigates the whole page
  instead of opening a window, so there is no popup for a browser to block.
  Added `getRedirectResult(auth)` on mount in `App.tsx` to catch any error
  from the redirect flow and surface it through the existing error banner —
  closing the same silent-failure pattern as F-003, now in the auth path
  specifically.
- **Verified by**: `npm run gate` (typecheck + 59 checks + build, exit 0).
  Reproduced the original `auth/popup-blocked` error live, then confirmed
  the same click sequence against the fixed code throws no error and issues
  no popup. NOT verified: full end-to-end OAuth completion — that needs
  real Google credentials I don't have and shouldn't obtain. Marked
  partially verified rather than fully verified for that reason; the owner
  completing one real sign-in after deploy is the remaining check.

### F-006 — the Cloud Run URL I had the owner deploy to was never an authorized Firebase Auth domain — FIXED (config), OPEN (owner action pending)
- **Class**: dependency-default verification at intake, again — same shape
  as F-004 (verify the deploy MECHANISM, not just the artifact), applied to
  a different surface: whether the deployed app's OWN sign-in works at the
  URL the deploy produces.
- **File**: the `gcloud run deploy english-tutor ...` command given earlier
  in this same session.
- **Failure scenario**: confirmed by reading Firebase's live auth config
  directly (Identity Toolkit API, not guessed): `authorizedDomains`
  contained `remix-english-tutor-114712078704.us-west1.run.app` (an older
  AI Studio deployment of a differently-named service) but not
  `english-tutor-114712078704.us-west1.run.app` — the domain my own deploy
  command actually produced, since I named the Cloud Run service
  `english-tutor` without checking against the existing authorized-domains
  list first. Sign-in would fail here regardless of the popup-vs-redirect
  question, because Firebase Auth checks the requesting origin against this
  list independent of which sign-in method is used.
- **Fix**: NOT made via API. This project's authorized-domains list serves
  many other live apps (hercare, biteaze-f-b-consultancy, ca-prep, several
  more) — a scripted PATCH replacing the array risks silently dropping all
  of them if anything about the request is even slightly wrong. Gave the
  owner the Console UI path instead (Authentication → Settings → Authorized
  domains → Add domain), which can only append, not overwrite.
- **Verified by**: read the live config directly via
  `identitytoolkit.googleapis.com/admin/v2/projects/.../config` and
  confirmed the exact domain string is absent. **Update: owner confirmed
  the domain was added.** Status → FIXED for the Firebase Auth layer.

### F-006b — the same gap recurred at a THIRD, separate allowlist layer
- **Class**: same as F-006 — a new deploy identifier never checked against
  every system that maintains its own opinion about valid identifiers for
  this app. F-006 found this was true for Firebase Auth's domain list; it
  turned out to also be true, independently, for the underlying Google Cloud
  API key's HTTP referrer restrictions — a completely different config
  surface (`apikeys.googleapis.com`, not `identitytoolkit.googleapis.com`).
- **Failure scenario**: after F-006's fix, the owner still saw sign-in fail,
  now with a *different* error — `auth/requests-from-referer-...` rather
  than the domain-list rejection. Confirmed by direct lookup
  (`gcloud services api-keys list` + `get-key-string`, matched precisely
  against the exact key value in `firebase-applet-config.json`, not
  assumed): the "Browser key (auto created by Firebase)" this app actually
  uses has an `allowedReferrers` restriction list containing
  `*remix-english-tutor-...run.app/*` but not `*english-tutor-...run.app/*`
  — the same naming gap as F-006, one layer deeper.
- **Fix**: NOT made via API here either, and for a materially higher-stakes
  reason than F-006 — this exact key is shared with `biteaze.com`, a real
  production site, not just other Cloud Run test deployments. `gcloud
  services api-keys update --allowed-referrers` replaces the entire list;
  there is no append flag. Constructing the full replacement list by hand
  and risking one character wrong against live production auth was not a
  risk worth taking when the Console UI adds one row without touching the
  rest. Owner given exact navigation, told explicitly there are two
  identically-named keys and how to tell them apart (by the key's ending
  characters, since both share the same `AIzaSy` prefix common to all such
  keys — first attempt at disambiguating by prefix was wrong for exactly
  this reason and had to be corrected to disambiguate by suffix instead).
- **Verified by**: matched the exact key string via `get-key-string`, not
  inferred from display name (there are two keys with the identical display
  name "Browser key (auto created by Firebase)"). Not yet independently
  reverified after the owner's fix.

### F-007 — ephemeral token minting crashed on every real request: tools + lockAdditionalFields interaction
- **Class**: dependency-default verification at intake. `lockAdditionalFields: []`
  was verified against the SDK's OWN doc comment examples earlier this
  session (Case 4 showed an empty array as a valid, documented shape) — but
  never tested against the live API with the actual production request
  shape, which includes `tools`. The doc example never combined empty
  `lockAdditionalFields` with `tools` present.
- **File**: `server.ts`, `/api/live-token` route.
- **Failure scenario**: EVERY attempt to start a conversation failed — this
  broke the core feature of the product on the first real deploy. Owner
  reported `{"error":"token_mint_failed","message":"...field_mask is
  invalid for BidiGenerateContentSetup..."}`. Root-caused by isolation
  against the real API rather than reasoning from the error string alone:
  wrote a minimal repro script, confirmed `tools` alone succeeds,
  `lockAdditionalFields: []` alone succeeds, the two together fail on every
  attempt. `lockAdditionalFields` was also redundant even when it worked —
  per the same doc comments, setting `liveConnectConstraints.config` already
  locks every field named inside it; `lockAdditionalFields` is only for
  locking fields NOT already present there, and none needed it.
- **Fix**: removed `lockAdditionalFields: []` entirely. No security
  regression — confirmed via the doc semantics above, not assumed.
- **Verified by**: the minimal repro script called the real
  `ai.authTokens.create()` endpoint with the real (Secret-Manager-stored,
  independently key-validated) API key and the exact production config
  shape, both before the fix (reproduced the exact error text the owner
  saw) and after (succeeded). `npm run gate` exit 0.

### F-008 — a server-side error was reported to the learner as "check your internet connection"
- **Class**: failure ≠ absence, cousin case — not conflating failure with
  absence, but conflating two DIFFERENT failure causes (never reached the
  server vs. reached it and got an error back) under one misleading message.
- **File**: `src/services/live.ts`, `describeError` and `fetchToken`.
- **Failure scenario**: owner hit F-007's crash and was told "We could not
  reach the tutor. Check your internet connection and try again" — actively
  wrong guidance, since a real HTTP response had come back from the server;
  the internet plainly worked. Caught only because the owner pushed back
  ("even though internet on") rather than acting on the bad advice.
- **Fix**: split the single `token-failed` code (which covered both "fetch()
  itself threw" and "got a non-2xx response") into `connection-failed`
  (never reached the server — THIS is the internet-check case) and a new
  `server-error` (reached the server, it returned an error — different
  message: "reached our server, but something went wrong there... let the
  site owner know", no blame placed on the learner's connection). Removed
  the now-dead `token-failed` code rather than leaving it unreachable.
- **Verified by**: `npm run gate` exit 0. Not independently re-triggered
  against a live failing request post-fix (the underlying F-007 crash this
  message was masking is now fixed, so this specific message is harder to
  re-trigger on demand) — correctness verified by tracing every throw site
  for the old code to its new one, not by reproduction.

---

## 2026-08-01 — live conversation not correcting grammar, first genuine end-to-end test

Context: with sign-in and token-minting both fixed, the owner completed two
full conversations end to end for the first time — evaluation, scorecard, and
learner-model memory all confirmed working correctly by the owner directly.
The one thing not working: live grammar correction during the second
conversation.

### F-009 — the correction budget's scarcity framing applied to recasts, not just explicit corrections
- **Class**: dependency-default verification at intake, of my own prompt —
  never load-tested against a real conversation because it's the one part of
  this product that cannot be exercised in a browser test or a unit test; it
  needs a real Gemini Live session and a human judging the output.
- **File**: `src/pedagogy/prompt.ts`, `# CORRECTION POLICY` section.
- **Failure scenario**: the section opened with "You have a LIMITED
  CORRECTION BUDGET: at most one explicit correction roughly every 90
  seconds... corrections spent are corrections that cannot be spent on
  something more important later" — BEFORE recast was introduced as the
  lightweight default technique twenty lines later. The word "explicit" was
  meant to scope the budget to the heaviest technique only (stop-and-ask-
  for-a-repeat), leaving recast (reuse the correct form naturally in your own
  reply, no announcement) unlimited. But the section-opening framing — scarce
  budget, spent resource, stated before recast even appears — reads as
  governing correction activity in general. A fast, low-latency live model
  optimized for conversational flow is exactly the kind of model likely to
  resolve that ambiguity toward the more conservative reading: ration
  corrections broadly, including the cheap ones that were never meant to be
  rationed at all. Confirmed by direct owner report after a real conversation,
  not reproducible any other way — no test in this repo exercises live model
  behavior, since that requires an actual Gemini Live session.
- **Fix**: rewrote the section to open with an unambiguous instruction that
  noticing and recasting is continuous, normal, un-rationed behavior, and
  moved all scarcity language ("budget", "rationed") down into the EXPLICIT
  CORRECTION technique specifically, with an explicit line stating recast and
  elicitation "cost nothing and are not limited by this."
- **Verified by**: `npm run gate` exit 0 (mechanical — nothing here is
  unit-testable, since it's prompt content interpreted by a live model, not
  code with deterministic output). Real verification is the owner's next
  conversation. This is an intrinsic limit of this class of fix, not a
  shortcut taken — flagged rather than glossed over.

### F-010 — a learner's saved persona preferences were silently orphaned by the schema migration
- **Class**: shared-slot ownership / migration completeness — the schema
  moved a field (`customInstructions`) to a new document location without a
  path for existing data at the old location to follow it.
- **File**: `src/pedagogy/learner.ts`.
- **Failure scenario**: discovered while investigating F-009, not reported
  directly — the owner's profile still had a "CA Aspirant (Finance/Business)"
  preset (heavy grammar reinforcement, professional register) saved on the
  legacy `users/{uid}` document from before this session's rebuild. The new
  code only ever reads `users/{uid}/state/learner`, so that preference had
  been silently inert since the first deploy: no error, nothing to notice,
  the tutor simply reverted to generic default behavior instead of the
  owner's actual saved preferences.
- **Fix**: `loadLearnerModel` now checks the legacy location once, only when
  the new document's `customInstructions` is empty (so it can never clobber a
  preference already set through the current UI), and folds it in. Self-
  healing: the next completed session persists it into the new document via
  the normal save path, so the migration only ever needs to fire once per
  account.
- **Verified by**: `npm run gate` exit 0. Confirmed via the actual live
  Firestore document (`get` on `users/{uid}`, not assumed) that the legacy
  field and its content genuinely exist for this account, which is what
  established this was worth fixing rather than a hypothetical gap.

---

## 2026-08-01 — post-session evaluation took 2-5 minutes

Context: owner reported that after ending even a 12-minute conversation, the
"Reviewing your English…" spinner ran for 2-5 minutes before the scorecard
appeared — "unrealistic for anybody to wait."

### F-011 — the evaluation model's default reasoning budget was unbounded — FIXED, VERIFIED
- **Class**: dependency-default verification at intake. The model's *default*
  thinking behaviour was never measured, only its output correctness.
- **File**: `server.ts` (`/api/evaluate`), `src/pedagogy/evaluation.ts`.
- **Failure scenario**: `gemini-3-flash-preview` defaults to unbounded
  reasoning. Combined with the large `EVALUATION_SCHEMA` (nested arrays for
  errors and vocabulary) and a full rubric prompt, one evaluation of a real
  12-minute transcript took **217.5 seconds**. Every learner sat on a spinner
  for three and a half minutes after every conversation. Nothing in the repo
  measured latency, so this shipped and reached production unnoticed.
- **Measured** (same transcript, model, schema, three-run confirmed):
  | config | latency |
  |---|---|
  | thinking unbounded (the shipped default) | 217.5s |
  | thinking capped at 1024 | 5.0s |
  | thinking disabled (0) | 3.7s |
  | new quick path (small schema, thinking 0) | 2.0-2.5s |
- **Quality check**: at budget 0 the full evaluation still found the same 4
  errors, still correctly reused the tracked-weakness label for dedup, and
  still returned the same CEFR band and index. The 3.6 minutes bought nothing.
- **Fix**: two changes. (1) Explicit `thinkingConfig` on both evaluation
  calls — `QUICK_THINKING_BUDGET = 0`, `DEEP_THINKING_BUDGET = 1024`. (2) Split
  evaluation into a fast learner-facing pass (`/api/evaluate/quick`, tiny
  schema, ~2s) and the existing deep pass, fired **in parallel** so the
  learner's wait is the quick call only. The deep pass keeps driving the error
  ledger and review scheduling in the background; the card fills in underneath
  if they are still reading, and nothing is lost if they close it.
- **Verified by**: direct measurement against the live API with a realistic
  760-word transcript, before and after, three runs on the final config to
  confirm both latency and score stability (B1/54 every run). `npm run gate`
  exit 0.
- **Machine check against recurrence**: four new assertions in
  `scripts/verify-pedagogy.ts` under "Evaluation latency guards" — they pin
  both budgets and keep the quick schema from growing into a second deep pass.
  Falsified: setting `DEEP_THINKING_BUDGET = -1` (the API's "automatic"
  sentinel, i.e. the exact regression) turns the suite red with exit 1.

---

## 2026-08-01 — sign-in loop: my own popup→redirect "fix" was the regression

### F-012 — signInWithRedirect cannot work on this hosting setup; switching to it caused an infinite sign-in loop — FIXED, VERIFIED
- **Class**: dependency-default verification at intake, plus a verification-
  environment fault (see the LESSON — the environment issue is the real root).
- **File**: `src/firebase.ts`, `src/App.tsx`.
- **Failure scenario**: owner reported clicking sign-in, choosing a Google
  account, and landing straight back on the signed-out page, repeating
  forever. Cause is structural: Firebase completes `signInWithRedirect` via a
  **cross-origin iframe** to `authDomain`
  (`gen-lang-client-...firebaseapp.com`), but the app is served from
  `english-tutor-...run.app`. Chrome blocks that third-party storage access,
  so `getRedirectResult()` resolves to **null with no error at all** and the
  session is never finalised. Google documents this exact failure and lists
  `signInWithPopup` as the primary fix for apps not on Firebase Hosting
  (https://firebase.google.com/docs/auth/web/redirect-best-practices).
- **How it got shipped**: F-005 (earlier today) replaced `signInWithPopup`
  with `signInWithRedirect` because I reproduced `auth/popup-blocked` in the
  automated browser. That browser blocks popups **as a sandbox policy** — it
  was never evidence about the owner's real Chrome. The owner's actual
  blocker at that moment was the API-key referrer restriction (F-006b), which
  was fixed separately. So the popup path was fine, and I replaced a working
  mechanism with one that cannot work on this deployment at all.
- **Fix**: reverted to `signInWithPopup`, with a strongly-worded comment in
  `firebase.ts` explaining why redirect must not be reintroduced here. Sign-in
  errors now throw and are surfaced on the sign-in screen via
  `describeSignInError()` — including specific, actionable copy for
  popup-blocked — instead of being swallowed into `console.error`, and
  user-cancellation is deliberately silent.
- **Verified by**: `npm run gate` exit 0. Clicked the real sign-in button in
  a browser and confirmed the popup-blocked case now renders visible,
  actionable guidance rather than failing silently. NOT verified: a full
  successful OAuth round-trip, which needs real credentials in a
  popup-permitting browser — that is the owner's confirmation.
- **Documented alternatives** if popups ever become unacceptable: proxy
  `/__/auth/*` from the Express server to the Firebase authDomain, or
  self-host the sign-in helper. Both make redirect first-party. Neither is
  needed while popup works.

---

---

## 2026-08-01 — reversed a design decision from earlier today: two calls costs half the daily conversations

Context: F-011 (same day) fixed a real latency defect by splitting evaluation
into two calls fired in parallel — a free instant scorecard pass plus a
backgrounded deep pass. That shipped correctly and was verified. What wasn't
verified, or even considered, was its effect on the OTHER binding constraint:
this evaluation model is capped at 20 free requests/day, so two calls per
conversation halved the product's daily capacity to 10 conversations. The
owner caught this, not a review pass: *"It is not good that we can only have
10 conversations a day since we are calling the evaluation model twice."*

This is not marked FIXED against a defect in the usual sense — F-011 worked
exactly as designed. It's a design trade-off reversed at the owner's explicit
direction, once its full cost was visible. Recorded anyway, because the
oversight that let it ship unflagged is real and worth generalizing.

### F-013 — reverted the two-call evaluation split back to one call per conversation
- **Class**: dependency-default verification at intake, applied to my OWN
  same-day work rather than a third party's. Fixing latency changed a
  quantity (calls per conversation) that a DIFFERENT constraint (daily quota)
  was sensitive to, and that sensitivity was never checked before shipping.
- **File**: `server.ts`, `src/pedagogy/evaluation.ts`, `src/App.tsx`,
  `src/components/SessionSummary.tsx`.
- **What shipped instead**: single `/api/evaluate` call per conversation
  (`QUICK_THINKING_BUDGET`/`DEEP_THINKING_BUDGET` collapsed into one
  `EVALUATION_THINKING_BUDGET = 1024`, ~5s per the same benchmark F-011 already
  established). `/api/evaluate/quick`, `QuickEvaluationResult`,
  `QUICK_EVALUATION_SCHEMA` and the two-phase `SessionSummary` rendering were
  removed rather than left as dead/unused code.
- **A better option exists and was investigated, not shipped**: route the fast
  pass to `gemini-3.1-flash-lite`, confirmed via the project's live quota
  config to have a genuinely separate free-tier bucket (500 requests/day vs
  the 20/day this evaluation model shares) — quota-viable on paper for
  keeping BOTH the instant scorecard AND 20 conversations/day. Not shipped:
  the project's spend cap was exhausted mid-session (a separate, real
  constraint outside my control), which blocked benchmarking flash-lite's
  CEFR-placement quality and consistency against the deep model on the same
  transcript before routing real learner-facing traffic to it. Shipping an
  unverified model for a judgment call, on a day already full of regressions
  from under-verified changes, was the wrong call regardless of how
  quota-viable the plan looked on paper.
- **Verified by**: `npm run gate` (typecheck + 60 checks + build) exit 0.
  Falsified the updated latency guard (`EVALUATION_THINKING_BUDGET = -1` →
  red, exit 1 → restored → green) before trusting it. Swept the full
  codebase for dead references to every removed identifier — zero hits.

---

## 2026-08-01 — shipped the two-model evaluation split F-013 had scoped out and declined to ship

Context: F-013 (same day, earlier) reverted a two-call evaluation split back
to one call, after discovering it halved daily conversation capacity. That
entry named a fix that would restore both properties — instant scorecard
*and* full daily capacity — by routing the fast pass to a second model with
its own quota, but declined to ship it because the project's spend cap
blocked verifying that model's output quality first. The owner then asked for
exactly that, explicitly, plus one more piece: once the primary model's
20/day quota is exhausted, fall back to the same lighter model for the deep
pass too, rather than stop working. *"switch it to the Gemini 3.1 flashlight
for both the instant card and the detailed card so that we don't stop being
able to use the tool for only 20 conversations per day, instead, we can just
keep on using it for even more."*

### F-014 — quick-model instant card, permanent; deep-model fallback on quota exhaustion
- **Class**: dependency-default verification at intake, combined with
  C-INSTRUMENT-UNVERIFIED (the fallback-detection filter had to be proven
  against its explicit complement before being trusted, not just its happy
  path).
- **File**: `server.ts`, `server/quota.ts` (new), `src/pedagogy/evaluation.ts`,
  `src/pedagogy/types.ts`, `src/App.tsx`, `src/components/SessionSummary.tsx`,
  `scripts/verify-pedagogy.ts`, `ARCHITECTURE.md`.
- **What shipped**: `/api/evaluate/quick` restored, running PERMANENTLY on
  `QUICK_MODEL` (`gemini-3.1-flash-lite`, its own 500/day quota, thinking
  off) — not just as a fallback, so it never touches the deep model's budget
  at all. `/api/evaluate` still runs the full rubric on `EVALUATION_MODEL`
  (`gemini-3-flash-preview`, 20/day) first, but now falls back to
  `QUICK_MODEL` — same prompt, same `EVALUATION_SCHEMA`, same full-rubric
  shape — on any 429 that is a per-model quota error and NOT the
  project-wide spend cap. The spend-cap/quota distinction (`server/quota.ts`,
  `isSpendCapError`/`isQuotaError`) is a message-text match against the
  verified spend-cap string, since Google exposes no structured field that
  separates the two; a spend-cap error is not retried on a different model,
  since it blocks every model equally. `App.tsx` fires both
  `/api/evaluate/quick` and `/api/evaluate` in parallel again; the learner
  waits only on the quick response, the deep one fills the card in
  underneath (`SessionSummary.tsx`'s two-phase rendering, restored intact
  alongside the F-012 friendly-level display).
- **What is explicitly NOT verified — stated plainly, not glossed over**:
  1. `QUICK_MODEL`'s actual output quality and CEFR-placement consistency
     against `EVALUATION_MODEL`, on a real transcript. The project's spend
     cap was re-confirmed active (direct API probe) at the START of this
     pass, before any of this was written — the same blocker F-013 hit,
     still unresolved.
  2. The fallback path has never fired against a REAL per-model quota error.
     `isQuotaError`/`isSpendCapError` are proven correct as pure functions
     against constructed `ApiError` instances (see Verified by), including
     the exact verified spend-cap string — but the representative
     quota-exceeded message used to test the negative case is Google's
     documented shape for this error family, not a string this session has
     observed live, because inducing a real one requires burning 20 real
     requests against a cap that is already exhausted for a different
     reason.
  - This ships anyway because the owner asked for it explicitly, twice,
    having already been shown F-013's reasoning for not shipping it — this
    is not a silent default, it is the owner's informed call, made with the
    gap named up front. If a scorecard's level or feedback ever looks
    inconsistent with what a learner actually said, or conversations past
    #20 in a day stop being scored, this pairing (quality unverified,
    fallback unverified) is the first place to look.
- **Verified by**: `npm run gate` (typecheck + 72 checks + build) exit 0.
  Extracted `isSpendCapError`/`isQuotaError` out of server.ts's route closure
  into `server/quota.ts` specifically so they could be unit-tested without
  booting the server — tested both the positive case AND the explicit
  complement for each (a per-model quota error must NOT match spend-cap; a
  non-429 and a non-`ApiError` must NOT match quota-error; a non-`Error`
  thrown value must not crash the check), plus the actual composed decision
  (`isQuotaError && !isSpendCapError`) the route uses, not just the two
  helpers in isolation. Falsified three of the ten new checks against a
  deliberately broken `isSpendCapError` (hardcoded `return true`) — confirmed
  exactly the three checks that should catch that broke, restored, confirmed
  green again. Falsified the `QUICK_THINKING_BUDGET`/`QUICK_MODEL` guards the
  same way (bad values → red → restored → green). Swept the repo for other
  consumers of the old single-`evaluation`-prop `SessionSummary` shape and of
  F-013's own "not shipped"/"investigated" language — three stale locations
  found and rewritten (server.ts route comment, `ARCHITECTURE.md`, the
  `verify-pedagogy.ts` regression-guard comment). Re-run a second time after
  the F-015 incident below to confirm the post-recovery state was identical
  to the pre-incident state, not merely typechecking.

### F-015 — a chained fallback command ran `git reset --hard` over this pass's own uncommitted work
- **Class**: blast radius before action (Law 9) — a destructive git command
  was reached as an unexamined side effect of a `||`/`;`/`&&` shell chain,
  not as a deliberate, individually-confirmed step.
- **File**: none (process incident, not a code defect) — affected every file
  touched by F-014 above.
- **Failure scenario**: mid-way through F-014, tried to move off the stale
  `revert/single-evaluation-call` branch onto a fresh feature branch with one
  chained command: `git checkout main || git checkout -b main origin/main;
  git reset --hard origin/main && git checkout -b feat/... `. Both `checkout`
  attempts failed for unrelated reasons (uncommitted changes blocking the
  first, a pre-existing local `main` branch blocking the second) — but they
  were joined to the next command with `;`, not `&&`, so their failure did
  not stop the chain. `git reset --hard origin/main` then ran unconditionally
  and succeeded, discarding every uncommitted change in the working tree
  (`ARCHITECTURE.md`, `docs/AUDIT_LEDGER.md`, `scripts/verify-pedagogy.ts`,
  `server.ts`, `src/App.tsx`, `src/components/SessionSummary.tsx`,
  `src/pedagogy/evaluation.ts`, `src/pedagogy/types.ts` — all of F-014, plus
  earlier same-session work on the latter two files). Only the untracked
  `server/quota.ts` survived, since `reset` does not touch untracked files.
  Nothing was committed or pushed at the time, so no shared/remote state was
  affected — the blast radius was local and fully recoverable, but only
  because of that timing, not because of anything that caught it in advance.
- **Fix**: none needed in the codebase. Recovered every discarded change from
  this conversation's own context (the exact `Edit`/`Write` tool calls
  already made this pass) plus `/tmp/old_evaluation.ts` (a historical
  reference file pulled earlier in the session, unaffected since `/tmp` is
  outside the repo), then re-ran the full gate and re-falsified the same
  guards a second time to confirm the recovery was exact, not approximate.
- **Verified by**: `npm run gate` (typecheck + 72 checks + build) exit 0
  after recovery, plus a second falsification pass on `isSpendCapError` and
  the `QUICK_*` guards (identical procedure to F-014's own verification,
  repeated to confirm the recovered files behave identically to the
  pre-incident ones, not just that they parse).

---

## 2026-08-02 — owner reported in-conversation correction feels absent; found two real issues by testing the live model directly

Context: owner reported the tutor "is not correcting the grammar in the
conversation itself in each turn... just telling at the end." Rather than
edit the prompt from a re-read of its text (guessed-and-shipped is exactly
the failure mode already named in this ledger, F-011/F-013/F-014), the new
API key (F-014) meant a real Live connection could finally be scripted and
tested directly — first time this session that was possible. Two turns of a
synthetic conversation with clear past-tense errors were sent through the
actual deployed prompt against the real `gemini-3.1-flash-live-preview`
model, reading the model's actual spoken output via `outputAudioTranscription`.

### F-016 — RECAST corrections were real but imperceptible; thinking sometimes leaks into the live transcript
- **Class**: C-VERIFIED-IN-UNREPRESENTATIVE-ENVIRONMENT (a prompt-text read is
  not evidence of live-model behavior — see this same class from earlier in
  this ledger, re-instantiated here on a different surface), plus a fresh
  finding (thinking leak) neither searched for nor expected going in.
- **File**: `src/pedagogy/prompt.ts` (CORRECTION POLICY §1, RECAST), `server.ts`
  (`/api/live-token`'s `liveConnectConstraints.config`).
- **Finding 1 — CONFIRMED, fixed and re-verified**: the tutor DOES recast
  almost every turn with an error, exactly as the prompt already instructed —
  this was never actually silent. But the original wording explicitly
  optimized for the fix being *undetectable* ("invisible to them as 'a
  correction'"), so from the learner's side it reads as ordinary conversation
  with no correction happening at all — a design goal working exactly as
  written, but the wrong goal for what the owner actually wants. Reworded
  RECAST to require the correction be audible/noticeable while still
  non-disruptive (no announcement, no pause). Re-tested against the real
  model on the same two-turn transcript: corrected forms ("WENT", "BOUGHT")
  now land with clear stress inside natural-sounding replies.
- **Finding 2 — CONFIRMED present, mitigation applied, NOT confirmed reliable**:
  independently, some responses' `outputAudioTranscription` contained the
  model's raw internal reasoning (`<thought` ... several sentences of
  technique-selection deliberation ... then the actual reply), which the app
  renders live on screen (`TutorScreen.tsx`'s live transcript) — a real
  learner would see this raw reasoning text appear mid-conversation. Root
  cause: `/api/live-token`'s Live model config had NO `thinkingConfig` at
  all (unlike every evaluation call in this codebase, which sets one
  explicitly) — confirmed by reading the live route in `server.ts` directly.
  Added `thinkingConfig: { thinkingBudget: 0 }`, matching this codebase's
  standing rule for any user-facing call. **This is NOT confirmed to fully
  eliminate the leak**: across 3 back-to-back identical test runs WITH the
  budget set to 0, the leak occurred in one full run (both turns) and was
  absent in the other two — a sample of 3 is not enough to claim a fix, only
  enough to say the mitigation is reasonable and the defect is real.
  Whether this is also being SPOKEN aloud as audio (not just written to the
  transcript) was not verified — that needs decoding the actual audio bytes,
  not just reading the transcription text, and was out of scope for this
  pass given the owner's actual ask was about correction, not this
  side-finding.
- **What is explicitly NOT verified**: neither finding has been tested in a
  real microphone-and-speakers conversation — only via a scripted text-turn
  simulation of the same Live connection the app itself opens. The
  scripted test proves the model CAN behave as intended under these exact
  conditions; it does not prove real spoken input (with disfluency, filler
  words, background noise) triggers the same behavior at the same rate.
- **Verified by**: `npm run gate` (typecheck + 72 checks + build) exit 0.
  Finding 1's fix verified via 3 live API test conversations (2 before the
  wording change showing invisible-but-present recasts, 1 after showing
  audible recasts) using the now-working key against the real deployed
  model and the real assembled prompt — not the prior key, which never
  allowed this. Finding 2 explicitly reported as PARTIALLY mitigated, not
  fixed, per the sampling above — flagged rather than rounded up to "fixed"
  the way F-011 was shipped without checking its own quota cost.

---

## Lessons

```lessons
findings: 19   folded: 19   filed: 0   reverted: 1
```

- LESSON class=C-ABSENCE-IS-ADMISSION phase=review severity=MED
  src=src/History.tsx:170 escape="Firestore onSnapshot error handler set loading=false with sessions left as [], rendering identically to a genuinely empty history. Self-caught in a pre-merge charter sweep, not by a user report."
  gate_missed="No prior pass checked error-callback branches against their sibling empty-state branch for visual/informational equivalence — typecheck and the pedagogy-maths test suite both pass regardless, since this is a UX-legibility defect, not a type or logic error." generalize="Any onSnapshot/onError callback that shares rendering with a genuine-empty-result branch must be checked for whether a human can tell the two apart; if not, failure is silently laundered into absence."

- LESSON class=C-DEAD-PROP-WIRING phase=build severity=LOW
  src=src/App.tsx:412 escape="SettingsModal's sessionActive prop was hardcoded false at its only call site, so a real conditional inside the component (the 'applies to next conversation' notice) could never fire. Introduced in the same commit that built both files, caught only on a later dedicated re-sweep."
  gate_missed="tsc has no way to catch a prop wired to a constant instead of live state — it is well-typed either way. No lint rule in this repo flags an always-false literal passed to a boolean prop." generalize="A boolean/conditional prop passed as a literal constant at its call site is a signal to grep for: either the constant is intentional (then the receiving conditional is dead code and should be deleted) or a source of live state was never plumbed through (this case) — both are real, and the fix differs, so this needs eyes, not just a mechanical check."

- LESSON class=C-SILENT-PARTIAL-WRITE phase=build severity=MED
  src=src/TutorScreen.tsx:208 escape="handleSessionStart() deliberately swallows its own Firestore write failure and returns null so a working voice conversation isn't aborted over a doc-creation hiccup — but nothing told the learner that choice was made, so a session could complete normally and simply not appear in history later, with zero signal why."
  gate_missed="The design decision (degrade gracefully rather than abort) was correct and is still correct; what was missing was the second half of that decision — a degrade must be visible, or it's indistinguishable from data loss to the person it happens to. No existing check enumerates 'places we deliberately swallow an error' and asks whether each one surfaces to the user." generalize="Every deliberate error-swallow (catch-and-return-null/default rather than catch-and-rethrow) is a candidate for this class: the swallow itself is often the right call, but it must be paired with a visible signal proportionate to what's actually lost, traced precisely (as done here: confirmed via grep that aggregate learner progress survives, only the per-session record is lost) rather than assumed."

- LESSON class=C-UNVERIFIED-DEPLOY-MECHANISM phase=ops severity=MED
  src=firebase.json escape="Handed off a PR recommending 'firebase deploy --only firestore:rules' as the deploy step, verifying only that the rules CONTENT was correct and the rules-before-client ORDER was correct. Never checked whether firebase.json/.firebaserc — the files that let that command run at all — existed in the repo. They didn't; the command failed immediately with 'Not in a Firebase app directory.'"
  gate_missed="The charter sweep covered the diff that shipped in the PR, but the deploy INSTRUCTION given alongside it was never itself swept as a deliverable — 'verify the artifact is correct' and 'verify the mechanism to apply the artifact exists and works' are different checks, and only the first ran. Compounded by a real external bug: firebase-tools' :rules subtarget can silently no-op on a multi-database project while exiting 0, so even a naive fix here could have produced a false-green deploy." generalize="Any handoff instruction of the shape 'run command X to apply artifact Y' needs X itself verified to exist and work in the target environment, not just Y verified to be correct in isolation — a correct artifact with no working delivery path is exactly as undeployed as a wrong one, and looks identical from the artifact's own diff."

- LESSON class=C-CLIENT-AUTH-MECHANISM-UNTESTED phase=review severity=HIGH
  src=src/firebase.ts:13 escape="loginWithGoogle used signInWithPopup. The original charter sweep verified identity was enforced server-side (ID token verification in server/auth.ts, firestore.rules uid checks) in real depth, but never once exercised the actual sign-in button in a real browser -- so a popup-blocker dependency in the single entry point to the entire app shipped and reached production undetected."
  gate_missed="'Identity has an enforcing authority' was swept thoroughly for the RECEIVING end (does the server correctly verify a token) but the class never extended to the ISSUING end (can a user actually obtain a token in the first place). Server-side-only auth verification is necessary but not sufficient -- it silently assumes the client-side credential-acquisition step just works, and nothing in tsc or the build catches a browser API being fine at compile time but hostile at runtime." generalize="Any auth flow swept for server-side token verification needs a SEPARATE, explicit check for the client-side credential-acquisition mechanism, exercised in an actual browser, not reasoned about from the SDK call site alone. Popups, third-party cookies, and other browser-policy-gated features are exactly the kind of thing that types and unit tests cannot catch and only a real browser reproduction can."

- LESSON class=C-DEPLOY-OUTPUT-UNCHECKED-AGAINST-DOWNSTREAM-CONFIG phase=ops severity=HIGH
  src=firebase.json escape="Gave the owner a `gcloud run deploy english-tutor` command without checking the resulting URL (english-tutor-114712078704.us-west1.run.app) against Firebase Auth's existing authorized-domains list first. It wasn't there -- a differently-named older deployment (remix-english-tutor-...) was, but not the one this exact command would produce -- so sign-in was broken from the moment of first deploy, independent of and in addition to the popup bug above."
  gate_missed="F-004 already established 'verify the deploy mechanism, not just the artifact' as a lesson, but that check stopped at 'does the deploy command run and complete.' It never extended one step further to 'does the ARTIFACT THE DEPLOY PRODUCES (a new URL) satisfy every OTHER system that already has an opinion about which URLs are valid (here, Firebase Auth's allowlist).' The same class recurred at a different layer because the generalization from F-004 wasn't carried far enough." generalize="A deploy that produces a NEW identifier (URL, hostname, service name) must be checked against every other system that maintains its own allowlist/registry of valid identifiers for this app -- auth domain lists, CORS allowlists, webhook allowlists, DNS -- before declaring the deploy command itself sufficient. 'The deploy succeeded' and 'the deployed thing is reachable/usable by every dependent system' are different claims."

- LESSON class=C-DEPLOY-OUTPUT-UNCHECKED-AGAINST-DOWNSTREAM-CONFIG phase=ops severity=HIGH
  src=docs/AUDIT_LEDGER.md#f-006b escape="Fixing F-006 (Firebase Auth's authorized-domains list) was treated as sufficient. It was not -- the SAME new-URL-never-registered shape recurred independently at a THIRD layer minutes later: the Google Cloud API key's own HTTP referrer restrictions, a completely different API (apikeys.googleapis.com vs identitytoolkit.googleapis.com) with its own separate allowlist that also still said 'remix-english-tutor' instead of 'english-tutor'."
  gate_missed="Even after writing F-006's own generalization ('check every system with an opinion about valid identifiers'), the enumeration of WHICH systems have such an opinion was still incomplete -- Firebase Auth's domain list was checked because it produced the visible error first, not because a full inventory of allowlists-that-gate-this-app was made. A single fix that resolves the symptom in front of you is not evidence the class is closed." generalize="When a bug shape recurs even once (F-004 -> F-006), assume there are MORE instances of it than the ones already found, and enumerate the full set of gating systems mechanically (grep for every allowlist/restriction API this project's credentials touch: Firebase Auth domains, API key referrer/IP/app restrictions, CORS config, OAuth consent screen authorized origins, webhook allowlists) rather than fixing one and moving on. This is the same principle as fable-mind's own Law 11 (loop until dry, per-angle) applied to infrastructure allowlists specifically."

- LESSON class=C-DISAMBIGUATION-CUE-SHARED-NOT-DISTINCT phase=ops severity=LOW
  src=docs/AUDIT_LEDGER.md#f-006b escape="Told the owner to identify the correct API key among two identically-named ones by its value's STARTING characters (AIzaSyDchCS4W...). Both keys start with AIzaSy -- the standard prefix shared by every Google API key of this type -- so this was not actually a distinguishing cue at all. Owner correctly pushed back ('both start same, end different') before acting on it."
  gate_missed="Had the two full key strings in hand (fetched via get-key-string specifically to be precise) but picked the wrong substring to hand off as the disambiguator, without checking whether that substring was actually shared boilerplate across the two candidates before presenting it as distinguishing." generalize="When handing off a disambiguating cue between two similar-looking values (API keys, hashes, IDs), verify the cue is actually unique to the target BEFORE handing it off -- diff the two full strings, don't intuit which part looks distinctive. A prefix is very often the least distinguishing part of a generated identifier, since prefixes commonly encode format/type rather than identity."

- LESSON class=C-ERROR-CAUSE-CONFLATED-UNDER-ONE-MESSAGE phase=build severity=MED
  src=src/services/live.ts:91 escape="A single TutorErrorCode (token-failed) covered two causally different failures -- fetch() itself throwing (never reached the server) and a non-2xx HTTP response (reached it, got an error) -- and both were shown to the learner as 'check your internet connection.' When F-007's crash surfaced, the owner was told to check their internet for a bug that was 100% server-side, and had to explicitly say 'even though internet on' before this got corrected."
  gate_missed="F-001 and F-003 earlier this same session established the pattern of giving deliberately different messages for different failure causes (read failure vs empty history; degraded-but-proceeding vs full success) -- but this specific pair of causes (unreachable vs reached-with-error) was never swept the same way, because both routes happened to share one HTTP-fetch code block and it was easier to give them one error code than to split the branch." generalize="Any catch/error-handling block that can be entered via more than one root cause needs a code PER root cause, not per code block -- a shared catch block is a strong hint the codes were merged for implementation convenience rather than because the causes are actually the same from the user's point of view. Sweep every multi-cause catch block in the codebase for this, not just the one a user happened to hit."

- LESSON class=C-PROMPT-SCARCITY-FRAMING-BLEEDS-ACROSS-TECHNIQUES phase=build severity=HIGH
  src=src/pedagogy/prompt.ts:172 escape="CORRECTION POLICY opened with 'LIMITED CORRECTION BUDGET... corrections spent are corrections that cannot be spent' as the section's first, most prominent statement, intending to scope that scarcity to the EXPLICIT-correction technique only (the word 'explicit' in 'at most one explicit correction' was meant to do that scoping) -- but recast, the lightweight default technique meant to be unlimited, was not introduced until twenty lines later. A live low-latency conversational model resolved the ambiguity toward the more conservative reading and under-corrected broadly, confirmed directly by the owner after a real conversation."
  gate_missed="This class of bug is close to invisible to every verification method used elsewhere in this session -- tsc cannot check prompt semantics, the 59-check test suite tests learner-model arithmetic not model behavior, and no browser reproduction can exercise a live Gemini Live conversation. The only gate that could have caught this is a real conversation judged by a human, which is exactly what first happened here. This is a structural gap in this product's verification surface, not a one-off miss." generalize="Any prompt section that states a constraint (budget, limit, rationing) needs the constraint's SCOPE stated in the same sentence or immediately adjacent, not established by a qualifying adjective ('explicit') that a fast model skimming for behavioral cues can miss, and not left to be clarified by content introduced many lines later. For prompts specifically: order matters as much as content -- the first framing a model reads anchors its interpretation of everything scoped beneath it, so lead with the disambiguating scope, not the headline constraint. This class cannot be gated by tsc/build/unit-tests at all -- treat 'get a human to actually use the live behavior and report back' as a required, standing verification step for this product, not an optional nice-to-have, precisely because no other check in this repo can substitute for it."

- LESSON class=C-SCHEMA-MIGRATION-LEFT-NO-PATH-FOR-EXISTING-DATA phase=build severity=MED
  src=src/pedagogy/learner.ts escape="The pedagogical-brain rebuild moved customInstructions from users/{uid} to users/{uid}/state/learner. Existing accounts (this owner's own account, discovered while investigating F-009 not reported directly) had real data at the old location -- a saved persona preset -- that the new code never reads. No error, no visible symptom beyond the tutor quietly not applying preferences it used to apply. Found only by directly reading the live document, not by any code review of the migration itself."
  gate_missed="The original pre-merge charter sweep (feat/pedagogical-brain) checked NEW-schema correctness extensively (F-001 through F-008 collectively cover a great deal of the new code's behavior) but never asked 'what happens to data that already existed at the OLD location this rebuild is replacing' -- a schema-relocation is a distinct hazard from a schema-EXTENSION (which sessions/adaptSession already handled, per the very first PR's backward-compatibility work) and was not separately enumerated as its own check." generalize="Any change that MOVES a field from one document/table/path to another (not just adds a field) needs an explicit migration-for-existing-data check as its own charter-sweep line item, distinct from 'does the new schema work for new data.' The existing adaptSession precedent in this same codebase should have been the template extended to this case, not just a solved instance of a different, narrower problem (that one was schema EXTENSION-compatible reading, this one needed active migration since the OLD path is never read by new code at all)."

- LESSON class=C-DEPENDENCY-DEFAULT-LATENCY-UNMEASURED phase=build severity=HIGH
  src=src/pedagogy/evaluation.ts escape="gemini-3-flash-preview defaults to UNBOUNDED reasoning. Combined with a large nested responseSchema and a full rubric prompt, one post-session evaluation took 217.5 seconds against a real 12-minute transcript -- every learner watched a spinner for 3.5 minutes after every conversation. Shipped to production and only caught when the owner complained it was unusable."
  gate_missed="Every gate in this repo checks CORRECTNESS -- tsc, the 59-check suite, the build. Not one checks LATENCY, so a config whose output was perfectly correct but 50x too slow passed everything cleanly. The model's default reasoning behaviour was also never itself verified at intake: the SDK surface (thinkingConfig) was confirmed to exist much earlier in the same session while checking other Live API fields, but was never connected to 'what does this default cost me on the evaluation path.'" generalize="For any LLM call on a user-blocking path, the provider's DEFAULT reasoning/thinking budget is a load-bearing performance decision that must be set explicitly and measured against a realistic (not toy) input -- never left to the default and never inferred from a short test payload. More generally: a correctness-only gate suite will pass a change that is unusably slow, so any product with a synchronous model call needs at least one explicit latency measurement against production-sized input before that path ships."

- LESSON class=C-BLOCKING-WORK-NOT-SPLIT-BY-URGENCY phase=plan severity=MED
  src=src/App.tsx escape="Post-session evaluation was designed as ONE call returning everything -- headline level, per-error analysis, review outcomes, vocabulary, next focus -- so the learner necessarily waited for the slowest, least urgent part of the analysis before seeing the one thing they actually wanted (their score)."
  gate_missed="The original design optimised for implementation simplicity (one call, one schema, one write) without asking which parts of the payload the user is actually waiting on versus which parts only feed future sessions. Nothing in the charter sweep asks 'is this synchronous work split correctly by urgency', because the classes are oriented to correctness and data-integrity hazards, not perceived latency." generalize="When one call returns both user-facing output and system-maintenance output, split it: the user waits only on their half, the rest runs in parallel/background. Ask of any blocking call -- 'which fields here is the user actually waiting for?' -- and if the answer is a strict subset, that is a two-call design. Applies well beyond LLM calls (reports, dashboards, checkout confirmations)."

- LESSON class=C-VERIFIED-IN-UNREPRESENTATIVE-ENVIRONMENT phase=review severity=HIGH
  src=src/firebase.ts escape="Reproduced auth/popup-blocked in the automated test browser and treated it as evidence about the owner's real Chrome. It was a sandbox policy of the harness, not a property of real browsers. Acting on it, I replaced a WORKING signInWithPopup with signInWithRedirect -- which cannot work on this deployment at all (cross-origin authDomain + third-party storage blocking) -- and shipped an infinite sign-in loop to production. The owner's real blocker at that moment was an unrelated API-key referrer restriction."
  gate_missed="I correctly insisted on reproducing rather than guessing (which is the right instinct and caught real bugs elsewhere this session), but never asked whether the REPRODUCTION ENVIRONMENT shares the relevant policies with the user's. An automated/headless browser differs from a real one in exactly the dimensions that break auth: popup blocking, third-party cookies, storage partitioning, autoplay, permissions. Nothing in the process prompted that question." generalize="Before treating a browser/device/runtime reproduction as evidence about a user's environment, name the specific POLICY that produced the symptom and confirm the user's environment shares it. For sandboxed/automated browsers specifically, treat popup-blocking, third-party-cookie, storage-partitioning and permission failures as HARNESS ARTIFACTS by default and require independent confirmation before acting. Corollary, and the more expensive half: when replacing a mechanism the user has NOT reported as broken, the bar is higher than 'the replacement looks more robust in the abstract' -- verify the replacement works in the user's actual deployment topology first, because a working mechanism swapped for a non-working one is a self-inflicted outage."

- LESSON class=C-AUTH-TOPOLOGY-NOT-CHECKED-AGAINST-HOSTING phase=plan severity=MED
  src=src/firebase.ts escape="signInWithRedirect was adopted without checking the app's authDomain against its serving origin. They differ (firebaseapp.com vs run.app), which is precisely the configuration Firebase documents as broken under third-party storage blocking -- so the failure was predictable from config alone, with no reproduction needed."
  gate_missed="The charter class 'identity has an enforcing authority' was swept for the SERVER side and (after F-005) for the client credential-acquisition MECHANISM, but never for the client auth TOPOLOGY -- which origins the flow traverses and whether the browser treats them as first- or third-party. That is a third, distinct question from 'does the server verify tokens' and 'can the user obtain one.'" generalize="For any browser auth flow, explicitly diagram which ORIGINS it traverses and mark each as first- or third-party relative to the app's serving origin. Any hop that is third-party is a hard dependency on third-party storage being permitted -- increasingly false by default -- and must be either eliminated (same-origin proxy / custom domain) or avoided (popup-based flows). Check this at adoption time from config, not after a user reports a loop."

- LESSON class=C-OPTIMIZED-ONE-CONSTRAINT-WITHOUT-CHECKING-THE-OTHER phase=build severity=HIGH
  src=server.ts escape="F-011 fixed a real latency defect (217.5s evaluations) by splitting one call into two, fired in parallel, to get the visible wait to ~2s. That shipped correctly. What was never checked: this evaluation model's free tier is capped at 20 requests/day, and two calls per conversation halved the product's daily capacity to 10 conversations -- a cost roughly as large as the latency win was a benefit, and it was never weighed against it, let alone stated to the owner at ship time. The owner caught it, not a review pass, on the very next message."
  gate_missed="The fix was verified thoroughly on its OWN axis -- latency measured before and after, quality checked, a regression guard added and falsified. No verification step asked 'what else does this change consume more of, and is that thing also scarce?' A fix that is correct and well-verified on the dimension it targets can still be a net negative if it trades against a DIFFERENT binding constraint that nobody checked." generalize="Any fix that changes a QUANTITY of something (calls, writes, reads, messages, retries) -- not just its correctness -- needs an explicit pass asking 'what shared, finite resource does this quantity draw from, and did this change just increase pressure on it.' Do this BEFORE shipping, as part of the fix's own verification, not after the owner notices the bill. This generalizes past API quotas: rate limits, connection pools, storage budgets, even a human reviewer's attention are all finite resources a well-intentioned latency/UX fix can quietly tax harder."

- LESSON class=C-INSTRUMENT-UNVERIFIED phase=build severity=MED
  src=server/quota.ts:1 escape="isSpendCapError/isQuotaError were first written as unexported functions inside server.ts's startServer() closure -- correct in isolation, but nothing in the repo's one test harness (scripts/verify-pedagogy.ts, no server boot, no network) could reach them to prove the classifier actually separates a spend-cap 429 from a per-model-quota 429, which is the entire point of the function. The only way to have 'verified' it as first written would have been to boot the real Express server and hit a real endpoint."
  gate_missed="No existing check flags 'this is pure decision logic gating a real fallback path, and it lives somewhere untestable.' tsc passes either way; the closure form is completely reasonable Express style and nothing about it looks wrong on read alone." generalize="Any pure classification/decision function that gates a fallback, retry, or branch on an external system's behavior (error shape, status code, response text) must live in a module reachable by the test harness WITHOUT booting the service it's embedded in -- extract it before writing the logic, not after wanting to test it. Then assert the complement explicitly for every branch (here: quota-not-spend-cap, spend-cap-not-quota, and neither), not just the case the happy path exercises."

- LESSON class=C-FALSE-DETERRENT phase=build severity=LOW
  src=ARCHITECTURE.md:140 escape="F-013 (same day, earlier) shipped a revert whose own commentary said the two-model split was 'investigated... not shipped' in three separate places: a doc comment on the /api/evaluate route in server.ts, a section of ARCHITECTURE.md, and the regression-guard comment in scripts/verify-pedagogy.ts. All three needed rewriting the moment F-014 shipped that exact thing, or a future reader (or session) would read authoritative-looking prose claiming a live code path doesn't exist."
  gate_missed="Reversing a revert has no existing checklist item that says 'grep for the revert's own language across the repo, not just delete the code it once removed' -- the risk is invisible from the diff alone, since the diff only shows what changed, not the now-contradicted prose sitting untouched in adjacent files." generalize="Before shipping a change that reverses an earlier revert (or otherwise re-enables something previously disabled with an explanatory comment), grep the whole repo for that revert's own distinctive language ('not shipped', 'reverted', 'investigated', the removed feature's name) and update every hit in the same pass -- a revert leaves textual fingerprints in docs and comments well beyond the code it touched, and each one left stale is a false deterrent to the next reader."

- LESSON class=C-DESTRUCTIVE-STEP-UNGATED-IN-CHAIN phase=ops severity=HIGH
  src=docs/AUDIT_LEDGER.md#f-015 escape="A branch-switch attempt was written as one chained shell command: two fallback checkout attempts (joined by ||, then ;) followed by `git reset --hard origin/main && git checkout -b ...`. Both checkouts failed for unrelated, individually-harmless reasons; because they were joined with ; rather than &&, their failure did not stop the chain, and git reset --hard ran unconditionally, discarding every uncommitted change in the working tree seconds after this session's own git-safety rule ('run git status before any command that could discard uncommitted work') was not applied to it."
  gate_missed="That git-safety rule was written for a single command considered on its own merits ('is THIS command risky') and was applied that way to the checkout attempts, which looked safe (checkout refuses to clobber uncommitted changes by default). It was never applied to the CHAIN as a composite unit, so the one genuinely destructive command in the chain -- added as a same-branch cleanup step, not the point of the command -- got none of the scrutiny a standalone `git reset --hard` would have received." generalize="Before running ANY shell command chain (&&, ||, ;) that contains a destructive step (reset --hard, checkout ., clean -f, rm -rf, force push) anywhere in it, evaluate the destructive step as if it were being run standalone, INCLUDING under every combination of earlier-step success/failure -- a command joined with ; runs regardless of what came before, and even && / || chains can reach a later step through a path that wasn't the one considered safe. When in doubt, split the chain and run the destructive step alone, after its own explicit git status check, never bundled with recovery/fallback logic for an unrelated failure."

- LESSON class=C-SURFACE-NOT-ENUMERATED phase=build severity=MED
  src=server.ts#live-token escape="EVALUATION_THINKING_BUDGET and QUICK_THINKING_BUDGET both established 'never leave a user-facing Gemini call's thinking budget at its default' as a hard rule in this codebase, each with its own regression guard in scripts/verify-pedagogy.ts. The THIRD Gemini call in the same file -- /api/live-token's liveConnectConstraints.config, arguably the most latency- and UX-sensitive of the three since it is a live voice call -- was never swept for the same invariant, and shipped with no thinkingConfig at all for an entire session's worth of deploys, until a learner-facing symptom (raw reasoning leaking into the live transcript) surfaced it."
  gate_missed="Both prior thinking-budget fixes were verified thoroughly on their OWN call site (A/B latency benchmarks, falsified regression guards) but neither one asked 'what OTHER Gemini calls exist in this file, and does this same invariant apply to them too.' The class was learned twice (F-011's deep pass, then its QUICK_MODEL sibling) without ever being generalized into 'every model call in server.ts', so the third, structurally different call (Live/bidi rather than generateContent) was invisible to the pattern." generalize="When a fix establishes 'always set X explicitly on every call of type Y' as an invariant, grep the whole codebase for every call of type Y before considering the fix complete -- not just the call site that prompted it. An invariant proven at one call site and never checked against its siblings is exactly as unenforced as one that was never written down, and the siblings are usually structurally different enough (REST vs. bidi/streaming, here) that they don't turn up by code-search convenience, only by a deliberate sweep."

- LESSON class=C-VERIFIED-IN-UNREPRESENTATIVE-ENVIRONMENT phase=build severity=MED
  src=src/pedagogy/prompt.ts#recast escape="The RECAST correction technique was designed and shipped (PR#4, this same ledger) by reading and reasoning about the prompt TEXT -- never against the real Live model, because no working API key existed to test it with. The design explicitly optimized for the correction being 'invisible... it just sounds like natural conversation', which is exactly what shipped and exactly what the model did -- but from a real learner's side, an undetectable correction is indistinguishable from no correction at all, which is what got reported: 'it is not correcting... just telling at the end.'"
  gate_missed="This ledger already named this exact class after the signInWithPopup/signInWithRedirect incident (a fresh-context browser reproduction differed from the user's real one) but the generalization stopped at 'browser reproduction environments' -- it was never extended to 'a prompt's intended effect, reasoned about from its own text, is also an unrepresentative environment relative to how a real model actually behaves under it.' The first working key this session (F-014) made a real test possible for the first time, and the very first real test immediately overturned an assumption that had shipped confidently on text-reading alone." generalize="A prompt's own wording is not evidence of the deployed model's behavior under it, no matter how carefully reasoned -- treat 'I read the instruction and it says X' with the same suspicion as 'I read the code and it does X' elsewhere in this ledger. Any prompt change whose success criterion is about a live model's BEHAVIOR (not just its assembly/plumbing, which tsc already covers) needs to be tested against the real model before being called done, using a scripted conversation through the actual connection mechanism (Live/bidi here, not a substitute generateContent call) wherever a working credential makes that possible."
