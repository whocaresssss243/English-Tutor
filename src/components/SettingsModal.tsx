import { useState } from 'react';
import { Save, X } from 'lucide-react';
import { cn } from '../lib/utils';
import type { LearnerModel } from '../pedagogy/types';

/**
 * Persona and goal settings.
 *
 * Two changes from the original dialog:
 *
 * - Custom instructions are now ADDITIVE. Previously the text typed here
 *   replaced the tutor's entire voice-and-tone block, so a learner who wrote
 *   "let's talk about cricket" silently deleted Mohi's accent, pace, warmth and
 *   personality settings and got a blank, generic voice instead.
 *
 * - Level is no longer something the presets set implicitly. The tutor measures
 *   it from actual speech, so a preset now only carries persona and topic
 *   preference. Telling the model "target student: 14-year-old" while the
 *   learner is in fact a fluent adult produced a tutor pitched at the wrong
 *   level for weeks.
 */

const PRESETS: { label: string; tone: string; text: string }[] = [
  {
    label: 'Default (warm and friendly)',
    tone: 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100',
    text: '',
  },
  {
    label: 'School student',
    tone: 'bg-pink-50 text-pink-700 border-pink-100 hover:bg-pink-100',
    text: `- Topics: school subjects, science facts, sport, hobbies, friendship, everyday stories.
- Tone: playful and curious, like a fun older sibling.
- Keep examples concrete and visual rather than abstract.`,
  },
  {
    label: 'Business & professional',
    tone: 'bg-emerald-50 text-emerald-700 border-emerald-100 hover:bg-emerald-100',
    text: `- Topics: work, meetings, presentations, negotiation, careers, finance and business news.
- Tone: professional and collegial, like a supportive senior colleague.
- Emphasise precise prepositions, formal register, and useful business collocations.`,
  },
  {
    label: 'Exam preparation',
    tone: 'bg-violet-50 text-violet-700 border-violet-100 hover:bg-violet-100',
    text: `- Topics: typical IELTS/TOEFL speaking topics — education, environment, technology, culture, personal experience.
- Push me to give longer, structured answers with reasons and examples.
- Occasionally ask me to speak for a full minute on one topic without stopping.`,
  },
  {
    label: 'British English',
    tone: 'bg-amber-50 text-amber-700 border-amber-100 hover:bg-amber-100',
    text: `- Accent: standard British English (RP-ish), polite and warm.
- Topics: daily life, culture, travel, food, books.
- Use British vocabulary and spelling conventions.`,
  },
];

export interface SettingsModalProps {
  learner: LearnerModel;
  saving: boolean;
  onClose: () => void;
  onSave: (values: {
    customInstructions: string;
    goal: string | null;
    nativeLanguage: string | null;
  }) => void;
  sessionActive: boolean;
}

export function SettingsModal({
  learner,
  saving,
  onClose,
  onSave,
  sessionActive,
}: SettingsModalProps) {
  const [customInstructions, setCustomInstructions] = useState(learner.customInstructions ?? '');
  const [goal, setGoal] = useState(learner.goal ?? '');
  const [nativeLanguage, setNativeLanguage] = useState(learner.nativeLanguage ?? '');

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border-4 border-indigo-50">
        <div className="flex items-center justify-between p-6 border-b border-slate-100 bg-indigo-50/20 shrink-0">
          <div>
            <h3 className="text-xl font-bold text-indigo-900 fredoka">Customise your tutor</h3>
            <p className="text-sm font-medium text-slate-500">
              Mohi works out your level from how you speak — these settings shape what you talk
              about.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-red-500 transition-colors bg-white rounded-full shadow-sm hover:bg-red-50"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto space-y-6">
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="goal"
                className="block text-xs font-bold text-indigo-950 uppercase tracking-wider mb-2"
              >
                What are you learning for?
              </label>
              <input
                id="goal"
                value={goal}
                onChange={(e) => setGoal(e.target.value)}
                placeholder="e.g. job interviews, IELTS 7, travel"
                className="w-full border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <p className="text-xs text-slate-400 mt-1.5">
                Mohi will steer conversations toward this.
              </p>
            </div>
            <div>
              <label
                htmlFor="native"
                className="block text-xs font-bold text-indigo-950 uppercase tracking-wider mb-2"
              >
                Your first language
              </label>
              <input
                id="native"
                value={nativeLanguage}
                onChange={(e) => setNativeLanguage(e.target.value)}
                placeholder="e.g. Hindi, Gujarati, Tamil"
                className="w-full border border-slate-200 rounded-xl px-4 py-3 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              <p className="text-xs text-slate-400 mt-1.5">
                Helps Mohi listen for the mistakes speakers of your language typically make.
              </p>
            </div>
          </div>

          <div>
            <p className="block text-xs font-bold text-indigo-950 uppercase tracking-wider mb-2">
              Quick presets
            </p>
            <div className="flex flex-wrap gap-2">
              {PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => setCustomInstructions(preset.text)}
                  className={cn(
                    'px-3 py-1.5 rounded-xl text-xs font-bold transition-all border',
                    customInstructions === preset.text
                      ? 'bg-indigo-600 text-white border-transparent'
                      : preset.tone,
                  )}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label
              htmlFor="instructions"
              className="block text-xs font-bold text-indigo-950 uppercase tracking-wider mb-2"
            >
              Topics &amp; style
            </label>
            <p className="text-xs text-slate-500 font-medium mb-3">
              Anything you write here is added to Mohi&rsquo;s normal teaching approach — it will
              not switch off the corrections or the level adjustment.
            </p>
            <textarea
              id="instructions"
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
              className="w-full h-40 border border-slate-200 rounded-2xl p-4 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all shadow-inner bg-slate-50/50"
              placeholder={'e.g.\n- Talk to me about cricket and food.\n- Speak a bit faster than usual.'}
            />
          </div>
        </div>

        <div className="p-6 border-t border-slate-100 bg-slate-50 flex justify-between items-center gap-4 shrink-0">
          <p className="text-xs text-slate-400 font-medium max-w-[280px]">
            {sessionActive && (
              <span className="text-amber-600 font-semibold">
                Changes apply to your next conversation.
              </span>
            )}
          </p>
          <div className="flex gap-3">
            <button
              onClick={onClose}
              className="px-6 py-3 rounded-full font-bold text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 transition-colors"
            >
              Cancel
            </button>
            <button
              onClick={() =>
                onSave({
                  customInstructions: customInstructions.trim(),
                  goal: goal.trim() || null,
                  nativeLanguage: nativeLanguage.trim() || null,
                })
              }
              disabled={saving}
              className="px-6 py-3 rounded-full font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors flex items-center gap-2 shadow-sm disabled:opacity-50"
            >
              {saving ? (
                'Saving…'
              ) : (
                <>
                  <Save size={18} /> Save
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
