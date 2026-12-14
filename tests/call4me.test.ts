import assert from 'node:assert/strict';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { createCall4MeApp } from '../server/app.ts';
import { buildMandatoryDisclosure } from '../server/core/fighter.ts';
import { redactSensitiveText } from '../server/core/redaction.ts';

let baseUrl = '';
let server: ReturnType<ReturnType<typeof createCall4MeApp>['app']['listen']>;
let ctx: ReturnType<typeof createCall4MeApp>;

async function reqJson<T>(
  urlPath: string,
  options: { method?: string; token?: string; body?: unknown } = {}
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (options.token) headers.Authorization = `Bearer ${options.token}`;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json()) as T;
  return { status: res.status, data };
}

async function waitForCallState(
  callId: string,
  token: string,
  predicate: (call: any) => boolean,
  timeoutMs = 5000
) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const { data } = await reqJson<{ call: any }>(`/api/calls/${callId}`, { token });
    if (predicate(data.call)) return data.call;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Timed out waiting for call ${callId} state`);
}

before(async () => {
  ctx = createCall4MeApp({
    storePath: null,
    simulatedStepDelayMs: 12,
    defaultVigilCapSec: 7200,
    maxConcurrentCallsPerAccount: 2,
  });
  await new Promise<void>((resolve) => {
    server = ctx.app.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});

test('1. Shortcut Book seeds 25 major support lines all UNVERIFIED & Truth Table starts empty', async () => {
  const dirRes = await reqJson<{ entries: any[] }>('/api/directory');
  assert.equal(dirRes.status, 200);
  assert.equal(dirRes.data.entries.length, 25);
  for (const entry of dirRes.data.entries) {
    assert.equal(entry.verified, false);
    assert.equal(entry.lastVerifiedAt, null);
    assert.equal(entry.measuredCalls, 0);
  }

  const truthRes = await reqJson<any>('/api/truth-table');
  assert.equal(truthRes.status, 200);
  assert.equal(truthRes.data.totals.totalMeasuredCalls, 0);
  assert.equal(truthRes.data.rows.length, 0);
});

test('2. Minimal account registration, PIN login, and recovery code PIN reset (no email/name)', async () => {
  const reg = await reqJson<{ user: any; recoveryCode: string; token: string }>(
    '/api/auth/register',
    {
      method: 'POST',
      body: { username: 'tester_alpha', pin: '4321' },
    }
  );
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.username, 'tester_alpha');
  assert.match(reg.data.recoveryCode, /^C4M-[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/);
  assert.equal('email' in reg.data.user, false);
  assert.equal('realName' in reg.data.user, false);

  const login = await reqJson<{ user: any; token: string }>('/api/auth/login', {
    method: 'POST',
    body: { username: 'tester_alpha', pin: '4321' },
  });
  assert.equal(login.status, 200);

  const rec = await reqJson<{ user: any; newRecoveryCode: string; token: string }>(
    '/api/auth/recover',
    {
      method: 'POST',
      body: {
        username: 'tester_alpha',
        recoveryCode: reg.data.recoveryCode,
        newPin: '9876',
      },
    }
  );
  assert.equal(rec.status, 200);

  const badOldPin = await reqJson<any>('/api/auth/login', {
    method: 'POST',
    body: { username: 'tester_alpha', pin: '4321' },
  });
  assert.equal(badOldPin.status, 401);
});

test('3. Fighter vs dtmf-tree: navigates menus, discloses, connects WebRTC bridge, captures $5, verifies Shortcut Book', async () => {
  const reg = await reqJson<{ user: any; token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'dtmf_user', pin: '1111' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'wells-fargo',
      department: 'Billing',
      reason: 'Fee reversal inquiry',
      scenarioOverride: 'dtmf-tree',
    },
  });
  assert.equal(start.status, 201);
  assert.equal(start.data.call.paymentStatus, 'authorized');

  const found = await waitForCallState(
    start.data.call.callId,
    token,
    (c) => c.status === 'human_found'
  );
  assert.equal(found.humanName, 'Marcus Vance, Billing Specialist');
  assert.equal(found.disclosureDelivered, true);

  // Verify disclosure sentence present in active ephemeral transcript
  const activeTranscript = await reqJson<{ lines: any[] }>(
    `/api/calls/${found.callId}/transcript`,
    { token }
  );
  assert.equal(activeTranscript.status, 200);
  const disclosurePrefix = buildMandatoryDisclosure(ctx.carrierConfig.callbackNumber);
  assert.ok(
    activeTranscript.data.lines.some((l) => l.text.includes(disclosurePrefix)),
    'First utterance to human must include mandatory disclosure'
  );

  // Answer WebRTC bridge -> captures $5.00 Stripe test authorization
  const bridged = await reqJson<{ call: any; bridge: any }>(
    `/api/calls/${found.callId}/bridge/connect`,
    { method: 'POST', token, body: {} }
  );
  assert.equal(bridged.status, 200);
  assert.equal(bridged.data.bridge.iceState, 'connected');
  assert.equal(bridged.data.call.paymentStatus, 'captured');

  const hangup = await reqJson<{ report: any }>(`/api/calls/${found.callId}/hangup`, {
    method: 'POST',
    token,
  });
  assert.equal(hangup.status, 200);
  assert.equal(hangup.data.report.humanReached, true);
  assert.equal(hangup.data.report.paywallResult.status, 'captured');
  assert.equal(hangup.data.report.paywallResult.amountCents, 500);

  // Verify Shortcut Book updated Wells Fargo to VERIFIED
  const dir = await reqJson<{ entries: any[] }>('/api/directory');
  const wf = dir.data.entries.find((e) => e.id === 'wells-fargo');
  assert.equal(wf.verified, true);
  assert.equal(wf.humansReached, 1);
  assert.ok(wf.avgTimeToHumanSec > 0);
});

test('4. Fighter vs voice-ai-tree: AI agent resists then yields to escalation, mandatory disclosure delivered', async () => {
  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'voiceai_user', pin: '2222' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'delta-air-lines',
      department: 'Flight Rebooking',
      reason: 'Rebook cancelled flight',
      scenarioOverride: 'voice-ai-tree',
    },
  });

  const found = await waitForCallState(
    start.data.call.callId,
    token,
    (c) => c.status === 'human_found'
  );
  assert.equal(found.humanName, 'Elena Rostova, Senior Support');
  assert.equal(found.disclosureDelivered, true);

  const hangup = await reqJson<{ report: any }>(`/api/calls/${found.callId}/hangup`, {
    method: 'POST',
    token,
  });
  assert.equal(hangup.data.report.humanReached, true);
  assert.equal(hangup.data.report.paywallResult.status, 'captured');
});

test('5. Fighter vs auth-wall-tree: hard stop, bridges user early, voids $5 authorization when no human reached', async () => {
  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'authwall_user', pin: '3333' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'chase-bank',
      department: 'Account Access',
      reason: 'Verify card lock',
      scenarioOverride: 'auth-wall-tree',
    },
  });

  const stopped = await waitForCallState(
    start.data.call.callId,
    token,
    (c) => c.status === 'auth_wall_bridge'
  );
  assert.ok(stopped.needsUserReason);

  const hangup = await reqJson<{ report: any }>(`/api/calls/${stopped.callId}/hangup`, {
    method: 'POST',
    token,
  });
  assert.equal(hangup.data.report.humanReached, false);
  assert.equal(hangup.data.report.outcomeCode, 'AUTH_WALL_USER_BRIDGED');
  assert.equal(hangup.data.report.paywallResult.status, 'voided');
  assert.equal(hangup.data.report.paywallResult.amountCents, 0);
});

test('6. Fighter vs infinite-hold-tree: enforces 2h (7200s) vigil cap, reports no human reached, voids $5 hold', async () => {
  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'holdcap_user', pin: '4444' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'united-airlines',
      department: 'Reservations',
      reason: 'Flight credit check',
      scenarioOverride: 'infinite-hold-tree',
    },
  });

  const finished = await waitForCallState(
    start.data.call.callId,
    token,
    (c) => c.status === 'failed_vigil_cap'
  );
  assert.ok(finished.report);
  assert.equal(finished.report.humanReached, false);
  assert.equal(finished.report.outcomeCode, 'VIGIL_CAP_REACHED');
  assert.match(finished.report.honestSummary, /No human answered/i);
  assert.equal(finished.report.paywallResult.status, 'voided');
  assert.equal(finished.report.paywallResult.amountCents, 0);
});

test('7. Fighter vs hangup-tree: detects remote hangup, reports honestly, voids $5 hold', async () => {
  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'hangup_user', pin: '5555' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'spectrum-internet',
      department: 'Billing',
      reason: 'Outage credit',
      scenarioOverride: 'hangup-tree',
    },
  });

  const finished = await waitForCallState(
    start.data.call.callId,
    token,
    (c) => c.status === 'failed_hangup'
  );
  assert.equal(finished.report.humanReached, false);
  assert.equal(finished.report.outcomeCode, 'REMOTE_HANGUP');
  assert.match(finished.report.honestSummary, /No human was reached/i);
  assert.equal(finished.report.paywallResult.status, 'voided');
});

test('8. Redaction test: planted fake PIN & account number never reach transcript, logs, or storage', async () => {
  const plantedSecret = '849201';
  const plantedAccount = '9988776655';

  const unitCheck = redactSensitiveText(
    `My PIN is ${plantedSecret} and my account number is ${plantedAccount}`
  );
  assert.equal(unitCheck.didRedact, true);
  assert.equal(unitCheck.redacted.includes(plantedSecret), false);
  assert.equal(unitCheck.redacted.includes(plantedAccount), false);

  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'redact_user', pin: '6666' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'chase-bank',
      department: 'Checking Support',
      reason: 'Check balance',
      scenarioOverride: 'auth-wall-tree',
    },
  });

  const callId = start.data.call.callId;
  // Plant fake PIN directly into active transcript path
  ctx.fighter.appendRedactedTranscriptLine(
    callId,
    'company_menu',
    `Detected customer PIN ${plantedSecret} and account #${plantedAccount}`,
    15
  );

  const trRes = await reqJson<{ lines: any[] }>(`/api/calls/${callId}/transcript`, { token });
  assert.equal(trRes.status, 200);
  const serializedTranscript = JSON.stringify(trRes.data);
  assert.equal(serializedTranscript.includes(plantedSecret), false);
  assert.equal(serializedTranscript.includes(plantedAccount), false);

  const hangup = await reqJson<{ report: any }>(`/api/calls/${callId}/hangup`, {
    method: 'POST',
    token,
  });
  const serializedReport = JSON.stringify(hangup.data.report);
  assert.equal(serializedReport.includes(plantedSecret), false);
  assert.equal(serializedReport.includes(plantedAccount), false);
});

