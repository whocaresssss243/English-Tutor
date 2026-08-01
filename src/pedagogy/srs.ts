/**
 * Spaced repetition over the learner's error ledger.
 *
 * Why this exists: the original app corrected an error, showed it once on a
 * scorecard, and never mentioned it again. That is not teaching — a correction
 * that is never re-tested is forgotten within a day or two (the classic
 * forgetting curve). Retention comes from *retrieval at expanding intervals*.
 *
 * So every error becomes a tracked item with a Leitner box. Items that come due
 * are handed to the tutor at the start of the next session with an instruction
 * to elicit them naturally in conversation — never as a quiz. If the learner
 * produces the correct form unprompted, the item moves up a box and the next
 * review is further away. If they relapse, it drops back and returns quickly.
 */

import type { ErrorItem, EvaluatedError, LearnerModel, VocabItem } from './types';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

/**
 * Interval per Leitner box. Box 0 is deliberately ~10 minutes so a fresh error
 * is still due inside the *same* session — immediate re-elicitation is what
 * makes a correction stick at all.
 */
export const BOX_INTERVALS_MS = [10 * MINUTE, 1 * DAY, 3 * DAY, 7 * DAY, 16 * DAY, 35 * DAY];

export const MAX_STRENGTH = 5;

/** Cap how many items the tutor is asked to weave into one conversation. */
export const REVIEW_QUEUE_SIZE = 4;

/** Keep the ledger bounded so the profile document stays small and the prompt stays focused. */
export const MAX_ACTIVE_ERRORS = 60;
export const MAX_MASTERED_ERRORS = 40;
export const MAX_VOCAB_ITEMS = 120;

/** Stable dedupe key: the same underlying weakness should never occupy two ledger rows. */
export function errorKey(type: string, label: string): string {
  const normalized = label
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return `${type}::${normalized}`;
}

function makeId(key: string, now: number): string {
  // Deterministic enough to be debuggable, unique enough not to collide.
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash << 5) - hash + key.charCodeAt(i);
    hash |= 0;
  }
  return `e_${Math.abs(hash).toString(36)}_${now.toString(36)}`;
}

export function nextDueAt(strength: number, now: number): number {
  const clamped = Math.max(0, Math.min(MAX_STRENGTH, strength));
  return now + BOX_INTERVALS_MS[clamped];
}

/**
 * Fold this session's errors into the ledger.
 *
 * An error the learner repeats is not a new error — it is evidence the existing
 * item is weaker than we thought, so it drops a box and comes due sooner.
 */
export function mergeErrorsIntoLedger(
  ledger: ErrorItem[],
  errors: EvaluatedError[],
  now: number,
): ErrorItem[] {
  const byKey = new Map<string, ErrorItem>();
  for (const item of ledger) byKey.set(errorKey(item.type, item.label), item);

  for (const err of errors) {
    const key = errorKey(err.type, err.label);
    const existing = byKey.get(key);

    if (existing) {
      // Relapse: knock it down two boxes and bring it back soon.
      const strength = Math.max(0, existing.strength - 2);
      byKey.set(key, {
        ...existing,
        strength,
        streak: 0,
        timesSeen: existing.timesSeen + Math.max(1, err.occurrences),
        lastSeenAt: now,
        dueAt: nextDueAt(strength, now),
        status: 'active',
        // Refresh the exemplar so the tutor quotes something recent.
        learnerSaid: err.learnerSaid || existing.learnerSaid,
        correctForm: err.correctForm || existing.correctForm,
        explanation: err.explanation || existing.explanation,
      });
    } else {
      byKey.set(key, {
        id: makeId(key, now),
        type: err.type,
        label: err.label,
        learnerSaid: err.learnerSaid,
        correctForm: err.correctForm,
        explanation: err.explanation,
        cefrLevel: err.cefrLevel,
        strength: 0,
        timesSeen: Math.max(1, err.occurrences),
        timesCorrect: 0,
        streak: 0,
        firstSeenAt: now,
        lastSeenAt: now,
        dueAt: nextDueAt(0, now),
        status: 'active',
      });
    }
  }

  return Array.from(byKey.values());
}

/**
 * Apply the outcome of items the tutor put in front of the learner this session.
 * Correct production promotes; a miss demotes and reschedules.
 */
