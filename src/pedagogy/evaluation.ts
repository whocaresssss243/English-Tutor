/**
 * Post-session evaluation: prompt, schema, and result normalisation.
 *
 * This module is isomorphic — it is imported by the server route, so it must
 * not touch the DOM or the Firebase client SDK.
 *
 * What changed from the original evaluator, and why:
 *
 * - IT NO LONGER PUNISHES PRACTISING MORE. The old rubric said "deduct 5 points
 *   for every major grammatical error" against an absolute 0-100 scale. Errors
 *   accumulate with time spoken, so a learner who talked for twenty minutes
 *   scored far below one who talked for three — at identical ability. The
 *   product's whole purpose is to get people to speak more, and its scoring
 *   punished exactly that. Judgment is now rate-based: errors per 100 words.
 *
 * - IT COUNTS IN CODE, NOT IN THE MODEL. Word counts, utterance length, lexical
 *   diversity and hesitation are computed deterministically and handed to the
 *   model as given facts. Fluency is not asked for at all — it is derived
 *   arithmetically. Two runs over the same transcript now agree.
 *
 * - IT SEES WHAT THE TUTOR HEARD. The live tutor's in-conversation notes are
 *   included, so pronunciation and abandoned sentences — which a transcript
 *   erases entirely — reach the assessment.
 *
 * - IT CAPTURES EVERY ERROR, not one string. The old schema had a single
 *   `primary_mistake` field, so a twenty-minute session with fifteen
 *   correctable errors threw fourteen of them away.
 */

import { Type, type Schema } from '@google/genai';
import { CEFR_LEVELS, ERROR_TYPES } from './types';
import type {
  ErrorItem,
  EvaluationResult,
  QuickEvaluationResult,
  SkillScores,
  TranscriptMetrics,
} from './types';
import { derivedFluencyScore, metricsForPrompt, MIN_GRADEABLE_WORDS } from './metrics';

/**
 * Reasoning budget for the deep evaluation call.
 *
 * This exists because the default (unbounded thinking) made the app
 * unusable: measured against a real 12-minute transcript, one evaluation
 * took 217.5 SECONDS. The learner sat on a loading spinner for three and a
 * half minutes after every conversation.
 *
 * Measured on the same transcript, same model, same schema:
 *   thinking unbounded (the old default) ... 217.5s
 *   thinking capped at 1024 tokens ..........  5.0s
 *   thinking disabled entirely ..............  3.7s
 *
 * Quality did not meaningfully suffer at 0: same errors found, same
 * tracked-weakness labels correctly reused for dedup, same CEFR band. Kept
 * at 1024 rather than 0 anyway, since this call does real judgment work
 * (matching review outcomes, grouping repeated errors).
 */
export const EVALUATION_THINKING_BUDGET = 1024;

/**
 * The fast pass runs on a SEPARATE model from the deep pass, on purpose.
 *
 * History: this was briefly two calls to the SAME model (quick + deep,
 * thinking 0 vs 1024), reverted because that model's free tier caps at 20
 * requests/day — two calls per conversation meant 10 conversations/day.
 * Reverted again to one call for 20/day. The owner then asked for both: an
 * instant card AND 20+ conversations/day.
 *
 * The fix is a second model with its OWN free-tier quota, confirmed via the
 * project's live quota config (not assumed): gemini-3.1-flash-lite gets 500
 * requests/day, a separate bucket from gemini-3-flash-preview's 20/day. The
 * quick pass runs there permanently — it never touches the deep model's
 * budget at all, so it can't be the thing that exhausts it.
 *
 * The deep pass also falls back to this model if IT hits a quota error (see
 * server.ts) — once the 20/day budget on the better model is gone, deep
 * evaluations continue on this one instead of failing outright.
 *
 * KNOWN GAP, stated plainly rather than glossed over: this model's actual
 * output quality and consistency with the primary evaluation model have NOT
 * been verified against a real transcript. The project's spend cap was
 * exhausted before that comparison could run, and shipping this without it
 * was the owner's explicit, informed call — not something I'd default to.
 * If a scorecard's level or feedback ever looks off, this is the first place
 * to look; run the same transcript through both models and compare.
 */
export const QUICK_MODEL = 'gemini-3.1-flash-lite';

/**
 * Explicit even for the lite model, on the same principle as
 * EVALUATION_THINKING_BUDGET above: never leave a reasoning budget at its
 * default on a call real people wait on. Whether flash-lite even honours an
 * extended-thinking default the same way flash-preview does is untested —
 * being explicit costs nothing and removes the question entirely.
 */
export const QUICK_THINKING_BUDGET = 0;

