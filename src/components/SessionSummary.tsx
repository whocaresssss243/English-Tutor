import {
  ArrowRight,
  Check,
  Loader2,
  MessageCircle,
  Target,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { cn } from '../lib/utils';
import { LevelBadge, LevelDescription } from './LevelBadge';
import { indexToCefr } from '../pedagogy/cefr';
import type {
  EvaluationResult,
  QuickEvaluationResult,
  TranscriptMetrics,
} from '../pedagogy/types';

/**
 * Post-session feedback, rendered in two stages.
 *
 * The learner sees this the moment the fast evaluation returns — a level, a
 * sentence of feedback, and the deterministic stats (which cost nothing,
 * since they are computed locally). The detailed breakdown fills in
 * underneath when the background analysis lands, and if the learner closes
 * the card before then, nothing is lost: that analysis still writes to their
 * learner model (see App.tsx's handleSessionEnd).
 *
 * This exists because the single-call version made them wait up to several
 * minutes on a spinner before seeing anything at all.
 */
export function SessionSummary({
  quick,
  deep,
  deepFailed,
  metrics,
  previousIndex,
  onClose,
}: {
  quick: QuickEvaluationResult;
  deep: EvaluationResult | null;
  deepFailed: boolean;
  metrics: TranscriptMetrics;
  previousIndex: number;
  onClose: () => void;
}) {
  const notGradeable = quick.proficiencyIndex < 0;
  const delta = notGradeable ? 0 : quick.proficiencyIndex - previousIndex;
  const level = quick.cefr ?? indexToCefr(quick.proficiencyIndex);

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
      <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border-4 border-indigo-50">
        <div className="flex items-start justify-between p-6 border-b border-slate-100 bg-indigo-50/20 shrink-0">
          <div>
            <h3 className="text-xl font-bold text-indigo-900 fredoka">How that went</h3>
            <p className="text-sm font-medium text-slate-500">
              {metrics.learnerWordCount} words spoken across {metrics.learnerTurnCount} turns
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-2 text-slate-400 hover:text-slate-700 bg-white rounded-full shadow-sm"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <div className="p-6 flex-1 overflow-y-auto space-y-6">
          {notGradeable ? (
            <div className="rounded-2xl bg-slate-50 border border-slate-200 p-5 text-center space-y-2">
              <p className="font-bold text-slate-700">Not enough speech to score this one</p>
              <p className="text-sm text-slate-500">
                {quick.notGradeableReason ??
                  'Try a slightly longer conversation next time and we will give you a full breakdown.'}
              </p>
              <p className="text-sm text-slate-500">
                It still counts toward your streak — showing up is the hard part.
              </p>
            </div>
          ) : (
            <>
              {/* ---- Immediate: level, feedback, and locally-computed stats ---- */}
              <div className="rounded-2xl bg-indigo-50/40 border border-indigo-100 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="space-y-2">
                    <p className="text-[10px] font-bold text-indigo-400 uppercase tracking-widest">
                      Level for this conversation
                    </p>
                    <LevelBadge level={level} index={quick.proficiencyIndex} size="lg" />
                  </div>
                  {Math.abs(delta) >= 1 && (
                    <div
                      className={cn(
                        'flex items-center gap-1.5 px-3 py-2 rounded-full font-bold text-sm',
                        delta > 0 ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700',
                      )}
                    >
                      {delta > 0 ? <TrendingUp size={16} /> : <TrendingDown size={16} />}
                      {delta > 0 ? '+' : ''}
                      {Math.round(delta)} vs your average
                    </div>
                  )}
                </div>
                <LevelDescription level={level} />
              </div>

              {quick.encouragingFeedback && (
                <p className="text-slate-700 font-medium leading-relaxed bg-white border border-slate-100 rounded-2xl p-4">
                  {quick.encouragingFeedback}
                </p>
              )}

              {quick.headlineStrength && !deep && (
                <div className="flex gap-2 text-sm text-slate-700">
                  <Check size={16} className="text-emerald-500 shrink-0 mt-0.5" />
                  <span>{quick.headlineStrength}</span>
                </div>
              )}

              <div className="rounded-2xl border border-slate-100 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-bold text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                    <MessageCircle size={13} /> Your share of the talking
                  </p>
                  <span className="font-bold text-slate-800 tabular-nums">
                    {Math.round(metrics.talkTimeRatio * 100)}%
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      metrics.talkTimeRatio >= 0.5 ? 'bg-emerald-500' : 'bg-amber-400',
                    )}
                    style={{ width: `${Math.min(100, metrics.talkTimeRatio * 100)}%` }}
                  />
                </div>
                <p className="text-xs text-slate-400 font-medium">
                  {metrics.talkTimeRatio >= 0.5
                    ? 'Great — you did most of the talking, which is exactly right.'
                    : 'Try to talk more than Mohi next time. Longer answers are where the progress is.'}
                </p>
              </div>

              {/* ---- Arrives a moment later, in the background ---- */}
              {deep ? (
                <>
                  {deep.skills && (
                    <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                      <SkillTile label="Grammar" value={deep.skills.grammar} />
                      <SkillTile label="Vocab" value={deep.skills.vocabulary} />
                      <SkillTile label="Fluency" value={deep.skills.fluency} />
                      <SkillTile label="Pronun." value={deep.skills.pronunciation} />
                      <SkillTile label="Flow" value={deep.skills.discourse} />
                    </div>
                  )}

                  {deep.strengths.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-bold text-emerald-600 uppercase tracking-wider">
                        What you did well
                      </p>
                      <ul className="space-y-1.5">
                        {deep.strengths.map((s, i) => (
                          <li key={i} className="flex gap-2 text-sm text-slate-700">
                            <Check size={16} className="text-emerald-500 shrink-0 mt-0.5" />
                            <span>{s}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {deep.errors.length > 0 && (
                    <div className="space-y-2">
                      <p className="text-xs font-bold text-indigo-600 uppercase tracking-wider">
                        Things to practise ({deep.errors.length})
                      </p>
                      <p className="text-xs text-slate-400 font-medium -mt-1">
                        Mohi will work these back into your next conversations — you do not need to
                        memorise them.
                      </p>
                      <div className="space-y-2">
                        {deep.errors.map((err, i) => (
                          <div
                            key={i}
                            className="rounded-2xl border border-slate-100 bg-slate-50/50 p-3 space-y-1.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-xs font-bold text-slate-600">{err.label}</span>
                              <span className="text-[10px] font-bold text-slate-400 uppercase shrink-0">
                                {err.type}
                                {err.occurrences > 1 && ` ×${err.occurrences}`}
                              </span>
                            </div>
                            <div className="flex items-center gap-2 text-sm flex-wrap">
                              <span className="text-slate-500 line-through decoration-red-300">
                                {err.learnerSaid}
                              </span>
                              <ArrowRight size={14} className="text-slate-300 shrink-0" />
                              <span className="font-bold text-emerald-700">{err.correctForm}</span>
                            </div>
                            {err.explanation && (
                              <p className="text-xs text-slate-500">{err.explanation}</p>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {deep.nextFocus && (
                    <div className="rounded-2xl bg-indigo-600 text-white p-4 flex gap-3">
                      <Target size={18} className="shrink-0 mt-0.5" />
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-widest opacity-70">
                          Next time
                        </p>
                        <p className="font-medium text-sm mt-0.5">{deep.nextFocus}</p>
                      </div>
                    </div>
                  )}
                </>
              ) : deepFailed ? (
                <p className="text-xs text-slate-400 font-medium text-center py-2">
                  The detailed breakdown could not be generated this time. Your level and streak are
                  saved.
                </p>
              ) : (
                <div className="flex items-center justify-center gap-2 text-xs text-slate-400 font-medium py-3">
                  <Loader2 size={14} className="animate-spin" />
                  Working out the details — you can close this whenever you like.
                </div>
              )}
            </>
          )}
        </div>

        <div className="p-5 border-t border-slate-100 bg-slate-50 shrink-0">
          <button
            onClick={onClose}
            className="w-full py-3 rounded-2xl font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}

function SkillTile({ label, value }: { label: string; value: number }) {
  return (
    <div className="bg-slate-50 rounded-2xl p-3 flex flex-col items-center justify-center">
      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">{label}</p>
      <p
        className={cn(
          'font-bold text-lg leading-none tabular-nums',
          value >= 70 ? 'text-emerald-500' : value >= 45 ? 'text-indigo-500' : 'text-amber-500',
        )}
      >
        {Math.round(value)}
      </p>
    </div>
  );
}
