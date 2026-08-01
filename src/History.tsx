import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Calendar as CalendarIcon,
  ChevronLeft,
  ChevronRight,
  Flame,
  Loader2,
  MessageSquare,
  Sparkles,
  Target,
} from 'lucide-react';
import {
  addMonths,
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  isSameDay,
  isSameMonth,
  parseISO,
  startOfMonth,
  startOfWeek,
  subMonths,
} from 'date-fns';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { collection, getDocs, onSnapshot, orderBy, query, where } from 'firebase/firestore';

import { cn } from './lib/utils';
import { auth, db } from './firebase';
import { LevelBadge, LevelProgress } from './components/LevelBadge';
import { friendlyLevel, indexToCefr } from './pedagogy/cefr';
import { formatDue, selectReviewQueue, upcomingReviews } from './pedagogy/srs';
import { localDay } from './pedagogy/learner';
import type {
  CefrLevel,
  EvaluatedError,
  LearnerModel,
  SkillScores,
  TranscriptMetrics,
} from './pedagogy/types';

interface SessionRow {
  id: string;
  day: string;
  createdAt: number;
  durationSeconds?: number;
  proficiencyIndex: number | null;
  cefr?: CefrLevel | null;
  skills?: SkillScores | null;
  metrics?: TranscriptMetrics | null;
  errors?: EvaluatedError[] | null;
  strengths?: string[] | null;
  feedback: string | null;
  nextFocus?: string | null;
  topic?: string | null;
}

interface Message {
  role: string;
  content: string;
}

/**
 * Read a session document written by either schema.
 *
 * Sessions saved before this version stored `score` (0-100 or -1), a
 * `metrics` object of {grammar, vocabulary, fluency}, and a single `analysis`
 * object holding one mistake. Without this adapter every historical session
 * would show "Scoring…" forever, because the new code looks for
 * `proficiencyIndex` and finds nothing.
 *
 * Note the `metrics` field name is reused with a different shape between the
 * two schemas, so it is only read when it looks like the new one.
 */