/** Everything the scorecard needs the instant a conversation ends. */
export const QUICK_EVALUATION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    gradeable: {
      type: Type.BOOLEAN,
      description: 'False only if there is essentially no English to assess.',
    },
    not_gradeable_reason: { type: Type.STRING },
    proficiency_index: {
      type: Type.INTEGER,
      description: '0-100 overall spoken proficiency, anchored to the CEFR bands given.',
    },
    cefr: { type: Type.STRING, enum: [...CEFR_LEVELS] },
    encouraging_feedback: {
      type: Type.STRING,
      description:
        'One or two warm sentences addressed to the learner as "you". Reference something they actually said.',
    },
    headline_strength: {
      type: Type.STRING,
      description: 'One specific thing they did well. Never generic praise.',
    },
  },
  required: ['gradeable', 'proficiency_index', 'cefr', 'encouraging_feedback', 'headline_strength'],
};

export interface QuickEvaluationPromptInput {
  transcript: string;
  metrics: TranscriptMetrics;
  priorLevel: string;
  priorProficiencyIndex: number;
}

/**
 * Deliberately much shorter than the deep prompt — no error taxonomy, no
 * review-queue matching, no vocabulary tracking. Every token here is one the
 * learner is waiting on. Also intentionally simple in structure: this runs on
 * a lighter model (QUICK_MODEL), so the task itself is kept to a single,
 * well-defined judgment rather than the multi-part reasoning the deep prompt
 * asks for.
 */
export function buildQuickEvaluationPrompt(input: QuickEvaluationPromptInput): string {
  return `You are a CEFR-certified assessor of SPOKEN English. Give a fast, accurate
level read on one conversation. Do NOT list errors — another pass does that.

# MEASURED FACTS (already computed — treat as ground truth, do not recount)
${metricsForPrompt(input.metrics)}

Previous level estimate: ${input.priorLevel} (index ${Math.round(input.priorProficiencyIndex)}/100).

# BANDS (spoken proficiency)
- 0-24  A1: isolated words and memorised phrases; cannot sustain a turn.
- 25-44 A2: simple sentences about familiar things; frequent basic errors (~15-25 per 100 words).
- 45-61 B1: connects ideas, gives reasons; noticeable errors (~8-15 per 100 words) but meaning is clear.
- 62-77 B2: fluent and detailed; handles abstraction; errors minor (~3-8 per 100 words).
- 78-89 C1: spontaneous, idiomatic, well-structured; errors rare (~1-3 per 100 words).
- 90-100 C2: effortless precision, essentially native-like.

Judge by ERROR RATE, never raw error count — a longer conversation contains more
total errors at identical ability, and must not score lower for it.

Cross-checks: mean length of utterance under 5 words is inconsistent with B1+;
longest utterance under 12 words is inconsistent with B2+. Do not move more than
one band from ${input.priorLevel} unless the evidence is unmistakable.

Set gradeable=false ONLY if there is under ${MIN_GRADEABLE_WORDS} words of English
or it is unintelligible — never merely because the English is weak.

Write encouraging_feedback directly to the learner, warmly, referencing something
they actually said. Never mention scores, levels, or this rubric.

# TRANSCRIPT
${input.transcript}`;
}

interface RawQuickEvaluation {
  gradeable?: boolean;
  not_gradeable_reason?: string;
  proficiency_index?: number;
  cefr?: string;
  encouraging_feedback?: string;
  headline_strength?: string;
}

export function normalizeQuickEvaluation(
  raw: RawQuickEvaluation,
  priorIndex: number,
): QuickEvaluationResult {
  if (raw.gradeable === false) {
    return {
      proficiencyIndex: -1,
      cefr: null,
      encouragingFeedback:
        String(raw.encouraging_feedback ?? '').trim() ||
        'We did not catch enough speech to give feedback this time — try speaking a little longer next session.',
      headlineStrength: '',
      notGradeableReason: raw.not_gradeable_reason ?? 'Not enough English speech to assess.',
    };
  }
  return {
    proficiencyIndex: clampScore(raw.proficiency_index, priorIndex),
    cefr: asCefr(raw.cefr, null),
    encouragingFeedback: String(raw.encouraging_feedback ?? '').trim() || 'Good work today.',
    headlineStrength: String(raw.headline_strength ?? '').trim(),
  };
}