test('9. Transcript-deletion test: transcript exists during call and is permanently deleted at call end', async () => {
  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'delete_tr_user', pin: '7777' },
  });
  const token = reg.data.token;

  const start = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'apple-support',
      department: 'Billing',
      reason: 'Subscription review',
      scenarioOverride: 'dtmf-tree',
    },
  });
  const callId = start.data.call.callId;

  // Exists during active call
  const duringRes = await reqJson<{ ephemeral: boolean; lines: any[] }>(
    `/api/calls/${callId}/transcript`,
    { token }
  );
  assert.equal(duringRes.status, 200);
  assert.equal(duringRes.data.ephemeral, true);

  // Wait for human found then hangup
  await waitForCallState(callId, token, (c) => c.status === 'human_found');
  const hangup = await reqJson<{ report: any }>(`/api/calls/${callId}/hangup`, {
    method: 'POST',
    token,
  });
  assert.ok(hangup.data.report.transcriptDeletedAt);

  // Must be deleted after call end
  const afterRes = await reqJson<{ deleted: boolean }>(
    `/api/calls/${callId}/transcript`,
    { token }
  );
  assert.equal(afterRes.status, 404);
  assert.equal(afterRes.data.deleted, true);
  assert.equal(ctx.fighter.getEphemeralTranscript(callId), null);
});

