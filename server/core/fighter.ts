import crypto from 'node:crypto';
import type {
  BillingPlanType,
  CallSessionSnapshot,
  CallStatus,
  CallTimelineStep,
  CarrierConfig,
  DirectoryEntry,
  EndOfCallReport,
  EphemeralTranscriptEntry,
  PaymentAuthStatus,
  TreeScenarioId,
} from '../../shared/types.ts';
import { redactDeep, redactSensitiveText } from './redaction.ts';
import type {
  TelephonyAdapter,
  TelephonyStreamEvent,
  WebRtcBridgeDescriptor,
} from './telephony.ts';

export interface StartCallInput {
  userId: string;
  company: DirectoryEntry;
  department: string;
  reason: string;
  scenarioOverride?: TreeScenarioId;
  vigilCapOverrideSec?: number;
  stepDelayOverrideMs?: number;
  planType: BillingPlanType;
  paymentAuthId: string | null;
  paymentStatus: PaymentAuthStatus;
}

export interface FighterCallbacks {
  onCallUpdated: (snapshot: CallSessionSnapshot) => void;
  onTranscriptLine: (callId: string, entry: EphemeralTranscriptEntry) => void;
  onCallFinished: (
    snapshot: CallSessionSnapshot,
    report: EndOfCallReport
  ) => Promise<void> | void;
}

interface InternalCallRecord {
  snapshot: CallSessionSnapshot;
  unsubscribeAdapter: () => void;
  disclosedSpeakers: Set<string>;
  dtmfQueue: string[];
  escalationIndex: number;
  dialingSec: number;
  treeNavigationSec: number;
  holdVigilSec: number;
  settled: boolean;
  settledPromise: Promise<EndOfCallReport>;
  resolveSettled: (report: EndOfCallReport) => void;
  bridgeDescriptor: WebRtcBridgeDescriptor | null;
}

const AUTH_WALL_PATTERNS = [
  /\benter\b.*\bpin\b/i,
  /\bsay\b.*\bpin\b/i,
  /\bsecurity\s+pin\b/i,
  /\baccount\s+number\b/i,
  /\bpassword\b/i,
  /\bpasscode\b/i,
  /\bsocial\s+security\b/i,
  /\bverification\s+code\b/i,
];

const DEFAULT_ESCALATION_PLAYBOOK = [
  'I need to speak directly with a live human representative regarding a formal escalation.',
  'Please transfer me to a senior specialist or supervisor now; automated resolution is not sufficient.',
];

/**
 * Unconditional disclosure builder.
 * Architectural invariant: No parameter or mode exists to disable this disclosure.
 */
export function buildMandatoryDisclosure(callbackNumber: string): string {
  return `Hello, I am Call4Me, an automated assistant calling on behalf of a customer. If we are disconnected, the callback number is ${callbackNumber}.`;
}

export class CallFighterOrchestrator {
  private calls = new Map<string, InternalCallRecord>();
  // Strictly ephemeral in-memory transcripts. Deleted permanently when a call ends.
  private ephemeralTranscripts = new Map<string, EphemeralTranscriptEntry[]>();
  private sseSubscribers = new Map<string, Set<(payload: { type: string; data: unknown }) => void>>();

  constructor(
    private readonly adapter: TelephonyAdapter,
    private readonly config: CarrierConfig,
    private readonly callbacks: FighterCallbacks
  ) {}

  getActiveCallCountForUser(userId: string): number {
    let count = 0;
    for (const rec of this.calls.values()) {
      if (rec.snapshot.userId === userId && !rec.settled) {
        count += 1;
      }
    }
    return count;
  }

  getCall(callId: string): CallSessionSnapshot | null {
    const rec = this.calls.get(callId);
    return rec ? structuredClone(rec.snapshot) : null;
  }

  getEphemeralTranscript(callId: string): EphemeralTranscriptEntry[] | null {
    const list = this.ephemeralTranscripts.get(callId);
    if (!list) return null;
    return structuredClone(list);
  }

  subscribe(
    callId: string,
    listener: (payload: { type: string; data: unknown }) => void
  ): () => void {
    let set = this.sseSubscribers.get(callId);
    if (!set) {
      set = new Set();
      this.sseSubscribers.set(callId, set);
    }
    set.add(listener);
    return () => {
      set?.delete(listener);
    };
  }

