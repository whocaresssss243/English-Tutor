import { useState, useRef, useEffect } from 'react';
import { Mic, Square, Loader2, Volume2, User, History as HistoryIcon, MessageSquare, LogIn, LogOut, LayoutDashboard, Settings, X, Save } from 'lucide-react';
import { cn } from './lib/utils';
import { startLiveSession, AudioStreamer, evaluateSession } from './services/live';
import { History } from './History';
import { AdminPanel } from './AdminPanel';
import { auth, loginWithGoogle, logout, handleFirestoreError, db, OperationType } from './firebase';
import { onAuthStateChanged, User as FirebaseUser } from 'firebase/auth';
import { collection, addDoc, serverTimestamp, doc, updateDoc, setDoc, getDoc } from 'firebase/firestore';

let audioContext: AudioContext | null = null;
let mediaStream: MediaStream | null = null;
let processor: ScriptProcessorNode | null = null;
let source: MediaStreamAudioSourceNode | null = null;
let recognition: any = null;

const SpeechRecognition = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

export default function App() {
  const [activeTab, setActiveTab] = useState<'chat' | 'history' | 'admin'>('chat');
  const [isConnected, setIsConnected] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isUserSpeaking, setIsUserSpeaking] = useState(false);
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [customInstructions, setCustomInstructions] = useState<string>('');
  const [isInstructionsModalOpen, setIsInstructionsModalOpen] = useState(false);
  const [editingInstructionsValue, setEditingInstructionsValue] = useState('');
  const [isSavingInstructions, setIsSavingInstructions] = useState(false);

  const handleSaveInstructions = async () => {
    if (!user) return;
    setIsSavingInstructions(true);
    try {
      await setDoc(doc(db, 'users', user.uid), {
        customInstructions: editingInstructionsValue
      }, { merge: true });
      setCustomInstructions(editingInstructionsValue);
      setIsInstructionsModalOpen(false);
    } catch (err: any) {
      console.error("Failed to save instructions", err);
    } finally {
      setIsSavingInstructions(false);
    }
  };
  
  const speakTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const userSpeakTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const sessionRef = useRef<any>(null);
  const streamerRef = useRef<AudioStreamer | null>(null);
  const currentSessionIdRef = useRef<string | null>(null);
  const sessionTranscriptRef = useRef<{role: string, content: string}[]>([]);

  const aiMessageBuffer = useRef<string>('');
  const aiMessageDebounce = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, async (currentUser) => {
      setUser(currentUser);
      if (currentUser) {
        // Load custom instructions FIRST to prevent local cache overwriting
        try {
          const userDoc = await getDoc(doc(db, 'users', currentUser.uid));
          if (userDoc.exists()) {
            setCustomInstructions(userDoc.data()?.customInstructions || '');
          }
        } catch (e) {
          console.error("Failed to load custom instructions", e);
        }

        // Sync user profile AFTER loading
        setDoc(doc(db, 'users', currentUser.uid), {
          email: currentUser.email,
          displayName: currentUser.displayName,
          photoURL: currentUser.photoURL,
          lastSeen: Date.now()
        }, { merge: true }).catch(console.error);

        // Check admin status
        if (currentUser.email === 'lland5021@gmail.com') {
          setIsAdmin(true);
        } else {
          const adminDoc = await getDoc(doc(db, 'admins', currentUser.uid));
          setIsAdmin(adminDoc.exists());
        }
      } else {
        setIsAdmin(false);
        setCustomInstructions('');
      }
    });
    return () => {
      unsubscribe();
      handleDisconnect();
    };
  }, []);

  const saveMessage = async (role: 'user' | 'model', content: string) => {
    if (!currentSessionIdRef.current || !content.trim() || !user) return;
    
    sessionTranscriptRef.current.push({ role, content: content.trim() });
    
    try {
      await addDoc(collection(db, 'sessions', currentSessionIdRef.current, 'messages'), {
        role,
        content: content.trim(),
        createdAt: serverTimestamp()
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, `sessions/${currentSessionIdRef.current}/messages`);
    }
  };

  const startAudioCapture = async (session: any) => {
    try {
      mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      audioContext = new AudioContext({ sampleRate: 16000 });
      source = audioContext.createMediaStreamSource(mediaStream);
      processor = audioContext.createScriptProcessor(4096, 1, 1);
      
      processor.onaudioprocess = (e) => {
        const inputData = e.inputBuffer.getChannelData(0);
        const pcm16 = new Int16Array(inputData.length);
        let hasAudio = false;
        for (let i = 0; i < inputData.length; i++) {
          pcm16[i] = Math.max(-1, Math.min(1, inputData[i])) * 0x7FFF;
          if (Math.abs(inputData[i]) > 0.05) hasAudio = true;
        }
        
        if (hasAudio) {
            setIsUserSpeaking(true);
            if (userSpeakTimeoutRef.current) clearTimeout(userSpeakTimeoutRef.current);
            userSpeakTimeoutRef.current = setTimeout(() => setIsUserSpeaking(false), 500);
        }

        const base64Data = btoa(String.fromCharCode(...new Uint8Array(pcm16.buffer)));
        
        session.sendRealtimeInput({
          audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
        });
      };
      
      source.connect(processor);
      processor.connect(audioContext.destination);

      if (SpeechRecognition) {
        recognition = new SpeechRecognition();
        recognition.continuous = true;
        recognition.interimResults = false;
        recognition.onresult = (event: any) => {
          for (let i = event.resultIndex; i < event.results.length; ++i) {
            if (event.results[i].isFinal) {
              const text = event.results[i][0].transcript;
              saveMessage('user', text);
            }
          }
        };
        try {
          recognition.start();
        } catch (e) {
          console.warn("SpeechRecognition failed to start", e);
        }
      }

    } catch (err) {
      console.error("Microphone access denied:", err);
      setIsConnected(false);
      setIsConnecting(false);
    }
  };

  const stopAudioCapture = () => {
      if (processor) {
          processor.disconnect();
          processor = null;
      }
      if (source) {
          source.disconnect();
          source = null;
      }
      if (audioContext) {
          audioContext.close();
          audioContext = null;
      }
      if (mediaStream) {
          mediaStream.getTracks().forEach(t => t.stop());
          mediaStream = null;
      }
      if (recognition) {
        recognition.stop();
        recognition = null;
      }
  };

  const handleConnect = async () => {
      if (!user) return;
      setIsConnecting(true);
      try {
          const customInstruction = customInstructions;

          const sessionDoc = await addDoc(collection(db, 'sessions'), {
             userId: user.uid,
             day: new Date().toISOString().split('T')[0],
             score: null,
             feedback: null,
             createdAt: serverTimestamp()
          });
          currentSessionIdRef.current = sessionDoc.id;
          sessionTranscriptRef.current = [];

          streamerRef.current = new AudioStreamer();
          aiMessageBuffer.current = '';
          
          await startLiveSession(
              (base64Audio) => {
                  setIsSpeaking(true);
                  if (speakTimeoutRef.current) clearTimeout(speakTimeoutRef.current);
                  speakTimeoutRef.current = setTimeout(() => setIsSpeaking(false), 800);

                  const binary = atob(base64Audio);
                  const buffer = new ArrayBuffer(binary.length);
                  const view = new Uint8Array(buffer);
                  for (let i = 0; i < binary.length; i++) {
                      view[i] = binary.charCodeAt(i);
                  }
                  const pcm16Data = new Int16Array(buffer);
                  streamerRef.current?.playPCM16(pcm16Data);
              },
              () => {
                  streamerRef.current?.stop();
                  streamerRef.current = new AudioStreamer();
                  setIsSpeaking(false);
              },
              (session) => {
                  sessionRef.current = session;
                  setIsConnected(true);
                  setIsConnecting(false);
                  startAudioCapture(session);
              },
              () => {
                  setIsConnected(false);
                  stopAudioCapture();
              },
              (err) => {
                  console.error(err);
                  setIsConnecting(false);
                  setIsConnected(false);
                  stopAudioCapture();
              },
              (aiText) => {
                aiMessageBuffer.current += aiText;
                if (aiMessageDebounce.current) clearTimeout(aiMessageDebounce.current);
                aiMessageDebounce.current = setTimeout(() => {
                   if (aiMessageBuffer.current) {
                      saveMessage('model', aiMessageBuffer.current);
                      aiMessageBuffer.current = '';
                   }
                }, 1500); // Save after AI finishes a block of speech
              },
              customInstruction
          );
      } catch (err) {
          console.error(err);
          setIsConnecting(false);
      }
  };

  const handleDisconnect = async () => {
      const endTime = Date.now();
      if (sessionRef.current) {
          stopAudioCapture();
      }
      sessionRef.current = null;
      setIsConnected(false);
      setIsSpeaking(false);
      streamerRef.current?.stop();
      streamerRef.current = null;

      // Trigger evaluation for the session
      if (currentSessionIdRef.current) {
        const sid = currentSessionIdRef.current;
        currentSessionIdRef.current = null;
        
        if (sessionTranscriptRef.current.length > 0) {
            const transcript = sessionTranscriptRef.current.map(m => `${m.role}: ${m.content}`).join('\n');
            const sessionStartDoc = await getDoc(doc(db, 'sessions', sid));
            const startTime = sessionStartDoc.data()?.createdAt?.toMillis() || Date.now();
            const durationSeconds = Math.round((endTime - startTime) / 1000);

            try {
              const evaluatePromise = evaluateSession(transcript);
              const timeoutPromise = new Promise<any>((_, reject) => setTimeout(() => reject(new Error("Evaluation timed out after 60 seconds.")), 60000));
              
              const data = await Promise.race([evaluatePromise, timeoutPromise]) as any;

              if (data.overall_score === -1) {
                 await updateDoc(doc(db, 'sessions', sid), {
                    score: -1,
                    metrics: null,
                    analysis: null,
                    durationSeconds,
                    feedback: "Session skipped (non-English or unable to determine)."
                 });
              } else if (data.overall_score !== undefined) {
                 await updateDoc(doc(db, 'sessions', sid), {
                    score: data.overall_score,
                    metrics: data.metrics || null,
                    analysis: data.analysis || null,
                    durationSeconds,
                    feedback: data.analysis?.encouraging_feedback || "Evaluation completed."
                 });
              } else {
                 console.error("Evaluate returned error", data);
                 await updateDoc(doc(db, 'sessions', sid), {
                    score: -1,
                    durationSeconds,
                    feedback: "Evaluation failed."
                 });
              }
            } catch (err: any) {
               console.error("Evaluate fetch failed", err);
               await updateDoc(doc(db, 'sessions', sid), {
                  score: -1,
                  durationSeconds,
                  feedback: err.message || "Evaluation failed"
               }).catch(console.error);
            }
        } else {
            // No transcript recorded
            await updateDoc(doc(db, 'sessions', sid), {
                 score: -1,
                 feedback: "No speech recognized during the session."
            }).catch(console.error);
        }
      }
  };

  if (!user) {
    return (
      <div className="flex h-screen bg-[#FFF9E6] items-center justify-center font-sans p-4">
        <div className="bg-white p-12 rounded-3xl shadow-xl border-4 border-indigo-100 max-w-md w-full text-center space-y-6">
           <Volume2 className="size-16 mx-auto text-indigo-500" />
           <h1 className="text-3xl font-bold text-indigo-900 fredoka">English Tutor</h1>
           <p className="text-slate-500">Sign in to start practicing your English and tracking your progress.</p>
           <button 
             onClick={loginWithGoogle}
             className="w-full flex items-center justify-center gap-2 bg-indigo-600 text-white font-bold py-4 px-6 rounded-2xl hover:bg-indigo-700 transition shadow-md"
           >
             <LogIn size={20} />
             Sign in with Google
           </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen bg-[#FFF9E6] p-4 sm:p-6 font-sans">
      
      {/* Top Nav */}
      <nav className="mb-6 flex justify-between items-center max-w-4xl max-w-5xl mx-auto w-full">
         <div className="w-10"></div> {/* Spacer */}
         <div className="flex gap-4">
           <button 
             onClick={() => setActiveTab('chat')}
             className={cn("flex items-center gap-2 px-6 py-3 rounded-full font-bold transition-all", activeTab === 'chat' ? "bg-indigo-600 text-white shadow-lg" : "bg-white/50 text-indigo-900 border-2 border-transparent hover:border-indigo-200")}
           >
             <MessageSquare size={20} />
             Tutor Mode
           </button>
           <button 
             onClick={() => {
               if (isConnected) handleDisconnect();
               setActiveTab('history');
             }}
             className={cn("flex items-center gap-2 px-6 py-3 rounded-full font-bold transition-all", activeTab === 'history' ? "bg-indigo-600 text-white shadow-lg" : "bg-white/50 text-indigo-900 border-2 border-transparent hover:border-indigo-200")}
           >
             <HistoryIcon size={20} />
             Scorecard
           </button>
           {isAdmin && (
             <button 
               onClick={() => {
                 if (isConnected) handleDisconnect();
                 setActiveTab('admin');
               }}
               className={cn("flex items-center gap-2 px-6 py-3 rounded-full font-bold transition-all", activeTab === 'admin' ? "bg-indigo-600 text-white shadow-lg" : "bg-white/50 text-indigo-900 border-2 border-transparent hover:border-indigo-200")}
             >
               <LayoutDashboard size={20} />
               Admin
             </button>
           )}
         </div>
         <button 
            onClick={logout}
            className="flex items-center justify-center size-10 rounded-full bg-white/50 text-indigo-900 hover:bg-white transition-all shadow-sm group"
            title="Sign out"
         >
            <LogOut size={18} className="group-hover:-translate-x-0.5 transition-transform" />
         </button>
      </nav>

      {activeTab === 'chat' ? (
        <main className="flex-1 w-full max-w-4xl mx-auto flex flex-col glass rounded-[40px] border-4 border-white shadow-xl overflow-hidden">
          <header className="p-4 border-b-2 border-white flex items-center justify-between bg-white/50 shrink-0">
            <div className="flex items-center gap-3">
              <div className={cn("w-3 h-3 rounded-full", isConnected ? "bg-green-500 animate-pulse" : "bg-red-400")}></div>
              <p className="font-bold text-indigo-900 fredoka text-lg">Talk with Mohi</p>
            </div>
            
            <button
              onClick={() => {
                setEditingInstructionsValue(customInstructions || '');
                setIsInstructionsModalOpen(true);
              }}
              className="flex items-center gap-1.5 px-4 py-2 hover:bg-white bg-white/50 border border-indigo-100 rounded-full text-xs font-bold text-indigo-950 transition-all hover:border-indigo-300 shadow-sm active:scale-95"
              title="Customize Conversation"
            >
              <Settings size={14} className="text-indigo-600" />
              <span>Customize Tutor Settings</span>
            </button>
          </header>

          <div className="flex-1 overflow-y-auto p-4 flex flex-col items-center justify-center gap-6 sm:gap-10 text-slate-800 min-h-0">
              <div className="flex items-center justify-center gap-12 sm:gap-16 relative w-full mb-2">
                  <div className="flex flex-col items-center gap-3 sm:gap-4">
                      <div className={cn(
                          "size-24 sm:size-32 rounded-full border-4 flex items-center justify-center transition-all duration-300 shrink-0",
                          isSpeaking ? "border-indigo-500 shadow-[0_0_40px_rgba(99,102,241,0.6)] bg-indigo-100" : "border-indigo-200 bg-white"
                      )}>
                          <Volume2 className={cn("size-10 sm:size-12", isSpeaking ? "text-indigo-600 animate-pulse" : "text-indigo-300")} />
                      </div>
                      <span className="fredoka font-bold text-indigo-900 text-lg sm:text-xl text-center">Mohi</span>
                  </div>

                  <div className="absolute left-1/2 top-12 sm:top-16 -translate-x-1/2 -translate-y-1/2 w-20 sm:w-32 h-1 flex items-center justify-center">
                     {isConnected ? (
                         <div className="w-full h-full bg-gradient-to-r from-indigo-500 via-emerald-400 to-emerald-500 animate-pulse rounded-full opacity-50"></div>
                     ) : (
                         <div className="w-full h-full bg-slate-200 rounded-full"></div>
                     )}
                  </div>

                  <div className="flex flex-col items-center gap-3 sm:gap-4">
                       <div className={cn(
                          "size-24 sm:size-32 rounded-full border-4 flex items-center justify-center transition-all duration-300 shrink-0",
                          isUserSpeaking ? "border-emerald-500 shadow-[0_0_40px_rgba(16,185,129,0.6)] bg-emerald-100" : "border-emerald-200 bg-white"
                      )}>
                          <User className={cn("size-10 sm:size-12", isUserSpeaking ? "text-emerald-600 animate-pulse" : "text-emerald-300")} />
                      </div>
                      <span className="fredoka font-bold text-emerald-900 text-lg sm:text-xl text-center">You</span>
                  </div>
              </div>

              <div className="text-center max-w-sm px-2">
                  {!isConnected ? (
                      <p className="text-slate-500 font-medium text-base sm:text-lg leading-relaxed">
                          Tap connect to start a live voice chat. Once connected, just start speaking naturally!
                          <br/><br/>
                          <span className="text-xs sm:text-sm opacity-60">(Make sure to allow microphone and use Chrome for speech transcription to work perfectly)</span>
                      </p>
                  ) : (
                      <p className="text-indigo-600 font-bold text-base sm:text-lg leading-relaxed animate-pulse">
                          Listening to your voice... Speak directly into your microphone.
                      </p>
                  )}
              </div>
          </div>

          <footer className="p-6 sm:p-8 bg-white/80 border-t-2 border-white shrink-0 flex flex-col items-center justify-center">
              {isConnected ? (
                   <button
                      onClick={handleDisconnect}
                      className="flex items-center justify-center gap-2 bg-red-500 text-white px-8 py-4 rounded-2xl font-bold hover:bg-red-600 active:scale-95 transition-all shadow-md group"
                   >
                      <Square size={20} className="fill-white" />
                      <span>END CONVERSATION</span>
                   </button>
              ) : (
                  <button
                      onClick={handleConnect}
                      disabled={isConnecting}
                      className="flex items-center justify-center gap-2 bg-indigo-600 text-white px-8 py-4 rounded-2xl font-bold hover:bg-indigo-700 active:scale-95 disabled:opacity-50 transition-all shadow-[0_8px_0_rgba(79,70,229,1)] hover:shadow-[0_4px_0_rgba(79,70,229,1)] hover:translate-y-1"
                  >
                      {isConnecting ? (
                          <>
                              <Loader2 className="animate-spin" size={24} />
                              <span>CONNECTING...</span>
                          </>
                      ) : (
                          <>
                              <Mic size={24} />
                              <span className="text-lg">START CONVERSATION</span>
                          </>
                      )}
                   </button>
              )}
          </footer>
        </main>
      ) : activeTab === 'history' ? (
        <History />
      ) : (
        <AdminPanel />
      )}

      {/* Edit Instructions Modal */}
      {isInstructionsModalOpen && (
         <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4 z-50">
            <div className="bg-white rounded-3xl w-full max-w-2xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border-4 border-indigo-50">
               <div className="flex items-center justify-between p-6 border-b border-slate-100 bg-indigo-50/20">
                  <div>
                     <h3 className="text-xl font-bold text-indigo-900 fredoka">Customize Your Tutor (Mohi)</h3>
                     <p className="text-sm font-medium text-slate-500">Tailor the topics, vocabulary, speed, or tone to your precise needs.</p>
                  </div>
                  <button onClick={() => setIsInstructionsModalOpen(false)} className="p-2 text-slate-400 hover:text-red-500 transition-colors bg-white rounded-full shadow-sm hover:bg-red-50">
                     <X size={20} />
                  </button>
               </div>
               
               <div className="p-6 flex-1 overflow-y-auto space-y-6">
                  {/* Presets */}
                  <div>
                     <p className="block text-xs font-bold text-indigo-950 uppercase tracking-wider mb-2">💡 Quick Start Presets (Click any to load)</p>
                     <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingInstructionsValue("")}
                          className={cn(
                            "px-3 py-1.5 rounded-xl text-xs font-bold transition-all border",
                            editingInstructionsValue === "" 
                              ? "bg-indigo-600 text-white border-transparent" 
                              : "bg-slate-50 text-slate-700 hover:bg-slate-100 border-slate-200"
                          )}
                        >
                           Default (Warm sister)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInstructionsValue(
                            `- **Accent/Tone:** Friendly older-sister style Indian tutor\n- **Speed:** Slow\n- **Target Student:** 14-year-old school student\n- **Topics:** Fun school subjects, science facts, good manners, daily stories, and creative hobbies.\n- **Grammar Reinforcement:** Heavy, keep words helpful and simple.`
                          )}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-pink-50 text-pink-700 hover:bg-pink-100 border border-pink-100 transition-all"
                        >
                           14yo Student (School/Fun)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInstructionsValue(
                            `- **Accent/Tone:** Professional, intelligent mentor, business demeanor\n- **Speed:** Normal conversational speed\n- **Target Student:** Chartered Accountant (CA) aspirant / Professional\n- **Topics:** Auditing rules, tax compliance, corporate accounting, career development, and financial market terms.\n- **Grammar Reinforcement:** Focus heavily on precise prepositions, advanced business language, and sentence structure.`
                          )}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-100 transition-all"
                        >
                           CA Aspirant (Finance/Business)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInstructionsValue(
                            `- **Accent/Tone:** Highly elegant, polite, and encouraging British posh accent\n- **Speed:** Slow-medium\n- **Target Student:** General learner wanting British colloquial practice\n- **Topics:** General lifestyle, tea culture, standard etiquette, reading books, and daily chat.\n- **Grammar Reinforcement:** Gentle spelling and phrasing feedback.`
                          )}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-50 text-amber-700 hover:bg-amber-100 border border-amber-100 transition-all"
                        >
                           British Posh (General Etiquette)
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingInstructionsValue(
                            `- **Accent/Tone:** Very gentle, slow, and encouraging beginner-level tutor\n- **Speed:** Extremely slow, long pauses between sentences\n- **Target Student:** Complete beginner\n- **Topics:** Everyday words, colors, food, greeting phrases, and weather.\n- **Grammar Reinforcement:** Highly basic corrections. Repeat back words to build confidence.`
                          )}
                          className="px-3 py-1.5 rounded-xl text-xs font-bold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-100 transition-all"
                        >
                           Slow/Simple (Beginner)
                        </button>
                     </div>
                  </div>

                  <div>
                     <label className="block text-xs font-bold text-indigo-950 uppercase tracking-wider mb-2">✍️ Custom System instructions</label>
                     <p className="text-xs text-slate-500 font-medium mb-3">
                        Write down the guidelines for Mohi. You can describe Mohi's voice accent, preferred speed, student's background (e.g. CA aspirant, child), and conversation topics. Let Mohi know how to guide you!
                     </p>
                     <textarea 
                        value={editingInstructionsValue}
                        onChange={(e) => setEditingInstructionsValue(e.target.value)}
                        className="w-full h-56 border border-slate-200 rounded-2xl p-4 text-sm text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 transition-all font-mono shadow-inner bg-slate-50/50"
                        placeholder="e.g.&#10;- **Accent:** Speak with British posh accent...&#10;- **Topics:** Discuss advanced finance topics suitable for a CA aspirant..."
                     />
                  </div>
               </div>

               <div className="p-6 border-t border-slate-100 bg-slate-50 flex justify-between items-center shrink-0">
                  <p className="text-xs text-slate-400 font-medium max-w-[280px]">
                     {isConnected && (
                        <span className="text-amber-600 font-semibold">⚠️ Note: Settings will apply on your next connection.</span>
                     )}
                  </p>
                  <div className="flex gap-3">
                     <button 
                        onClick={() => setIsInstructionsModalOpen(false)}
                        className="px-6 py-3 rounded-full font-bold text-slate-600 bg-white border border-slate-200 hover:bg-slate-50 transition-colors"
                     >
                        Cancel
                     </button>
                     <button 
                        onClick={handleSaveInstructions}
                        disabled={isSavingInstructions}
                        className="px-6 py-3 rounded-full font-bold text-white bg-indigo-600 hover:bg-indigo-700 transition-colors flex items-center gap-2 shadow-sm disabled:opacity-50"
                     >
                        {isSavingInstructions ? "Saving..." : <><Save size={18} /> Save Settings</>}
                     </button>
                  </div>
               </div>
            </div>
         </div>
      )}
    </div>
  );
}