function adaptSession(id: string, data: Record<string, unknown>): SessionRow {
  const legacyScore = typeof data.score === 'number' ? data.score : null;
  const proficiencyIndex =
    typeof data.proficiencyIndex === 'number' ? data.proficiencyIndex : legacyScore;

  const rawMetrics = data.metrics as Record<string, unknown> | undefined;
  const isNewMetrics =
    rawMetrics !== undefined &&
    rawMetrics !== null &&
    typeof rawMetrics.learnerWordCount === 'number';

  // Legacy metrics were really skill scores under a different name.
  const legacySkills =
    !isNewMetrics && rawMetrics && typeof rawMetrics.grammar === 'number'
      ? {
          grammar: Number(rawMetrics.grammar) || 0,
          vocabulary: Number(rawMetrics.vocabulary) || 0,
          fluency: Number(rawMetrics.fluency) || 0,
          pronunciation: 0,
          discourse: 0,
        }
      : null;

  const legacyAnalysis = data.analysis as Record<string, unknown> | undefined;
  const legacyErrors =
    legacyAnalysis && typeof legacyAnalysis.primary_mistake === 'string' && legacyAnalysis.primary_mistake
      ? [
          {
            type: 'phrasing' as const,
            label: 'Previous session note',
            learnerSaid: String(legacyAnalysis.primary_mistake),
            correctForm: String(legacyAnalysis.corrected_response ?? ''),
            explanation: '',
            cefrLevel: 'B1' as const,
            occurrences: 1,
          },
        ]
      : null;

  return {
    id,
    day: String(data.day ?? ''),
    createdAt:
      (data.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? Date.now(),
    durationSeconds: typeof data.durationSeconds === 'number' ? data.durationSeconds : undefined,
    proficiencyIndex,
    cefr: (data.cefr as CefrLevel | null) ?? null,
    skills: (data.skills as SkillScores | null) ?? legacySkills,
    metrics: isNewMetrics ? (rawMetrics as unknown as TranscriptMetrics) : null,
    errors: (data.errors as EvaluatedError[] | null) ?? legacyErrors,
    strengths: (data.strengths as string[] | null) ?? null,
    feedback: (data.feedback as string | null) ?? null,
    nextFocus: (data.nextFocus as string | null) ?? null,
    topic: (data.topic as string | null) ?? null,
  };
}

export function History({ learner }: { learner: LearnerModel | null }) {
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [selectedDay, setSelectedDay] = useState<string>(() => localDay());
  const [currentMonthDate, setCurrentMonthDate] = useState(new Date());
  const [loading, setLoading] = useState(true);
  // Distinct from "sessions is empty": a read failure must never render the
  // same as a genuinely new learner with no history, or a Firestore outage
  // looks identical to "you haven't practised yet" — the one case where that
  // silence is actively harmful, since it could discourage someone who has
  // in fact been showing up.
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const uid = auth.currentUser?.uid;
    if (!uid) return;

    // Deliberately no orderBy here: combining it with the userId filter would
    // require a composite index that does not exist yet, and the query would
    // fail outright until someone deployed one. Sessions are sorted below.
    const q = query(collection(db, 'sessions'), where('userId', '==', uid));

    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        // Messages are NOT fetched here. The previous version issued one
        // getDocs per session on every snapshot, so a learner with 200
        // sessions triggered 201 reads — and then another 201 each time a
        // session document changed, including the write that saved its own
        // score. Transcripts now load only when a card is opened.
        const rows = snapshot.docs.map((d) => adaptSession(d.id, d.data()));

        rows.sort((a, b) => b.createdAt - a.createdAt);
        setSessions(rows);
        setLoadError(null);
        setLoading(false);
      },
      (err) => {
        console.error('Could not load sessions', err);
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      },
    );

    return unsubscribe;
  }, []);

  const handlePrevMonth = () => setCurrentMonthDate((d) => subMonths(d, 1));
  const handleNextMonth = () => setCurrentMonthDate((d) => addMonths(d, 1));

  const monthStart = startOfMonth(currentMonthDate);
  const calendarDays = eachDayOfInterval({
    start: startOfWeek(monthStart),
    end: endOfWeek(endOfMonth(monthStart)),
  });

  const scoredSessions = useMemo(
    () => sessions.filter((s) => s.proficiencyIndex !== null && s.proficiencyIndex >= 0),
    [sessions],
  );

  const chartData = useMemo(
    () =>
      [...scoredSessions]
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-30)
        .map((s, i) => ({
          n: i + 1,
          score: s.proficiencyIndex ?? 0,
          date: format(new Date(s.createdAt), 'MMM d'),
        })),
    [scoredSessions],
  );

  const dayIndex = useMemo(() => {
    const map = new Map<string, { count: number; avg: number | null }>();
    for (const s of sessions) {
      const entry = map.get(s.day) ?? { count: 0, avg: null };
      entry.count += 1;
      map.set(s.day, entry);
    }
    for (const [day, entry] of map) {
      const scored = scoredSessions.filter((s) => s.day === day);
      entry.avg =
        scored.length > 0
          ? Math.round(
              scored.reduce((acc, s) => acc + (s.proficiencyIndex ?? 0), 0) / scored.length,
            )
          : null;
      map.set(day, entry);
    }
    return map;
  }, [sessions, scoredSessions]);

  const selectedSessions = sessions.filter((s) => s.day === selectedDay);

  const reviewNow = useMemo(
    () => (learner ? selectReviewQueue(learner.errorLedger, Date.now(), 8) : []),
    [learner],
  );
  const reviewLater = useMemo(
    () => (learner ? upcomingReviews(learner.errorLedger, Date.now(), 5) : []),
    [learner],
  );

  if (loading) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <Loader2 className="size-8 text-indigo-400 animate-spin" />
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <div className="max-w-sm text-center space-y-2 bg-white border border-amber-200 rounded-3xl p-6">
          <p className="font-bold text-slate-800">Could not load your progress</p>
          <p className="text-sm text-slate-500">
            This is a connection problem, not a sign you have no history. Check your connection
            and reopen this tab.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-slate-50 overflow-y-auto w-full max-w-5xl mx-auto rounded-[40px] shadow-sm border border-slate-200">
      {/* Level + streak header */}
      <header className="p-6 md:p-8 bg-white border-b border-slate-100 sticky top-0 z-10 rounded-t-[40px] space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="p-3 bg-indigo-50 rounded-2xl">
              <CalendarIcon className="text-indigo-600 size-6" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-slate-800 fredoka leading-tight">
                Your progress
              </h2>
              <p className="text-sm font-medium text-slate-500">
                {sessions.length} conversation{sessions.length === 1 ? '' : 's'} so far
              </p>
            </div>
          </div>

          {learner && (
            <div className="flex items-center gap-3 flex-wrap">
              {learner.streak.current > 0 && (
                <div className="flex items-center gap-1.5 bg-orange-50 border border-orange-100 text-orange-700 px-3 py-2 rounded-full font-bold text-sm">
                  <Flame size={16} />
                  {learner.streak.current} day streak
                </div>
              )}
              <LevelBadge level={learner.cefr} index={learner.proficiencyIndex} />
            </div>
          )}
        </div>

        {learner && (
          <div className="max-w-md">
            <LevelProgress index={learner.proficiencyIndex} />
          </div>
        )}
      </header>

      <div className="p-6 md:p-8 space-y-6">
        {/* Progress over time */}
        {chartData.length >= 2 && (
          <section className="bg-white rounded-[32px] border border-slate-100 p-5 md:p-6">
            <h3 className="text-sm font-bold text-slate-700 mb-4">Level over your last sessions</h3>
            <div className="h-48">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chartData} margin={{ top: 5, right: 8, left: -24, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis
                    dataKey="date"
                    tick={{ fontSize: 11, fill: '#94a3b8' }}
                    axisLine={false}
                    tickLine={false}
                    minTickGap={24}
                  />
                  <YAxis
                    domain={[0, 100]}
                    tick={{ fontSize: 11, fill: '#94a3b8' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      borderRadius: 16,
                      border: '1px solid #e2e8f0',
                      fontSize: 12,
                      fontWeight: 600,
                    }}
                    formatter={(value: number) => [
                      `${value} — ${friendlyLevel(indexToCefr(value)).label}`,
                      'Level',
                    ]}
                  />
                  <Line
                    type="monotone"
                    dataKey="score"
                    stroke="#6366f1"
                    strokeWidth={2.5}
                    dot={{ r: 3, fill: '#6366f1' }}
                    activeDot={{ r: 5 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>
        )}

        {/* The review queue: the single clearest signal that the tutor
            remembers this learner between conversations. */}
        {learner && (reviewNow.length > 0 || reviewLater.length > 0) && (
          <section className="bg-white rounded-[32px] border border-slate-100 p-5 md:p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Sparkles size={16} className="text-indigo-500" />
              <h3 className="text-sm font-bold text-slate-700">What Mohi is working on with you</h3>
            </div>

            {reviewNow.length > 0 && (
              <div className="space-y-2">
                <p className="text-[10px] font-bold text-indigo-500 uppercase tracking-widest">
                  Coming up in your next conversation
                </p>
                {reviewNow.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-2xl border border-indigo-100 bg-indigo-50/40 p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-sm font-bold text-slate-700">{item.label}</span>
                      <StrengthPips strength={item.strength} />
                    </div>
                    <div className="flex items-center gap-2 text-sm flex-wrap">
                      <span className="text-slate-400 line-through decoration-red-200">
                        {item.learnerSaid}
                      </span>
                      <ArrowRight size={13} className="text-slate-300 shrink-0" />
                      <span className="font-bold text-emerald-700">{item.correctForm}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {reviewLater.length > 0 && (
              <div className="space-y-2">
                <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
                  Scheduled for later
                </p>
                <div className="flex flex-wrap gap-2">
                  {reviewLater.map((item) => (
                    <span
                      key={item.id}
                      className="text-xs font-medium text-slate-500 bg-slate-50 border border-slate-200 px-3 py-1.5 rounded-full"
                    >
                      {item.label} · {formatDue(item.dueAt, Date.now())}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {learner.errorLedger.filter((i) => i.status === 'mastered').length > 0 && (
              <p className="text-xs font-medium text-emerald-600">
                ✓ {learner.errorLedger.filter((i) => i.status === 'mastered').length} thing
                {learner.errorLedger.filter((i) => i.status === 'mastered').length === 1
                  ? ''
                  : 's'}{' '}
                mastered so far
              </p>
            )}
          </section>
        )}

        {/* Calendar + day detail */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <section className="lg:col-span-6 bg-white rounded-[32px] border border-slate-100 p-5 md:p-6">
            <div className="flex items-center justify-between mb-4">
              <span className="font-bold text-slate-800">
                {format(currentMonthDate, 'MMMM yyyy')}
              </span>
              <div className="flex items-center gap-1">
                <button
                  onClick={handlePrevMonth}
                  className="p-2 hover:bg-slate-100 rounded-xl transition text-slate-600"
                  aria-label="Previous month"
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  onClick={handleNextMonth}
                  className="p-2 hover:bg-slate-100 rounded-xl transition text-slate-600"
                  aria-label="Next month"
                >
                  <ChevronRight size={18} />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center mb-2">
              {['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d, i) => (
                <div
                  key={i}
                  className="text-[10px] font-bold text-slate-400 uppercase tracking-widest"
                >
                  {d}
                </div>
              ))}
            </div>

            <div className="grid grid-cols-7 gap-1.5">
              {calendarDays.map((day, idx) => {
                const dateStr = format(day, 'yyyy-MM-dd');
                const isSelected = selectedDay === dateStr;
                const isCurMonth = isSameMonth(day, currentMonthDate);
                const isToday = isSameDay(day, new Date());
                const entry = dayIndex.get(dateStr);

                return (
                  <button
                    key={idx}
                    onClick={() => setSelectedDay(dateStr)}
                    disabled={!isCurMonth}
                    className={cn(
                      'aspect-square rounded-2xl flex flex-col items-center justify-center gap-0.5 relative transition-all border-2',
                      !isCurMonth
                        ? 'opacity-25 border-transparent'
                        : 'hover:border-indigo-200 cursor-pointer',
                      isSelected
                        ? 'border-indigo-600 bg-indigo-50'
                        : 'border-transparent bg-slate-50',
                      isToday && !isSelected && 'border-slate-300',
                    )}
                  >
                    <span
                      className={cn(
                        'text-xs font-bold',
                        isSelected ? 'text-indigo-900' : 'text-slate-600',
                      )}
                    >
                      {format(day, 'd')}
                    </span>
                    {entry && (
                      <span
                        className={cn(
                          'text-[9px] font-bold px-1.5 py-0.5 rounded-full tabular-nums',
                          entry.avg === null
                            ? 'bg-slate-200 text-slate-500'
                            : 'bg-indigo-100 text-indigo-700',
                        )}
                        title={entry.avg === null ? undefined : friendlyLevel(indexToCefr(entry.avg)).label}
                      >
                        {/* A plain number is simpler here than any word or CEFR
                            code — this cell is ~9px; a friendly label's word
                            length varies too much ("Very" vs "Building") to
                            keep the calendar grid's columns visually even. */}
                        {entry.avg === null ? '·' : entry.avg}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </section>

          <section className="lg:col-span-6 bg-white rounded-[32px] border border-slate-100 overflow-hidden flex flex-col max-h-[600px]">
            <div className="p-5 border-b border-slate-100 bg-slate-50 flex items-center justify-between shrink-0">
              <h3 className="font-bold text-slate-800">
                {format(parseISO(selectedDay), 'EEEE, MMMM d')}
              </h3>
              <span className="bg-indigo-100 text-indigo-700 px-3 py-1 rounded-full text-xs font-bold">
                {selectedSessions.length} session{selectedSessions.length === 1 ? '' : 's'}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {selectedSessions.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 gap-3 py-10">
                  <MessageSquare className="size-10 opacity-20" />
                  <p className="font-medium text-sm">No conversations on this day.</p>
                </div>
              ) : (
                selectedSessions.map((session, i) => (
                  <SessionCard key={session.id} session={session} index={i} />
                ))
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}

function StrengthPips({ strength }: { strength: number }) {
  return (
    <span className="flex gap-0.5" title={`Strength ${strength}/5`}>
      {Array.from({ length: 5 }, (_, i) => (
        <span
          key={i}
          className={cn(
            'size-1.5 rounded-full',
            i < strength ? 'bg-emerald-500' : 'bg-slate-200',
          )}
        />
      ))}
    </span>
  );
}

function SessionCard({ session, index }: { session: SessionRow; index: number }) {
  const [expanded, setExpanded] = useState(false);
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);

  // Transcripts load on demand — this is what removes the N+1 read pattern.
  const loadMessages = useCallback(async () => {
    if (messages !== null || loadingMessages) return;
    setLoadingMessages(true);
    try {
      const snap = await getDocs(
        query(collection(db, 'sessions', session.id, 'messages'), orderBy('createdAt', 'asc')),
      );
      setMessages(snap.docs.map((d) => d.data() as Message));
    } catch (err) {
      console.error('Could not load transcript', err);
      setMessages([]);
    } finally {
      setLoadingMessages(false);
    }
  }, [messages, loadingMessages, session.id]);

  const toggle = () => {
    const next = !expanded;
    setExpanded(next);
    if (next) void loadMessages();
  };

  const notGradeable = session.proficiencyIndex !== null && session.proficiencyIndex < 0;
  const pending = session.proficiencyIndex === null;

  return (
    <div className="rounded-3xl border border-slate-100 overflow-hidden bg-white">
      <button
        onClick={toggle}
        className="w-full text-left p-4 hover:bg-slate-50/50 transition-colors space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="size-7 bg-indigo-50 rounded-xl flex items-center justify-center font-bold text-indigo-600 text-xs">
              {index + 1}
            </span>
            <span className="text-xs font-bold text-slate-400">
              {format(new Date(session.createdAt), 'h:mm a')}
            </span>
            {session.durationSeconds ? (
              <span className="text-xs font-medium text-slate-400">
                · {Math.round(session.durationSeconds / 60)} min
              </span>
            ) : null}
          </div>

          {pending ? (
            <span className="text-[10px] font-bold text-slate-400 animate-pulse bg-slate-100 px-2 py-1 rounded-full uppercase tracking-wider">
              Scoring…
            </span>
          ) : notGradeable ? (
            <span className="text-[10px] font-bold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-full uppercase tracking-wider">
              Too short to score
            </span>
          ) : (
            <LevelBadge
              level={session.cefr ?? indexToCefr(session.proficiencyIndex ?? 0)}
              size="sm"
              index={session.proficiencyIndex ?? undefined}
            />
          )}
        </div>

        {session.topic && (
          <p className="text-xs font-medium text-slate-400">Talked about: {session.topic}</p>
        )}

        {session.feedback && (
          <p className="text-sm font-medium text-slate-700 leading-snug bg-indigo-50/40 p-3 rounded-2xl">
            {session.feedback}
          </p>
        )}
      </button>

      {expanded && (
        <div className="border-t border-slate-100 bg-slate-50/40">
          {session.skills && (
            <div className="p-4 grid grid-cols-5 gap-1.5 border-b border-slate-100">
              {(
                [
                  ['Gram', session.skills.grammar],
                  ['Vocab', session.skills.vocabulary],
                  ['Flu', session.skills.fluency],
                  ['Pron', session.skills.pronunciation],
                  ['Flow', session.skills.discourse],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="bg-white rounded-xl p-2 text-center">
                  <p className="text-[9px] font-bold text-slate-400 uppercase">{label}</p>
                  <p className="font-bold text-sm text-slate-700 tabular-nums">
                    {Math.round(value)}
                  </p>
                </div>
              ))}
            </div>
          )}

          {session.errors && session.errors.length > 0 && (
            <div className="p-4 space-y-2 border-b border-slate-100">
              <p className="text-[10px] font-bold text-indigo-500 uppercase tracking-widest">
                Corrections
              </p>
              {session.errors.map((err, i) => (
                <div key={i} className="flex items-center gap-2 text-xs flex-wrap">
                  <span className="text-slate-400 line-through decoration-red-200">
                    {err.learnerSaid}
                  </span>
                  <ArrowRight size={12} className="text-slate-300 shrink-0" />
                  <span className="font-bold text-emerald-700">{err.correctForm}</span>
                </div>
              ))}
            </div>
          )}

          {session.nextFocus && (
            <div className="p-4 border-b border-slate-100 flex gap-2 items-start">
              <Target size={14} className="text-indigo-500 shrink-0 mt-0.5" />
              <p className="text-xs font-medium text-slate-600">{session.nextFocus}</p>
            </div>
          )}

          <div className="p-4 space-y-3">
            <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
              Transcript
            </p>
            {loadingMessages ? (
              <div className="flex justify-center py-4">
                <Loader2 className="size-5 text-slate-300 animate-spin" />
              </div>
            ) : messages && messages.length > 0 ? (
              messages.map((msg, j) => (
                <div
                  key={j}
                  className={cn(
                    'flex flex-col max-w-[90%]',
                    msg.role === 'user' ? 'items-end ml-auto' : 'items-start mr-auto',
                  )}
                >
                  <span className="text-[9px] font-bold text-slate-400 mb-1 mx-1 uppercase tracking-wider">
                    {msg.role === 'user' ? 'You' : 'Mohi'}
                  </span>
                  <div
                    className={cn(
                      'px-3.5 py-2 rounded-2xl text-xs leading-relaxed',
                      msg.role === 'user'
                        ? 'bg-indigo-600 text-white rounded-tr-sm'
                        : 'bg-white border border-slate-200 text-slate-700 rounded-tl-sm',
                    )}
                  >
                    {msg.content}
                  </div>
                </div>
              ))
            ) : (
              <p className="text-xs text-center text-slate-400 italic py-3">
                No transcript recorded.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
