import { cn } from '../lib/utils';
import { CEFR_PROFILES, friendlyLevel } from '../pedagogy/cefr';
import type { CefrLevel } from '../pedagogy/types';

/**
 * Displays proficiency in plain language, not exam jargon.
 *
 * Two layers, and they are not the same thing:
 *   - CEFR_PROFILES (in cefr.ts) is the accurate scale. It drives the tutor's
 *     register, the correction filter, and every scoring calculation. It never
 *     changes and nothing here touches it.
 *   - What is SHOWN to a learner is a separate, friendly framing:
 *     "Building Confidence — 54/100" instead of "B1 Intermediate". Someone
 *     who has never taken an English exam does not know what "B1" means, and
 *     a raw number alone reads as a percentage/grade ("41% — I failed") when
 *     41 is in fact a solid, ordinary level that takes most people a year or
 *     more to reach. The friendly label says what the number means; the
 *     number says how far they've come.
 *
 * The CEFR code is kept as small, secondary text — useful to the minority of
 * learners who recognise it from IELTS/other exams, never the headline.
 */

const BAND_STYLES: Record<CefrLevel, string> = {
  A1: 'bg-slate-100 text-slate-700 border-slate-200',
  A2: 'bg-sky-50 text-sky-700 border-sky-200',
  B1: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  B2: 'bg-violet-50 text-violet-700 border-violet-200',
  C1: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  C2: 'bg-amber-50 text-amber-700 border-amber-200',
};

export function LevelBadge({
  level,
  index,
  size = 'md',
  showCefr = true,
}: {
  level: CefrLevel;
  index?: number;
  size?: 'sm' | 'md' | 'lg';
  /** The small secondary "B1" tag. Off for the tightest spaces (e.g. calendar cells). */
  showCefr?: boolean;
}) {
  const friendly = friendlyLevel(level);
  return (
    <div
      className={cn(
        'inline-flex items-center gap-2 rounded-full border font-bold',
        BAND_STYLES[level],
        size === 'sm' && 'px-2.5 py-1 text-xs',
        size === 'md' && 'px-3.5 py-1.5 text-sm',
        size === 'lg' && 'px-5 py-2.5 text-lg',
      )}
    >
      <span>{friendly.label}</span>
      {typeof index === 'number' && (
        <span className="opacity-60 font-medium tabular-nums">{Math.round(index)}/100</span>
      )}
      {showCefr && (
        <span
          className="opacity-40 font-medium tracking-wide"
          title={`${CEFR_PROFILES[level].name} on the CEFR scale, the standard used by IELTS and similar exams`}
        >
          · {level}
        </span>
      )}
    </div>
  );
}

/** One plain sentence explaining what the current level means. */
export function LevelDescription({ level }: { level: CefrLevel }) {
  return <p className="text-sm text-slate-600 leading-relaxed">{friendlyLevel(level).description}</p>;
}

/** Progress toward the next level, so learners can see movement inside a band. */
export function LevelProgress({ index }: { index: number }) {
  const levels = Object.values(CEFR_PROFILES);
  const current = levels.filter((l) => index >= l.indexFloor).pop() ?? levels[0];
  const next = levels.find((l) => l.indexFloor > current.indexFloor);

  if (!next) {
    return (
      <p className="text-xs font-medium text-slate-500">
        You've reached the top level — {friendlyLevel(current.level).label}.
      </p>
    );
  }

  const span = next.indexFloor - current.indexFloor;
  const progress = Math.max(0, Math.min(1, (index - current.indexFloor) / span));

  return (
    <div className="space-y-1.5">
      <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
        <div
          className="h-full rounded-full bg-indigo-500 transition-all duration-700"
          style={{ width: `${progress * 100}%` }}
        />
      </div>
      <p className="text-xs font-medium text-slate-500">
        {Math.round(progress * 100)}% of the way to {friendlyLevel(next.level).label}
      </p>
    </div>
  );
}

