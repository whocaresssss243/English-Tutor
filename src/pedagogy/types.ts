/**
 * Core domain types for the tutoring brain.
 *
 * The central idea: a tutor that forgets everything between sessions cannot
 * teach. Everything here exists so that session N+1 knows what happened in
 * sessions 1..N — what the learner got wrong, what has since stuck, what is
 * due for review, and how hard the tutor should be pitching its own language.
 */

export const CEFR_LEVELS = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const;
export type CefrLevel = (typeof CEFR_LEVELS)[number];

/** Categories we track separately because they need different remediation. */
export const ERROR_TYPES = [
  'tense',
  'agreement',
  'article',
  'preposition',
  'word-order',
  'vocabulary',
  'pluralization',
  'question-form',
  'pronunciation',
  'phrasing',
] as const;
export type ErrorType = (typeof ERROR_TYPES)[number];

/**
 * One tracked weakness. This is the unit of spaced repetition: an error is not
 * "fixed" when it is corrected once, it is fixed when the learner produces the
 * correct form unprompted, several times, spread over increasing intervals.
 */
export interface ErrorItem {
  id: string;
  type: ErrorType;
  /** Short human label used in the UI and in the tutor prompt, e.g. "past simple with 'yesterday'". */
  label: string;
  learnerSaid: string;
  correctForm: string;
  /** One sentence, in learner-appropriate language, explaining the rule. */
  explanation: string;
  /** The CEFR level at which this form is normally acquired — used to skip errors far above level. */
  cefrLevel: CefrLevel;

  // --- spaced repetition state ---
  /** Leitner box 0..5. 5 == mastered. */
  strength: number;
  timesSeen: number;
  timesCorrect: number;
  /** Consecutive correct productions; resets to 0 on relapse. */
  streak: number;
  firstSeenAt: number;
  lastSeenAt: number;
  /** Epoch ms when this should next be elicited. */
  dueAt: number;
  status: 'active' | 'mastered';
}

export interface VocabItem {
  word: string;
  /** Learner-friendly gloss the tutor introduced it with. */
  meaning: string;
  cefrLevel: CefrLevel;
  strength: number;
  timesUsed: number;
  firstSeenAt: number;
  lastSeenAt: number;
  dueAt: number;
  status: 'active' | 'mastered';
}

/** Rolling per-skill estimates, 0-100, exponentially smoothed across sessions. */
export interface SkillScores {
  grammar: number;
  vocabulary: number;
  fluency: number;
  pronunciation: number;
  /** Coherence, connectors, turn-taking, ability to sustain a topic. */
  discourse: number;
}

export interface StreakState {
  current: number;
  longest: number;
  /** yyyy-MM-dd of the most recent practice day. */
  lastDay: string | null;
}

/**
 * The persistent learner profile. Stored at users/{uid}/state/learner.
 *
 * Kept as one document deliberately: it is read once at session start and
 * written once at session end, so a single doc is both cheaper and atomic.
 * Ledger growth is bounded by pruneLedger() in learner.ts.
 */
export interface LearnerModel {
  schemaVersion: number;

  cefr: CefrLevel;
  /** 0-1. Low early on, so we blend new evidence in faster while unsure. */
  cefrConfidence: number;
  /** Continuous 0-100 proficiency index. Smoothed; drives the CEFR band. */
  proficiencyIndex: number;

  skills: SkillScores;

  errorLedger: ErrorItem[];
  vocabLedger: VocabItem[];

  sessionCount: number;
  totalSpokenSeconds: number;
  /** Recent topics, newest first — used to avoid repeating conversation openers. */
  recentTopics: string[];
  lastSessionAt: number | null;
  streak: StreakState;

  /** Free-text learner goal, e.g. "job interviews", "IELTS 7". Optional. */
  goal: string | null;
  /** Learner's first language, if known — enables L1-specific error prediction. */
  nativeLanguage: string | null;

  /** Persona/topic preferences from the Customize dialog. */
  customInstructions: string;
}

/** Structured observation emitted by the live tutor via a tool call, mid-conversation. */
export interface LiveObservation {
  kind: 'error' | 'review-outcome' | 'pronunciation' | 'strength';
  at: number;
  payload: Record<string, unknown>;
}

/** Deterministic, code-computed transcript statistics. No LLM involved. */
export interface TranscriptMetrics {
  learnerWordCount: number;
  tutorWordCount: number;
  learnerTurnCount: number;
  /** learnerWords / (learnerWords + tutorWords). Target > 0.5. */
  talkTimeRatio: number;
  /** Mean length of utterance, in words — a standard proxy for syntactic maturity. */
  meanLengthOfUtterance: number;
  /** Longest learner turn in words — measures ability to sustain extended speech. */
  longestUtterance: number;
  /** Type-token ratio over learner speech, length-corrected (root TTR). */
  lexicalDiversity: number;
  /** Filler words per 100 learner words. */
  fillerRate: number;
  /** Distinct non-stopword lemma-ish tokens the learner produced. */
  distinctContentWords: number;
}

/** What the LLM evaluator returns. Deliberately excludes anything computable in code. */
/**
 * The fast, learner-facing half of the evaluation.
 *
 * Deliberately tiny. This is everything needed to show a scorecard the moment
 * a conversation ends — a level, a sentence of feedback, one thing they did
 * well — and nothing else. The expensive longitudinal analysis (every error,
 * review outcomes, vocabulary, next focus) is a separate call that runs in
 * the background and does not make the learner wait.
 */
export interface QuickEvaluationResult {
  /** -1 means "not gradeable" (no/insufficient English). */
  proficiencyIndex: number;
  cefr: CefrLevel | null;
  encouragingFeedback: string;
  /** A single specific thing they did well. */
  headlineStrength: string;
  notGradeableReason?: string;
}

export interface EvaluationResult {
  /** -1 means "not gradeable" (no/insufficient English). */
  proficiencyIndex: number;
  cefr: CefrLevel | null;
  skills: SkillScores;
  errors: EvaluatedError[];
  strengths: string[];
  /** Which review-queue item IDs the learner produced correctly this session. */
  reviewItemsCorrect: string[];
  reviewItemsMissed: string[];
  vocabIntroduced: { word: string; meaning: string; cefrLevel: CefrLevel }[];
  topic: string;
  encouragingFeedback: string;
  /** One concrete thing to work on next session. */
  nextFocus: string;
  notGradeableReason?: string;
}

export interface EvaluatedError {
  type: ErrorType;
  label: string;
  learnerSaid: string;
  correctForm: string;
  explanation: string;
  cefrLevel: CefrLevel;
  /** How many times this pattern occurred in the session. */
  occurrences: number;
}

/** Persisted session record. */
export interface SessionRecord {
  id: string;
  userId: string;
  day: string;
  createdAt: number;
  durationSeconds?: number;
  proficiencyIndex: number | null;
  cefr: CefrLevel | null;
  skills?: SkillScores | null;
  metrics?: TranscriptMetrics | null;
  errors?: EvaluatedError[] | null;
  strengths?: string[] | null;
  feedback: string | null;
  nextFocus?: string | null;
  topic?: string | null;
}
