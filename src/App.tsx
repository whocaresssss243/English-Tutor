import { useCallback, useEffect, useRef, useState } from 'react';
import {
  History as HistoryIcon,
  LayoutDashboard,
  Loader2,
  LogIn,
  LogOut,
  MessageSquare,
  Volume2,
} from 'lucide-react';
import { onAuthStateChanged, type User as FirebaseUser } from 'firebase/auth';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';

import { cn } from './lib/utils';
import { auth, db, describeSignInError, loginWithGoogle, logout } from './firebase';
import { History } from './History';
import { AdminPanel } from './AdminPanel';
import { TutorScreen } from './TutorScreen';
import { SettingsModal } from './components/SettingsModal';
import { SessionSummary } from './components/SessionSummary';
import {
  applyEvaluation,
  loadLearnerModel,
  localDay,
  saveLearnerModel,
} from './pedagogy/learner';
import { computeMetrics, toTurns } from './pedagogy/metrics';
import type {
  ErrorItem,
  EvaluationResult,
  LearnerModel,
  QuickEvaluationResult,
  TranscriptMetrics,
} from './pedagogy/types';
import type { TranscriptTurn } from './services/live';

type Tab = 'chat' | 'history' | 'admin';

const ADMIN_EMAIL = 'lland5021@gmail.com';

