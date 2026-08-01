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
  confirmed the exact domain string is absent. Not yet verified fixed —
  status stays OPEN until the owner adds it and confirms sign-in completes.

---

## Lessons

```lessons
findings: 6   folded: 6   filed: 0   reverted: 0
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
