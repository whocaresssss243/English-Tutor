import { cn } from '../lib/utils';
import { CEFR_PROFILES } from '../pedagogy/cefr';
import type { CefrLevel } from '../pedagogy/types';

/**
 * Displays proficiency as a CEFR band.
 *
 * The old UI rendered the score as "78%", which is a category error with real
 * consequences. A proficiency estimate is not a percentage of anything — there
 * is no total to be 78% of. Learners read "41%" as "I failed", when 41 is
 * solidly B1: an ordinary, genuinely useful level of English that takes most
 * people a year or more to reach. Showing a band with its name says something
 * true and something the learner can be proud of; the number is kept as a
 * secondary, clearly-labelled index for tracking movement.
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
  showName = true,
}: {
  level: CefrLevel;
  index?: number;
  size?: 'sm' | 'md' | 'lg';
  showName?: boolean;
}) {
  const profile = CEFR_PROFILES[level];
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
      <span className="tracking-wide">{level}</span>
      {showName && <span className="font-medium opacity-80">{profile.name}</span>}
      {typeof index === 'number' && (
        <span className="opacity-60 font-medium tabular-nums">{Math.round(index)}/100</span>
      )}
    </div>
  );
}

/** Progress toward the next band, so learners can see movement inside a band. */
export function LevelProgress({ index }: { index: number }) {
  const levels = Object.values(CEFR_PROFILES);
  const current = levels.filter((l) => index >= l.indexFloor).pop() ?? levels[0];
  const next = levels.find((l) => l.indexFloor > current.indexFloor);

  if (!next) {
    return <p className="text-xs font-medium text-slate-500">Top band reached.</p>;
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
        {Math.round(progress * 100)}% of the way to {next.level} ({next.name})
      </p>
    </div>
  );
}
