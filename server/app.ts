import express, { type NextFunction, type Request, type Response } from 'express';
import path from 'node:path';
import type {
  BillingPlanType,
  CallSessionSnapshot,
  EndOfCallReport,
  TreeScenarioId,
} from '../shared/types.ts';
import { CallFighterOrchestrator } from './core/fighter.ts';
import {
  MONTHLY_FAIR_USE_MINUTES,
  MONTHLY_SUB_CENTS,
  PAY_PER_CONNECT_CENTS,
  PaywallEngine,
} from './core/paywall.ts';
import { redactDeep } from './core/redaction.ts';
import { AppStore, type StoredUserRecord } from './core/store.ts';
import {
  createTelephonyAdapter,
  loadCarrierConfigFromEnv,
} from './core/telephony.ts';
import { listScriptedTrees } from './harness/phoneTrees.ts';

export interface ServerOptions {
  storePath?: string | null;
  maxConcurrentCallsPerAccount?: number;
  defaultVigilCapSec?: number;
  simulatedStepDelayMs?: number;
}

interface AuthedRequest extends Request {
  authUser?: StoredUserRecord;
  authToken?: string;
}

export function createCall4MeApp(options: ServerOptions = {}) {
  const app = express();
  app.use(express.json({ limit: '256kb' }));

  const store = new AppStore(
    options.storePath !== undefined
      ? options.storePath
      : path.resolve(process.cwd(), 'data', 'call4me-store.json')
  );

  const paywall = new PaywallEngine();
  paywall.loadAuthorizations(store.getPaymentAuthorizations());

  const carrierConfig = loadCarrierConfigFromEnv();
  if (typeof options.defaultVigilCapSec === 'number') {
    carrierConfig.vigilCapSeconds = options.defaultVigilCapSec;
  }
  if (typeof options.simulatedStepDelayMs === 'number') {
    carrierConfig.simulatedStepDelayMs = options.simulatedStepDelayMs;
  }

  const maxConcurrent = options.maxConcurrentCallsPerAccount ?? 2;
  const adapter = createTelephonyAdapter(carrierConfig);

  const settleCallBilling = (
    snapshot: CallSessionSnapshot,
    report: EndOfCallReport
  ): void => {
    const user = store.getUserById(snapshot.userId);
    const planType: BillingPlanType = user ? user.planType : 'pay_per_connect';

    if (planType === 'monthly_pool') {
      const minutesUsed = PaywallEngine.computeMeteredMinutes(report.durations.totalSec);
      store.deductMonthlyMinutes(snapshot.userId, minutesUsed);
      snapshot.paymentStatus = 'metered_pool';
      report.paywallResult = {
        planType: 'monthly_pool',
        status: 'metered_pool',
        amountCents: 0,
        minutesDeducted: minutesUsed,
        note: PaywallEngine.describeSettlement('monthly_pool', 'metered_pool', minutesUsed),
      };
      return;
    }

    // Pay-per-connect ($5.00): capture ONLY on confirmed named human connect; void on failure
    if (snapshot.paymentAuthId) {
      if (report.humanReached && report.humanName) {
        const captured = paywall.captureOnHumanConnect(
          snapshot.paymentAuthId,
          report.humanName
        );
        const mapped = PaywallEngine.mapAuthToPaymentStatus(captured);
        snapshot.paymentStatus = mapped;
        report.paywallResult = {
          planType: 'pay_per_connect',
          status: mapped,
          amountCents: mapped === 'captured' ? PAY_PER_CONNECT_CENTS : 0,
          minutesDeducted: 0,
          note: PaywallEngine.describeSettlement('pay_per_connect', mapped, 0),
        };
      } else {
        const voided = paywall.voidOnFailure(
          snapshot.paymentAuthId,
          report.honestSummary
        );
        const mapped = PaywallEngine.mapAuthToPaymentStatus(voided);
        snapshot.paymentStatus = mapped;
        report.paywallResult = {
          planType: 'pay_per_connect',
          status: mapped,
          amountCents: 0,
          minutesDeducted: 0,
          note: PaywallEngine.describeSettlement('pay_per_connect', mapped, 0),
        };
      }
      store.syncPaymentAuthorizations(paywall.exportAuthorizations());
    }
  };

  const fighter = new CallFighterOrchestrator(adapter, carrierConfig, {
    onCallUpdated: (_snapshot) => {},
    onTranscriptLine: (_callId, _entry) => {},
    onCallFinished: async (snapshot, report) => {
      settleCallBilling(snapshot, report);
      store.recordMeasuredCall(report);
    },
  });

  const requireAuth = (req: AuthedRequest, res: Response, next: NextFunction) => {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const user = store.getUserByToken(token);
    if (!user) {
      res.status(401).json({ error: 'Authentication required.' });
      return;
    }
    req.authUser = user;
    req.authToken = token;
    next();
  };

  // ---- Health & Config ----
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      carrierProvider: carrierConfig.provider,
      vigilCapSeconds: carrierConfig.vigilCapSeconds,
      maxConcurrentCallsPerAccount: maxConcurrent,
      stagingMode: true,
    });
  });

  // ---- Minimal Auth (username + PIN + recovery code; zero email/real name) ----
  app.post('/api/auth/register', (req, res) => {
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username : '';
      const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
      const result = store.registerUser(username, pin);
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/login', (req, res) => {
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username : '';
      const pin = typeof req.body?.pin === 'string' ? req.body.pin : '';
      const result = store.loginUser(username, pin);
      res.json(result);
    } catch (err) {
      res.status(401).json({ error: (err as Error).message });
    }
  });

  app.post('/api/auth/recover', (req, res) => {
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username : '';
      const recoveryCode =
        typeof req.body?.recoveryCode === 'string' ? req.body.recoveryCode : '';
      const newPin = typeof req.body?.newPin === 'string' ? req.body.newPin : '';
      const result = store.recoverPin(username, recoveryCode, newPin);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/auth/me', requireAuth, (req: AuthedRequest, res) => {
    res.json({ user: store.toPublicUser(req.authUser!) });
  });

  app.post('/api/auth/logout', requireAuth, (req: AuthedRequest, res) => {
    store.revokeToken(req.authToken);
    res.json({ ok: true });
  });

  // ---- Directory (Shortcut Book) & Public Truth Table ----
  app.get('/api/directory', (_req, res) => {
    res.json({
      entries: store.listDirectory(),
      scenarios: listScriptedTrees(),
    });
  });

  app.get('/api/truth-table', (_req, res) => {
    res.json(store.getTruthTable());
  });

  // ---- Billing / Paywall (Stripe TEST MODE + Bitcoin Testnet) ----
  app.get('/api/billing/status', requireAuth, (req: AuthedRequest, res) => {
    const user = req.authUser!;
    const authorizations = paywall
      .exportAuthorizations()
      .filter((a) => a.userId === user.id)
      .slice(-15)
      .reverse();
    res.json({
      user: store.toPublicUser(user),
      pricing: {
        payPerConnectCents: PAY_PER_CONNECT_CENTS,
        monthlySubCents: MONTHLY_SUB_CENTS,
        monthlyFairUseMinutes: MONTHLY_FAIR_USE_MINUTES,
        mode: 'stripe_test_mode',
      },
      authorizations,
      bitcoinInvoices: store.listBitcoinInvoices(user.id).slice(0, 15),
    });
  });

  app.post('/api/billing/plan', requireAuth, (req: AuthedRequest, res) => {
    const planType = req.body?.planType;
    if (planType !== 'pay_per_connect' && planType !== 'monthly_pool') {
      res.status(400).json({ error: 'Invalid planType.' });
      return;
    }
    const updated = store.setPlan(req.authUser!.id, planType);
    res.json({ user: updated });
  });

  app.post('/api/billing/bitcoin/invoice', requireAuth, (req: AuthedRequest, res) => {
    const purpose =
      req.body?.purpose === 'monthly_subscription'
        ? 'monthly_subscription'
        : 'connect_credit';
    const inv = paywall.createBitcoinTestInvoice(req.authUser!.id, purpose);
    store.saveBitcoinInvoice(inv);
    res.status(201).json({ invoice: inv });
  });

  app.post('/api/billing/bitcoin/confirm', requireAuth, (req: AuthedRequest, res) => {
    try {
      const invoiceId =
        typeof req.body?.invoiceId === 'string' ? req.body.invoiceId : '';
      const inv = store.confirmBitcoinInvoice(req.authUser!.id, invoiceId);
      const updatedUser = store.toPublicUser(store.getUserById(req.authUser!.id)!);
      res.json({ invoice: inv, user: updatedUser });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  // ---- Call Orchestration & WebRTC Bridge ----
  app.get('/api/calls/history', requireAuth, (req: AuthedRequest, res) => {
    res.json({
      reports: store.listReportsForUser(req.authUser!.id),
    });
  });

  app.post('/api/calls', requireAuth, async (req: AuthedRequest, res) => {
    try {
      const user = req.authUser!;
      const activeCount = fighter.getActiveCallCountForUser(user.id);
      if (activeCount >= maxConcurrent) {
        res.status(429).json({
          error: `Per-account concurrency limit reached (max ${maxConcurrent} active calls). Wait for an active call to finish.`,
        });
        return;
      }

      const companyId =
        typeof req.body?.companyId === 'string' ? req.body.companyId : '';
      const company = store.getDirectoryEntry(companyId);
      if (!company) {
        res.status(404).json({ error: 'Company not found in Shortcut Book.' });
        return;
      }

      const department =
        typeof req.body?.department === 'string' && req.body.department.trim()
          ? req.body.department.trim().slice(0, 80)
          : company.departments[0] || 'Customer Support';

      const reason =
        typeof req.body?.reason === 'string' && req.body.reason.trim()
          ? req.body.reason.trim().slice(0, 240)
          : `Speak with a representative about ${department}`;

      const validScenarios: TreeScenarioId[] = [
        'dtmf-tree',
        'voice-ai-tree',
        'auth-wall-tree',
        'infinite-hold-tree',
        'hangup-tree',
      ];
      const scenarioOverride = validScenarios.includes(req.body?.scenarioOverride)
        ? (req.body.scenarioOverride as TreeScenarioId)
        : undefined;

      const vigilCapOverrideSec =
        typeof req.body?.vigilCapOverrideSec === 'number' &&
        req.body.vigilCapOverrideSec > 0
          ? req.body.vigilCapOverrideSec
          : undefined;

      const stepDelayOverrideMs =
        typeof req.body?.stepDelayOverrideMs === 'number' &&
        req.body.stepDelayOverrideMs >= 0
          ? req.body.stepDelayOverrideMs
          : undefined;

      let paymentAuthId: string | null = null;
      let paymentStatus: CallSessionSnapshot['paymentStatus'] = 'none';

      if (user.planType === 'monthly_pool') {
        if (user.monthlyPoolMinutesRemaining <= 0) {
          res.status(402).json({
            error:
              'Monthly fair-use minute pool is exhausted. Renew monthly plan or switch to $5 pay-per-connect.',
          });
          return;
        }
        paymentStatus = 'metered_pool';
      } else {
        const auth = paywall.authorizePerConnect(user.id);
        paymentAuthId = auth.authId;
        paymentStatus = 'authorized';
        store.syncPaymentAuthorizations(paywall.exportAuthorizations());
      }

      const snapshot = await fighter.startCall({
        userId: user.id,
        company,
        department,
        reason,
        scenarioOverride,
        vigilCapOverrideSec,
        stepDelayOverrideMs,
        planType: user.planType,
        paymentAuthId,
        paymentStatus,
      });

      if (paymentAuthId) {
        paywall.attachCall(paymentAuthId, snapshot.callId);
        store.syncPaymentAuthorizations(paywall.exportAuthorizations());
      }

      res.status(201).json({ call: snapshot });
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
    }
  });

  app.get('/api/calls/:id', requireAuth, (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }
    res.json({ call });
  });

  app.get('/api/calls/:id/transcript', requireAuth, (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }
    const transcript = fighter.getEphemeralTranscript(req.params.id);
    if (!transcript) {
      res.status(404).json({
        deleted: true,
        message: 'Transcript existed only during the active call and was deleted at call end.',
      });
      return;
    }
    res.json({ ephemeral: true, lines: transcript });
  });

  app.get('/api/calls/:id/stream', requireAuth, (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const sendEvent = (type: string, data: unknown) => {
      const safe = redactDeep(data);
      res.write(`event: ${type}\n`);
      res.write(`data: ${JSON.stringify(safe)}\n\n`);
    };

    sendEvent('state', call);
    const activeTranscript = fighter.getEphemeralTranscript(req.params.id);
    if (activeTranscript) {
      for (const line of activeTranscript) {
        sendEvent('transcript', line);
      }
    }

    if (call.report) {
      sendEvent('ended', { snapshot: call, report: call.report });
      res.end();
      return;
    }

    const unsubscribe = fighter.subscribe(req.params.id, ({ type, data }) => {
      sendEvent(type, data);
      if (type === 'ended') {
        unsubscribe();
        res.end();
      }
    });

    req.on('close', () => {
      unsubscribe();
    });
  });

  app.post('/api/calls/:id/bridge/connect', requireAuth, async (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }
    const peerId =
      typeof req.body?.peerId === 'string' && req.body.peerId.trim()
        ? req.body.peerId.trim()
        : `webrtc_peer_${req.authUser!.id.slice(-6)}`;

    const descriptor = await fighter.connectUserBridge(req.params.id, peerId);
    if (!descriptor) {
      res.status(409).json({ error: 'Call has already ended.' });
      return;
    }

    // Capture $5 hold immediately once a confirmed named human is bridged
    const updatedCall = fighter.getCall(req.params.id)!;
    if (updatedCall.humanName && updatedCall.paymentAuthId) {
      const captured = paywall.captureOnHumanConnect(
        updatedCall.paymentAuthId,
        updatedCall.humanName
      );
      updatedCall.paymentStatus = PaywallEngine.mapAuthToPaymentStatus(captured);
      store.syncPaymentAuthorizations(paywall.exportAuthorizations());
    }

    res.json({ bridge: descriptor, call: updatedCall });
  });

  app.post('/api/calls/:id/bridge/dtmf', requireAuth, async (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }
    const digits = typeof req.body?.digits === 'string' ? req.body.digits : '';
    if (!/^[0-9*#]{1,12}$/.test(digits)) {
      res.status(400).json({ error: 'Digits must be 1-12 keypad characters (0-9, *, #).' });
      return;
    }
    const ok = await fighter.sendUserBridgeDtmf(req.params.id, digits);
    res.json({ ok });
  });

  app.post('/api/calls/:id/bridge/speak', requireAuth, async (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) {
      res.status(400).json({ error: 'Message text is required.' });
      return;
    }
    const ok = await fighter.sendUserBridgeSpeak(req.params.id, text);
    res.json({ ok });
  });

  app.post('/api/calls/:id/hangup', requireAuth, async (req: AuthedRequest, res) => {
    const call = fighter.getCall(req.params.id);
    if (!call || call.userId !== req.authUser!.id) {
      res.status(404).json({ error: 'Call session not found.' });
      return;
    }
    const report = await fighter.hangupCall(req.params.id);
    const updatedUser = store.toPublicUser(store.getUserById(req.authUser!.id)!);
    res.json({ report, user: updatedUser });
  });

  return {
    app,
    store,
    paywall,
    fighter,
    carrierConfig,
  };
}
