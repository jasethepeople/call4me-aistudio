import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  Search,
  ShieldAlert,
  Volume2,
  XCircle,
} from 'lucide-react';
import type {
  CallSessionSnapshot,
  DirectoryEntry,
  EndOfCallReport,
  EphemeralTranscriptEntry,
  PublicUser,
  TreeScenarioId,
} from '../../shared/types.ts';
import { api, streamCallEvents } from '../lib/api.ts';

interface DialerViewProps {
  user: PublicUser | null;
  directory: DirectoryEntry[];
  scenarios: Array<{ id: TreeScenarioId; label: string; description: string }>;
  selectedCompanyId: string;
  onSelectCompanyId: (id: string) => void;
  onRequireAuth: () => void;
  onUserUpdated: (user: PublicUser) => void;
  onCallCompleted: () => void;
}

function formatSimDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const rem = sec % 60;
  if (mins < 60) return `${mins}m ${rem}s`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hrs}h ${remMins}m`;
}

function playBrowserRingChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.06, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.28);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.3);
    });
  } catch {
    // Ignore autoplay restrictions safely
  }
}

export function DialerView({
  user,
  directory,
  scenarios,
  selectedCompanyId,
  onSelectCompanyId,
  onRequireAuth,
  onUserUpdated,
  onCallCompleted,
}: DialerViewProps) {
  const [search, setSearch] = useState('');
  const [department, setDepartment] = useState('');
  const [reason, setReason] = useState('Dispute a recent billing fee and request an adjustment');
  const [scenarioOverride, setScenarioOverride] = useState<'auto' | TreeScenarioId>('auto');

  const [activeCall, setActiveCall] = useState<CallSessionSnapshot | null>(null);
  const [transcript, setTranscript] = useState<EphemeralTranscriptEntry[]>([]);
  const [report, setReport] = useState<EndOfCallReport | null>(null);
  const [muted, setMuted] = useState(false);
  const [bridgeReply, setBridgeReply] = useState('');
  const [keypadInput, setKeypadInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);

  const streamCleanupRef = useRef<(() => void) | null>(null);
  const rungCallIdRef = useRef<string | null>(null);

  const selectedCompany = useMemo(() => {
    return directory.find((d) => d.id === selectedCompanyId) || directory[0] || null;
  }, [directory, selectedCompanyId]);

  useEffect(() => {
    if (selectedCompany && !selectedCompany.departments.includes(department)) {
      setDepartment(selectedCompany.departments[0] || 'Customer Support');
    }
  }, [selectedCompany, department]);

  useEffect(() => {
    return () => {
      streamCleanupRef.current?.();
    };
  }, []);

  const filteredCompanies = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return directory;
    return directory.filter(
      (c) =>
        c.company.toLowerCase().includes(q) ||
        c.category.toLowerCase().includes(q)
    );
  }, [directory, search]);

  const handleStartCall = async () => {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!selectedCompany) return;

    setError(null);
    setReport(null);
    setTranscript([]);
    setKeypadInput('');
    setStarting(true);
    rungCallIdRef.current = null;

    try {
      const { call } = await api.startCall({
        companyId: selectedCompany.id,
        department,
        reason,
        scenarioOverride: scenarioOverride === 'auto' ? undefined : scenarioOverride,
      });

      setActiveCall(call);
      streamCleanupRef.current?.();
      streamCleanupRef.current = streamCallEvents(call.callId, {
        onState: (snap) => {
          setActiveCall(snap);
          if (
            (snap.status === 'human_found' || snap.status === 'auth_wall_bridge') &&
            rungCallIdRef.current !== snap.callId
          ) {
            rungCallIdRef.current = snap.callId;
            playBrowserRingChime();
          }
        },
        onTranscript: (entry) => {
          setTranscript((prev) =>
            prev.some((p) => p.id === entry.id) ? prev : [...prev, entry]
          );
        },
        onEnded: ({ snapshot, report: finalReport }) => {
          setActiveCall(snapshot);
          setReport(finalReport);
          setTranscript([]); // Cleared at call end in client too
          onCallCompleted();
          api.me().then((res) => onUserUpdated(res.user)).catch(() => {});
        },
        onError: () => {},
      });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const handleAnswerBridge = async () => {
    if (!activeCall) return;
    try {
      const res = await api.connectBridge(activeCall.callId);
      setActiveCall(res.call);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const handleSendDigit = async (digit: string) => {
    if (!activeCall) return;
    setKeypadInput((prev) => `${prev}${digit}`);
    await api.sendBridgeDtmf(activeCall.callId, digit).catch(() => {});
  };

  const handleSendSpeak = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCall || !bridgeReply.trim()) return;
    const text = bridgeReply.trim();
    setBridgeReply('');
    await api.sendBridgeSpeak(activeCall.callId, text).catch(() => {});
  };

  const handleHangup = async () => {
    if (!activeCall) return;
    try {
      const res = await api.hangupCall(activeCall.callId);
      setReport(res.report);
      setTranscript([]);
      onUserUpdated(res.user);
      onCallCompleted();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const currentStageIndex = useMemo(() => {
    if (!activeCall) return -1;
    if (activeCall.status === 'dialing') return 0;
    if (activeCall.status === 'in_tree') return 1;
    if (activeCall.status === 'on_hold') return 2;
    return 3;
  }, [activeCall]);

  const isCallInProgress =
    activeCall !== null &&
    activeCall.report === null &&
    !['completed_human', 'failed_hangup', 'failed_vigil_cap', 'cancelled'].includes(
      activeCall.status
    );

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="mb-6 flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Skip the menu. Answer when a human picks up.
          </h1>
          <p className="text-sm text-slate-600 mt-1 max-w-2xl">
            Call4Me dials the simulated support line, presses menus, negotiates past automated bots, and waits on hold. Your browser rings only for a named human or a user-only identity check.
          </p>
        </div>
        <div className="text-xs text-slate-500 whitespace-nowrap">
          Simulated Staging Harness · Zero real calls
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left Column: Company + Department + Launcher */}
        <section className="lg:col-span-5 bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5">
          <div>
            <div className="flex items-center justify-between mb-2">
              <label htmlFor="company-search" className="text-xs font-semibold text-slate-700">
                1. Pick a company ({directory.length} support lines)
              </label>
              <span className="text-xs text-slate-500">
                {selectedCompany?.verified ? 'VERIFIED' : 'UNVERIFIED'}
              </span>
            </div>
            <div className="relative mb-2.5">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                id="company-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Chase, Delta, Verizon..."
                className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
              />
            </div>

            <div className="max-h-52 overflow-y-auto border border-slate-200 rounded-xl divide-y divide-slate-100">
              {filteredCompanies.map((item) => {
                const selected = selectedCompany?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onSelectCompanyId(item.id)}
                    className={`w-full min-h-[52px] px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors ${
                      selected ? 'bg-[#1D4ED8]/[0.06]' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-slate-900 truncate">
                        {item.company}
                      </div>
                      <div className="text-xs text-slate-500 truncate">
                        <span>{item.category}</span>
                        <span aria-hidden="true"> · </span>
                        <span className="font-mono">{item.supportNumber}</span>
                        <span aria-hidden="true"> · </span>
                        <span className={item.verified ? 'text-emerald-700 font-medium' : 'text-amber-700'}>
                          {item.verified ? 'VERIFIED' : 'UNVERIFIED'}
                        </span>
                      </div>
                    </div>
                    <span
                      className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                        selected ? 'bg-[#1D4ED8]' : 'bg-slate-200'
                      }`}
                    />
                  </button>
                );
              })}
              {filteredCompanies.length === 0 && (
                <div className="p-4 text-xs text-slate-500 text-center">
                  No matching companies in Shortcut Book.
                </div>
              )}
            </div>
          </div>

          {selectedCompany && (
            <>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-2">
                  2. Department & reason
                </label>
                <div className="flex flex-wrap gap-1.5 mb-3">
                  {selectedCompany.departments.map((dept) => (
                    <button
                      key={dept}
                      type="button"
                      onClick={() => setDepartment(dept)}
                      className={`min-h-[40px] px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors whitespace-nowrap ${
                        department === dept
                          ? 'bg-slate-900 text-white border-slate-900'
                          : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {dept}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="Briefly describe what you need..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                />
                <p className="text-[11px] text-slate-500 mt-1.5">
                  Privacy guard: never type PINs, passwords, or account numbers here.
                </p>
              </div>

              <div>
                <label htmlFor="scenario-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Simulated Phone Tree Scenario
                </label>
                <select
                  id="scenario-select"
                  value={scenarioOverride}
                  onChange={(e) =>
                    setScenarioOverride(e.target.value as 'auto' | TreeScenarioId)
                  }
                  className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25"
                >
                  <option value="auto">
                    Company Default ({selectedCompany.defaultScenario})
                  </option>
                  {scenarios.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label} ({s.id})
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
              {error}
            </div>
          )}

          <div className="pt-1">
            <button
              type="button"
              disabled={starting || !selectedCompany || isCallInProgress}
              onClick={handleStartCall}
              className="w-full min-h-[50px] px-5 py-3 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors active:scale-[0.99]"
            >
              <Phone className="w-4 h-4" />
              <span>
                {starting
                  ? 'Dialing simulated line...'
                  : isCallInProgress
                    ? 'Call in progress'
                    : user
                      ? 'Get me a human'
                      : 'Sign in & Get me a human'}
              </span>
            </button>
            <div className="mt-2.5 flex items-center justify-between text-xs text-slate-500">
              <span>
                {user?.planType === 'monthly_pool'
                  ? `Monthly pool: ${user.monthlyPoolMinutesRemaining}m left`
                  : '$5 hold authorized · $0 if no human connects'}
              </span>
              <span className="font-mono">Cap: 2h</span>
            </div>
          </div>
        </section>

        {/* Right Column: Live Call Vigil + WebRTC Bridge + Honest End-of-Call Report */}
        <section className="lg:col-span-7 space-y-5">
          {!activeCall ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8">
              <h2 className="text-lg font-bold text-slate-900">
                Ready for your next support call
              </h2>
              <p className="text-sm text-slate-600 mt-1.5 max-w-xl">
                Select a company and tap <span className="font-semibold text-slate-900">Get me a human</span>. You can test all five scripted trees (DTMF keypad, resisting AI bot, identity auth wall, infinite hold 2h cap, or remote hangup).
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mt-6 pt-6 border-t border-slate-100">
                <div>
                  <div className="text-xs font-semibold text-slate-900">Always Disclosed</div>
                  <p className="text-xs text-slate-500 mt-1">
                    First sentence to every agent or human states Call4Me is an automated assistant with a callback number.
                  </p>
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-900">Zero Recording</div>
                  <p className="text-xs text-slate-500 mt-1">
                    No audio recordings. Live redacted captions exist only in memory and are wiped at call end.
                  </p>
                </div>
                <div>
                  <div className="text-xs font-semibold text-slate-900">Auth-Wall Hard Stop</div>
                  <p className="text-xs text-slate-500 mt-1">
                    When a PIN or account number is requested, Call4Me stops and bridges you in directly.
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 space-y-5">
              {/* Call Top Summary */}
              <div className="flex flex-wrap items-start justify-between gap-4 pb-4 border-b border-slate-100">
                <div>
                  <div className="flex items-center gap-2">
                    {isCallInProgress && (
                      <span
                        className="w-2 h-2 rounded-full bg-emerald-600 animate-pulse"
                        aria-hidden="true"
                      />
                    )}
                    <h2 className="text-lg font-bold text-slate-900">
                      {activeCall.companyName}
                    </h2>
                  </div>
                  <div className="text-xs text-slate-500 mt-1">
                    <span>{activeCall.department}</span>
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono">{activeCall.scenario}</span>
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono tabular-nums">
                      Sim elapsed: {formatSimDuration(activeCall.simulatedElapsedSec)}
                    </span>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {isCallInProgress && (
                    <button
                      type="button"
                      onClick={handleHangup}
                      className="min-h-[44px] px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap transition-colors"
                    >
                      <PhoneOff className="w-4 h-4" />
                      <span>End Call</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 4-Stage Status Stepper */}
              <div className="grid grid-cols-4 gap-2">
                {['Dialing', 'In Tree', 'On Hold', 'Bridge Ready'].map((label, idx) => {
                  const done = currentStageIndex > idx || activeCall.status === 'completed_human';
                  const current = currentStageIndex === idx && isCallInProgress;
                  return (
                    <div
                      key={label}
                      className={`p-2.5 rounded-xl border text-center transition-colors ${
                        current
                          ? 'border-[#1D4ED8] bg-[#1D4ED8]/[0.05] text-[#1D4ED8]'
                          : done
                            ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                            : 'border-slate-200 bg-slate-50 text-slate-500'
                      }`}
                    >
                      <div className="text-xs font-semibold whitespace-nowrap truncate">
                        {label}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Ringing / WebRTC Bridge Alert Card */}
              {(activeCall.status === 'human_found' ||
                activeCall.status === 'auth_wall_bridge' ||
                activeCall.status === 'bridged_live') && (
                <div
                  className={`p-5 rounded-2xl border ${
                    activeCall.status === 'auth_wall_bridge'
                      ? 'border-amber-300 bg-amber-50/70'
                      : 'border-emerald-300 bg-emerald-50/70'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                        {activeCall.status === 'auth_wall_bridge' ? (
                          <ShieldAlert className="w-5 h-5 text-amber-700" />
                        ) : (
                          <Radio className="w-5 h-5 text-emerald-700" />
                        )}
                        <span>
                          {activeCall.status === 'auth_wall_bridge'
                            ? 'Action needed: Identity gate reached'
                            : activeCall.humanName
                              ? `Human on the line: ${activeCall.humanName}`
                              : 'WebRTC Audio Bridge Live'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700 mt-1">
                        {activeCall.needsUserReason ||
                          'Mandatory disclosure delivered. Answer the browser WebRTC bridge to speak directly.'}
                      </p>
                    </div>

                    {!activeCall.bridgeActive && (
                      <button
                        type="button"
                        onClick={handleAnswerBridge}
                        className="min-h-[48px] px-5 py-2.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap shrink-0 flex items-center justify-center gap-2 transition-colors"
                      >
                        <Volume2 className="w-4 h-4" />
                        <span>Answer WebRTC Bridge</span>
                      </button>
                    )}
                  </div>

                  {activeCall.bridgeActive && (
                    <div className="mt-4 pt-4 border-t border-slate-200/80 space-y-4">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="text-xs text-slate-700 font-mono">
                          <span>WebRTC Peer: {activeCall.bridgePeerId}</span>
                          <span aria-hidden="true"> · </span>
                          <span>Codec: Opus/48kHz</span>
                          <span aria-hidden="true"> · </span>
                          <span>
                            Paywall:{' '}
                            {activeCall.paymentStatus === 'captured'
                              ? '$5.00 captured'
                              : activeCall.paymentStatus}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setMuted((m) => !m)}
                          className="min-h-[40px] px-3.5 py-1.5 rounded-xl bg-white border border-slate-200 text-xs font-semibold text-slate-800 flex items-center gap-1.5"
                        >
                          {muted ? (
                            <>
                              <MicOff className="w-3.5 h-3.5 text-red-600" />
                              <span>Muted</span>
                            </>
                          ) : (
                            <>
                              <Mic className="w-3.5 h-3.5 text-emerald-700" />
                              <span>Mic Live</span>
                            </>
                          )}
                        </button>
                      </div>

                      {/* Private Auth-Wall Keypad */}
                      <div>
                        <div className="text-xs font-medium text-slate-700 mb-2">
                          Private DTMF Keypad (sent directly over bridge, never stored:{' '}
                          <span className="font-mono">{keypadInput ? '•'.repeat(keypadInput.length) : 'none'}</span>)
                        </div>
                        <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
                          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'].map(
                            (digit) => (
                              <button
                                key={digit}
                                type="button"
                                onClick={() => handleSendDigit(digit)}
                                className="min-h-[44px] rounded-xl bg-white border border-slate-200 hover:bg-slate-100 font-mono text-sm font-semibold text-slate-900 transition-colors"
                              >
                                {digit}
                              </button>
                            )
                          )}
                        </div>
                      </div>

                      <form onSubmit={handleSendSpeak} className="flex gap-2">
                        <input
                          type="text"
                          value={bridgeReply}
                          onChange={(e) => setBridgeReply(e.target.value)}
                          placeholder="Speak over WebRTC bridge (simulated text-to-voice)..."
                          className="flex-1 min-h-[44px] px-3.5 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25"
                        />
                        <button
                          type="submit"
                          className="min-h-[44px] px-4 rounded-xl bg-slate-900 text-white text-xs font-semibold whitespace-nowrap"
                        >
                          Send Voice
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              )}

              {/* Live Ephemeral Captions (only while call is active) */}
              {isCallInProgress && (
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="text-xs font-semibold text-slate-700">
                      Live Ephemeral Transcript (Redacted)
                    </h3>
                    <span className="text-[11px] text-slate-500">
                      Deleted permanently at call end
                    </span>
                  </div>
                  <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                    {transcript.length === 0 ? (
                      <div className="text-xs text-slate-500 py-2">
                        Listening for menu prompts and voice frames...
                      </div>
                    ) : (
                      transcript.map((line) => (
                        <div key={line.id} className="text-xs leading-relaxed">
                          <span className="font-mono text-slate-400 mr-2 tabular-nums">
                            +{line.atSimSec}s
                          </span>
                          <span className="font-semibold text-slate-800 mr-1.5">
                            {line.speaker === 'call4me_fighter'
                              ? 'Call4Me:'
                              : line.speaker === 'company_human'
                                ? 'Human:'
                                : line.speaker === 'company_agent'
                                  ? 'Company Bot:'
                                  : line.speaker === 'user_bridge'
                                    ? 'You:'
                                    : 'Line:'}
                          </span>
                          <span className="text-slate-700">{line.text}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}

              {/* Honest End-of-Call Report */}
              {report && (
                <div className="pt-2 space-y-4">
                  <div
                    className={`p-5 rounded-2xl border ${
                      report.humanReached
                        ? 'border-emerald-200 bg-emerald-50/50'
                        : 'border-slate-200 bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start gap-3">
                      {report.humanReached ? (
                        <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0 mt-0.5" />
                      ) : report.outcomeCode === 'AUTH_WALL_USER_BRIDGED' ? (
                        <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                      ) : (
                        <XCircle className="w-5 h-5 text-red-700 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0 flex-1">
                        <h3 className="text-base font-bold text-slate-900">
                          {report.humanReached
                            ? `Connected to ${report.humanName}`
                            : 'No human was reached'}
                        </h3>
                        <p className="text-sm text-slate-700 mt-1">
                          {report.honestSummary}
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-slate-200/70 text-xs">
                      <div>
                        <div className="text-slate-500">Stopped At</div>
                        <div className="font-semibold text-slate-900 mt-0.5">
                          {report.stoppedAt}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Sim Duration</div>
                        <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                          {formatSimDuration(report.durations.totalSec)} (hold{' '}
                          {formatSimDuration(report.durations.holdVigilSec)})
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Paywall</div>
                        <div className="font-semibold text-slate-900 mt-0.5">
                          {report.paywallResult.note}
                        </div>
                      </div>
                      <div>
                        <div className="text-slate-500">Privacy & Transcript</div>
                        <div className="font-semibold text-slate-900 mt-0.5">
                          Deleted · Disclosure {report.disclosureDelivered ? 'Yes' : 'No'}
                        </div>
                      </div>
                    </div>
                  </div>

                  <div>
                    <h4 className="text-xs font-semibold text-slate-700 mb-2">
                      Call Timeline (Redacted Summary)
                    </h4>
                    <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                      {report.timeline.map((step, i) => (
                        <div key={i} className="px-3.5 py-2.5 text-xs flex items-start gap-3">
                          <span className="font-mono text-slate-400 tabular-nums shrink-0">
                            +{step.atSimSec}s
                          </span>
                          <span className="font-semibold text-slate-700 shrink-0">
                            {step.kind}
                          </span>
                          <span className="text-slate-600">{step.summary}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