export function applyReviewOutcomes(
  ledger: ErrorItem[],
  correctIds: string[],
  missedIds: string[],
  now: number,
): ErrorItem[] {
  const correct = new Set(correctIds);
  const missed = new Set(missedIds);

  return ledger.map((item) => {
    if (correct.has(item.id)) {
      const strength = Math.min(MAX_STRENGTH, item.strength + 1);
      return {
        ...item,
        strength,
        streak: item.streak + 1,
        timesCorrect: item.timesCorrect + 1,
        timesSeen: item.timesSeen + 1,
        lastSeenAt: now,
        dueAt: nextDueAt(strength, now),
        status: strength >= MAX_STRENGTH ? ('mastered' as const) : ('active' as const),
      };
    }
    if (missed.has(item.id)) {
      const strength = Math.max(0, item.strength - 1);
      return {
        ...item,
        strength,
        streak: 0,
        timesSeen: item.timesSeen + 1,
        lastSeenAt: now,
        dueAt: nextDueAt(strength, now),
        status: 'active' as const,
      };
    }
    return item;
  });
}

/**
 * Pick what the tutor should try to elicit this session.
 *
 * Ordering is by how overdue an item is, then by weakness — the things the
 * learner is worst at and has waited longest for come first. We deliberately
 * hand over only a handful: a conversation carrying more than ~4 hidden
 * teaching targets stops sounding like a conversation.
 */
export function selectReviewQueue(
  ledger: ErrorItem[],
  now: number,
  limit = REVIEW_QUEUE_SIZE,
): ErrorItem[] {
  const due = ledger.filter((i) => i.status === 'active' && i.dueAt <= now);

  const scored = due.map((item) => ({
    item,
    // Overdue-ness in days, plus a weakness bonus so box-0 items surface first.
    priority: (now - item.dueAt) / DAY + (MAX_STRENGTH - item.strength) * 0.5,
  }));

  scored.sort((a, b) => b.priority - a.priority);
  return scored.slice(0, limit).map((s) => s.item);
}

/** Items not yet due, so the UI can show what is coming up. */
export function upcomingReviews(ledger: ErrorItem[], now: number, limit = 5): ErrorItem[] {
  return ledger
    .filter((i) => i.status === 'active' && i.dueAt > now)
    .sort((a, b) => a.dueAt - b.dueAt)
    .slice(0, limit);
}

export function mergeVocab(
  ledger: VocabItem[],
  introduced: { word: string; meaning: string; cefrLevel: VocabItem['cefrLevel'] }[],
  now: number,
): VocabItem[] {
  const byWord = new Map<string, VocabItem>();
  for (const item of ledger) byWord.set(item.word.toLowerCase(), item);

  for (const v of introduced) {
    const key = v.word.toLowerCase().trim();
    if (!key) continue;
    const existing = byWord.get(key);
    if (existing) {
      const strength = Math.min(MAX_STRENGTH, existing.strength + 1);
      byWord.set(key, {
        ...existing,
        strength,
        timesUsed: existing.timesUsed + 1,
        lastSeenAt: now,
        dueAt: nextDueAt(strength, now),
        status: strength >= MAX_STRENGTH ? 'mastered' : 'active',
      });
    } else {
      byWord.set(key, {
        word: v.word,
        meaning: v.meaning,
        cefrLevel: v.cefrLevel,
        strength: 0,
        timesUsed: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        dueAt: nextDueAt(0, now),
        status: 'active',
      });
    }
  }
  return Array.from(byWord.values());
}

/**
 * Bound ledger growth. Without this the profile document grows without limit
 * and eventually blows the 1 MiB Firestore document ceiling — a failure that
 * would only appear for the most engaged users, months in.
 */
export function pruneLedgers(model: LearnerModel): LearnerModel {
  const active = model.errorLedger
    .filter((i) => i.status === 'active')
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, MAX_ACTIVE_ERRORS);

  const mastered = model.errorLedger
    .filter((i) => i.status === 'mastered')
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, MAX_MASTERED_ERRORS);

  const vocab = [...model.vocabLedger]
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .slice(0, MAX_VOCAB_ITEMS);

  return { ...model, errorLedger: [...active, ...mastered], vocabLedger: vocab };
}

/** Human-readable "due in 3 days" / "due now" for the UI. */
export function formatDue(dueAt: number, now: number): string {
  const delta = dueAt - now;
  if (delta <= 0) return 'due now';
  const days = Math.round(delta / DAY);
  if (days >= 1) return `in ${days} day${days === 1 ? '' : 's'}`;
  const hours = Math.round(delta / (60 * MINUTE));
  if (hours >= 1) return `in ${hours}h`;
  return 'in a few minutes';
}
