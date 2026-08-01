/**
 * CEFR band definitions and the level-adaptation logic.
 *
 * The pedagogical principle here is comprehensible input ("i+1"): a learner
 * acquires most from language slightly *above* their current level — high
 * enough to stretch, low enough to understand. A tutor that speaks at a fixed
 * register either drowns beginners or bores advanced learners.
 *
 * So rather than one static persona prompt, we derive concrete, checkable
 * speaking constraints from the learner's current band and hand those to the
 * model. "Speak simply" is not actionable; "8-12 word sentences, past and
 * present only, avoid phrasal verbs" is.
 */

import { CEFR_LEVELS, type CefrLevel } from './types';

export interface CefrProfile {
  level: CefrLevel;
  name: string;
  /** Lower bound of the proficiency index that maps to this band. */
  indexFloor: number;
  /** How the tutor should speak TO a learner at this level. */
  tutorRegister: {
    sentenceLength: string;
    grammarRange: string;
    vocabulary: string;
    pace: string;
    scaffolding: string;
  };
  /** What the learner should be pushed to produce. */
  productionTarget: string;
  /** Error types that are developmentally appropriate to correct at this level. */
  correctableTypes: string;
  /** Realistic session topics at this level. */
  topicRange: string;
}

export const CEFR_PROFILES: Record<CefrLevel, CefrProfile> = {
  A1: {
    level: 'A1',
    name: 'Beginner',
    indexFloor: 0,
    tutorRegister: {
      sentenceLength: '4-7 words per sentence, one clause only',
      grammarRange: 'present simple, "there is/are", basic imperatives. No past or future forms yet.',
      vocabulary: 'the ~500 most frequent English words. No idioms, no phrasal verbs.',
      pace: 'very slow, with a clear pause after every sentence',
      scaffolding:
        'Offer the answer frame before asking: "You can say: I like ___. What do you like?" Repeat key words twice.',
    },
    productionTarget: 'single words and 3-5 word phrases; answering yes/no and simple wh- questions',
    correctableTypes: 'word order, basic subject-verb agreement, and pronunciation of high-frequency words only',
    topicRange: 'family, food, colours, daily routine, weather, school/work basics',
  },
  A2: {
    level: 'A2',
    name: 'Elementary',
    indexFloor: 25,
    tutorRegister: {
      sentenceLength: '6-10 words, occasionally two short clauses joined by "and"/"but"',
      grammarRange: 'present simple/continuous, past simple with common irregulars, "going to" future',
      vocabulary: '~1,000 headwords; a few very common phrasal verbs (get up, look for)',
      pace: 'slow and clear, with pauses between ideas',
      scaffolding: 'Recast errors naturally inside your reply. Give an example before asking for one.',
    },
    productionTarget: 'full simple sentences; describing routines and past events in 2-3 sentences',
    correctableTypes: 'past simple forms, subject-verb agreement, plurals, basic prepositions of time/place',
    topicRange: 'weekend plans, hobbies, shopping, travel, describing people and places',
  },
  B1: {
    level: 'B1',
    name: 'Intermediate',
    indexFloor: 45,
    tutorRegister: {
      sentenceLength: '10-15 words, with subordinate clauses ("because", "when", "if")',
      grammarRange: 'all basic tenses, present perfect, first and second conditionals, modals',
      vocabulary: '~2,000 headwords; common phrasal verbs and everyday collocations',
      pace: 'near-natural but unhurried',
      scaffolding: 'Prefer elicitation over correction — pause and let them self-correct first.',
    },
    productionTarget: 'connected speech of 4-6 sentences; giving reasons, opinions, and short narratives',
    correctableTypes:
      'tense consistency, present perfect vs past simple, articles, prepositions, question formation',
    topicRange: 'opinions, current events, work and study, plans, experiences, mild abstraction',
  },
  B2: {
    level: 'B2',
    name: 'Upper-Intermediate',
    indexFloor: 62,
    tutorRegister: {
      sentenceLength: '15-20 words, complex and compound structures',
      grammarRange: 'perfect aspects, passive voice, all conditionals, reported speech, relative clauses',
      vocabulary: '~4,000 headwords; idiomatic language and register variation',
      pace: 'natural native pace',
      scaffolding: 'Challenge assumptions and ask for justification. Correct only precision errors.',
    },
    productionTarget: 'extended argument; hypotheticals; nuance and hedging; sustained 30s+ turns',
    correctableTypes: 'article subtleties, preposition collocations, register mismatches, unnatural phrasing',
    topicRange: 'abstract debate, professional topics, culture, ethics, hypotheticals',
  },
  C1: {
    level: 'C1',
    name: 'Advanced',
    indexFloor: 78,
    tutorRegister: {
      sentenceLength: 'unrestricted; use full syntactic range',
      grammarRange: 'the complete system, including inversion, cleft sentences, subjunctive',
      vocabulary: '~8,000 headwords; idiom, connotation, and stylistic nuance',
      pace: 'fully natural, including natural elision and connected speech',
      scaffolding: 'Push for precision and style, not correctness. Offer more elegant alternatives.',
    },
    productionTarget: 'fluent, spontaneous, well-structured discourse on complex subjects',
    correctableTypes: 'collocation precision, register, stylistic awkwardness, subtle connotation errors',
    topicRange: 'specialised and academic subjects, nuanced debate, humour, implication',
  },
  C2: {
    level: 'C2',
    name: 'Mastery',
    indexFloor: 90,
    tutorRegister: {
      sentenceLength: 'unrestricted',
      grammarRange: 'complete',
      vocabulary: 'unrestricted, including low-frequency and literary vocabulary',
      pace: 'fully natural',
      scaffolding: 'Act as an intellectual peer. Refine only genuine infelicities.',
    },
    productionTarget: 'effortless, precise, stylistically controlled expression',
    correctableTypes: 'only genuine infelicities and non-native-sounding collocations',
    topicRange: 'anything, at any level of abstraction',
  },
};

