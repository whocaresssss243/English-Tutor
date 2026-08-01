/**
 * Loading, updating and persisting the learner model.
 *
 * The model lives at users/{uid}/state/learner as a single document: it is read
 * once when a session starts and written once when it ends, so one document is
 * both cheaper and atomic compared with a collection of per-item docs.
 */

import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { DEFAULT_PROFICIENCY_INDEX, indexToCefr } from './cefr';
import {
  applyReviewOutcomes,
  mergeErrorsIntoLedger,
  mergeVocab,
  pruneLedgers,
} from './srs';
import type {
  EvaluationResult,
  LearnerModel,
  SkillScores,
  TranscriptMetrics,
} from './types';

export const LEARNER_SCHEMA_VERSION = 1;

/**
 * Local calendar day, not UTC.
 *
 * The original code used `new Date().toISOString().split('T')[0]`, which is the
 * UTC day. For a learner in India (UTC+5:30) every session before 05:30 local
 * time was filed under the previous day — so the progress calendar showed
 * practice on days it did not happen, and streaks broke for anyone who studies
 * at night.
 */
export function localDay(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysBetweenDayStrings(a: string, b: string): number {
  const [ay, am, ad] = a.split('-').map(Number);
  const [by, bm, bd] = b.split('-').map(Number);
  const aDate = Date.UTC(ay, am - 1, ad);
  const bDate = Date.UTC(by, bm - 1, bd);
  return Math.round((bDate - aDate) / (24 * 60 * 60 * 1000));
}

export function defaultLearnerModel(): LearnerModel {
  return {
    schemaVersion: LEARNER_SCHEMA_VERSION,
    cefr: indexToCefr(DEFAULT_PROFICIENCY_INDEX),
    cefrConfidence: 0,
    proficiencyIndex: DEFAULT_PROFICIENCY_INDEX,
    skills: {
      grammar: DEFAULT_PROFICIENCY_INDEX,
      vocabulary: DEFAULT_PROFICIENCY_INDEX,
      fluency: DEFAULT_PROFICIENCY_INDEX,
      pronunciation: DEFAULT_PROFICIENCY_INDEX,
      discourse: DEFAULT_PROFICIENCY_INDEX,
    },
    errorLedger: [],
    vocabLedger: [],
    sessionCount: 0,
    totalSpokenSeconds: 0,
    recentTopics: [],
    lastSessionAt: null,
    streak: { current: 0, longest: 0, lastDay: null },
    goal: null,
    nativeLanguage: null,
    customInstructions: '',
  };
}

/** Fill in anything missing so an older or partial document never crashes the app. */
export function hydrate(raw: Partial<LearnerModel> | undefined): LearnerModel {
  const base = defaultLearnerModel();
  if (!raw) return base;
  return {
    ...base,
    ...raw,
    skills: { ...base.skills, ...(raw.skills ?? {}) },
    streak: { ...base.streak, ...(raw.streak ?? {}) },
    errorLedger: Array.isArray(raw.errorLedger) ? raw.errorLedger : [],
    vocabLedger: Array.isArray(raw.vocabLedger) ? raw.vocabLedger : [],
    recentTopics: Array.isArray(raw.recentTopics) ? raw.recentTopics : [],
    schemaVersion: LEARNER_SCHEMA_VERSION,
  };
}

const learnerDocRef = (uid: string) => doc(db, 'users', uid, 'state', 'learner');
const profileDocRef = (uid: string) => doc(db, 'users', uid);

/**
 * One-time migration for accounts that used the app before the learner model
 * moved to its own document. The old client wrote customInstructions directly
 * onto users/{uid}; the new one only ever reads users/{uid}/state/learner, so
 * that field was silently orphaned — a learner's saved persona/topic
 * preferences (e.g. a saved preset like "CA Aspirant") stopped being applied
 * with no error and no indication anything had changed.
 *
 * Only fills the gap when the new document doesn't already have its own
 * value, so this can never clobber a preference set through the current UI.
 */
async function migrateLegacyCustomInstructions(uid: string, model: LearnerModel): Promise<LearnerModel> {
  if (model.customInstructions.trim()) return model;
  try {
    const profileSnap = await getDoc(profileDocRef(uid));
    const legacy = profileSnap.data()?.customInstructions;
    if (typeof legacy === 'string' && legacy.trim()) {
      return { ...model, customInstructions: legacy };
    }
  } catch {
    // Non-fatal: worst case, the persona preference stays unmigrated this load.
  }
  return model;
}

export async function loadLearnerModel(uid: string): Promise<LearnerModel> {
  const snap = await getDoc(learnerDocRef(uid));
  const model = hydrate(snap.exists() ? (snap.data() as Partial<LearnerModel>) : undefined);
  return migrateLegacyCustomInstructions(uid, model);
}

/**
 * Write the whole model.
 *
 * Deliberately the ONLY write path, and deliberately a full overwrite rather
 * than a merge. Mixing partial merges with full writes invites a stale
 * in-memory copy to silently clobber a field that another path just updated —
 * and the field most likely to be lost that way is the error ledger, which is
 * the one piece of state that cannot be reconstructed.
 */
export async function saveLearnerModel(uid: string, model: LearnerModel): Promise<void> {
  await setDoc(learnerDocRef(uid), pruneLedgers(model), { merge: false });
}

/**
 * Exponential moving average.
 *
 * `alpha` is how much weight the newest session gets. It is deliberately
 * variable: while we are still unsure of the learner's level we adapt fast, and
 * once the estimate has settled we damp it so a single bad day does not undo
 * weeks of progress.
 */
function ema(previous: number, next: number, alpha: number): number {
  return previous * (1 - alpha) + next * alpha;
}

function blendSkills(previous: SkillScores, next: SkillScores, alpha: number): SkillScores {
  return {
    grammar: ema(previous.grammar, next.grammar, alpha),
    vocabulary: ema(previous.vocabulary, next.vocabulary, alpha),
    fluency: ema(previous.fluency, next.fluency, alpha),
    pronunciation: ema(previous.pronunciation, next.pronunciation, alpha),
    discourse: ema(previous.discourse, next.discourse, alpha),
  };
}

function updateStreak(
  streak: LearnerModel['streak'],
  day: string,
): LearnerModel['streak'] {
  if (streak.lastDay === day) return streak; // already counted today
  if (streak.lastDay === null) {
    return { current: 1, longest: Math.max(1, streak.longest), lastDay: day };
  }
  const gap = daysBetweenDayStrings(streak.lastDay, day);
  // Guard against clock skew or a device with the wrong date: a "negative gap"
  // means this session is dated before the last one, so leave the streak alone.
  if (gap <= 0) return streak;
  const current = gap === 1 ? streak.current + 1 : 1;
  return { current, longest: Math.max(current, streak.longest), lastDay: day };
}

export interface ApplyEvaluationInput {
  model: LearnerModel;
  evaluation: EvaluationResult;
  metrics: TranscriptMetrics;
  durationSeconds: number;
  day: string;
  now: number;
}

/**
 * Fold one finished session into the learner model.
 *
 * Called even when the session was not gradeable — showing up still counts for
 * the streak, it just must not move the proficiency estimate on no evidence.
 */
export function applyEvaluation(input: ApplyEvaluationInput): LearnerModel {
  const { model, evaluation, metrics, durationSeconds, day, now } = input;

  const gradeable = evaluation.proficiencyIndex >= 0;

  // Adapt quickly while unsure, slowly once settled.
  const alpha = gradeable
    ? Math.max(0.15, Math.min(0.5, 0.5 - 0.3 * model.cefrConfidence))
    : 0;

  const proficiencyIndex = gradeable
    ? ema(model.proficiencyIndex, evaluation.proficiencyIndex, alpha)
    : model.proficiencyIndex;

  const skills = gradeable ? blendSkills(model.skills, evaluation.skills, alpha) : model.skills;

  // Confidence grows with evidence but saturates — we never claim certainty.
  const cefrConfidence = gradeable
    ? Math.min(0.95, model.cefrConfidence + (1 - model.cefrConfidence) * 0.25)
    : model.cefrConfidence;

  let errorLedger = applyReviewOutcomes(
    model.errorLedger,
    evaluation.reviewItemsCorrect ?? [],
    evaluation.reviewItemsMissed ?? [],
    now,
  );
  errorLedger = mergeErrorsIntoLedger(errorLedger, evaluation.errors ?? [], now);

  const vocabLedger = mergeVocab(model.vocabLedger, evaluation.vocabIntroduced ?? [], now);

  const recentTopics = evaluation.topic
    ? [evaluation.topic, ...model.recentTopics.filter((t) => t !== evaluation.topic)].slice(0, 20)
    : model.recentTopics;

  // Practice counts toward the streak only if they actually spoke. Connecting
  // and immediately hanging up should not build a streak.
  const spoke = metrics.learnerWordCount > 0;

  const updated: LearnerModel = {
    ...model,
    proficiencyIndex,
    cefr: indexToCefr(proficiencyIndex),
    cefrConfidence,
    skills,
    errorLedger,
    vocabLedger,
    recentTopics,
    sessionCount: model.sessionCount + 1,
    totalSpokenSeconds: model.totalSpokenSeconds + Math.max(0, durationSeconds),
    lastSessionAt: now,
    streak: spoke ? updateStreak(model.streak, day) : model.streak,
  };

  return pruneLedgers(updated);
}
