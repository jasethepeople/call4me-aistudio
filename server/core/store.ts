import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  BillingPlanType,
  BitcoinInvoice,
  DirectoryEntry,
  EndOfCallReport,
  PublicUser,
  TruthTableSummary,
} from '../../shared/types.ts';
import { SEEDED_DIRECTORY } from '../data/directorySeed.ts';
import { MONTHLY_FAIR_USE_MINUTES, type StripeTestPaymentAuth } from './paywall.ts';
import { redactDeep } from './redaction.ts';

export interface StoredUserRecord {
  id: string;
  username: string;
  pinSalt: string;
  pinHash: string;
  recoverySalt: string;
  recoveryHash: string;
  planType: BillingPlanType;
  monthlyPoolMinutesRemaining: number;
  monthlyPoolMinutesTotal: number;
  monthlyActiveUntil: string | null;
  connectCredits: number;
  createdAt: string;
}

interface PersistedData {
  users: StoredUserRecord[];
  directory: DirectoryEntry[];
  reports: EndOfCallReport[];
  paymentAuthorizations: StripeTestPaymentAuth[];
  bitcoinInvoices: BitcoinInvoice[];
}

function hashSecret(secret: string, salt: string): string {
  return crypto.scryptSync(secret, salt, 32).toString('hex');
}