export const EVALUATION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    gradeable: {
      type: Type.BOOLEAN,
      description:
        'False only if there is essentially no English from the learner to assess, or the speech is unintelligible.',
    },
    not_gradeable_reason: {
      type: Type.STRING,
      description: 'If gradeable is false, a short learner-facing explanation.',
    },
    error_rate_per_100_words: {
      type: Type.NUMBER,
      description:
        'Count of distinct error INSTANCES divided by learner words, times 100. Compute this before scoring.',
    },
    proficiency_index: {
      type: Type.INTEGER,
      description: '0-100 overall spoken proficiency, anchored to the CEFR bands in the rubric.',
    },
    cefr: { type: Type.STRING, enum: [...CEFR_LEVELS] },
    skills: {
      type: Type.OBJECT,
      description: 'Each 0-100. Do NOT return fluency; it is computed separately.',
      properties: {
        grammar: { type: Type.INTEGER },
        vocabulary: { type: Type.INTEGER },
        pronunciation: {
          type: Type.INTEGER,
          description:
            'Base ONLY on the tutor\'s pronunciation notes. If there are none, return the learner\'s current pronunciation score unchanged.',
        },
        discourse: {
          type: Type.INTEGER,
          description:
            'Coherence, use of connectors, ability to sustain and develop a topic across turns.',
        },
      },
      required: ['grammar', 'vocabulary', 'pronunciation', 'discourse'],
    },
    errors: {
      type: Type.ARRAY,
      description:
        'Every distinct error pattern worth tracking. Group repeats of the same underlying weakness into one entry with occurrences > 1.',
      items: {
        type: Type.OBJECT,
        properties: {
          type: { type: Type.STRING, enum: [...ERROR_TYPES] },
          label: {
            type: Type.STRING,
            description:
              'Short reusable name for the weakness, e.g. "past simple with time markers". Reuse the exact wording of an existing tracked weakness when it is the same problem.',
          },
          learner_said: { type: Type.STRING },
          correct_form: { type: Type.STRING },
          explanation: { type: Type.STRING, description: 'One sentence, at the learner\'s level.' },
          cefr_level: { type: Type.STRING, enum: [...CEFR_LEVELS] },
          occurrences: { type: Type.INTEGER },
        },
        required: [
          'type',
          'label',
          'learner_said',
          'correct_form',
          'explanation',
          'cefr_level',
          'occurrences',
        ],
      },
    },
    strengths: {
      type: Type.ARRAY,
      description: 'Two or three specific things the learner did well. Never generic praise.',
      items: { type: Type.STRING },
    },
    review_items_correct: {
      type: Type.ARRAY,
      description: 'IDs from the review list that the learner produced correctly.',
      items: { type: Type.STRING },
    },
    review_items_missed: {
      type: Type.ARRAY,
      description: 'IDs from the review list the learner had a clear opportunity for and got wrong.',
      items: { type: Type.STRING },
    },
    vocab_introduced: {
      type: Type.ARRAY,
      description: 'New words the tutor taught this session.',
      items: {
        type: Type.OBJECT,
        properties: {
          word: { type: Type.STRING },
          meaning: { type: Type.STRING },
          cefr_level: { type: Type.STRING, enum: [...CEFR_LEVELS] },
        },
        required: ['word', 'meaning', 'cefr_level'],
      },
    },
    topic: { type: Type.STRING, description: 'Two or three words naming the main topic.' },
    encouraging_feedback: {
      type: Type.STRING,
      description:
        'One or two warm sentences addressed to the learner as "you". Specific and true — reference something they actually said.',
    },
    next_focus: {
      type: Type.STRING,
      description: 'One concrete thing to work on next time, phrased as an action.',
    },
  },
  required: [
    'gradeable',
    'proficiency_index',
    'cefr',
    'skills',
    'errors',
    'strengths',
    'topic',
    'encouraging_feedback',
    'next_focus',
  ],
};

export interface EvaluationPromptInput {
  transcript: string;
  metrics: TranscriptMetrics;
  /** The live tutor's in-conversation notes. */
  tutorNotes: string;
  priorLevel: string;
  priorProficiencyIndex: number;
  priorPronunciation: number;
  sessionCount: number;
  reviewQueue: Pick<ErrorItem, 'id' | 'label' | 'correctForm'>[];
  trackedWeaknesses: string[];
}

