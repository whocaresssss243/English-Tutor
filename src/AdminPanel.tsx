import React, { useState, useEffect } from 'react';
import { collection, query, getDocs, orderBy, onSnapshot, doc, updateDoc } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { Users, Clock, Trophy, BarChart3, ChevronRight, User as UserIcon, TrendingUp, Settings, X, Save } from 'lucide-react';
import { format, subDays, isAfter, isSameDay } from 'date-fns';
import { cn } from './lib/utils';
import { indexToCefr } from './pedagogy/cefr';

interface UserProfile {
  uid: string;
  email: string;
  displayName: string;
  photoURL: string;
  lastSeen: number;
  customInstructions?: string;
}

interface Session {
  id: string;
  userId: string;
  day: string;
  /** Renamed from `score`: it is a CEFR-anchored index, not a percentage. */
  proficiencyIndex: number | null;
  cefr?: string | null;
  durationSeconds?: number;
  createdAt: number;
}

export function AdminPanel() {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Fetch users
    const unsubUsers = onSnapshot(collection(db, 'users'), (snap) => {
      setUsers(snap.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile)));
    }, (err) => handleFirestoreError(err, OperationType.LIST, 'users'));

    // Fetch sessions
    const unsubSessions = onSnapshot(query(collection(db, 'sessions'), orderBy('createdAt', 'desc')), (snap) => {
      setSessions(snap.docs.map(doc => {
        const data = doc.data();
        return {
          id: doc.id,
          ...data,
          // Sessions written before the rename stored this as `score`. Without
          // the fallback every historical session counts as unscored and every
          // long-standing user's average collapses toward zero.
          proficiencyIndex: typeof data.proficiencyIndex === 'number'
            ? data.proficiencyIndex
            : (typeof data.score === 'number' ? data.score : null),
          createdAt: data.createdAt?.toMillis ? data.createdAt.toMillis() : (typeof data.createdAt === 'number' ? data.createdAt : Date.now())
        } as Session;
      }));
      setLoading(false);
    }, (err) => handleFirestoreError(err, OperationType.LIST, 'sessions'));

    return () => {
      unsubUsers();
      unsubSessions();
    };
  }, []);

  // Compute master user list: profiles + any unique userId from sessions
  const masterUsersList = React.useMemo(() => {
    const profilesMap = new Map<string, UserProfile>();
    users.forEach(u => profilesMap.set(u.uid, u));

    const sessionUserIds = new Set(sessions.map(s => s.userId));
    
    const combined = Array.from(sessionUserIds).map(uid => {
      const profile = profilesMap.get(uid);
      if (profile) return profile;
      return {
        uid,
        email: 'Unknown',
        displayName: `Ghost User (${uid.slice(0, 5)})`,
        photoURL: '',
        lastSeen: sessions.find(s => s.userId === uid)?.createdAt || 0
      } as UserProfile;
    });

    // Add users who have profiles but no sessions yet
    users.forEach(u => {
      if (!sessionUserIds.has(u.uid)) {
        combined.push(u);
      }
    });

    return combined.sort((a, b) => b.lastSeen - a.lastSeen);
  }, [users, sessions]);

  const getUserStats = (userId: string) => {
    const userSessions = sessions.filter(s => s.userId === userId);
    const scoredSessions = userSessions.filter(
      s => s.proficiencyIndex !== null && s.proficiencyIndex >= 0,
    );

    // Average level (all time)
    const avgScore = scoredSessions.length > 0
      ? Math.round(scoredSessions.reduce((acc, s) => acc + (s.proficiencyIndex || 0), 0) / scoredSessions.length)
      : 0;

    // Last 30 days
    const thirtyDaysAgo = subDays(new Date(), 30);
    const monthlySessions = scoredSessions.filter(s => isAfter(new Date(s.createdAt), thirtyDaysAgo));
    const monthlyAvg = monthlySessions.length > 0
      ? Math.round(monthlySessions.reduce((acc, s) => acc + (s.proficiencyIndex || 0), 0) / monthlySessions.length)
      : 0;

    // Daily average (average of day-averages)
    const sessionsByDay: {[key: string]: number[]} = {};
    scoredSessions.forEach(s => {
      if (!sessionsByDay[s.day]) sessionsByDay[s.day] = [];
      sessionsByDay[s.day].push(s.proficiencyIndex || 0);
    });
    const dayAvgs = Object.values(sessionsByDay).map(scores => scores.reduce((a, b) => a + b, 0) / scores.length);
    const dailyAvg = dayAvgs.length > 0 ? Math.round(dayAvgs.reduce((a, b) => a + b, 0) / dayAvgs.length) : 0;

    // Duration
    const sessionsWithDuration = userSessions.filter(s => s.durationSeconds !== undefined && s.durationSeconds > 0);
    const avgDuration = sessionsWithDuration.length > 0
      ? Math.round(sessionsWithDuration.reduce((acc, s) => acc + (s.durationSeconds || 0), 0) / sessionsWithDuration.length)
      : 0;

    return {
      totalSessions: userSessions.length,
      avgScore,
      monthlyAvg,
      dailyAvg,
      avgDuration,
      lastSession: userSessions[0] ? userSessions[0].createdAt : null
    };
  };

  if (loading) return <div className="p-8 text-center flex-1 flex items-center justify-center"><p className="text-xl font-bold text-slate-400 animate-pulse">Loading admin data...</p></div>;

  const globalScoredSessions = sessions.filter(
    s => s.proficiencyIndex !== null && s.proficiencyIndex >= 0,
  );
  const globalAvgScore = globalScoredSessions.length > 0
    ? Math.round(
        globalScoredSessions.reduce((a, b) => a + (b.proficiencyIndex || 0), 0) /
          globalScoredSessions.length,
      )
    : 0;

  return (
    <div className="flex flex-col h-[calc(100vh-100px)] bg-slate-50 overflow-y-auto w-full max-w-6xl mx-auto rounded-[40px] shadow-sm border border-slate-200">
      <header className="p-6 md:p-8 bg-white border-b border-slate-100 flex items-center justify-between sticky top-0 z-10 rounded-t-[40px]">
        <div className="flex items-center gap-3">
           <div className="p-3 bg-indigo-50 rounded-2xl">
              <BarChart3 className="text-indigo-600 size-6" />
           </div>
           <div>
              <h2 className="text-2xl font-bold text-slate-800 fredoka leading-tight">Admin Dashboard</h2>
              <p className="text-sm font-medium text-slate-500">Monitor user progress and system usage</p>
           </div>
        </div>
        <div className="bg-indigo-600 text-white px-4 py-2 rounded-2xl font-bold flex items-center gap-2">
           <Users size={18} />
           <span>{masterUsersList.length} Users</span>
        </div>
      </header>

      <div className="p-6 md:p-8 space-y-6">
         {/* Summary Cards */}
         <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <div className="bg-white p-6 rounded-[32px] border border-slate-100 shadow-sm flex items-center gap-4">
               <div className="bg-emerald-50 p-4 rounded-2xl">
                  <Trophy className="text-emerald-500 size-6" />
               </div>
               <div>
                  <p className="text-sm font-bold text-slate-400 uppercase tracking-wider">Avg Level</p>
                  <p className="text-2xl font-bold text-slate-800">
                    {indexToCefr(globalAvgScore)}{' '}
                    <span className="text-base text-slate-400 font-medium tabular-nums">
                      {globalAvgScore}/100
                    </span>
                  </p>
               </div>
            </div>
            <div className="bg-white p-6 rounded-[32px] border border-slate-100 shadow-sm flex items-center gap-4">
               <div className="bg-blue-50 p-4 rounded-2xl">
                  <Clock className="text-blue-500 size-6" />
               </div>
               <div>
                  <p className="text-sm font-bold text-slate-400 uppercase tracking-wider">Total Conversations</p>
                  <p className="text-2xl font-bold text-slate-800">{sessions.length}</p>
               </div>
            </div>
            <div className="bg-white p-6 rounded-[32px] border border-slate-100 shadow-sm flex items-center gap-4">
               <div className="bg-amber-50 p-4 rounded-2xl">
                  <TrendingUp className="text-amber-500 size-6" />
               </div>
               <div>
                  <p className="text-sm font-bold text-slate-400 uppercase tracking-wider">Users Active Today</p>
                  <p className="text-2xl font-bold text-slate-800">{masterUsersList.filter(u => u.lastSeen && isSameDay(new Date(u.lastSeen), new Date())).length}</p>
               </div>
            </div>
         </div>

         {/* User Table Header */}
         <div className="flex items-center justify-between px-4">
            <h3 className="text-lg font-bold text-slate-800 fredoka">User Performance</h3>
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest">{masterUsersList.length} tracked</p>
         </div>

         {/* User Table */}
         <div className="bg-white rounded-[32px] border border-slate-100 shadow-sm overflow-hidden">
            <div className="overflow-x-auto text-nowrap">
               <table className="w-full text-left border-collapse">
                  <thead>
                     <tr className="bg-slate-50">
                        <th className="p-4 pl-8 font-bold text-slate-500 text-xs uppercase tracking-wider">User</th>
                        <th className="p-4 font-bold text-slate-500 text-xs uppercase tracking-wider">Avg Day / Month</th>
                        <th className="p-4 font-bold text-slate-500 text-xs uppercase tracking-wider">Sessions</th>
                        <th className="p-4 font-bold text-slate-500 text-xs uppercase tracking-wider">Avg Duration</th>
                        <th className="p-4 font-bold text-slate-500 text-xs uppercase tracking-wider">Last Activity</th>
                        <th className="p-4"></th>
                     </tr>
                  </thead>
                  <tbody>
                     {masterUsersList.map(u => {
                        const stats = getUserStats(u.uid);
                        return (
                           <tr key={u.uid} className="border-t border-slate-50 hover:bg-slate-50/50 transition-colors">
                              <td className="p-4 pl-8">
                                 <div className="flex items-center gap-3">
                                    {u.photoURL ? (
                                       <img src={u.photoURL} alt={u.displayName} className="size-10 rounded-full border border-slate-200" referrerPolicy="no-referrer" />
                                    ) : (
                                       <div className="size-10 rounded-full bg-slate-100 flex items-center justify-center border border-slate-200">
                                          <UserIcon size={18} className="text-slate-400" />
                                       </div>
                                    )}
                                    <div className="max-w-[200px] overflow-hidden">
                                       <p className="font-bold text-slate-800 text-sm truncate">{u.displayName || 'Unknown User'}</p>
                                       <p className="text-xs text-slate-400 font-medium truncate">{u.email}</p>
                                    </div>
                                 </div>
                              </td>
                              <td className="p-4">
                                 <div className="flex flex-col">
                                    <span className={cn("text-sm font-bold", stats.dailyAvg >= 70 ? "text-emerald-600" : stats.dailyAvg >= 40 ? "text-amber-600" : "text-slate-700")}>
                                       {indexToCefr(stats.dailyAvg)} ({stats.dailyAvg}) / {indexToCefr(stats.monthlyAvg)} ({stats.monthlyAvg})
                                    </span>
                                    <span className="text-[10px] text-slate-400 font-bold uppercase">Daily / Monthly level</span>
                                 </div>
                              </td>
                              <td className="p-4">
                                 <div className="flex items-center gap-2">
                                    <span className="text-sm font-bold text-slate-700">{stats.totalSessions}</span>
                                    <span className="text-xs text-slate-400">sessions</span>
                                 </div>
                              </td>
                              <td className="p-4">
                                 <span className="text-sm font-bold text-slate-700">
                                    {stats.avgDuration > 60 
                                       ? `${Math.floor(stats.avgDuration / 60)}m ${stats.avgDuration % 60}s` 
                                       : `${stats.avgDuration}s`}
                                 </span>
                              </td>
                              <td className="p-4">
                                 <span className="text-xs font-medium text-slate-500">
                                    {stats.lastSession ? format(new Date(stats.lastSession), 'MMM d, h:mm a') : 'Never'}
                                 </span>
                              </td>
                              <td className="p-4 pr-8 text-right flex justify-end items-center">
                                 <button className="p-2 text-slate-400 hover:text-indigo-600 transition-colors">
                                    <ChevronRight size={20} />
                                 </button>
                              </td>
                           </tr>
                        );
                     })}
                  </tbody>
               </table>
            </div>
         </div>
      </div>
    </div>
  );
}
