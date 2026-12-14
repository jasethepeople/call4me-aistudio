import type {
  CarrierConfig,
  CarrierProvider,
  StreamFrameKind,
  TreeScenarioId,
} from '../../shared/types.ts';
import { getScriptedTree, type TreeContext } from '../harness/phoneTrees.ts';

export interface TelephonyStreamEvent {
  callId: string;
  kind: StreamFrameKind;
  speakerName?: string;
  text: string;
  simAdvanceSec: number;
  requiresUserAuth?: boolean;
  hangupReason?: string;
}

export interface WebRtcBridgeDescriptor {
  callId: string;
  peerId: string;
  iceState: 'connected';
  dtlsFingerprint: string;
  audioCodec: 'opus/48000';
  localSdpSummary: string;
  remoteSdpSummary: string;
  bridgedAt: string;
}

export interface DialParams {
  callId: string;
  toNumber: string;
  callbackNumber: string;
  treeId: TreeScenarioId;
  department: string;
  reason: string;
  stepDelayMs?: number;
}

export interface TelephonyAdapter {
  readonly providerName: CarrierProvider;
  dial(params: DialParams): Promise<void>;
  sendDtmf(callId: string, digits: string): Promise<void>;
  speak(callId: string, text: string): Promise<void>;
  bridgeToWebRtc(callId: string, peerId: string): Promise<WebRtcBridgeDescriptor>;
  hangup(callId: string, initiatedBy: 'fighter' | 'user' | 'cap'): Promise<void>;
  onEvent(callId: string, handler: (event: TelephonyStreamEvent) => void): () => void;
}

interface SimulatedCallState {
  params: DialParams;
  ctx: TreeContext;
  stepTimer: NodeJS.Timeout | null;
  closed: boolean;
}

/**
 * Simulated carrier adapter executing entirely against scripted local phone trees.
 * Zero real PSTN calls, zero external carrier keys.
 */
export class SimulatedCarrierAdapter implements TelephonyAdapter {
  public readonly providerName: CarrierProvider = 'simulated';
  private calls = new Map<string, SimulatedCallState>();
  private listeners = new Map<string, Set<(event: TelephonyStreamEvent) => void>>();
  private defaultDelayMs: number;

  constructor(defaultDelayMs = 420) {
    this.defaultDelayMs = defaultDelayMs;
  }

  onEvent(callId: string, handler: (event: TelephonyStreamEvent) => void): () => void {
    let set = this.listeners.get(callId);
    if (!set) {
      set = new Set();
      this.listeners.set(callId, set);
    }
    set.add(handler);
    return () => {
      set?.delete(handler);
    };
  }

  private emit(callId: string, event: TelephonyStreamEvent): void {
    const handlers = this.listeners.get(callId);
    if (!handlers) return;
    for (const h of handlers) {
      h(event);
    }
  }

  async dial(params: DialParams): Promise<void> {
    const tree = getScriptedTree(params.treeId);
    const state: SimulatedCallState = {
      params,
      ctx: {
        stepIndex: 0,
        resistanceCount: 0,
        holdIterations: 0,
        department: params.department,
        reason: params.reason,
        ended: false,
      },
      stepTimer: null,
      closed: false,
    };
    this.calls.set(params.callId, state);

    const delay = params.stepDelayMs ?? this.defaultDelayMs;

    this.emit(params.callId, {
      callId: params.callId,
      kind: 'DIALING',
      text: `Dialing ${params.toNumber} (simulated carrier)...`,
      simAdvanceSec: 4,
    });

    state.stepTimer = setTimeout(() => {
      if (state.closed) return;
      const firstFrame = tree.onConnected(state.ctx);
      this.emit(params.callId, {
        callId: params.callId,
        ...firstFrame,
      });
    }, delay);
  }

  async sendDtmf(callId: string, digits: string): Promise<void> {
    const state = this.calls.get(callId);
    if (!state || state.closed) return;

    const tree = getScriptedTree(state.params.treeId);
    const delay = state.params.stepDelayMs ?? this.defaultDelayMs;

    state.stepTimer = setTimeout(() => {
      if (state.closed) return;
      const next = tree.onDtmf(state.ctx, digits);
      if (next) {
        this.emit(callId, { callId, ...next });
        this.maybeScheduleHoldProgression(callId, state, next.kind);
      }
    }, delay);
  }

  async speak(callId: string, text: string): Promise<void> {
    const state = this.calls.get(callId);
    if (!state || state.closed) return;

    const tree = getScriptedTree(state.params.treeId);
    const delay = state.params.stepDelayMs ?? this.defaultDelayMs;

    state.stepTimer = setTimeout(() => {
      if (state.closed) return;
      const next = tree.onUtterance(state.ctx, text);
      if (next) {
        this.emit(callId, { callId, ...next });
        this.maybeScheduleHoldProgression(callId, state, next.kind);
      }
    }, delay);
  }