export function buildEvaluationPrompt(input: EvaluationPromptInput): string {
  const reviewList =
    input.reviewQueue.length > 0
      ? input.reviewQueue.map((i) => `- [${i.id}] ${i.label} (target form: "${i.correctForm}")`).join('\n')
      : '(none were due this session)';

  const tracked =
    input.trackedWeaknesses.length > 0
      ? input.trackedWeaknesses.map((w) => `- ${w}`).join('\n')
      : '(none yet)';

  return `You are an experienced CEFR-certified assessor of SPOKEN English. You are
evaluating one conversation between a learner and their tutor.

# MEASURED FACTS (already computed — treat as ground truth, do not recount)
${metricsForPrompt(input.metrics)}

# WHAT THE TUTOR HEARD
The tutor was listening to live audio and took these notes during the
conversation. They are more reliable than the transcript, because speech
recognition silently corrects learner errors — it is trained to output plausible
English, so "he go yesterday" often reaches you as "he went yesterday". Where
the tutor's notes and the transcript disagree, TRUST THE NOTES.

${input.tutorNotes}

# LEARNER CONTEXT
- Sessions completed before this one: ${input.sessionCount}
- Current level estimate: ${input.priorLevel} (index ${Math.round(input.priorProficiencyIndex)}/100)
- Current pronunciation score: ${Math.round(input.priorPronunciation)}/100

Weaknesses already being tracked — REUSE THESE EXACT LABELS when the same problem
recurs, so it is recognised as a repeat rather than logged as a new issue:
${tracked}

Review items the tutor was trying to elicit this session:
${reviewList}

# HOW TO SCORE

Step 1. Count the distinct error INSTANCES in the learner's speech.
Step 2. Divide by learner_words and multiply by 100 to get the error rate.
        Put that in error_rate_per_100_words.
Step 3. Place the learner on the scale using the RATE, never the raw count.

CRITICAL — SESSION LENGTH MUST NOT AFFECT THE SCORE. A learner who spoke for
twenty minutes will contain more total errors than one who spoke for three
minutes at exactly the same ability. Scoring the raw count would penalise the
learner for practising more, which is the opposite of what we want. Two sessions
with the same error rate and same complexity get the same score, whatever their
length.

## Band anchors (spoken proficiency)
- 0-24  A1: isolated words and memorised phrases; cannot sustain a turn; error rate very high.
- 25-44 A2: simple sentences about familiar things; frequent basic errors (~15-25 per 100 words);
        short turns; relies on the tutor to carry the conversation.
- 45-61 B1: connects ideas, gives reasons and opinions; noticeable tense/article/preposition
        errors (~8-15 per 100 words) but meaning is nearly always clear; can sustain a topic.
- 62-77 B2: fluent and detailed; can argue a position and handle abstraction; errors are minor
        and mostly precision-level (~3-8 per 100 words); rarely searches for words.
- 78-89 C1: spontaneous, well-structured, idiomatic; errors rare (~1-3 per 100 words) and
        stylistic rather than grammatical.
- 90-100 C2: effortless precision; essentially native-like control.

## Cross-checks before you commit to a number
- Mean length of utterance under 5 words is inconsistent with B1 or above.
- A longest utterance under 12 words is inconsistent with B2 or above.
- Lexical diversity (Guiraud) below 4 is inconsistent with B2 or above.
- Do not move more than one band from ${input.priorLevel} unless the evidence is
  unmistakable. Real proficiency does not jump in one conversation; a large
  swing almost always means a noisy transcript, not real change.

## Skills
- grammar: accuracy AND range. Someone who never attempts a complex structure is
  not scoring highly just because they made no mistakes with simple ones.
- vocabulary: range and appropriacy, informed by lexical diversity above.
- pronunciation: base ONLY on the tutor's pronunciation notes. If there are no
  such notes, return ${Math.round(input.priorPronunciation)} unchanged. Do not
  guess pronunciation from spelling.
- discourse: coherence, connectors, ability to develop a topic rather than
  answering and stopping.
Do NOT return a fluency score — it is computed separately from the measured facts.

## Errors
List every distinct pattern worth tracking, grouped — three past-tense errors are
ONE entry with occurrences: 3, not three entries. Ignore anything more than one
CEFR level above ${input.priorLevel}: those are forms this learner has not been
taught yet, not mistakes. Ignore transcription artefacts (missing punctuation,
homophones, obviously mis-heard single words).

## Not gradeable
Set gradeable=false only if the learner produced under ${MIN_GRADEABLE_WORDS} words
of English, or the speech is genuinely unintelligible. Do NOT set it false merely
because the English is weak — a beginner speaking badly is exactly who this
product is for, and marking them ungradeable denies feedback to the learners who
need it most. If they mixed in another language, grade the English portion only.

## Feedback
Write encouraging_feedback directly to the learner, warmly, referencing something
they actually said. Never mention scores, levels, or this rubric.

# TRANSCRIPT
${input.transcript}`;
}

