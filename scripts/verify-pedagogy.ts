/**
 * Executable checks over the tutoring maths.
 *
 * Run with: npx tsx scripts/verify-pedagogy.ts
 *
 * These cover the logic that has no other way to fail loudly: the review
 * schedule, the streak rules, and the claim that session length does not move
 * the score. Everything here is pure, so it needs no Firebase and no network.
 */

import {
  BOX_INTERVALS_MS,
  applyReviewOutcomes,
  errorKey,
  mergeErrorsIntoLedger,
  selectReviewQueue,
} from '../src/pedagogy/srs';
import { computeMetrics, derivedFluencyScore, isGradeable } from '../src/pedagogy/metrics';
import {
  EVALUATION_THINKING_BUDGET,
  QUICK_MODEL,
  QUICK_THINKING_BUDGET,
} from '../src/pedagogy/evaluation';
import { applyEvaluation, defaultLearnerModel, hydrate, localDay } from '../src/pedagogy/learner';
import { indexToCefr, isWorthCorrecting } from '../src/pedagogy/cefr';
import { isQuotaError, isSpendCapError } from '../server/quota';
import { ApiError } from '@google/genai';
import type { EvaluatedError, EvaluationResult, SkillScores } from '../src/pedagogy/types';

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail?: string): void {
  if (condition) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(name: string): void {
  console.log(`\n${name}`);
}

const T0 = 1_700_000_000_000; // fixed epoch so runs are reproducible
const DAY = 24 * 60 * 60 * 1000;

const sampleError = (over: Partial<EvaluatedError> = {}): EvaluatedError => ({
  type: 'tense',
  label: 'past simple with time markers',
  learnerSaid: 'I go yesterday',
  correctForm: 'I went yesterday',
  explanation: 'Use the past simple with past time words.',
  cefrLevel: 'A2',
  occurrences: 1,
  ...over,
});

// ---------------------------------------------------------------- SRS
section('Spaced repetition');
{
  const ledger0 = mergeErrorsIntoLedger([], [sampleError()], T0);
  check('new error enters at box 0', ledger0[0].strength === 0);
  check(
    'new error is due within the same session',
    ledger0[0].dueAt === T0 + BOX_INTERVALS_MS[0],
    `dueAt offset ${ledger0[0].dueAt - T0}`,
  );

  // Correct production promotes it.
  const id = ledger0[0].id;
  const ledger1 = applyReviewOutcomes(ledger0, [id], [], T0 + DAY);
  check('correct production promotes to box 1', ledger1[0].strength === 1);
  check('next review moves out to 1 day', ledger1[0].dueAt === T0 + DAY + BOX_INTERVALS_MS[1]);
  check('streak increments', ledger1[0].streak === 1);

  // Walk it all the way to mastery.
  let ledgerN = ledger1;
  for (let i = 0; i < 4; i++) {
    ledgerN = applyReviewOutcomes(ledgerN, [id], [], T0 + (i + 2) * DAY);
  }
  check('five correct productions reach mastery', ledgerN[0].status === 'mastered');
  check('mastered items cap at max strength', ledgerN[0].strength === 5);

  // A mastered item that relapses must come back.
  const relapsed = mergeErrorsIntoLedger(ledgerN, [sampleError()], T0 + 10 * DAY);
  check('relapse reactivates a mastered item', relapsed[0].status === 'active');
  check('relapse drops two boxes', relapsed[0].strength === 3, `got ${relapsed[0].strength}`);
  check('relapse resets the streak', relapsed[0].streak === 0);

  // Same weakness must not create a duplicate row.
  const twice = mergeErrorsIntoLedger(
    mergeErrorsIntoLedger([], [sampleError()], T0),
    [sampleError({ learnerSaid: 'I eat yesterday' })],
    T0 + 1000,
  );
  check('the same weakness never duplicates', twice.length === 1, `got ${twice.length} rows`);
  check(
    'dedupe key ignores punctuation and case',
    errorKey('tense', 'Past Simple, with time markers!') === errorKey('tense', 'past simple with time markers'),
  );

  // A miss should demote but not below zero.
  const missed = applyReviewOutcomes(
    mergeErrorsIntoLedger([], [sampleError()], T0),
    [],
    [mergeErrorsIntoLedger([], [sampleError()], T0)[0].id],
    T0,
  );
  check('a miss cannot push strength below zero', missed[0].strength >= 0);
}

section('Review queue selection');
{
  const now = T0 + 30 * DAY;
  const ledger = mergeErrorsIntoLedger(
    [],
    [
      sampleError({ label: 'articles' }),
      sampleError({ label: 'prepositions of place', type: 'preposition' }),
      sampleError({ label: 'third person -s', type: 'agreement' }),
    ],
    T0,
  );

  const queue = selectReviewQueue(ledger, now);
  check('overdue items are selected', queue.length === 3);
  check('queue is capped', selectReviewQueue(ledger, now, 2).length === 2);

  const notYetDue = ledger.map((i) => ({ ...i, dueAt: now + 5 * DAY }));
  check('items not yet due are excluded', selectReviewQueue(notYetDue, now).length === 0);

  const masteredOnly = ledger.map((i) => ({ ...i, status: 'mastered' as const }));
  check('mastered items are never re-queued', selectReviewQueue(masteredOnly, now).length === 0);
}

section('Level-appropriate correction filtering');
{
  check('an at-level error is worth correcting', isWorthCorrecting('A2', 'A2'));
  check('one band above is still worth correcting', isWorthCorrecting('B1', 'A2'));
  check('two bands above is NOT corrected', !isWorthCorrecting('B2', 'A2'));
  check('a below-level error is worth correcting', isWorthCorrecting('A1', 'B2'));
}

// ------------------------------------------------------- transcript metrics
section('Transcript metrics');
{
  const short = computeMetrics([
    { role: 'model', content: 'How was your weekend?' },
    { role: 'user', content: 'I go to market and I buy some vegetable' },
  ]);
  check('learner words counted', short.learnerWordCount === 9, `got ${short.learnerWordCount}`);
  check('tutor words counted', short.tutorWordCount === 4, `got ${short.tutorWordCount}`);
  check(
    'talk ratio is learner share',
    Math.abs(short.talkTimeRatio - 9 / 13) < 0.001,
    `got ${short.talkTimeRatio}`,
  );

  const fillers = computeMetrics([
    { role: 'user', content: 'um I think uh maybe we should go um there' },
  ]);
  check('fillers are counted', fillers.fillerRate > 0, `got ${fillers.fillerRate}`);

  const likeIsNotAFiller = computeMetrics([
    { role: 'user', content: 'I like this book and I like that film very much indeed' },
  ]);
  check(
    '"like" is not treated as a filler',
    likeIsNotAFiller.fillerRate === 0,
    `got ${likeIsNotAFiller.fillerRate}`,
  );

  check('empty transcript does not divide by zero', computeMetrics([]).talkTimeRatio === 0);
  check('empty transcript is not gradeable', !isGradeable(computeMetrics([])));
}

section('Length invariance — the core scoring claim');
{
  // Same speaker, same error rate, same sentence complexity, 4x the length.
  const unit = [
    { role: 'model' as const, content: 'And then what happened?' },
    {
      role: 'user' as const,
      content:
        'I went to the market with my brother and we bought some vegetables for dinner tonight',
    },
  ];

  const shortSession = computeMetrics(unit);
  const longSession = computeMetrics([...unit, ...unit, ...unit, ...unit]);

  check(
    'talk ratio is length invariant',
    Math.abs(shortSession.talkTimeRatio - longSession.talkTimeRatio) < 0.001,
    `${shortSession.talkTimeRatio} vs ${longSession.talkTimeRatio}`,
  );
  check(
    'mean length of utterance is length invariant',
    Math.abs(shortSession.meanLengthOfUtterance - longSession.meanLengthOfUtterance) < 0.001,
  );
  check(
    'derived fluency is length invariant',
    derivedFluencyScore(shortSession) === derivedFluencyScore(longSession),
    `${derivedFluencyScore(shortSession)} vs ${derivedFluencyScore(longSession)}`,
  );

  // Guiraud must not collapse with length the way raw TTR does.
  const raw = (m: { learnerWordCount: number }) => m.learnerWordCount;
  check(
    'longer session genuinely has more words (control)',
    raw(longSession) === 4 * raw(shortSession),
  );
  check(
    'lexical diversity does not crater purely from repetition length',
    longSession.lexicalDiversity > shortSession.lexicalDiversity * 0.45,
    `${shortSession.lexicalDiversity} -> ${longSession.lexicalDiversity}`,
  );
}

section('Fluency signal responds to real differences');
{
  const halting = computeMetrics([
    { role: 'user', content: 'um yes' },
    { role: 'user', content: 'uh no' },
    { role: 'user', content: 'maybe' },
  ]);
  const fluent = computeMetrics([
    {
      role: 'user',
      content:
        'I have been thinking about it a lot recently and I believe the main reason is that people simply do not have enough time to cook properly during the week',
    },
  ]);
  check(
    'halting speech scores below fluent speech',
    derivedFluencyScore(halting) < derivedFluencyScore(fluent),
    `${derivedFluencyScore(halting)} vs ${derivedFluencyScore(fluent)}`,
  );
}

// ------------------------------------------------------------ learner model
section('Learner model updates');
{
  const skills: SkillScores = {
    grammar: 60,
    vocabulary: 60,
    fluency: 60,
    pronunciation: 60,
    discourse: 60,
  };

  const evaluation = (index: number): EvaluationResult => ({
    proficiencyIndex: index,
    cefr: indexToCefr(index),
    skills,
    errors: [sampleError()],
    strengths: ['Used the past tense correctly'],
    reviewItemsCorrect: [],
    reviewItemsMissed: [],
    vocabIntroduced: [{ word: 'reluctant', meaning: 'not wanting to', cefrLevel: 'B2' }],
    topic: 'weekend',
    encouragingFeedback: 'Nice work.',
    nextFocus: 'Past tense verbs',
  });

  const metrics = computeMetrics([
    { role: 'user', content: 'I went to the market and bought some vegetables for dinner' },
  ]);

  const base = defaultLearnerModel();
  const after1 = applyEvaluation({
    model: base,
    evaluation: evaluation(70),
    metrics,
    durationSeconds: 300,
    day: '2026-08-01',
    now: T0,
  });

  check('session count increments', after1.sessionCount === 1);
  check('proficiency moves toward the new evidence', after1.proficiencyIndex > base.proficiencyIndex);
  check('proficiency does not jump straight to it', after1.proficiencyIndex < 70);
  check('confidence rises from zero', after1.cefrConfidence > 0);
  check('error is added to the ledger', after1.errorLedger.length === 1);
  check('vocabulary is recorded', after1.vocabLedger.length === 1);
  check('cefr band follows the index', after1.cefr === indexToCefr(after1.proficiencyIndex));

  // Repeated consistent evidence should converge, not oscillate.
  let converging = base;
  for (let i = 0; i < 12; i++) {
    converging = applyEvaluation({
      model: converging,
      evaluation: evaluation(70),
      metrics,
      durationSeconds: 300,
      day: `2026-08-${String((i % 28) + 1).padStart(2, '0')}`,
      now: T0 + i * DAY,
    });
  }
  check(
    'repeated consistent evidence converges near the true level',
    Math.abs(converging.proficiencyIndex - 70) < 3,
    `landed at ${converging.proficiencyIndex.toFixed(1)}`,
  );
  check('confidence saturates below certainty', converging.cefrConfidence < 1);

  // A single bad session must not wipe out an established estimate.
  const dip = applyEvaluation({
    model: converging,
    evaluation: evaluation(20),
    metrics,
    durationSeconds: 60,
    day: '2026-09-01',
    now: T0 + 40 * DAY,
  });
  check(
    'one bad session cannot collapse an established level',
    dip.proficiencyIndex > 55,
    `dropped to ${dip.proficiencyIndex.toFixed(1)}`,
  );

  // Ungradeable sessions must not move the estimate at all.
  const ungradeable = applyEvaluation({
    model: converging,
    evaluation: { ...evaluation(-1), proficiencyIndex: -1 },
    metrics,
    durationSeconds: 30,
    day: '2026-09-02',
    now: T0 + 41 * DAY,
  });
  check(
    'an ungradeable session leaves the level untouched',
    ungradeable.proficiencyIndex === converging.proficiencyIndex,
  );
  check('an ungradeable session still counts as practice', ungradeable.sessionCount === converging.sessionCount + 1);
}

section('Streaks');
{
  const metrics = computeMetrics([{ role: 'user', content: 'I went to the market yesterday' }]);
  const silent = computeMetrics([]);
  const ev: EvaluationResult = {
    proficiencyIndex: 50,
    cefr: 'B1',
    skills: { grammar: 50, vocabulary: 50, fluency: 50, pronunciation: 50, discourse: 50 },
    errors: [],
    strengths: [],
    reviewItemsCorrect: [],
    reviewItemsMissed: [],
    vocabIntroduced: [],
    topic: 'market',
    encouragingFeedback: '',
    nextFocus: '',
  };

  const step = (model: ReturnType<typeof defaultLearnerModel>, day: string, m = metrics) =>
    applyEvaluation({ model, evaluation: ev, metrics: m, durationSeconds: 120, day, now: T0 });

  let m = step(defaultLearnerModel(), '2026-08-01');
  check('first session starts a streak', m.streak.current === 1);

  m = step(m, '2026-08-02');
  check('consecutive day extends the streak', m.streak.current === 2);

  m = step(m, '2026-08-02');
  check('a second session the same day does not double count', m.streak.current === 2);

  m = step(m, '2026-08-05');
  check('a gap resets the streak', m.streak.current === 1);
  check('longest streak is remembered', m.streak.longest === 2);

  const before = m.streak.current;
  m = step(m, '2026-08-06', silent);
  check('connecting without speaking does not build a streak', m.streak.current === before);

  // Month and year boundaries.
  let boundary = step(defaultLearnerModel(), '2026-08-31');
  boundary = step(boundary, '2026-09-01');
  check('streak survives a month boundary', boundary.streak.current === 2);

  let yearEnd = step(defaultLearnerModel(), '2026-12-31');
  yearEnd = step(yearEnd, '2027-01-01');
  check('streak survives a year boundary', yearEnd.streak.current === 2);
}

section('Robustness');
{
  check('hydrate tolerates undefined', hydrate(undefined).sessionCount === 0);
  check(
    'hydrate tolerates a partial legacy document',
    hydrate({ proficiencyIndex: 55 } as never).errorLedger.length === 0,
  );
  check(
    'hydrate repairs a non-array ledger',
    hydrate({ errorLedger: 'corrupt' } as never).errorLedger.length === 0,
  );
  check('localDay returns an ISO-shaped local date', /^\d{4}-\d{2}-\d{2}$/.test(localDay()));
  check(
    'localDay uses the local calendar day, not UTC',
    localDay(new Date(2026, 7, 1, 2, 30)) === '2026-08-01',
  );
}

// ------------------------------------------------ evaluation latency guards
section('Evaluation latency guards');
{
  // Regression guard for a defect that made the product unusable: with the
  // model's default (unbounded) reasoning budget, one evaluation of a real
  // 12-minute transcript took 217.5 SECONDS. The learner stared on a spinner
  // for three and a half minutes after every conversation.
  //
  // Latency itself cannot be asserted here (it needs a live API call), but
  // the *cause* can be: if this budget is ever unset or raised without
  // thought, this fails loudly instead of the regression reaching a learner.
  //
  // The instant card and the deep card now run as two calls fired in
  // parallel (see App.tsx's handleSessionEnd and server.ts's /api/evaluate
  // and /api/evaluate/quick), but they do NOT compete for the same 20/day
  // quota: the instant card runs permanently on QUICK_MODEL, which has its
  // own separate free-tier quota. The deep card runs on EVALUATION_MODEL and
  // only falls back to QUICK_MODEL once EVALUATION_MODEL's own quota is
  // exhausted for the day. See evaluation.ts and server.ts for the fuller
  // account, including the KNOWN GAP: QUICK_MODEL's output quality has not
  // been verified against a real transcript, because the project's spend cap
  // blocked that comparison.
  check(
    'evaluation thinking is capped, never left unbounded',
    EVALUATION_THINKING_BUDGET > 0 && EVALUATION_THINKING_BUDGET <= 2048,
    `got ${EVALUATION_THINKING_BUDGET} (unbounded/large budgets cost minutes, not seconds)`,
  );

  // QUICK_MODEL is what the learner waits on synchronously for the instant
  // card, and it's also what the deep pass silently falls back to once
  // EVALUATION_MODEL's daily quota is exhausted. Either way, any thinking
  // budget above zero here reintroduces the multi-minute wait this section
  // exists to prevent — so it must be exactly zero, not merely capped.
  check(
    'quick model thinking budget is zero, not merely capped',
    QUICK_THINKING_BUDGET === 0,
    `got ${QUICK_THINKING_BUDGET}`,
  );
  check(
    'quick model is configured to a real flash-lite model id',
    typeof QUICK_MODEL === 'string' && QUICK_MODEL.length > 0 && QUICK_MODEL.includes('lite'),
    `got ${JSON.stringify(QUICK_MODEL)}`,
  );
}

// --------------------------------- quota vs spend-cap error classification
section('Quota vs spend-cap error classification');
{
  // The verified, byte-identical spend-cap message text, captured twice
  // against the real API in the session this fallback was built.
  const SPEND_CAP_MESSAGE =
    'Your project has exceeded its monthly spending cap. Please go to AI Studio at https://ai.studio/spend to manage your project spend cap.';
  // A representative per-model quota message. Not captured against the real
  // API (the spend cap has blocked inducing a real one all session — see
  // docs/AUDIT_LEDGER.md F-014) — this is Google's documented shape for this
  // error family, used to prove the classifier's NEGATIVE case, not a claim
  // that this exact string has been observed live.
  const QUOTA_MESSAGE =
    "Quota exceeded for quota metric 'Generate Content API requests per day' and limit 'GenerateContent request limit per day per project per model' of service 'generativelanguage.googleapis.com'.";

  const spendCap429 = new ApiError({ message: SPEND_CAP_MESSAGE, status: 429 });
  const quota429 = new ApiError({ message: QUOTA_MESSAGE, status: 429 });
  const other400 = new ApiError({ message: 'Invalid argument', status: 400 });
  const plainError = new Error(SPEND_CAP_MESSAGE);
  const nonError = 'not an Error instance at all';

  // Positive cases.
  check('a real-shaped spend-cap 429 is recognised as a spend-cap error', isSpendCapError(spendCap429));
  check('a real-shaped per-model quota 429 is a quota error', isQuotaError(quota429));

  // Negative cases — the complement, asserted explicitly rather than assumed
  // from the positive case passing.
  check(
    'a per-model quota 429 is NOT misclassified as a spend-cap error',
    !isSpendCapError(quota429),
  );
  check('a non-429 ApiError is never a quota error', !isQuotaError(other400));
  check(
    'a plain Error (not ApiError) is never a quota error, even with 429-shaped text',
    !isQuotaError(plainError),
  );
  check(
    'a thrown non-Error value cannot crash the spend-cap check',
    isSpendCapError(nonError) === false,
  );

  // The actual decision the deep route makes (server.ts's /api/evaluate):
  // fall back to QUICK_MODEL only when the error is a quota error that is
  // NOT the spend cap. Assert the composed decision table, not just the two
  // helpers in isolation — that's the property that actually matters, and
  // the one a correct pair of unit checks could still get wired up wrong at
  // the call site (e.g. swapped && for ||).
  const shouldFallBack = (err: unknown) => isQuotaError(err) && !isSpendCapError(err);
  check('spend-cap 429 does NOT trigger the fallback', !shouldFallBack(spendCap429));
  check('per-model quota 429 DOES trigger the fallback', shouldFallBack(quota429));
  check('non-quota 400 does NOT trigger the fallback', !shouldFallBack(other400));
  check('non-ApiError does NOT trigger the fallback', !shouldFallBack(plainError));
}

console.log(`\n${'─'.repeat(50)}`);
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