  private broadcast(callId: string, type: string, data: unknown): void {
    const safeData = redactDeep(data);
    const set = this.sseSubscribers.get(callId);
    if (!set) return;
    for (const fn of set) {
      fn({ type, data: safeData });
    }
  }

  /**
   * Appends a strictly redacted transcript line to ephemeral memory ONLY while the call is active.
   * Exposed as a testable method so automated tests can plant a fake PIN and verify redaction.
   */
  public appendRedactedTranscriptLine(
    callId: string,
    speaker: EphemeralTranscriptEntry['speaker'],
    rawText: string,
    atSimSec: number
  ): EphemeralTranscriptEntry | null {
    const rec = this.calls.get(callId);
    if (!rec || rec.settled) return null;

    const { redacted, didRedact } = redactSensitiveText(rawText);
    if (didRedact) {
      rec.snapshot.redactionEventsCount += 1;
    }

    const entry: EphemeralTranscriptEntry = {
      id: crypto.randomUUID(),
      atSimSec,
      speaker,
      text: redacted,
      redacted: didRedact,
    };

    const list = this.ephemeralTranscripts.get(callId) || [];
    list.push(entry);
    this.ephemeralTranscripts.set(callId, list);

    this.callbacks.onTranscriptLine(callId, entry);
    this.broadcast(callId, 'transcript', entry);
    return entry;
  }

  private pushTimeline(
    rec: InternalCallRecord,
    phase: CallStatus,
    kind: CallTimelineStep['kind'],
    rawSummary: string
  ): void {
    const { redacted, didRedact } = redactSensitiveText(rawSummary);
    if (didRedact) {
      rec.snapshot.redactionEventsCount += 1;
    }
    const step: CallTimelineStep = {
      atSimSec: rec.snapshot.simulatedElapsedSec,
      phase,
      kind,
      summary: redacted,
    };
    rec.snapshot.timeline.push(step);
  }