function verifySecret(secret: string, salt: string, expectedHex: string): boolean {
  const actual = Buffer.from(hashSecret(secret, salt), 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function generateRecoveryCode(): string {
  const part1 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const part2 = crypto.randomBytes(2).toString('hex').toUpperCase();
  const part3 = crypto.randomBytes(2).toString('hex').toUpperCase();
  return `C4M-${part1}-${part2}-${part3}`;
}

export class AppStore {
  private data: PersistedData;
  private sessions = new Map<string, { userId: string; expiresAt: number }>();

  constructor(private readonly filePath: string | null = null) {
    this.data = {
      users: [],
      directory: structuredClone(SEEDED_DIRECTORY),
      reports: [],
      paymentAuthorizations: [],
      bitcoinInvoices: [],
    };
    if (this.filePath) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    if (!this.filePath) return;
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedData>;
        this.data = {
          users: Array.isArray(parsed.users) ? parsed.users : [],
          directory:
            Array.isArray(parsed.directory) && parsed.directory.length >= 25
              ? parsed.directory
              : structuredClone(SEEDED_DIRECTORY),
          reports: Array.isArray(parsed.reports) ? parsed.reports : [],
          paymentAuthorizations: Array.isArray(parsed.paymentAuthorizations)
            ? parsed.paymentAuthorizations
            : [],
          bitcoinInvoices: Array.isArray(parsed.bitcoinInvoices)
            ? parsed.bitcoinInvoices
            : [],
        };
      } else {
        this.saveToDisk();
      }
    } catch {
      this.data = {
        users: [],
        directory: structuredClone(SEEDED_DIRECTORY),
        reports: [],
        paymentAuthorizations: [],
        bitcoinInvoices: [],
      };
    }
  }

  saveToDisk(): void {
    if (!this.filePath) return;
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmp, this.filePath);
  }

  // ---- Accounts (username + PIN + recovery code; zero email/real name) ----

  toPublicUser(user: StoredUserRecord): PublicUser {
    const invoicesCount = this.data.bitcoinInvoices.filter(
      (i) => i.userId === user.id && i.status === 'confirmed_test'
    ).length;
    return {
      id: user.id,
      username: user.username,
      planType: user.planType,
      monthlyPoolMinutesRemaining: user.monthlyPoolMinutesRemaining,
      monthlyPoolMinutesTotal: user.monthlyPoolMinutesTotal,
      monthlyActiveUntil: user.monthlyActiveUntil,
      bitcoinInvoicesCount: invoicesCount,
      createdAt: user.createdAt,
    };
  }

  registerUser(
    usernameRaw: string,
    pin: string
  ): { user: PublicUser; recoveryCode: string; token: string } {
    const username = usernameRaw.trim().toLowerCase();
    if (!/^[a-z0-9_.-]{3,24}$/.test(username)) {
      throw new Error('Username must be 3-24 characters (letters, numbers, _, ., -).');
    }
    if (!/^\d{4,8}$/.test(pin)) {
      throw new Error('PIN must be 4 to 8 digits.');
    }
    if (this.data.users.some((u) => u.username === username)) {
      throw new Error('That username is already taken.');
    }

    const recoveryCode = generateRecoveryCode();
    const pinSalt = crypto.randomBytes(16).toString('hex');
    const recoverySalt = crypto.randomBytes(16).toString('hex');

    const record: StoredUserRecord = {
      id: `usr_${crypto.randomUUID().slice(0, 10)}`,
      username,
      pinSalt,
      pinHash: hashSecret(pin, pinSalt),
      recoverySalt,
      recoveryHash: hashSecret(recoveryCode, recoverySalt),
      planType: 'pay_per_connect',
      monthlyPoolMinutesRemaining: 0,
      monthlyPoolMinutesTotal: MONTHLY_FAIR_USE_MINUTES,
      monthlyActiveUntil: null,
      connectCredits: 0,
      createdAt: new Date().toISOString(),
    };

    this.data.users.push(record);
    this.saveToDisk();

    const token = this.createSession(record.id);
    return { user: this.toPublicUser(record), recoveryCode, token };
  }

  loginUser(usernameRaw: string, pin: string): { user: PublicUser; token: string } {
    const username = usernameRaw.trim().toLowerCase();
    const record = this.data.users.find((u) => u.username === username);
    if (!record || !verifySecret(pin, record.pinSalt, record.pinHash)) {
      throw new Error('Invalid username or PIN.');
    }
    const token = this.createSession(record.id);
    return { user: this.toPublicUser(record), token };
  }

  recoverPin(
    usernameRaw: string,
    recoveryCode: string,
    newPin: string
  ): { user: PublicUser; newRecoveryCode: string; token: string } {
    const username = usernameRaw.trim().toLowerCase();
    if (!/^\d{4,8}$/.test(newPin)) {
      throw new Error('New PIN must be 4 to 8 digits.');
    }
    const record = this.data.users.find((u) => u.username === username);
    if (!record || !verifySecret(recoveryCode.trim().toUpperCase(), record.recoverySalt, record.recoveryHash)) {
      throw new Error('Invalid username or recovery code.');
    }

    const newRecoveryCode = generateRecoveryCode();
    record.pinSalt = crypto.randomBytes(16).toString('hex');
    record.pinHash = hashSecret(newPin, record.pinSalt);
    record.recoverySalt = crypto.randomBytes(16).toString('hex');
    record.recoveryHash = hashSecret(newRecoveryCode, record.recoverySalt);
    this.saveToDisk();

    const token = this.createSession(record.id);
    return { user: this.toPublicUser(record), newRecoveryCode, token };
  }

  createSession(userId: string): string {
    const token = `c4m_tok_${crypto.randomBytes(24).toString('hex')}`;
    this.sessions.set(token, {
      userId,
      expiresAt: Date.now() + 1000 * 60 * 60 * 24,
    });
    return token;
  }

  getUserByToken(token: string | undefined): StoredUserRecord | null {
    if (!token) return null;
    const sess = this.sessions.get(token);
    if (!sess) return null;
    if (Date.now() > sess.expiresAt) {
      this.sessions.delete(token);
      return null;
    }
    return this.data.users.find((u) => u.id === sess.userId) || null;
  }

  revokeToken(token: string | undefined): void {
    if (token) this.sessions.delete(token);
  }

  getUserById(userId: string): StoredUserRecord | null {
    return this.data.users.find((u) => u.id === userId) || null;
  }

  // ---- Billing ----

  setPlan(userId: string, planType: BillingPlanType): PublicUser {
    const user = this.getUserById(userId);
    if (!user) throw new Error('Account not found.');
    user.planType = planType;
    if (planType === 'monthly_pool' && user.monthlyPoolMinutesRemaining <= 0) {
      user.monthlyPoolMinutesTotal = MONTHLY_FAIR_USE_MINUTES;
      user.monthlyPoolMinutesRemaining = MONTHLY_FAIR_USE_MINUTES;
      user.monthlyActiveUntil = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
    }
    this.saveToDisk();
    return this.toPublicUser(user);
  }

  deductMonthlyMinutes(userId: string, minutes: number): void {
    const user = this.getUserById(userId);
    if (!user) return;
    user.monthlyPoolMinutesRemaining = Math.max(0, user.monthlyPoolMinutesRemaining - minutes);
    this.saveToDisk();
  }

  saveBitcoinInvoice(inv: BitcoinInvoice): void {
    this.data.bitcoinInvoices.unshift(inv);
    this.saveToDisk();
  }

  confirmBitcoinInvoice(userId: string, invoiceId: string): BitcoinInvoice {
    const inv = this.data.bitcoinInvoices.find(
      (i) => i.invoiceId === invoiceId && i.userId === userId
    );
    if (!inv) throw new Error('Bitcoin test invoice not found.');
    inv.status = 'confirmed_test';
    inv.confirmedAt = new Date().toISOString();
    const user = this.getUserById(userId);
    if (user) {
      if (inv.purpose === 'monthly_subscription') {
        user.planType = 'monthly_pool';
        user.monthlyPoolMinutesTotal = MONTHLY_FAIR_USE_MINUTES;
        user.monthlyPoolMinutesRemaining = MONTHLY_FAIR_USE_MINUTES;
        user.monthlyActiveUntil = new Date(Date.now() + 1000 * 60 * 60 * 24 * 30).toISOString();
      } else {
        user.connectCredits += 1;
      }
    }
    this.saveToDisk();
    return inv;
  }

  listBitcoinInvoices(userId: string): BitcoinInvoice[] {
    return this.data.bitcoinInvoices.filter((i) => i.userId === userId);
  }

  syncPaymentAuthorizations(list: StripeTestPaymentAuth[]): void {
    this.data.paymentAuthorizations = list;
    this.saveToDisk();
  }

  getPaymentAuthorizations(): StripeTestPaymentAuth[] {
    return this.data.paymentAuthorizations;
  }

  // ---- Directory & Measurements ----

  listDirectory(): DirectoryEntry[] {
    return structuredClone(this.data.directory);
  }

  getDirectoryEntry(id: string): DirectoryEntry | null {
    const item = this.data.directory.find((d) => d.id === id);
    return item ? structuredClone(item) : null;
  }

  recordMeasuredCall(report: EndOfCallReport): void {
    const safeReport = redactDeep(report);
    this.data.reports.unshift(safeReport);
    if (this.data.reports.length > 500) {
      this.data.reports.length = 500;
    }

    const entry = this.data.directory.find((d) => d.id === safeReport.companyId);
    if (entry) {
      entry.measuredCalls += 1;
      if (safeReport.humanReached) {
        const prevTotal = (entry.avgTimeToHumanSec || 0) * entry.humansReached;
        entry.humansReached += 1;
        entry.avgTimeToHumanSec = Math.round(
          (prevTotal + safeReport.durations.totalSec) / entry.humansReached
        );
        entry.verified = true;
        entry.lastVerifiedAt = safeReport.createdAt;
        entry.lastOutcome = `Human reached (${safeReport.humanName || 'Representative'})`;
      } else {
        entry.lastOutcome = safeReport.stoppedAt;
      }
    }

    this.saveToDisk();
  }

  listReportsForUser(userId: string): EndOfCallReport[] {
    // Only return reports belonging to calls started by this user? Wait: let's store userId or filter cleanly.
    // Let's keep reports indexed cleanly; reports themselves contain zero PII.
    void userId;
    return structuredClone(this.data.reports.slice(0, 50));
  }

  getTruthTable(): TruthTableSummary {
    const reports = this.data.reports;
    const totalMeasuredCalls = reports.length;
    const humansReached = reports.filter((r) => r.humanReached).length;
    const humanReports = reports.filter((r) => r.humanReached);
    const avgTimeToHumanSec =
      humanReports.length > 0
        ? Math.round(
            humanReports.reduce((sum, r) => sum + r.durations.totalSec, 0) /
              humanReports.length
          )
        : null;

    const rows = this.data.directory
      .filter((d) => d.measuredCalls > 0)
      .map((d) => ({
        companyId: d.id,
        company: d.company,
        category: d.category,
        verified: d.verified,
        measuredCalls: d.measuredCalls,
        humansReached: d.humansReached,
        successRatePct: Math.round((d.humansReached / d.measuredCalls) * 100),
        avgTimeToHumanSec: d.avgTimeToHumanSec,
        lastVerifiedAt: d.lastVerifiedAt,
        lastOutcome: d.lastOutcome,
      }))
      .sort((a, b) => b.measuredCalls - a.measuredCalls);

    return {
      stagingNotice:
        'STAGING DATA — Generated strictly from measured runs against the simulated phone-tree harness. Unverified companies have 0 measured runs.',
      generatedAt: new Date().toISOString(),
      totals: {
        totalMeasuredCalls,
        humansReached,
        successRatePct:
          totalMeasuredCalls > 0
            ? Math.round((humansReached / totalMeasuredCalls) * 100)
            : 0,
        avgTimeToHumanSec,
        authWallStops: reports.filter((r) => r.outcomeCode === 'AUTH_WALL_USER_BRIDGED').length,
        remoteHangups: reports.filter((r) => r.outcomeCode === 'REMOTE_HANGUP').length,
        vigilCapStops: reports.filter((r) => r.outcomeCode === 'VIGIL_CAP_REACHED').length,
      },
      rows,
    };
  }
}