  private maybeScheduleHoldProgression(
    callId: string,
    state: SimulatedCallState,
    currentKind: StreamFrameKind
  ): void {
    if (currentKind !== 'HOLD_MUSIC' || state.closed) return;

    const tree = getScriptedTree(state.params.treeId);
    const delay = state.params.stepDelayMs ?? this.defaultDelayMs;

    state.stepTimer = setTimeout(() => {
      if (state.closed) return;
      const next = tree.onHoldTick(state.ctx);
      if (next) {
        this.emit(callId, { callId, ...next });
        if (next.kind === 'HOLD_MUSIC' && !state.closed) {
          this.maybeScheduleHoldProgression(callId, state, 'HOLD_MUSIC');
        }
      }
    }, delay);
  }

  async bridgeToWebRtc(callId: string, peerId: string): Promise<WebRtcBridgeDescriptor> {
    return {
      callId,
      peerId,
      iceState: 'connected',
      dtlsFingerprint: 'sha-256 4A:91:C2:7E:SIMULATED:CALL4ME',
      audioCodec: 'opus/48000',
      localSdpSummary: `v=0 o=call4me-browser 1 1 IN IP4 127.0.0.1 m=audio 9 UDP/TLS/RTP/SAVPF 111`,
      remoteSdpSummary: `v=0 o=sim-carrier-bridge 1 1 IN IP4 127.0.0.1 m=audio 9 UDP/TLS/RTP/SAVPF 111`,
      bridgedAt: new Date().toISOString(),
    };
  }

  async hangup(callId: string, _initiatedBy: 'fighter' | 'user' | 'cap'): Promise<void> {
    const state = this.calls.get(callId);
    if (state) {
      state.closed = true;
      if (state.stepTimer) {
        clearTimeout(state.stepTimer);
        state.stepTimer = null;
      }
      this.calls.delete(callId);
    }
    this.listeners.delete(callId);
  }
}

/**
 * Config-driven unimplemented live carrier placeholder proving config-only swapping.
 * Never activates unless CARRIER_PROVIDER is explicitly set away from 'simulated'.
 */
class ConfiguredExternalCarrierAdapter implements TelephonyAdapter {
  public readonly providerName: CarrierProvider;
  constructor(provider: Exclude<CarrierProvider, 'simulated'>) {
    this.providerName = provider;
  }
  async dial(): Promise<void> {
    throw new Error(
      `External carrier "${this.providerName}" is disabled in staging mode. Set CALL4ME_CARRIER=simulated.`
    );
  }
  async sendDtmf(): Promise<void> {
    throw new Error(`External carrier "${this.providerName}" is not wired in staging mode.`);
  }
  async speak(): Promise<void> {
    throw new Error(`External carrier "${this.providerName}" is not wired in staging mode.`);
  }
  async bridgeToWebRtc(): Promise<WebRtcBridgeDescriptor> {
    throw new Error(`External carrier "${this.providerName}" is not wired in staging mode.`);
  }
  async hangup(): Promise<void> {}
  onEvent(): () => void {
    return () => {};
  }
}

export function loadCarrierConfigFromEnv(): CarrierConfig {
  const rawProvider = (process.env.CALL4ME_CARRIER || 'simulated').toLowerCase();
  const provider: CarrierProvider =
    rawProvider === 'twilio' || rawProvider === 'telnyx' || rawProvider === 'vonage'
      ? rawProvider
      : 'simulated';

  const vigilCapSeconds = Number(process.env.CALL4ME_VIGIL_CAP_SEC || 7200);
  const simulatedStepDelayMs = Number(process.env.CALL4ME_SIM_STEP_DELAY_MS || 420);

  return {
    provider,
    callbackNumber: process.env.CALL4ME_CALLBACK_NUMBER || '+1-555-019-4820',
    vigilCapSeconds: Number.isFinite(vigilCapSeconds) && vigilCapSeconds > 0 ? vigilCapSeconds : 7200,
    simulatedStepDelayMs:
      Number.isFinite(simulatedStepDelayMs) && simulatedStepDelayMs >= 0
        ? simulatedStepDelayMs
        : 420,
  };
}

export function createTelephonyAdapter(config: CarrierConfig): TelephonyAdapter {
  if (config.provider === 'simulated') {
    return new SimulatedCarrierAdapter(config.simulatedStepDelayMs);
  }
  return new ConfiguredExternalCarrierAdapter(config.provider);
}