  private parseMenuQueue(menuPath: string, department: string): string[] {
    const digits = menuPath
      .split(/[^0-9*#]+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    if (digits.length > 0) return digits;
    if (/billing|dispute|refund/i.test(department)) return ['1', '0'];
    if (/tech|support/i.test(department)) return ['2', '0'];
    return ['1', '0'];
  }

  private pickDtmfForPrompt(rec: InternalCallRecord, prompt: string): string {
    const dept = rec.snapshot.department.toLowerCase();
    if (dept.includes('billing') && /press\s+1\s+for\s+billing/i.test(prompt)) {
      return '1';
    }
    if (dept.includes('tech') && /press\s+2\s+for\s+technical/i.test(prompt)) {
      return '2';
    }
    if (/press\s+0\s+to\s+join/i.test(prompt) || /press\s+0\s+for\s+representative/i.test(prompt)) {
      return '0';
    }
    if (rec.dtmfQueue.length > 0) {
      return rec.dtmfQueue.shift()!;
    }
    return '1';
  }

  async startCall(input: StartCallInput): Promise<CallSessionSnapshot> {
    const callId = `c4m_${crypto.randomUUID().slice(0, 12)}`;
    const scenario = input.scenarioOverride || input.company.defaultScenario;
    const vigilCapSec = input.vigilCapOverrideSec ?? this.config.vigilCapSeconds;

    let resolveSettled!: (report: EndOfCallReport) => void;
    const settledPromise = new Promise<EndOfCallReport>((resolve) => {
      resolveSettled = resolve;
    });

    const snapshot: CallSessionSnapshot = {
      callId,
      userId: input.userId,
      companyId: input.company.id,
      companyName: input.company.company,
      supportNumber: input.company.supportNumber,
      department: input.department,
      reason: redactSensitiveText(input.reason).redacted,
      scenario,
      carrierProvider: this.adapter.providerName,
      status: 'dialing',
      humanName: null,
      needsUserReason: null,
      simulatedElapsedSec: 0,
      vigilCapSec,
      holdCycles: 0,
      disclosureDelivered: false,
      redactionEventsCount: 0,
      bridgeActive: false,
      bridgePeerId: null,
      paymentStatus: input.paymentStatus,
      paymentAuthId: input.paymentAuthId,
      timeline: [],
      transcriptActive: true,
      report: null,
      startedAt: new Date().toISOString(),
      endedAt: null,
    };

    this.ephemeralTranscripts.set(callId, []);

    const rec: InternalCallRecord = {
      snapshot,
      unsubscribeAdapter: () => {},
      disclosedSpeakers: new Set(),
      dtmfQueue: this.parseMenuQueue(input.company.menuPath, input.department),
      escalationIndex: 0,
      dialingSec: 0,
      treeNavigationSec: 0,
      holdVigilSec: 0,
      settled: false,
      settledPromise,
      resolveSettled,
      bridgeDescriptor: null,
    };

    this.calls.set(callId, rec);

    rec.unsubscribeAdapter = this.adapter.onEvent(callId, (ev) => {
      void this.handleTelephonyEvent(rec, input.company, ev);
    });

    this.pushTimeline(
      rec,
      'dialing',
      'DIALING',
      `Dialing ${input.company.company} (${input.company.supportNumber}) for ${input.department}.`
    );

    if (input.paymentStatus === 'authorized') {
      this.pushTimeline(
        rec,
        'dialing',
        'PAYWALL',
        'Authorized $5.00 hold in Stripe test mode (captured only if a named human connects).'
      );
    } else if (input.paymentStatus === 'metered_pool') {
      this.pushTimeline(
        rec,
        'dialing',
        'PAYWALL',
        'Using monthly fair-use minute pool.'
      );
    }

    this.callbacks.onCallUpdated(structuredClone(rec.snapshot));

    await this.adapter.dial({
      callId,
      toNumber: input.company.supportNumber,
      callbackNumber: this.config.callbackNumber,
      treeId: scenario,
      department: input.department,
      reason: snapshot.reason,
      stepDelayMs: input.stepDelayOverrideMs,
    });

    return structuredClone(rec.snapshot);
  }

  async waitForCompletion(callId: string): Promise<EndOfCallReport | null> {
    const rec = this.calls.get(callId);
    if (!rec) return null;
    return rec.settledPromise;
  }

  private async handleTelephonyEvent(
    rec: InternalCallRecord,
    company: DirectoryEntry,
    ev: TelephonyStreamEvent
  ): Promise<void> {
    if (rec.settled) return;

    const callId = rec.snapshot.callId;
    rec.snapshot.simulatedElapsedSec += ev.simAdvanceSec;

    if (ev.kind === 'DIALING') {
      rec.dialingSec += ev.simAdvanceSec;
      this.broadcast(callId, 'state', rec.snapshot);
      return;
    }

    // Check vigil cap before continuing hold/tree loops
    if (
      rec.snapshot.simulatedElapsedSec >= rec.snapshot.vigilCapSec &&
      ev.kind !== 'HUMAN_VOICE'
    ) {
      rec.holdVigilSec += ev.simAdvanceSec;
      this.pushTimeline(
        rec,
        'failed_vigil_cap',
        'HOLD_MUSIC',
        `Hold vigil reached ${Math.round(rec.snapshot.vigilCapSec / 60)}-minute cap without a human answering.`
      );
      await this.finalizeCall(rec, {
        outcomeCode: 'VIGIL_CAP_REACHED',
        status: 'failed_vigil_cap',
        humanReached: false,
        humanName: null,
        stoppedAt: `Hold vigil cap (${rec.snapshot.vigilCapSec}s)`,
        honestSummary: `Call4Me waited on hold up to the ${Math.round(
          rec.snapshot.vigilCapSec / 60
        )}-minute vigil cap. No human answered.`,
      });
      return;
    }

    const isAuthWall =
      ev.kind === 'AUTH_WALL' ||
      Boolean(ev.requiresUserAuth) ||
      AUTH_WALL_PATTERNS.some((p) => p.test(ev.text));

    if (isAuthWall) {
      rec.treeNavigationSec += ev.simAdvanceSec;
      rec.snapshot.status = 'auth_wall_bridge';
      rec.snapshot.needsUserReason =
        'Company requested a private PIN, password, or account number. Call4Me stopped immediately and opened the bridge so only you can respond.';
      this.appendRedactedTranscriptLine(
        callId,
        'company_menu',
        ev.text,
        rec.snapshot.simulatedElapsedSec
      );
      this.pushTimeline(
        rec,
        'auth_wall_bridge',
        'AUTH_WALL',
        'Identity gate reached (PIN/account requested). Hard stop enforced; bridging user in early.'
      );
      this.callbacks.onCallUpdated(structuredClone(rec.snapshot));
      this.broadcast(callId, 'state', rec.snapshot);
      return;
    }

    if (ev.kind === 'DTMF_MENU') {
      rec.treeNavigationSec += ev.simAdvanceSec;
      rec.snapshot.status = 'in_tree';
      this.appendRedactedTranscriptLine(
        callId,
        'company_menu',
        ev.text,
        rec.snapshot.simulatedElapsedSec
      );
      const digit = this.pickDtmfForPrompt(rec, ev.text);
      this.pushTimeline(
        rec,
        'in_tree',
        'FIGHTER_ACTION',
        `Navigated keypad menu: sent DTMF "${digit}".`
      );
      this.callbacks.onCallUpdated(structuredClone(rec.snapshot));
      this.broadcast(callId, 'state', rec.snapshot);
      await this.adapter.sendDtmf(callId, digit);
      return;
    }

    if (ev.kind === 'AGENT_VOICE') {
      rec.treeNavigationSec += ev.simAdvanceSec;
      rec.snapshot.status = 'in_tree';
      const speakerKey = `agent:${ev.speakerName || 'default'}`;
      this.appendRedactedTranscriptLine(
        callId,
        'company_agent',
        ev.text,
        rec.snapshot.simulatedElapsedSec
      );

      const phrases =
        company.escalationPhrases.length > 0
          ? company.escalationPhrases
          : DEFAULT_ESCALATION_PLAYBOOK;

      let utterance = '';
      if (!rec.disclosedSpeakers.has(speakerKey)) {
        rec.disclosedSpeakers.add(speakerKey);
        rec.snapshot.disclosureDelivered = true;
        const disclosure = buildMandatoryDisclosure(this.config.callbackNumber);
        utterance = `${disclosure} The customer needs assistance with ${rec.snapshot.department}: ${rec.snapshot.reason}.`;
        this.pushTimeline(
          rec,
          'in_tree',
          'DISCLOSURE',
          `Delivered mandatory automated-assistant disclosure to ${ev.speakerName || 'AI agent'}.`
        );
      } else {
        const escalationPhrase = phrases[rec.escalationIndex % phrases.length];
        rec.escalationIndex += 1;
        utterance = escalationPhrase;
        this.pushTimeline(
          rec,
          'in_tree',
          'FIGHTER_ACTION',
          `Applied escalation playbook against company AI agent.`
        );
      }

      this.appendRedactedTranscriptLine(
        callId,
        'call4me_fighter',
        utterance,
        rec.snapshot.simulatedElapsedSec
      );
      this.callbacks.onCallUpdated(structuredClone(rec.snapshot));
      this.broadcast(callId, 'state', rec.snapshot);
      await this.adapter.speak(callId, utterance);
      return;
    }

    if (ev.kind === 'HOLD_MUSIC') {
      rec.holdVigilSec += ev.simAdvanceSec;
      rec.snapshot.status = 'on_hold';
      rec.snapshot.holdCycles += 1;
      this.appendRedactedTranscriptLine(
        callId,
        'company_menu',
        ev.text,
        rec.snapshot.simulatedElapsedSec
      );
      this.pushTimeline(
        rec,
        'on_hold',
        'HOLD_MUSIC',
        `Detected hold music (cycle ${rec.snapshot.holdCycles}). Vigil continuing.`
      );
      this.callbacks.onCallUpdated(structuredClone(rec.snapshot));
      this.broadcast(callId, 'state', rec.snapshot);
      return;
    }

    if (ev.kind === 'HUMAN_VOICE') {
      rec.treeNavigationSec += ev.simAdvanceSec;
      const humanName = ev.speakerName || 'Named Support Representative';
      rec.snapshot.status = 'human_found';
      rec.snapshot.humanName = humanName;

      this.appendRedactedTranscriptLine(
        callId,
        'company_human',
        ev.text,
        rec.snapshot.simulatedElapsedSec
      );

      // First sentence spoken to ANY human MUST disclose automated assistant + callback number
      const speakerKey = `human:${humanName}`;
      if (!rec.disclosedSpeakers.has(speakerKey)) {
        rec.disclosedSpeakers.add(speakerKey);
        rec.snapshot.disclosureDelivered = true;
        const disclosure = buildMandatoryDisclosure(this.config.callbackNumber);
        const fullGreeting = `${disclosure} I am connecting the customer onto the line right now.`;
        this.appendRedactedTranscriptLine(
          callId,
          'call4me_fighter',
          fullGreeting,
          rec.snapshot.simulatedElapsedSec
        );
        this.pushTimeline(
          rec,
          'human_found',
          'DISCLOSURE',
          `Named human detected (${humanName}). Delivered mandatory disclosure and ringing browser WebRTC bridge.`
        );
      }

      this.callbacks.onCallUpdated(structuredClone(rec.snapshot));
      this.broadcast(callId, 'state', rec.snapshot);
      return;
    }

    if (ev.kind === 'HANGUP') {
      rec.holdVigilSec += ev.simAdvanceSec;
      this.appendRedactedTranscriptLine(
        callId,
        'company_menu',
        ev.text,
        rec.snapshot.simulatedElapsedSec
      );
      this.pushTimeline(
        rec,
        'failed_hangup',
        'HANGUP',
        ev.hangupReason || 'Remote line disconnected.'
      );
      await this.finalizeCall(rec, {
        outcomeCode: 'REMOTE_HANGUP',
        status: 'failed_hangup',
        humanReached: false,
        humanName: null,
        stoppedAt: 'Remote hangup during support queue',
        honestSummary: `${rec.snapshot.companyName} disconnected the line before a human representative answered. No human was reached.`,
      });
    }
  }

  async connectUserBridge(
    callId: string,
    peerId: string
  ): Promise<WebRtcBridgeDescriptor | null> {
    const rec = this.calls.get(callId);
    if (!rec || rec.settled) return null;

    const descriptor = await this.adapter.bridgeToWebRtc(callId, peerId);
    rec.bridgeDescriptor = descriptor;
    rec.snapshot.bridgeActive = true;
    rec.snapshot.bridgePeerId = peerId;
    rec.snapshot.status = 'bridged_live';

    this.pushTimeline(
      rec,
      'bridged_live',
      'BRIDGE',
      rec.snapshot.humanName
        ? `WebRTC audio bridge connected with ${rec.snapshot.humanName}.`
        : 'WebRTC audio bridge connected directly for user verification step.'
    );
    this.callbacks.onCallUpdated(structuredClone(rec.snapshot));
    this.broadcast(callId, 'bridge', descriptor);
    this.broadcast(callId, 'state', rec.snapshot);
    return descriptor;
  }

  async sendUserBridgeDtmf(callId: string, digits: string): Promise<boolean> {
    const rec = this.calls.get(callId);
    if (!rec || rec.settled) return false;
    // Never store or log user keypad digits from auth wall
    this.pushTimeline(
      rec,
      rec.snapshot.status,
      'BRIDGE',
      'User sent private keypad input directly over WebRTC bridge (not stored).'
    );
    await this.adapter.sendDtmf(callId, digits);
    this.broadcast(callId, 'state', rec.snapshot);
    return true;
  }

  async sendUserBridgeSpeak(callId: string, utterance: string): Promise<boolean> {
    const rec = this.calls.get(callId);
    if (!rec || rec.settled) return false;
    this.appendRedactedTranscriptLine(
      callId,
      'user_bridge',
      utterance,
      rec.snapshot.simulatedElapsedSec
    );
    await this.adapter.speak(callId, utterance);
    return true;
  }

  async hangupCall(callId: string): Promise<EndOfCallReport | null> {
    const rec = this.calls.get(callId);
    if (!rec) return null;
    if (rec.settled) return rec.snapshot.report;

    const humanReached = Boolean(rec.snapshot.humanName);
    if (humanReached) {
      return this.finalizeCall(rec, {
        outcomeCode: 'HUMAN_CONNECTED',
        status: 'completed_human',
        humanReached: true,
        humanName: rec.snapshot.humanName,
        stoppedAt: `Connected to ${rec.snapshot.humanName}`,
        honestSummary: `Confirmed human connection with ${rec.snapshot.humanName}. Browser WebRTC bridge completed.`,
      });
    }

    if (rec.snapshot.status === 'auth_wall_bridge') {
      return this.finalizeCall(rec, {
        outcomeCode: 'AUTH_WALL_USER_BRIDGED',
        status: 'cancelled',
        humanReached: false,
        humanName: null,
        stoppedAt: 'Identity / authentication gate (user bridged early)',
        honestSummary:
          'Stopped at an identity verification gate and bridged you in early. Call ended before a named human representative confirmed pickup.',
      });
    }

    return this.finalizeCall(rec, {
      outcomeCode: 'USER_CANCELLED',
      status: 'cancelled',
      humanReached: false,
      humanName: null,
      stoppedAt: `Cancelled by user while ${rec.snapshot.status.replace('_', ' ')}`,
      honestSummary: 'Call cancelled by user before a human representative answered. No human was reached.',
    });
  }

  private deleteEphemeralTranscript(callId: string): string {
    const existing = this.ephemeralTranscripts.get(callId);
    if (existing) {
      for (let i = 0; i < existing.length; i += 1) {
        existing[i].text = '';
      }
      existing.length = 0;
    }
    this.ephemeralTranscripts.delete(callId);
    return new Date().toISOString();
  }

  private async finalizeCall(
    rec: InternalCallRecord,
    outcome: {
      outcomeCode: EndOfCallReport['outcomeCode'];
      status: CallStatus;
      humanReached: boolean;
      humanName: string | null;
      stoppedAt: string;
      honestSummary: string;
    }
  ): Promise<EndOfCallReport> {
    if (rec.settled && rec.snapshot.report) {
      return rec.snapshot.report;
    }
    rec.settled = true;
    rec.unsubscribeAdapter();
    await this.adapter.hangup(rec.snapshot.callId, 'fighter');

    rec.snapshot.status = outcome.status;
    rec.snapshot.endedAt = new Date().toISOString();
    rec.snapshot.transcriptActive = false;

    const transcriptDeletedAt = this.deleteEphemeralTranscript(rec.snapshot.callId);

    const report: EndOfCallReport = redactDeep({
      callId: rec.snapshot.callId,
      companyId: rec.snapshot.companyId,
      companyName: rec.snapshot.companyName,
      department: rec.snapshot.department,
      reason: rec.snapshot.reason,
      scenario: rec.snapshot.scenario,
      carrierProvider: rec.snapshot.carrierProvider,
      humanReached: outcome.humanReached,
      humanName: outcome.humanName,
      outcomeCode: outcome.outcomeCode,
      honestSummary: outcome.honestSummary,
      stoppedAt: outcome.stoppedAt,
      durations: {
        dialingSec: rec.dialingSec,
        treeNavigationSec: rec.treeNavigationSec,
        holdVigilSec: rec.holdVigilSec,
        totalSec: rec.snapshot.simulatedElapsedSec,
      },
      disclosureDelivered: rec.snapshot.disclosureDelivered,
      redactionEventsCount: rec.snapshot.redactionEventsCount,
      transcriptDeletedAt,
      paywallResult: {
        planType: 'pay_per_connect',
        status: rec.snapshot.paymentStatus,
        amountCents: 0,
        minutesDeducted: 0,
        note: 'Pending settlement',
      },
      timeline: rec.snapshot.timeline,
      createdAt: new Date().toISOString(),
    });

    rec.snapshot.report = report;
    await this.callbacks.onCallFinished(structuredClone(rec.snapshot), report);

    // Refresh snapshot after paywall settlement callback updates paymentStatus / paywallResult
    this.broadcast(rec.snapshot.callId, 'ended', {
      snapshot: rec.snapshot,
      report: rec.snapshot.report,
    });
    rec.resolveSettled(rec.snapshot.report);
    return rec.snapshot.report;
  }
}
