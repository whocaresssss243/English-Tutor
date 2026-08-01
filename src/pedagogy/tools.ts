/**
 * Silent note-taking tools for the live tutor.
 *
 * This is the highest-leverage change in the whole system, and it is worth
 * being explicit about why.
 *
 * The original design evaluated a session by handing a *text transcript* to a
 * separate text model afterwards. But a transcript has already thrown away
 * almost everything that matters about spoken language: how long the learner
 * hesitated before answering, the word they reached for and could not find, the
 * sound they cannot yet produce, the sentence they abandoned halfway and
 * restarted. Automatic speech recognition also silently *repairs* learner
 * errors — it is trained to output plausible English, so "he go to school
 * yesterday" often arrives as "he goes to school yesterday". The evaluator then
 * grades a cleaned-up version of the learner's speech and reports better English
 * than the learner actually produced.
 *
 * The live model does not have that problem: it hears the raw audio. So instead
 * of reconstructing the assessment later from a lossy artefact, we let the model
 * that is actually listening record what it notices, as it notices it.
 *
 * These calls are NON_BLOCKING, so the conversation never pauses for them, and
 * they produce no speech — the learner cannot tell that notes are being taken.
 */

import { Behavior, Type, type FunctionDeclaration } from '@google/genai';
import { ERROR_TYPES } from './types';
import type { LiveObservation } from './types';

export const TUTOR_TOOLS: FunctionDeclaration[] = [
  {
    name: 'note_error',
    behavior: Behavior.NON_BLOCKING,
    description:
      'Silently record a language error the learner made. Call this whenever you notice a meaningful error, EVEN IF you chose not to correct it out loud — an error you deliberately let pass is still worth tracking for a future session. Do not call it for slips the learner immediately self-corrected.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        type: {
          type: Type.STRING,
          enum: [...ERROR_TYPES],
          description: 'The category of error.',
        },
        label: {
          type: Type.STRING,
          description:
            'A short reusable name for this weakness, e.g. "past simple with time markers" or "articles before countable nouns". Use consistent wording so repeats of the same weakness group together.',
        },
        learner_said: {
          type: Type.STRING,
          description: 'What the learner actually said, verbatim, as you heard it.',
        },
        correct_form: {
          type: Type.STRING,
          description: 'The corrected version of that sentence.',
        },
        explanation: {
          type: Type.STRING,
          description:
            'One short sentence explaining the rule, in language this learner would understand at their level.',
        },
        cefr_level: {
          type: Type.STRING,
          enum: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
          description: 'The CEFR level at which this form is normally acquired.',
        },
        corrected_aloud: {
          type: Type.BOOLEAN,
          description: 'True if you actually corrected this out loud, false if you let it pass.',
        },
      },
      required: ['type', 'label', 'learner_said', 'correct_form', 'explanation', 'cefr_level'],
    },
  },
  {
    name: 'note_pronunciation',
    behavior: Behavior.NON_BLOCKING,
    description:
      'Record a pronunciation problem. Only call this when the mispronunciation would genuinely cause a listener to misunderstand — a noticeable accent is NOT an error and must never be recorded. This is information only you have, because you can hear the audio.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        word: { type: Type.STRING, description: 'The word or phrase they were trying to say.' },
        heard_as: {
          type: Type.STRING,
          description: 'What it actually sounded like, written phonetically in plain letters.',
        },
        hint: {
          type: Type.STRING,
          description: 'A short, practical tip for producing the sound correctly.',
        },
        severity: {
          type: Type.STRING,
          enum: ['minor', 'impedes-understanding'],
          description: 'How much it interfered with being understood.',
        },
      },
      required: ['word', 'heard_as', 'severity'],
    },
  },
  {
    name: 'note_review_outcome',
    behavior: Behavior.NON_BLOCKING,
    description:
      'Record whether the learner produced one of the review-list items correctly. Call this as soon as the opportunity occurs, whether they succeeded or failed. This is what drives the review schedule, so it matters more than it looks.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        item_id: {
          type: Type.STRING,
          description: 'The exact id from the review list in your instructions.',
        },
        correct: {
          type: Type.BOOLEAN,
          description: 'True if they produced the correct form unprompted.',
        },
        evidence: {
          type: Type.STRING,
          description: 'The sentence they said that demonstrates this.',
        },
      },
      required: ['item_id', 'correct'],
    },
  },
  {
    name: 'note_strength',
    behavior: Behavior.NON_BLOCKING,
    description:
      'Record something the learner did genuinely well — especially something they used to get wrong, a more advanced structure they attempted, or a noticeably longer stretch of fluent speech. Used to give them specific, credible praise instead of generic encouragement.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        description: {
          type: Type.STRING,
          description: 'What they did well, specifically enough to quote back to them.',
        },
        evidence: { type: Type.STRING, description: 'The sentence that shows it.' },
      },
      required: ['description'],
    },
  },
];

/**
 * Collects observations emitted during a session.
 *
 * Deliberately forgiving: a malformed or unknown tool call is dropped rather
 * than thrown, because losing a note must never be able to kill a live
 * conversation the learner is in the middle of.
 */
export class ObservationCollector {
  private observations: LiveObservation[] = [];

  record(name: string, args: Record<string, unknown> | undefined, now: number): void {
    if (!args || typeof args !== 'object') return;
    const kind = TOOL_TO_KIND[name];
    if (!kind) return;
    this.observations.push({ kind, at: now, payload: args });
  }

  all(): LiveObservation[] {
    return this.observations;
  }

  byKind(kind: LiveObservation['kind']): LiveObservation[] {
    return this.observations.filter((o) => o.kind === kind);
  }

  get count(): number {
    return this.observations.length;
  }

  clear(): void {
    this.observations = [];
  }

  /**
   * Render the tutor's in-conversation notes for the evaluator prompt.
   *
   * These carry evidence the transcript cannot: what the tutor heard, rather
   * than what speech recognition guessed.
   */
  toPromptBlock(): string {
    if (this.observations.length === 0) {
      return '(The tutor recorded no observations during this session.)';
    }

    const lines: string[] = [];
    for (const o of this.observations) {
      const p = o.payload as Record<string, string | boolean>;
      switch (o.kind) {
        case 'error':
          lines.push(
            `- ERROR [${p.type}] "${p.label}": learner said "${p.learner_said}" → correct: "${p.correct_form}" (${p.cefr_level}; ${p.corrected_aloud ? 'corrected aloud' : 'let pass'})`,
          );
          break;
        case 'review-outcome':
          lines.push(
            `- REVIEW [${p.item_id}] ${p.correct ? 'CORRECT' : 'MISSED'}${p.evidence ? `: "${p.evidence}"` : ''}`,
          );
          break;
        case 'pronunciation':
          lines.push(
            `- PRONUNCIATION "${p.word}" heard as "${p.heard_as}" (${p.severity})${p.hint ? ` — hint: ${p.hint}` : ''}`,
          );
          break;
        case 'strength':
          lines.push(`- STRENGTH: ${p.description}${p.evidence ? ` — "${p.evidence}"` : ''}`);
          break;
      }
    }
    return lines.join('\n');
  }
}

const TOOL_TO_KIND: Record<string, LiveObservation['kind']> = {
  note_error: 'error',
  note_review_outcome: 'review-outcome',
  note_pronunciation: 'pronunciation',
  note_strength: 'strength',
};
