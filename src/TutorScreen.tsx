import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Loader2,
  Mic,
  Settings,
  Sparkles,
  Square,
  User as UserIcon,
  Volume2,
  X,
} from 'lucide-react';
import { cn } from './lib/utils';
import {
  TutorError,
  TutorSession,
  describeError,
  type SessionState,
  type TranscriptTurn,
} from './services/live';
import { buildGreetingTrigger, buildTutorSystemInstruction } from './pedagogy/prompt';
import { selectReviewQueue } from './pedagogy/srs';
import type { ErrorItem, LearnerModel } from './pedagogy/types';
import { LevelBadge } from './components/LevelBadge';

const STATE_COPY: Record<SessionState, string> = {
  idle: '',
  'requesting-token': 'Preparing your session…',
  'requesting-mic': 'Waiting for microphone permission…',
  connecting: 'Connecting to Mohi…',
  live: '',
  closing: 'Wrapping up…',
  closed: '',
};

export interface TutorScreenProps {
  learner: LearnerModel;
  /** Returns a fresh Firebase ID token. */
  getIdToken: () => Promise<string>;
  onSessionStart: () => Promise<string | null>;
  onTurn: (sessionId: string, turn: TranscriptTurn) => void;
  onSessionEnd: (args: {
    sessionId: string | null;
    transcript: TranscriptTurn[];
    tutorNotes: string;
    durationSeconds: number;
    /** The exact queue handed to the tutor, so the evaluator can match item ids. */
    reviewQueue: ErrorItem[];
  }) => Promise<void>;
  onOpenSettings: () => void;
  /** Fired whenever a live conversation starts or ends, so a parent (e.g. the
   * settings dialog's "applies to your next conversation" notice) can reflect
   * whether one is actually in progress rather than assuming it never is. */
  onLiveChange?: (live: boolean) => void;
  busy: boolean;
}

