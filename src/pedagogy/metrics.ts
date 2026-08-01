/**
 * Deterministic transcript statistics.
 *
 * Design rule: if a number can be computed, compute it — never ask a language
 * model for it. The original evaluator asked the LLM to judge "fluency (based
 * on filler words and logical flow)" as a 0-100 number, which is three
 * different things fused into one vibe. The same transcript scored twice would
 * land 10-20 points apart, which made the whole progress calendar noise.
 *
 * Here, counting is done in code and is exactly reproducible. The LLM is left
 * with only the things that genuinely need judgment: identifying errors,
 * placing the learner on the CEFR scale, and writing feedback. Its numeric
 * output is then cross-checked against these hard counts.
 */

import type { TranscriptMetrics } from './types';

export interface TranscriptTurn {
  role: 'user' | 'model';
  content: string;
}

/**
 * Hesitation markers. Note "like" and "so" are excluded deliberately — both are
 * legitimate high-frequency words, and counting them produced large false
 * positives on perfectly fluent speech.
 */
const FILLERS = [
  'um',
  'uh',
  'umm',
  'uhh',
  'erm',
  'er',
  'ah',
  'hmm',
  'mmm',
  'eh',
];

const STOPWORDS = new Set([
  'a','an','the','and','or','but','if','then','than','so','because','as','of','at','by','for','with',
  'about','into','to','from','in','on','off','over','under','again','further','is','are','was','were',
  'be','been','being','am','do','does','did','doing','have','has','had','having','i','you','he','she',
  'it','we','they','me','him','her','us','them','my','your','his','its','our','their','this','that',
  'these','those','what','which','who','whom','when','where','why','how','all','any','both','each',
  'few','more','most','other','some','such','no','nor','not','only','own','same','too','very','can',
  'will','just','should','now','would','could','there','here','yes','yeah','ok','okay',
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** Strip a leading "user:"/"model:" label if a caller passes raw transcript lines. */
export function toTurns(
  raw: { role: string; content: string }[],
): TranscriptTurn[] {
  return raw
    .filter((t) => t.content && t.content.trim().length > 0)
    .map((t) => ({
      role: t.role === 'model' ? ('model' as const) : ('user' as const),
      content: t.content.trim(),
    }));
}

export function computeMetrics(turns: TranscriptTurn[]): TranscriptMetrics {
  const learnerTurns = turns.filter((t) => t.role === 'user');
  const tutorTurns = turns.filter((t) => t.role === 'model');

  const learnerTokensPerTurn = learnerTurns.map((t) => tokenize(t.content));
  const learnerTokens = learnerTokensPerTurn.flat();
  const tutorTokens = tutorTurns.flatMap((t) => tokenize(t.content));

  const learnerWordCount = learnerTokens.length;
  const tutorWordCount = tutorTokens.length;
  const totalWords = learnerWordCount + tutorWordCount;

  const fillerCount = learnerTokens.filter((w) => FILLERS.includes(w)).length;

  const contentWords = learnerTokens.filter((w) => !STOPWORDS.has(w) && w.length > 2);
  const distinctContentWords = new Set(contentWords).size;

  // Guiraud's index (types / sqrt(tokens)) rather than raw type-token ratio.
  // Raw TTR falls as text gets longer regardless of actual vocabulary range,
  // which would smuggle the exact length bias we are trying to remove back in.
  const distinctTokens = new Set(learnerTokens).size;
  const lexicalDiversity =
    learnerWordCount > 0 ? distinctTokens / Math.sqrt(learnerWordCount) : 0;

  const turnLengths = learnerTokensPerTurn.map((t) => t.length).filter((n) => n > 0);

  return {
    learnerWordCount,
    tutorWordCount,
    learnerTurnCount: turnLengths.length,
    talkTimeRatio: totalWords > 0 ? learnerWordCount / totalWords : 0,
    meanLengthOfUtterance:
      turnLengths.length > 0
        ? turnLengths.reduce((a, b) => a + b, 0) / turnLengths.length
        : 0,
    longestUtterance: turnLengths.length > 0 ? Math.max(...turnLengths) : 0,
    lexicalDiversity: Number(lexicalDiversity.toFixed(2)),
    fillerRate:
      learnerWordCount > 0 ? Number(((fillerCount / learnerWordCount) * 100).toFixed(1)) : 0,
    distinctContentWords,
  };
}

/**
 * Is there enough learner speech to grade at all?
 *
 * Below this, any CEFR estimate is noise. Previously such sessions were graded
 * anyway and the resulting near-random score was averaged into the calendar.
 */
export const MIN_GRADEABLE_WORDS = 25;

export function isGradeable(metrics: TranscriptMetrics): boolean {
  return metrics.learnerWordCount >= MIN_GRADEABLE_WORDS && metrics.learnerTurnCount >= 2;
}

/**
 * Render the hard numbers for the evaluator prompt, so the model reasons from
 * counts it cannot miscount rather than from its own impression of the text.
 */
export function metricsForPrompt(m: TranscriptMetrics): string {
  return [
    `learner_words: ${m.learnerWordCount}`,
    `learner_turns: ${m.learnerTurnCount}`,
    `tutor_words: ${m.tutorWordCount}`,
    `talk_time_ratio: ${m.talkTimeRatio.toFixed(2)} (learner share of all words; healthy is > 0.50)`,
    `mean_length_of_utterance: ${m.meanLengthOfUtterance.toFixed(1)} words`,
    `longest_utterance: ${m.longestUtterance} words`,
    `lexical_diversity_guiraud: ${m.lexicalDiversity} (A1-A2 ~2-4, B1-B2 ~4-6, C1+ ~6+)`,
    `filler_rate: ${m.fillerRate} per 100 words`,
    `distinct_content_words: ${m.distinctContentWords}`,
  ].join('\n');
}

/**
 * Fluency is derived arithmetically from the hard counts rather than guessed by
 * the LLM, so it is stable across identical transcripts. It rewards long,
 * sustained turns and penalises hesitation.
 */
export function derivedFluencyScore(m: TranscriptMetrics): number {
  if (m.learnerWordCount === 0) return 0;

  // Mean length of utterance: 3 words -> weak, 18+ -> strong.
  const mluComponent = clamp01((m.meanLengthOfUtterance - 3) / 15) * 55;
  // Sustained speech: a 40-word turn is a strong signal of real fluency.
  const sustainComponent = clamp01(m.longestUtterance / 40) * 25;
  // Hesitation penalty: 8+ fillers per 100 words is heavy hesitation.
  const fillerPenalty = clamp01(m.fillerRate / 8) * 20;

  return Math.round(clamp(mluComponent + sustainComponent + 20 - fillerPenalty, 0, 100));
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}