export default function App() {
  const [activeTab, setActiveTab] = useState<Tab>('chat');
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);

  const [learner, setLearner] = useState<LearnerModel | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [sessionActive, setSessionActive] = useState(false);

  const [evaluating, setEvaluating] = useState(false);
  const [summary, setSummary] = useState<{
    /** Arrives in a few seconds — this is what the learner actually waits for. */
    quick: QuickEvaluationResult;
    metrics: TranscriptMetrics;
    previousIndex: number;
    /** Arrives later, in the background. Null until then. */
    deep: EvaluationResult | null;
    deepFailed: boolean;
  } | null>(null);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  // Kept in a ref as well so the async finalisation path never reads a stale
  // copy after a re-render.
  const learnerRef = useRef<LearnerModel | null>(null);
  const setLearnerState = useCallback((next: LearnerModel) => {
    learnerRef.current = next;
    setLearner(next);
  }, []);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);

      if (!currentUser) {
        setIsAdmin(false);
        setLearner(null);
        learnerRef.current = null;
        return;
      }

      try {
        const model = await loadLearnerModel(currentUser.uid);
        setLearnerState(model);
      } catch (err) {
        console.error('Failed to load learner profile', err);
        setSummaryError('Could not load your profile. Some progress may not be saved.');
      }

      // Profile row for the admin view. Fire-and-forget: a failure here must
      // never block the learner from starting a conversation.
      void setDoc(
        doc(db, 'users', currentUser.uid),
        {
          email: currentUser.email,
          displayName: currentUser.displayName,
          photoURL: currentUser.photoURL,
          lastSeen: Date.now(),
        },
        { merge: true },
      ).catch(() => undefined);

      if (currentUser.email === ADMIN_EMAIL) {
        setIsAdmin(true);
      } else {
        try {
          const adminDoc = await getDoc(doc(db, 'admins', currentUser.uid));
          setIsAdmin(adminDoc.exists());
        } catch {
          setIsAdmin(false);
        }
      }
    });

    return unsubscribe;
  }, [setLearnerState]);

  /**
   * Sign-in errors are surfaced on the sign-in screen itself, where the
   * learner is actually looking. The original swallowed them into
   * console.error, so a failed sign-in was indistinguishable from a dead
   * button.
   */
  const handleSignIn = useCallback(async () => {
    setSignInError(null);
    setSigningIn(true);
    try {
      await loginWithGoogle();
    } catch (err) {
      console.error('Sign-in failed', err);
      // Returns null for "the learner cancelled", which needs no message.
      setSignInError(describeSignInError(err));
    } finally {
      setSigningIn(false);
    }
  }, []);

  const getIdToken = useCallback(async () => {
    const current = auth.currentUser;
    if (!current) throw new Error('Not signed in');
    return current.getIdToken();
  }, []);

  /** Create the session record — called only after the connection is live. */
  const handleSessionStart = useCallback(async (): Promise<string | null> => {
    const current = auth.currentUser;
    if (!current) return null;
    try {
      const ref = await addDoc(collection(db, 'sessions'), {
        userId: current.uid,
        day: localDay(),
        createdAt: serverTimestamp(),
        proficiencyIndex: null,
        feedback: null,
      });
      return ref.id;
    } catch (err) {
      console.error('Could not create session record', err);
      return null;
    }
  }, []);

  const handleTurn = useCallback((sessionId: string, turn: TranscriptTurn) => {
    void addDoc(collection(db, 'sessions', sessionId, 'messages'), {
      role: turn.role,
      content: turn.content,
      createdAt: serverTimestamp(),
    }).catch((err) => console.error('Could not save message', err));
  }, []);

  const handleSessionEnd = useCallback(
    async ({
      sessionId,
      transcript,
      tutorNotes,
      durationSeconds,
      reviewQueue,
    }: {
      sessionId: string | null;
      transcript: TranscriptTurn[];
      tutorNotes: string;
      durationSeconds: number;
      reviewQueue: ErrorItem[];
    }) => {
      const model = learnerRef.current;
      const current = auth.currentUser;
      if (!model || !current) return;

      setSummaryError(null);
      setEvaluating(true);

      const previousIndex = model.proficiencyIndex;
      const now = Date.now();
      const day = localDay();

      try {
        const idToken = await current.getIdToken();
        const authHeaders = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        };

        // Both calls are fired NOW, together. The quick one runs permanently
        // on its own model (QUICK_MODEL in evaluation.ts) with its own
        // separate free-tier quota, so it never competes with the deep
        // model's 20/day budget — the learner waits only on the quick one;
        // the deep one keeps running while they read their card (and,
        // usually, after they have closed it). If the deep model's own
        // quota is exhausted, the server transparently falls back to the
        // quick model for it too, so scoring keeps working past 20
        // conversations/day instead of failing outright.
        const quickPromise = fetch('/api/evaluate/quick', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            turns: transcript,
            priorLevel: model.cefr,
            priorProficiencyIndex: model.proficiencyIndex,
          }),
        });

        const deepPromise = fetch('/api/evaluate', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            turns: transcript,
            tutorNotes,
            priorLevel: model.cefr,
            priorProficiencyIndex: model.proficiencyIndex,
            priorSkills: model.skills,
            sessionCount: model.sessionCount,
            reviewQueue: reviewQueue.map((i) => ({
              id: i.id,
              label: i.label,
              correctForm: i.correctForm,
            })),
            trackedWeaknesses: model.errorLedger
              .filter((i) => i.status === 'active')
              .map((i) => i.label),
          }),
        });

        // A rejected deepPromise with no attached handler yet would surface as
        // an unhandled rejection before the .then() below is wired up.
        deepPromise.catch(() => undefined);

        // ---- Phase 1: the learner's wait ends here ----
        const quickResponse = await quickPromise;
        if (!quickResponse.ok) throw new Error(`Evaluation failed (${quickResponse.status})`);

        const { evaluation: quick, metrics } = (await quickResponse.json()) as {
          evaluation: QuickEvaluationResult;
          metrics: TranscriptMetrics;
        };

        setSummary({ quick, metrics, previousIndex, deep: null, deepFailed: false });
        setEvaluating(false);

        // Write the headline result immediately so the Progress tab is never
        // left showing "Scoring…" even if the deep pass is slow or fails.
        if (sessionId) {
          void updateDoc(doc(db, 'sessions', sessionId), {
            proficiencyIndex: quick.proficiencyIndex,
            cefr: quick.cefr ?? null,
            feedback: quick.encouragingFeedback,
            metrics,
            durationSeconds,
          }).catch((err) => console.error('Could not save quick results', err));
        }

        // ---- Phase 2: background, nothing is waiting on this ----
        void (async () => {
          try {
            const deepResponse = await deepPromise;
            if (!deepResponse.ok) throw new Error(`Deep analysis failed (${deepResponse.status})`);
            const { evaluation: deep } = (await deepResponse.json()) as {
              evaluation: EvaluationResult;
            };

            // The learner model is updated from the DEEP result, because that
            // is the one carrying the error ledger and review outcomes that
            // drive future conversations.
            const updated = applyEvaluation({
              model,
              evaluation: deep,
              metrics,
              durationSeconds,
              day,
              now,
            });
            await saveLearnerModel(current.uid, updated);
            setLearnerState(updated);

            if (sessionId) {
              await updateDoc(doc(db, 'sessions', sessionId), {
                skills: deep.skills,
                errors: deep.errors,
                strengths: deep.strengths,
                nextFocus: deep.nextFocus,
                topic: deep.topic,
              }).catch((err) => console.error('Could not save deep results', err));
            }

            // Fill the card in underneath them if they are still reading it.
            setSummary((s) => (s ? { ...s, deep } : s));
          } catch (deepErr) {
            console.error('Deep analysis failed', deepErr);
            setSummary((s) => (s ? { ...s, deepFailed: true } : s));

            // Fall back to the quick result so the level, streak and session
            // count still advance — losing the error ledger for one session is
            // survivable; losing the session entirely is not.
            try {
              const fallback = applyEvaluation({
                model,
                evaluation: {
                  proficiencyIndex: quick.proficiencyIndex,
                  cefr: quick.cefr,
                  skills: model.skills,
                  errors: [],
                  strengths: quick.headlineStrength ? [quick.headlineStrength] : [],
                  reviewItemsCorrect: [],
                  reviewItemsMissed: [],
                  vocabIntroduced: [],
                  topic: '',
                  encouragingFeedback: quick.encouragingFeedback,
                  nextFocus: '',
                },
                metrics,
                durationSeconds,
                day,
                now,
              });
              await saveLearnerModel(current.uid, fallback);
              setLearnerState(fallback);
            } catch {
              // Nothing more we can do here without a network round trip.
            }
          }
        })();

        return;
      } catch (err) {
        console.error('Evaluation failed', err);
        const message = err instanceof Error ? err.message : String(err);
        setSummaryError(
          `We could not score this conversation (${message}). Your practice still counted — the transcript is saved.`,
        );

        // Even when scoring fails, the learner turned up and spoke: keep the
        // streak and the transcript rather than losing the session entirely.
        const metrics = computeMetrics(toTurns(transcript));
        if (metrics.learnerWordCount > 0) {
          const updated = applyEvaluation({
            model,
            evaluation: {
              proficiencyIndex: -1,
              cefr: null,
              skills: model.skills,
              errors: [],
              strengths: [],
              reviewItemsCorrect: [],
              reviewItemsMissed: [],
              vocabIntroduced: [],
              topic: '',
              encouragingFeedback: '',
              nextFocus: '',
            },
            metrics,
            durationSeconds,
            day,
            now,
          });
          await saveLearnerModel(current.uid, updated).catch(() => undefined);
          setLearnerState(updated);
        }

        if (sessionId) {
          await updateDoc(doc(db, 'sessions', sessionId), {
            proficiencyIndex: -1,
            durationSeconds,
            feedback: 'We could not score this conversation, but your practice was saved.',
          }).catch(() => undefined);
        }
      } finally {
        setEvaluating(false);
      }
    },
    [setLearnerState],
  );

  const handleSaveSettings = useCallback(
    async (values: {
      customInstructions: string;
      goal: string | null;
      nativeLanguage: string | null;
    }) => {
      const current = auth.currentUser;
      const model = learnerRef.current;
      if (!current || !model) return;

      setSavingSettings(true);
      try {
        const updated: LearnerModel = { ...model, ...values };
        await saveLearnerModel(current.uid, updated);
        setLearnerState(updated);
        setSettingsOpen(false);
      } catch (err) {
        console.error('Could not save settings', err);
      } finally {
        setSavingSettings(false);
      }
    },
    [setLearnerState],
  );

  if (!authReady) {
    return (
      <div className="flex h-screen bg-[#FFF9E6] items-center justify-center">
        <Loader2 className="size-8 text-indigo-400 animate-spin" />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex h-screen bg-[#FFF9E6] items-center justify-center font-sans p-4">
        <div className="bg-white p-12 rounded-3xl shadow-xl border-4 border-indigo-100 max-w-md w-full text-center space-y-6">
          <Volume2 className="size-16 mx-auto text-indigo-500" />
          <h1 className="text-3xl font-bold text-indigo-900 fredoka">English Tutor</h1>
          <p className="text-slate-500">
            Practise speaking English with Mohi. She listens, chats back, and remembers what you
            are working on.
          </p>
          <button
            onClick={() => void handleSignIn()}
            disabled={signingIn}
            className="w-full flex items-center justify-center gap-2 bg-indigo-600 text-white font-bold py-4 px-6 rounded-2xl hover:bg-indigo-700 transition shadow-md disabled:opacity-60"
          >
            {signingIn ? (
              <>
                <Loader2 size={20} className="animate-spin" />
                Signing in…
              </>
            ) : (
              <>
                <LogIn size={20} />
                Sign in with Google
              </>
            )}
          </button>

          {signInError && (
            <p className="text-sm font-medium text-red-700 bg-red-50 border border-red-200 rounded-2xl p-3 text-left">
              {signInError}
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-[#FFF9E6] p-4 sm:p-6 font-sans">
      <nav className="mb-5 flex justify-between items-center max-w-5xl mx-auto w-full gap-3">
        <div className="w-10 shrink-0" />
        <div className="flex gap-2 sm:gap-3">
          <TabButton
            active={activeTab === 'chat'}
            onClick={() => setActiveTab('chat')}
            icon={<MessageSquare size={18} />}
            label="Practise"
          />
          <TabButton
            active={activeTab === 'history'}
            onClick={() => setActiveTab('history')}
            icon={<HistoryIcon size={18} />}
            label="Progress"
          />
          {isAdmin && (
            <TabButton
              active={activeTab === 'admin'}
              onClick={() => setActiveTab('admin')}
              icon={<LayoutDashboard size={18} />}
              label="Admin"
            />
          )}
        </div>
        <button
          onClick={logout}
          className="flex items-center justify-center size-10 rounded-full bg-white/50 text-indigo-900 hover:bg-white transition-all shadow-sm group shrink-0"
          title="Sign out"
        >
          <LogOut size={18} className="group-hover:-translate-x-0.5 transition-transform" />
        </button>
      </nav>

      {summaryError && (
        <div className="max-w-4xl mx-auto w-full mb-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-900">
          {summaryError}
        </div>
      )}

      {activeTab === 'chat' &&
        (learner ? (
          <TutorScreen
            learner={learner}
            getIdToken={getIdToken}
            onSessionStart={handleSessionStart}
            onTurn={handleTurn}
            onSessionEnd={handleSessionEnd}
            onOpenSettings={() => setSettingsOpen(true)}
            onLiveChange={setSessionActive}
            busy={evaluating}
          />
        ) : (
          <div className="flex-1 flex items-center justify-center">
            <Loader2 className="size-8 text-indigo-400 animate-spin" />
          </div>
        ))}

      {activeTab === 'history' && <History learner={learner} />}
      {activeTab === 'admin' && <AdminPanel />}

      {settingsOpen && learner && (
        <SettingsModal
          learner={learner}
          saving={savingSettings}
          sessionActive={sessionActive}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveSettings}
        />
      )}

      {evaluating && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-3xl p-8 shadow-2xl flex flex-col items-center gap-4 max-w-sm text-center">
            <Loader2 className="size-8 text-indigo-500 animate-spin" />
            <div>
              <p className="font-bold text-indigo-900 fredoka text-lg">Reviewing your English…</p>
              <p className="text-sm text-slate-500 mt-1">
                Working out what you did well and what to practise next.
              </p>
            </div>
          </div>
        </div>
      )}

      {summary && (
        <SessionSummary
          quick={summary.quick}
          deep={summary.deep}
          deepFailed={summary.deepFailed}
          metrics={summary.metrics}
          previousIndex={summary.previousIndex}
          onClose={() => setSummary(null)}
        />
      )}
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
}) {
  return (
    <button
      onClick={onClick}
      className={cn(
        'flex items-center gap-2 px-4 sm:px-6 py-2.5 rounded-full font-bold transition-all text-sm',
        active
          ? 'bg-indigo-600 text-white shadow-lg'
          : 'bg-white/50 text-indigo-900 border-2 border-transparent hover:border-indigo-200',
      )}
    >
      {icon}
      <span>{label}</span>
    </button>
  );
}
