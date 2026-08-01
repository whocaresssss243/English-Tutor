import React, { useState, useEffect } from 'react';
import { Calendar as CalendarIcon, Brain, TrendingUp, Trophy, ChevronLeft, ChevronRight, MessageSquare } from 'lucide-react';
import { 
  format, 
  parseISO, 
  startOfMonth, 
  endOfMonth, 
  startOfWeek, 
  endOfWeek, 
  eachDayOfInterval,
  isSameMonth,
  isSameDay,
  addMonths,
  subMonths
} from 'date-fns';
import { cn } from './lib/utils';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import { collection, query, where, orderBy, getDocs, onSnapshot } from 'firebase/firestore';

interface Session {
  id: string;
  day: string;
  score: number | null;
  metrics?: { grammar: number; vocabulary: number; fluency: number } | null;
  analysis?: { primary_mistake: string; corrected_response: string; encouraging_feedback: string } | null;
  feedback: string | null;
  createdAt: number;
  messages: { role: string; content: string; createdAt: number }[];
}

function SessionCard({ session, index }: { session: Session; index: number }) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="bg-white rounded-[24px] border border-slate-100 shadow-sm overflow-hidden transition-all hover:shadow-md cursor-pointer" onClick={() => setExpanded(!expanded)}>
      {/* Session Header */}
      <div className="p-4 bg-white flex flex-col gap-3">
         <div className="flex flex-row items-center justify-between">
           <div className="flex items-center gap-3">
             <div className="size-8 bg-indigo-50 rounded-xl flex items-center justify-center">
               <span className="font-bold text-indigo-600 text-sm">#{index + 1}</span>
             </div>
             <span className="text-xs font-bold text-slate-400">{format(new Date(session.createdAt), 'h:mm a')}</span>
           </div>
           
           {session.score !== null ? (
             session.score === -1 ? (
                <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-1.5 rounded-full border border-slate-200">
                  <span className="font-bold text-slate-500 text-xs text-center leading-tight">Not<br/>Evaluated</span>
                </div>
             ) : (
               <div className="flex items-center gap-1.5 bg-slate-50 px-3 py-1.5 rounded-full border border-slate-100">
                 <Trophy className={cn("size-4", session.score >= 80 ? "text-emerald-500" : session.score >= 60 ? "text-yellow-500" : "text-red-500")} />
                 <span className="font-bold text-slate-700">{session.score}%</span>
               </div>
             )
           ) : (
             <span className="text-[10px] font-bold text-slate-400 animate-pulse bg-slate-100 px-2 py-1 rounded-full uppercase tracking-wider">Evaluating...</span>
           )}
         </div>

         {/* AI Feedback (Always Visible) */}
         {session.feedback && (
           <div className="bg-indigo-50/40 p-3 rounded-2xl border border-indigo-50/50">
             <p className="text-[10px] font-bold text-indigo-400 uppercase tracking-widest mb-1.5 flex items-center gap-1">
               <Brain size={12}/> Feedback
             </p>
             <p className="text-sm font-medium text-slate-700 leading-snug">{session.feedback}</p>
           </div>
         )}
      </div>

      {expanded && (
        <div className="border-t border-slate-100 bg-slate-50/30" onClick={(e) => e.stopPropagation()}>
          {/* Analysis Details */}
          {session.analysis?.primary_mistake && (
             <div className="p-4 bg-white border-b border-slate-100">
                <div className="bg-red-50/50 p-3 rounded-xl border border-red-100/50 mb-2">
                  <span className="text-[10px] font-bold text-red-500 uppercase tracking-wider flex items-center gap-1 mb-1">Mistake</span>
                  <p className="text-xs text-slate-600 font-medium line-through decoration-red-200">{session.analysis.primary_mistake}</p>
                </div>
                <div className="bg-emerald-50/50 p-3 rounded-xl border border-emerald-100/50">
                  <span className="text-[10px] font-bold text-emerald-600 uppercase tracking-wider flex items-center gap-1 mb-1">Better</span>
                  <p className="text-xs font-bold text-slate-800">{session.analysis.corrected_response}</p>
                </div>
             </div>
          )}

          {/* Metrics Breakdown */}
          {session.metrics && (
            <div className="p-4 border-b border-slate-100 bg-white grid grid-cols-3 gap-2">
               <div className="bg-slate-50 flex flex-col items-center justify-center p-3 rounded-2xl">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Grammar</p>
                  <p className={cn("font-bold text-lg leading-none", session.metrics.grammar >= 80 ? "text-emerald-500" : "text-amber-500")}>{session.metrics.grammar}</p>
               </div>
               <div className="bg-slate-50 flex flex-col items-center justify-center p-3 rounded-2xl">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Vocab</p>
                  <p className={cn("font-bold text-lg leading-none", session.metrics.vocabulary >= 80 ? "text-emerald-500" : "text-amber-500")}>{session.metrics.vocabulary}</p>
               </div>
               <div className="bg-slate-50 flex flex-col items-center justify-center p-3 rounded-2xl">
                  <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider mb-1">Fluency</p>
                  <p className={cn("font-bold text-lg leading-none", session.metrics.fluency >= 80 ? "text-emerald-500" : "text-amber-500")}>{session.metrics.fluency}</p>
               </div>
            </div>
          )}

          {/* Chat Transcript */}
          <div className="p-4 space-y-4 pb-8">
            {session.messages.length === 0 && (
              <p className="text-sm text-center text-slate-400 italic my-6">No words transcribed.</p>
            )}
            {session.messages.map((msg, j) => (
              <div key={j} className={cn("flex flex-col max-w-[90%]", msg.role === 'user' ? "items-end ml-auto" : "items-start mr-auto")}>
                 <span className="text-[10px] font-bold text-slate-400 mb-1 ml-1 uppercase tracking-wider">{msg.role === 'user' ? 'You' : 'Mohi'}</span>
                 <div className={cn(
                   "px-4 py-3 rounded-3xl text-sm leading-relaxed",
                   msg.role === 'user' 
                    ? "bg-indigo-600 text-white rounded-tr-sm shadow-sm" 
                    : "bg-white border border-slate-200 text-slate-700 rounded-tl-sm shadow-sm"
                 )}>
                   {msg.content}
                 </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function History() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [selectedDay, setSelectedDay] = useState<string>('');
  const [currentMonthDate, setCurrentMonthDate] = useState(new Date());
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!auth.currentUser) return;
    
    const q = query(
      collection(db, 'sessions'),
      where('userId', '==', auth.currentUser.uid)
    );

    const unsubscribe = onSnapshot(q, async (snapshot) => {
      try {
        const sessionPromises = snapshot.docs.map(async (d) => {
           const sessionData = d.data();
           
           // Fetch messages
           const messagesQ = query(collection(db, 'sessions', d.id, 'messages'), orderBy('createdAt', 'asc'));
           const messagesSnap = await getDocs(messagesQ);
           const messages = messagesSnap.docs.map(md => md.data() as any);
           
           return {
             id: d.id,
             day: sessionData.day,
             score: sessionData.score,
             metrics: sessionData.metrics,
             analysis: sessionData.analysis,
             feedback: sessionData.feedback,
             createdAt: sessionData.createdAt?.toMillis() || Date.now(),
             messages: messages.map(m => ({...m, createdAt: m.createdAt?.toMillis() || Date.now()}))
           } as Session;
        });
        
        let sessionsData = await Promise.all(sessionPromises);
        sessionsData.sort((a, b) => b.createdAt - a.createdAt);
        setSessions(sessionsData);
        if (sessionsData.length > 0 && !selectedDay) {
          const firstDay = sessionsData[0].day;
          setSelectedDay(firstDay);
          setCurrentMonthDate(parseISO(firstDay));
        }
        setLoading(false);
      } catch (err) {
        handleFirestoreError(err, OperationType.LIST, 'sessions');
      }
    }, (err) => {
      handleFirestoreError(err, OperationType.LIST, 'sessions');
    });

    return () => unsubscribe();
  }, []);

  const handlePrevMonth = () => setCurrentMonthDate(subMonths(currentMonthDate, 1));
  const handleNextMonth = () => setCurrentMonthDate(addMonths(currentMonthDate, 1));

  // Calendar logic
  const monthStart = startOfMonth(currentMonthDate);
  const monthEnd = endOfMonth(monthStart);
  const startDate = startOfWeek(monthStart);
  const endDate = endOfWeek(monthEnd);

  const calendarDays = eachDayOfInterval({
      start: startDate,
      end: endDate
  });

  const getDayAvg = (dateStr: string) => {
     const daySessions = sessions.filter(s => s.day === dateStr);
     if (daySessions.length === 0) return null;
     const scored = daySessions.filter(s => s.score !== null && s.score !== -1);
     if (scored.length === 0) return null;
     return Math.round(scored.reduce((acc, s) => acc + (s.score || 0), 0) / scored.length);
  };

  const getMonthAvg = () => {
     const monthSessions = sessions.filter(s => isSameMonth(parseISO(s.day), currentMonthDate));
     if (monthSessions.length === 0) return 0;
     const scored = monthSessions.filter(s => s.score !== null && s.score !== -1);
     if (scored.length === 0) return 0;
     return Math.round(scored.reduce((acc, s) => acc + (s.score || 0), 0) / scored.length);
  };

  const selectedSessions = sessions.filter(s => s.day === selectedDay);

  if (loading) return <div className="p-8 text-center flex-1 flex items-center justify-center"><p className="text-xl font-bold text-slate-400 animate-pulse">Loading history...</p></div>;

  return (
    <div className="flex flex-col h-[calc(100vh-100px)] bg-slate-50 overflow-y-auto w-full max-w-5xl mx-auto rounded-[40px] shadow-sm border border-slate-200">
      <header className="p-6 md:p-8 bg-white border-b border-slate-100 flex flex-col md:flex-row items-start md:items-center justify-between gap-4 sticky top-0 z-10 rounded-t-[40px]">
        <div className="flex items-center gap-3">
           <div className="p-3 bg-indigo-50 rounded-2xl">
             <CalendarIcon className="text-indigo-600 size-6" />
           </div>
           <div>
             <h2 className="text-2xl font-bold text-slate-800 fredoka leading-tight">Progress Calendar</h2>
             <p className="text-sm font-medium text-slate-500">Track your daily English scores</p>
           </div>
        </div>

        <div className="flex items-center gap-6 bg-slate-50 p-2 rounded-2xl border border-slate-100">
           <div className="px-4 border-r border-slate-200">
               <p className="text-xs font-bold text-slate-400 uppercase tracking-wider mb-1">Month Avg</p>
               <p className="text-xl font-bold text-indigo-600">{getMonthAvg()}%</p>
           </div>
           <div className="flex items-center gap-2 pr-2">
             <button onClick={handlePrevMonth} className="p-2 hover:bg-slate-200 rounded-xl transition text-slate-600"><ChevronLeft size={20}/></button>
             <span className="font-bold text-slate-800 w-32 text-center">{format(currentMonthDate, 'MMMM yyyy')}</span>
             <button onClick={handleNextMonth} className="p-2 hover:bg-slate-200 rounded-xl transition text-slate-600"><ChevronRight size={20}/></button>
           </div>
        </div>
      </header>

      <div className="flex-1 p-6 md:p-8 grid grid-cols-1 lg:grid-cols-12 gap-8">
        
        {/* Calendar Grid */}
        <div className="lg:col-span-7 xl:col-span-6 space-y-4">
           <div className="grid grid-cols-7 gap-2 text-center mb-2">
             {['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day => (
                <div key={day} className="text-xs font-bold text-slate-400 uppercase tracking-widest">{day}</div>
             ))}
           </div>
           <div className="grid grid-cols-7 gap-2">
             {calendarDays.map((day, idx) => {
               const dateStr = format(day, 'yyyy-MM-dd');
               const isSelected = selectedDay === dateStr;
               const isCurMonth = isSameMonth(day, currentMonthDate);
               const isToday = isSameDay(day, new Date());
               const avg = getDayAvg(dateStr);
               const hasSessions = sessions.some(s => s.day === dateStr);

               return (
                 <button 
                   key={idx}
                   onClick={() => setSelectedDay(dateStr)}
                   className={cn(
                     "aspect-square rounded-2xl flex flex-col items-center justify-center p-1 relative transition-all border-2",
                     !isCurMonth ? "opacity-30 pointer-events-none border-transparent" : "hover:border-indigo-200 hover:shadow-md cursor-pointer",
                     isSelected ? "border-indigo-600 bg-indigo-50 shadow-sm" : "border-transparent bg-white shadow-sm",
                     isToday && !isSelected && "border-slate-300"
                   )}
                 >
                   <span className={cn(
                     "text-sm font-bold", 
                     isSelected ? "text-indigo-900" : "text-slate-700",
                   )}>
                     {format(day, 'd')}
                   </span>
                   
                   {hasSessions && (
                     <div className="mt-1">
                        {avg !== null ? (
                          <div className={cn(
                            "px-2 py-0.5 rounded-full text-xs font-bold",
                            avg >= 80 ? "bg-emerald-100 text-emerald-700" : 
                            avg >= 60 ? "bg-yellow-100 text-yellow-700" : 
                            "bg-red-100 text-red-700"
                          )}>
                             {avg}%
                          </div>
                        ) : (
                          <div className="size-2 bg-slate-300 rounded-full mt-1.5 animate-pulse"></div>
                        )}
                     </div>
                   )}
                 </button>
               )
             })}
           </div>
        </div>

        {/* Selected Day Details */}
        <div className="lg:col-span-5 xl:col-span-6 bg-white rounded-[32px] border border-slate-100 shadow-sm overflow-hidden flex flex-col h-[600px]">
           {selectedDay ? (
             <>
               <div className="p-6 border-b border-slate-100 bg-slate-50 flex items-center justify-between shrink-0">
                  <h3 className="font-bold text-slate-800 text-lg">{format(parseISO(selectedDay), 'EEEE, MMMM d')}</h3>
                  <div className="bg-indigo-100 text-indigo-700 px-3 py-1 rounded-full text-sm font-bold">
                    {selectedSessions.length} Session{selectedSessions.length !== 1 && 's'}
                  </div>
               </div>

               <div className="flex-1 overflow-y-auto p-6 space-y-6">
                 {selectedSessions.length === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center text-slate-400 space-y-4">
                      <MessageSquare className="size-12 opacity-20" />
                      <p className="font-medium">No conversations on this day.</p>
                    </div>
                 ) : (
                    selectedSessions.map((session, i) => (
                      <SessionCard key={session.id} session={session} index={i} />
                    ))
                 )}
               </div>
             </>
           ) : (
             <div className="flex-1 flex items-center justify-center text-slate-400">
               <p className="font-medium bg-slate-50 px-6 py-3 rounded-full">Select a day to view history</p>
             </div>
           )}
        </div>
      </div>
    </div>
  );
}