/** Raw shape returned by the model, before normalisation. */
interface RawEvaluation {
  gradeable?: boolean;
  not_gradeable_reason?: string;
  proficiency_index?: number;
  cefr?: string;
  skills?: Partial<Record<string, number>>;
  errors?: Array<Record<string, unknown>>;
  strengths?: string[];
  review_items_correct?: string[];
  review_items_missed?: string[];
  vocab_introduced?: Array<Record<string, unknown>>;
  topic?: string;
  encouraging_feedback?: string;
  next_focus?: string;
}

function clampScore(n: unknown, fallback: number): number {
  const v = typeof n === 'number' && Number.isFinite(n) ? n : fallback;
  return Math.max(0, Math.min(100, Math.round(v)));
}

function asCefr(value: unknown, fallback: EvaluationResult['cefr']): EvaluationResult['cefr'] {
  return typeof value === 'string' && (CEFR_LEVELS as readonly string[]).includes(value)
    ? (value as NonNullable<EvaluationResult['cefr']>)
    : fallback;
}

/**
 * Normalise the model output into the domain type.
 *
 * Everything is defensive: a malformed field must degrade one value, never
 * throw away an entire session's evaluation.
 */
export function normalizeEvaluation(
  raw: RawEvaluation,
  metrics: TranscriptMetrics,
  priorSkills: SkillScores,
  priorIndex: number,
): EvaluationResult {
  const gradeable = raw.gradeable !== false;

  if (!gradeable) {
    return {
      proficiencyIndex: -1,
      cefr: null,
      skills: priorSkills,
      errors: [],
      strengths: [],
      reviewItemsCorrect: [],
      reviewItemsMissed: [],
      vocabIntroduced: [],
      topic: typeof raw.topic === 'string' ? raw.topic : '',
      encouragingFeedback:
        typeof raw.encouraging_feedback === 'string' && raw.encouraging_feedback
          ? raw.encouraging_feedback
          : 'We did not catch enough speech to give feedback this time — try speaking a little longer next session.',
      nextFocus: typeof raw.next_focus === 'string' ? raw.next_focus : '',
      notGradeableReason: raw.not_gradeable_reason ?? 'Not enough English speech to assess.',
    };
  }

  const skills: SkillScores = {
    grammar: clampScore(raw.skills?.grammar, priorSkills.grammar),
    vocabulary: clampScore(raw.skills?.vocabulary, priorSkills.vocabulary),
    // Computed, never asked for — this is what makes the score reproducible.
    fluency: derivedFluencyScore(metrics),
    pronunciation: clampScore(raw.skills?.pronunciation, priorSkills.pronunciation),
    discourse: clampScore(raw.skills?.discourse, priorSkills.discourse),
  };

  const errors = (Array.isArray(raw.errors) ? raw.errors : [])
    .map((e) => ({
      type: (ERROR_TYPES as readonly string[]).includes(String(e.type))
        ? (e.type as EvaluationResult['errors'][number]['type'])
        : ('phrasing' as const),
      label: String(e.label ?? '').trim(),
      learnerSaid: String(e.learner_said ?? '').trim(),
      correctForm: String(e.correct_form ?? '').trim(),
      explanation: String(e.explanation ?? '').trim(),
      cefrLevel: asCefr(e.cefr_level, 'B1') ?? 'B1',
      occurrences: Math.max(1, Number(e.occurrences) || 1),
    }))
    // A ledger entry with no label cannot be deduped or shown, so drop it.
    .filter((e) => e.label.length > 0 && e.correctForm.length > 0);

  const vocabIntroduced = (Array.isArray(raw.vocab_introduced) ? raw.vocab_introduced : [])
    .map((v) => ({
      word: String(v.word ?? '').trim(),
      meaning: String(v.meaning ?? '').trim(),
      cefrLevel: asCefr(v.cefr_level, 'B1') ?? 'B1',
    }))
    .filter((v) => v.word.length > 0);

  return {
    proficiencyIndex: clampScore(raw.proficiency_index, priorIndex),
    cefr: asCefr(raw.cefr, null),
    skills,
    errors,
    strengths: (Array.isArray(raw.strengths) ? raw.strengths : []).map(String).filter(Boolean),
    reviewItemsCorrect: (Array.isArray(raw.review_items_correct) ? raw.review_items_correct : []).map(
      String,
    ),
    reviewItemsMissed: (Array.isArray(raw.review_items_missed) ? raw.review_items_missed : []).map(
      String,
    ),
    vocabIntroduced,
    topic: String(raw.topic ?? '').trim(),
    encouragingFeedback: String(raw.encouraging_feedback ?? '').trim() || 'Good work today.',
    nextFocus: String(raw.next_focus ?? '').trim(),
  };
}
