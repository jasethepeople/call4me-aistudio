export type CarrierProvider = 'simulated' | 'twilio' | 'telnyx' | 'vonage';

export type TreeScenarioId =
  | 'dtmf-tree'
  | 'voice-ai-tree'
  | 'auth-wall-tree'
  | 'infinite-hold-tree'
  | 'hangup-tree';

export type CallStatus =
  | 'dialing'
  | 'in_tree'
  | 'on_hold'
  | 'human_found'
  | 'auth_wall_bridge'
  | 'bridged_live'
  | 'completed_human'
  | 'failed_hangup'
  | 'failed_vigil_cap'
  | 'cancelled';

export type StreamFrameKind =
  | 'DIALING'
  | 'DTMF_MENU'
  | 'AGENT_VOICE'
  | 'HOLD_MUSIC'
  | 'AUTH_WALL'
  | 'HUMAN_VOICE'
  | 'HANGUP';

export type BillingPlanType = 'pay_per_connect' | 'monthly_pool';

export type PaymentAuthStatus =
  | 'none'
  | 'authorized'
  | 'captured'
  | 'voided'
  | 'metered_pool';

export interface CarrierConfig {
  provider: CarrierProvider;
  callbackNumber: string;
  vigilCapSeconds: number;
  simulatedStepDelayMs: number;
  providerOptions?: Record<string, string | number | boolean>;
}

export interface DirectoryEntry {
  id: string;
  company: string;
  category: string;
  supportNumber: string;
  departments: string[];
  menuPath: string;
  escalationPhrases: string[];
  defaultScenario: TreeScenarioId;
  verified: boolean;
  lastVerifiedAt: string | null;
  measuredCalls: number;
  humansReached: number;
  avgTimeToHumanSec: number | null;
  lastOutcome: string | null;
}

export interface CallTimelineStep {
  atSimSec: number;
  phase: CallStatus;
  kind: StreamFrameKind | 'FIGHTER_ACTION' | 'DISCLOSURE' | 'BRIDGE' | 'PAYWALL';
  summary: string;
}

export interface EphemeralTranscriptEntry {
  id: string;
  atSimSec: number;
  speaker: 'company_menu' | 'company_agent' | 'company_human' | 'call4me_fighter' | 'user_bridge';
  text: string;
  redacted: boolean;
}

export interface EndOfCallReport {
  callId: string;
  companyId: string;
  companyName: string;
  department: string;
  reason: string;
  scenario: TreeScenarioId;
  carrierProvider: CarrierProvider;
  humanReached: boolean;
  humanName: string | null;
  outcomeCode:
    | 'HUMAN_CONNECTED'
    | 'AUTH_WALL_USER_BRIDGED'
    | 'REMOTE_HANGUP'
    | 'VIGIL_CAP_REACHED'
    | 'USER_CANCELLED';
  honestSummary: string;
  stoppedAt: string;
  durations: {
    dialingSec: number;
    treeNavigationSec: number;
    holdVigilSec: number;
    totalSec: number;
  };
  disclosureDelivered: boolean;
  redactionEventsCount: number;
  transcriptDeletedAt: string;
  paywallResult: {
    planType: BillingPlanType;
    status: PaymentAuthStatus;
    amountCents: number;
    minutesDeducted: number;
    note: string;
  };
  timeline: CallTimelineStep[];
  createdAt: string;
}

export interface CallSessionSnapshot {
  callId: string;
  userId: string;
  companyId: string;
  companyName: string;
  supportNumber: string;
  department: string;
  reason: string;
  scenario: TreeScenarioId;
  carrierProvider: CarrierProvider;
  status: CallStatus;
  humanName: string | null;
  needsUserReason: string | null;
  simulatedElapsedSec: number;
  vigilCapSec: number;
  holdCycles: number;
  disclosureDelivered: boolean;
  redactionEventsCount: number;
  bridgeActive: boolean;
  bridgePeerId: string | null;
  paymentStatus: PaymentAuthStatus;
  paymentAuthId: string | null;
  timeline: CallTimelineStep[];
  transcriptActive: boolean;
  report: EndOfCallReport | null;
  startedAt: string;
  endedAt: string | null;
}

export interface PublicUser {
  id: string;
  username: string;
  planType: BillingPlanType;
  monthlyPoolMinutesRemaining: number;
  monthlyPoolMinutesTotal: number;
  monthlyActiveUntil: string | null;
  bitcoinInvoicesCount: number;
  createdAt: string;
}

export interface BitcoinInvoice {
  invoiceId: string;
  userId: string;
  purpose: 'connect_credit' | 'monthly_subscription';
  usdCents: number;
  btcAmount: string;
  testnetAddress: string;
  bip21Uri: string;
  status: 'pending_test_payment' | 'confirmed_test';
  createdAt: string;
  confirmedAt: string | null;
}

export interface TruthTableSummary {
  stagingNotice: string;
  generatedAt: string;
  totals: {
    totalMeasuredCalls: number;
    humansReached: number;
    successRatePct: number;
    avgTimeToHumanSec: number | null;
    authWallStops: number;
    remoteHangups: number;
    vigilCapStops: number;
  };
  rows: Array<{
    companyId: string;
    company: string;
    category: string;
    verified: boolean;
    measuredCalls: number;
    humansReached: number;
    successRatePct: number;
    avgTimeToHumanSec: number | null;
    lastVerifiedAt: string | null;
    lastOutcome: string | null;
  }>;
}
