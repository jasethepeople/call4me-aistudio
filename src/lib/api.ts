import type {
  BillingPlanType,
  BitcoinInvoice,
  CallSessionSnapshot,
  DirectoryEntry,
  EndOfCallReport,
  EphemeralTranscriptEntry,
  PublicUser,
  TreeScenarioId,
  TruthTableSummary,
} from '../../shared/types.ts';

let authToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers || {});
  if (!headers.has('Content-Type') && init.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(url, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  register(username: string, pin: string) {
    return apiFetch<{ user: PublicUser; recoveryCode: string; token: string }>(
      '/api/auth/register',
      { method: 'POST', body: JSON.stringify({ username, pin }) }
    );
  },
  login(username: string, pin: string) {
    return apiFetch<{ user: PublicUser; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, pin }),
    });
  },
  recover(username: string, recoveryCode: string, newPin: string) {
    return apiFetch<{ user: PublicUser; newRecoveryCode: string; token: string }>(
      '/api/auth/recover',
      { method: 'POST', body: JSON.stringify({ username, recoveryCode, newPin }) }
    );
  },
  me() {
    return apiFetch<{ user: PublicUser }>('/api/auth/me');
  },
  logout() {
    return apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
  },
  getDirectory() {
    return apiFetch<{
      entries: DirectoryEntry[];
      scenarios: Array<{ id: TreeScenarioId; label: string; description: string }>;
    }>('/api/directory');
  },
  getTruthTable() {
    return apiFetch<TruthTableSummary>('/api/truth-table');
  },
  getBillingStatus() {
    return apiFetch<{
      user: PublicUser;
      pricing: {
        payPerConnectCents: number;
        monthlySubCents: number;
        monthlyFairUseMinutes: number;
        mode: string;
      };
      authorizations: Array<{
        authId: string;
        paymentIntentId: string;
        amountCents: number;
        status: string;
        reason: string;
        createdAt: string;
      }>;
      bitcoinInvoices: BitcoinInvoice[];
    }>('/api/billing/status');
  },
  switchPlan(planType: BillingPlanType) {
    return apiFetch<{ user: PublicUser }>('/api/billing/plan', {
      method: 'POST',
      body: JSON.stringify({ planType }),
    });
  },
  createBitcoinInvoice(purpose: 'connect_credit' | 'monthly_subscription') {
    return apiFetch<{ invoice: BitcoinInvoice }>('/api/billing/bitcoin/invoice', {
      method: 'POST',
      body: JSON.stringify({ purpose }),
    });
  },
  confirmBitcoinInvoice(invoiceId: string) {
    return apiFetch<{ invoice: BitcoinInvoice; user: PublicUser }>(
      '/api/billing/bitcoin/confirm',
      {
        method: 'POST',
        body: JSON.stringify({ invoiceId }),
      }
    );
  },
  startCall(payload: {
    companyId: string;
    department: string;
    reason: string;
    scenarioOverride?: TreeScenarioId;
  }) {
    return apiFetch<{ call: CallSessionSnapshot }>('/api/calls', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },
  getCall(callId: string) {
    return apiFetch<{ call: CallSessionSnapshot }>(`/api/calls/${callId}`);
  },
  getCallHistory() {
    return apiFetch<{ reports: EndOfCallReport[] }>('/api/calls/history');
  },
  connectBridge(callId: string) {
    return apiFetch<{ bridge: unknown; call: CallSessionSnapshot }>(
      `/api/calls/${callId}/bridge/connect`,
      { method: 'POST', body: JSON.stringify({}) }
    );
  },
  sendBridgeDtmf(callId: string, digits: string) {
    return apiFetch<{ ok: boolean }>(`/api/calls/${callId}/bridge/dtmf`, {
      method: 'POST',
      body: JSON.stringify({ digits }),
    });
  },
  sendBridgeSpeak(callId: string, text: string) {
    return apiFetch<{ ok: boolean }>(`/api/calls/${callId}/bridge/speak`, {
      method: 'POST',
      body: JSON.stringify({ text }),
    });
  },
  hangupCall(callId: string) {
    return apiFetch<{ report: EndOfCallReport; user: PublicUser }>(
      `/api/calls/${callId}/hangup`,
      { method: 'POST' }
    );
  },
};

export function streamCallEvents(
  callId: string,
  handlers: {
    onState: (snapshot: CallSessionSnapshot) => void;
    onTranscript: (entry: EphemeralTranscriptEntry) => void;
    onEnded: (payload: { snapshot: CallSessionSnapshot; report: EndOfCallReport }) => void;
    onError?: (err: Error) => void;
  }
): () => void {
  const controller = new AbortController();
  const headers = new Headers();
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  (async () => {
    try {
      const response = await fetch(`/api/calls/${callId}/stream`, {
        headers,
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        throw new Error(`Stream error (${response.status})`);
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() || '';

        for (const chunk of chunks) {
          const lines = chunk.split('\n');
          let eventType = 'message';
          let dataLine = '';
          for (const line of lines) {
            if (line.startsWith('event:')) {
              eventType = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              dataLine += line.slice(5).trim();
            }
          }
          if (!dataLine) continue;
          const parsed = JSON.parse(dataLine);
          if (eventType === 'state') handlers.onState(parsed);
          else if (eventType === 'transcript') handlers.onTranscript(parsed);
          else if (eventType === 'ended') handlers.onEnded(parsed);
        }
      }
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        handlers.onError?.(err as Error);
      }
    }
  })();

  return () => controller.abort();
}