/** Map a continuous 0-100 proficiency index onto a CEFR band. */
export function indexToCefr(index: number): CefrLevel {
  let result: CefrLevel = 'A1';
  for (const level of CEFR_LEVELS) {
    if (index >= CEFR_PROFILES[level].indexFloor) result = level;
  }
  return result;
}

export function cefrToIndex(level: CefrLevel): number {
  return CEFR_PROFILES[level].indexFloor;
}

/** Numeric rank so we can compare levels (A1=0 .. C2=5). */
export function cefrRank(level: CefrLevel): number {
  return CEFR_LEVELS.indexOf(level);
}

/**
 * Should the tutor bother correcting an error at this level?
 *
 * Errors more than one band above the learner's current level are not
 * "mistakes" — they are simply forms the learner has not been taught yet.
 * Correcting them produces noise and discouragement without producing learning,
 * so we filter them out of the correction budget entirely.
 */
export function isWorthCorrecting(errorLevel: CefrLevel, learnerLevel: CefrLevel): boolean {
  return cefrRank(errorLevel) <= cefrRank(learnerLevel) + 1;
}

/**
 * The starting index for a brand-new learner.
 *
 * Deliberately mid-A2 rather than A1: starting too low makes the first session
 * feel patronising, and the estimate converges within 2-3 sessions anyway.
 */
export const DEFAULT_PROFICIENCY_INDEX = 35;

/**
 * Learner-facing framing of the same six bands.
 *
 * CEFR_PROFILES above is the accurate, exam-anchored scale — it drives every
 * scoring calculation and never changes. This is a separate, purely
 * presentational layer: what a learner who has never heard of CEFR sees when
 * they look at their own progress. "B1" says nothing to most people; "Building
 * Confidence, 54/100" says exactly where they stand and that they are moving
 * forward. The 0-100 index is what actually communicates progress within a
 * band — the label communicates what that number *means*.
 *
 * Deliberately framed as a journey (each name implies the one after it), never
 * as a judgment — there is no "bad" label here, including at A1.
 */
export interface FriendlyLevel {
  /** Short — this is what appears next to the score everywhere in the app. */
  label: string;
  /** One plain sentence, no jargon, no comparison to other people. */
  description: string;
}

export const FRIENDLY_LEVELS: Record<CefrLevel, FriendlyLevel> = {
  A1: {
    label: 'Just Starting',
    description: "You're learning the basics — everyday words and short, simple sentences.",
  },
  A2: {
    label: 'Getting Comfortable',
    description: 'You can talk about familiar things like your day, your family, and your routine.',
  },
  B1: {
    label: 'Building Confidence',
    description: 'You can hold a real conversation, explain your opinion, and tell a short story.',
  },
  B2: {
    label: 'Speaking Well',
    description: "You're clear and fluent in most everyday and work situations.",
  },
  C1: {
    label: 'Very Fluent',
    description: 'You speak naturally and precisely, close to how a native speaker would.',
  },
  C2: {
    label: 'Mastery',
    description: 'Your spoken English is as strong and natural as a native speaker\'s.',
  },
};

export function friendlyLevel(level: CefrLevel): FriendlyLevel {
  return FRIENDLY_LEVELS[level];
}