export function TutorScreen({
  learner,
  getIdToken,
  onSessionStart,
  onTurn,
  onSessionEnd,
  onOpenSettings,
  onLiveChange,
  busy,
}: TutorScreenProps) {
  const [state, setState] = useState<SessionState>('idle');
  const [tutorSpeaking, setTutorSpeaking] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [partial, setPartial] = useState<{ role: 'user' | 'model'; text: string } | null>(null);
  const [error, setError] = useState<TutorError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [elapsed, setElapsed] = useState(0);

  const sessionRef = useRef<TutorSession | null>(null);
  const sessionIdRef = useRef<string | null>(null);
  const startedAtRef = useRef<number>(0);
  const finalizingRef = useRef(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);
  const reviewQueueRef = useRef<ErrorItem[]>([]);

  const isLive = state === 'live';
  const isBusy =
    state === 'requesting-token' || state === 'requesting-mic' || state === 'connecting';

  const reviewCount = useMemo(
    () => selectReviewQueue(learner.errorLedger, Date.now()).length,
    [learner.errorLedger],
  );

  // Session timer.
  useEffect(() => {
    if (!isLive) return;
    const id = setInterval(() => {
      setElapsed(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [isLive]);

  useEffect(() => {
    onLiveChange?.(isLive);
  }, [isLive, onLiveChange]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [turns, partial]);

  const finalize = useCallback(async () => {
    // Guard: stop() and the pagehide handler can both land here.
    if (finalizingRef.current) return;
    finalizingRef.current = true;

    const session = sessionRef.current;
    if (!session) {
      finalizingRef.current = false;
      return;
    }

    const durationSeconds = Math.max(0, Math.round((Date.now() - startedAtRef.current) / 1000));
    await session.stop();

    const transcript = session.getTranscript();
    const tutorNotes = session.getObservations().toPromptBlock();

    sessionRef.current = null;
    setState('idle');
    setTutorSpeaking(false);
    setMicLevel(0);
    setPartial(null);

    await onSessionEnd({
      sessionId: sessionIdRef.current,
      transcript,
      tutorNotes,
      durationSeconds,
      reviewQueue: reviewQueueRef.current,
    });

    sessionIdRef.current = null;
    reviewQueueRef.current = [];
    finalizingRef.current = false;
  }, [onSessionEnd]);

  // A learner who simply closes the tab previously lost the entire session —
  // no score, no ledger update, and a session document stuck on "Evaluating…"
  // forever. This at least gives the writes a chance to land.
  useEffect(() => {
    const handler = () => {
      if (sessionRef.current) void finalize();
    };
    window.addEventListener('pagehide', handler);
    return () => window.removeEventListener('pagehide', handler);
  }, [finalize]);

  // Clean up if the component unmounts mid-session (e.g. tab switch).
  useEffect(() => {
    return () => {
      if (sessionRef.current) void finalize();
    };
  }, [finalize]);

  const handleConnect = useCallback(async () => {
    setError(null);
    setNotice(null);
    setTurns([]);
    setPartial(null);
    setElapsed(0);

    const now = Date.now();
    const reviewQueue = selectReviewQueue(learner.errorLedger, now);
    reviewQueueRef.current = reviewQueue;
    const systemInstruction = buildTutorSystemInstruction({ model: learner, reviewQueue, now });
    const greeting = buildGreetingTrigger(learner);

    const session = new TutorSession({
      onStateChange: setState,
      onTutorSpeaking: setTutorSpeaking,
      onMicLevel: setMicLevel,
      onTurn: (turn) => {
        setTurns((prev) => [...prev, turn]);
        setPartial(null);
        if (sessionIdRef.current) onTurn(sessionIdRef.current, turn);
      },
      onPartial: (role, text) => setPartial({ role, text }),
      onError: (err) => setError(err),
      onGoAway: () =>
        setNotice('This session is reaching its time limit and will end shortly.'),
    });

    sessionRef.current = session;
    startedAtRef.current = now;

    try {
      const idToken = await getIdToken();
      await session.start({
        systemInstruction,
        greeting,
        voiceName: 'Kore',
        idToken,
      });

      // Only create the session record once we are actually connected.
      // Creating it up front left an orphan document stuck on "Evaluating…"
      // every time a connection failed.
      startedAtRef.current = Date.now();
      sessionIdRef.current = await onSessionStart();

      // onSessionStart() swallows its own Firestore error and returns null
      // rather than throwing, deliberately — a write hiccup here shouldn't
      // abort a conversation that's already connected and working. But
      // silently continuing left the learner with no way to know that this
      // specific session's transcript and history entry will not be saved
      // (their overall level and streak still update fine at the end, since
      // that write does not depend on this record). Say so.
      if (!sessionIdRef.current) {
        setNotice(
          "We couldn't start a record for this conversation, so today's transcript won't be saved — but it will still count toward your level and streak.",
        );
      }
    } catch (err) {
      sessionRef.current = null;
      await session.stop().catch(() => undefined);
      setState('idle');
      setError(
        err instanceof TutorError
          ? err
          : new TutorError('unknown', err instanceof Error ? err.message : String(err)),
      );
    }
  }, [learner, getIdToken, onSessionStart, onTurn]);

  const errorInfo = error ? describeError(error) : null;

  return (
    <main className="flex-1 w-full max-w-4xl mx-auto flex flex-col glass rounded-[40px] border-4 border-white shadow-xl overflow-hidden min-h-0">
      <header className="p-4 border-b-2 border-white flex items-center justify-between bg-white/50 shrink-0 gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              'w-3 h-3 rounded-full transition-colors',
              isLive ? 'bg-green-500 animate-pulse' : isBusy ? 'bg-amber-400' : 'bg-slate-300',
            )}
          />
          <p className="font-bold text-indigo-900 fredoka text-lg">Talk with Mohi</p>
          {isLive && (
            <span className="text-xs font-bold text-slate-500 tabular-nums bg-white px-2 py-1 rounded-full">
              {formatDuration(elapsed)}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          <LevelBadge level={learner.cefr} index={learner.proficiencyIndex} size="sm" />
          <button
            onClick={onOpenSettings}
            disabled={busy}
            className="flex items-center gap-1.5 px-4 py-2 hover:bg-white bg-white/50 border border-indigo-100 rounded-full text-xs font-bold text-indigo-950 transition-all hover:border-indigo-300 shadow-sm active:scale-95 disabled:opacity-50"
            title="Customise your tutor"
          >
            <Settings size={14} className="text-indigo-600" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </header>

      {errorInfo && (
        <div className="mx-4 mt-4 rounded-2xl border border-red-200 bg-red-50 p-4 flex gap-3 shrink-0">
          <AlertTriangle className="size-5 text-red-500 shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <p className="font-bold text-red-900 text-sm">{errorInfo.title}</p>
            <p className="text-sm text-red-800/80 mt-0.5">{errorInfo.help}</p>
            {error?.detail && (
              <details className="mt-2">
                <summary className="text-xs font-medium text-red-500 cursor-pointer">
                  Technical details
                </summary>
                <p className="text-xs text-red-700/70 font-mono mt-1 break-words">{error.detail}</p>
              </details>
            )}
          </div>
          <button
            onClick={() => setError(null)}
            className="text-red-400 hover:text-red-600 shrink-0"
            aria-label="Dismiss"
          >
            <X size={18} />
          </button>
        </div>
      )}

      {notice && (
        <div className="mx-4 mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-3 text-sm font-medium text-amber-900 shrink-0">
          {notice}
        </div>
      )}

      {/* Speaker indicators */}
      <div className="flex items-center justify-center gap-12 sm:gap-16 relative w-full py-6 shrink-0">
        <Speaker
          label="Mohi"
          active={tutorSpeaking}
          icon={<Volume2 className="size-9" />}
          tone="indigo"
        />
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-20 sm:w-32 h-1">
          <div
            className={cn(
              'w-full h-full rounded-full transition-all',
              isLive
                ? 'bg-gradient-to-r from-indigo-500 via-emerald-400 to-emerald-500 animate-pulse opacity-60'
                : 'bg-slate-200',
            )}
          />
        </div>
        <Speaker
          label="You"
          active={micLevel > 0.12}
          level={micLevel}
          icon={<UserIcon className="size-9" />}
          tone="emerald"
        />
      </div>

      {/* Live transcript. Seeing the words while hearing them is itself a
          significant aid to acquisition, and it lets a learner catch their own
          errors — which the previous UI made impossible, since it showed
          nothing at all during a conversation. */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 pb-4 min-h-0">
        {turns.length === 0 && !partial ? (
          <div className="h-full flex flex-col items-center justify-center text-center gap-4 py-8">
            {isBusy ? (
              <>
                <Loader2 className="size-8 text-indigo-400 animate-spin" />
                <p className="text-slate-500 font-medium">{STATE_COPY[state]}</p>
              </>
            ) : isLive ? (
              <p className="text-indigo-600 font-bold text-lg animate-pulse">
                Listening… just start talking.
              </p>
            ) : (
              <div className="max-w-sm space-y-3">
                <p className="text-slate-500 font-medium text-base sm:text-lg leading-relaxed">
                  Press start and just talk. Mohi will listen, chat back, and gently help you
                  improve as you go.
                </p>
                {reviewCount > 0 && (
                  <p className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-700 bg-indigo-50 border border-indigo-100 px-3 py-1.5 rounded-full">
                    <Sparkles size={13} />
                    {reviewCount} thing{reviewCount === 1 ? '' : 's'} to practise today
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-3 py-2">
            {turns.map((turn, i) => (
              <TranscriptBubble key={i} turn={turn} />
            ))}
            {partial && (
              <TranscriptBubble
                turn={{ role: partial.role, content: partial.text }}
                pending
              />
            )}
            <div ref={transcriptEndRef} />
          </div>
        )}
      </div>

      <footer className="p-5 sm:p-6 bg-white/80 border-t-2 border-white shrink-0 flex flex-col items-center gap-2">
        {isLive ? (
          <button
            onClick={() => void finalize()}
            className="flex items-center justify-center gap-2 bg-red-500 text-white px-8 py-4 rounded-2xl font-bold hover:bg-red-600 active:scale-95 transition-all shadow-md"
          >
            <Square size={20} className="fill-white" />
            <span>END &amp; GET FEEDBACK</span>
          </button>
        ) : (
          <button
            onClick={() => void handleConnect()}
            disabled={isBusy || busy}
            className="flex items-center justify-center gap-2 bg-indigo-600 text-white px-8 py-4 rounded-2xl font-bold hover:bg-indigo-700 active:scale-95 disabled:opacity-50 transition-all shadow-[0_8px_0_rgba(79,70,229,1)] hover:shadow-[0_4px_0_rgba(79,70,229,1)] hover:translate-y-1 disabled:shadow-none disabled:translate-y-0"
          >
            {isBusy ? (
              <>
                <Loader2 className="animate-spin" size={24} />
                <span>{STATE_COPY[state] || 'CONNECTING…'}</span>
              </>
            ) : (
              <>
                <Mic size={24} />
                <span className="text-lg">START CONVERSATION</span>
              </>
            )}
          </button>
        )}
        {isLive && (
          <p className="text-xs text-slate-400 font-medium text-center">
            Take your time — pauses are fine. Mohi will wait.
          </p>
        )}
      </footer>
    </main>
  );
}

function Speaker({
  label,
  active,
  level = 0,
  icon,
  tone,
}: {
  label: string;
  active: boolean;
  level?: number;
  icon: React.ReactNode;
  tone: 'indigo' | 'emerald';
}) {
  const ring = tone === 'indigo' ? 'rgba(99,102,241,0.55)' : 'rgba(16,185,129,0.55)';
  return (
    <div className="flex flex-col items-center gap-3">
      <div
        className={cn(
          'size-20 sm:size-24 rounded-full border-4 flex items-center justify-center transition-all duration-200 shrink-0',
          active
            ? tone === 'indigo'
              ? 'border-indigo-500 bg-indigo-100 text-indigo-600'
              : 'border-emerald-500 bg-emerald-100 text-emerald-600'
            : tone === 'indigo'
              ? 'border-indigo-200 bg-white text-indigo-300'
              : 'border-emerald-200 bg-white text-emerald-300',
        )}
        style={
          active
            ? { boxShadow: `0 0 ${20 + level * 40}px ${ring}` }
            : undefined
        }
      >
        {icon}
      </div>
      <span
        className={cn(
          'fredoka font-bold text-base sm:text-lg',
          tone === 'indigo' ? 'text-indigo-900' : 'text-emerald-900',
        )}
      >
        {label}
      </span>
    </div>
  );
}

function TranscriptBubble({ turn, pending }: { turn: TranscriptTurn; pending?: boolean }) {
  const isUser = turn.role === 'user';
  return (
    <div className={cn('flex flex-col max-w-[85%]', isUser ? 'items-end ml-auto' : 'items-start mr-auto')}>
      <span className="text-[10px] font-bold text-slate-400 mb-1 mx-1 uppercase tracking-wider">
        {isUser ? 'You' : 'Mohi'}
      </span>
      <div
        className={cn(
          'px-4 py-2.5 rounded-3xl text-sm leading-relaxed transition-opacity',
          isUser
            ? 'bg-indigo-600 text-white rounded-tr-sm'
            : 'bg-white border border-slate-200 text-slate-700 rounded-tl-sm',
          pending && 'opacity-60',
        )}
      >
        {turn.content}
      </div>
    </div>
  );
}

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}