test('10. Monthly metered pool, Bitcoin testnet checkout, and per-account concurrency limit', async () => {
  const reg = await reqJson<{ token: string }>('/api/auth/register', {
    method: 'POST',
    body: { username: 'pool_user', pin: '8888' },
  });
  const token = reg.data.token;

  // Switch to $8.99 monthly plan (180 min pool)
  const planRes = await reqJson<{ user: any }>('/api/billing/plan', {
    method: 'POST',
    token,
    body: { planType: 'monthly_pool' },
  });
  assert.equal(planRes.data.user.monthlyPoolMinutesRemaining, 180);

  // Run a call on monthly pool and confirm minutes deducted
  const c1 = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'amazon-orders',
      department: 'Order Refund',
      reason: 'Missing refund',
      scenarioOverride: 'dtmf-tree',
    },
  });
  await waitForCallState(c1.data.call.callId, token, (c) => c.status === 'human_found');
  const end1 = await reqJson<{ report: any; user: any }>(
    `/api/calls/${c1.data.call.callId}/hangup`,
    { method: 'POST', token }
  );
  assert.equal(end1.data.report.paywallResult.status, 'metered_pool');
  assert.ok(end1.data.report.paywallResult.minutesDeducted >= 1);
  assert.ok(end1.data.user.monthlyPoolMinutesRemaining < 180);

  // Bitcoin testnet invoice flow
  const btcCreate = await reqJson<{ invoice: any }>('/api/billing/bitcoin/invoice', {
    method: 'POST',
    token,
    body: { purpose: 'connect_credit' },
  });
  assert.equal(btcCreate.status, 201);
  assert.match(btcCreate.data.invoice.testnetAddress, /^tb1q/);

  const btcConfirm = await reqJson<{ invoice: any }>('/api/billing/bitcoin/confirm', {
    method: 'POST',
    token,
    body: { invoiceId: btcCreate.data.invoice.invoiceId },
  });
  assert.equal(btcConfirm.status, 200);
  assert.equal(btcConfirm.data.invoice.status, 'confirmed_test');

  // Concurrency limit (max 2 active calls per account)
  const active1 = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'chase-bank',
      department: 'Checking',
      reason: 'Card issue',
      scenarioOverride: 'auth-wall-tree',
      stepDelayOverrideMs: 300,
    },
  });
  const active2 = await reqJson<{ call: any }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'chase-bank',
      department: 'Checking',
      reason: 'Card issue 2',
      scenarioOverride: 'auth-wall-tree',
      stepDelayOverrideMs: 300,
    },
  });
  const active3 = await reqJson<{ error: string }>('/api/calls', {
    method: 'POST',
    token,
    body: {
      companyId: 'chase-bank',
      department: 'Checking',
      reason: 'Card issue 3',
      scenarioOverride: 'auth-wall-tree',
    },
  });
  assert.equal(active3.status, 429);
  assert.match(active3.data.error, /concurrency limit/i);

  await reqJson(`/api/calls/${active1.data.call.callId}/hangup`, { method: 'POST', token });
  await reqJson(`/api/calls/${active2.data.call.callId}/hangup`, { method: 'POST', token });
});

test('11. Forbidden terminology check: "phone service" and "telemarketing" appear nowhere in product files', () => {
  const roots = ['src', 'server', 'shared', 'index.html', 'metadata.json'];
  const collected: string[] = [];

  const walk = (p: string) => {
    const abs = path.resolve(process.cwd(), p);
    if (!fs.existsSync(abs)) return;
    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(abs)) {
        walk(path.join(p, child));
      }
    } else {
      collected.push(abs);
    }
  };

  for (const r of roots) walk(r);

  for (const file of collected) {
    const content = fs.readFileSync(file, 'utf-8').toLowerCase();
    assert.equal(
      content.includes('phone service'),
      false,
      `Forbidden phrase "phone service" found in ${file}`
    );
    assert.equal(
      content.includes('telemarketing'),
      false,
      `Forbidden phrase "telemarketing" found in ${file}`
    );
  }
});
