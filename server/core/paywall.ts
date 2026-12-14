import crypto from 'node:crypto';
import type { BitcoinInvoice, BillingPlanType, PaymentAuthStatus } from '../../shared/types.ts';

export const PAY_PER_CONNECT_CENTS = 500; // $5.00
export const MONTHLY_SUB_CENTS = 899; // $8.99
export const MONTHLY_FAIR_USE_MINUTES = 180;

export interface StripeTestPaymentAuth {
  authId: string;
  userId: string;
  callId: string | null;
  mode: 'stripe_test_mode';
  paymentIntentId: string;
  amountCents: number;
  status: 'requires_capture' | 'succeeded' | 'canceled';
  createdAt: string;
  settledAt: string | null;
  reason: string;
}

/**
 * Stripe TEST MODE + Bitcoin testnet checkout engine.
 * Runs completely self-contained in test mode with zero live keys or real funds.
 */
export class PaywallEngine {
  private authorizations = new Map<string, StripeTestPaymentAuth>();

  authorizePerConnect(userId: string): StripeTestPaymentAuth {
    const id = `auth_test_${crypto.randomUUID().slice(0, 10)}`;
    const auth: StripeTestPaymentAuth = {
      authId: id,
      userId,
      callId: null,
      mode: 'stripe_test_mode',
      paymentIntentId: `pi_test_${crypto.randomBytes(8).toString('hex')}`,
      amountCents: PAY_PER_CONNECT_CENTS,
      status: 'requires_capture',
      createdAt: new Date().toISOString(),
      settledAt: null,
      reason: 'Pre-authorized $5.00 hold at call start (Stripe Test Mode).',
    };
    this.authorizations.set(id, auth);
    return auth;
  }

  attachCall(authId: string, callId: string): void {
    const auth = this.authorizations.get(authId);
    if (auth) {
      auth.callId = callId;
    }
  }

  captureOnHumanConnect(authId: string, humanName: string): StripeTestPaymentAuth | null {
    const auth = this.authorizations.get(authId);
    if (!auth) return null;
    if (auth.status === 'succeeded') return auth;
    if (auth.status === 'canceled') return auth;

    auth.status = 'succeeded';
    auth.settledAt = new Date().toISOString();
    auth.reason = `Captured $5.00 on confirmed human connect (${humanName}).`;
    return auth;
  }

  voidOnFailure(authId: string, failureReason: string): StripeTestPaymentAuth | null {
    const auth = this.authorizations.get(authId);
    if (!auth) return null;
    if (auth.status === 'succeeded' || auth.status === 'canceled') return auth;

    auth.status = 'canceled';
    auth.settledAt = new Date().toISOString();
    auth.reason = `Voided $5.00 hold: ${failureReason}`;
    return auth;
  }

  getAuthorization(authId: string): StripeTestPaymentAuth | null {
    return this.authorizations.get(authId) || null;
  }

  loadAuthorizations(list: StripeTestPaymentAuth[]): void {
    for (const item of list) {
      this.authorizations.set(item.authId, item);
    }
  }

  exportAuthorizations(): StripeTestPaymentAuth[] {
    return Array.from(this.authorizations.values());
  }

  createBitcoinTestInvoice(
    userId: string,
    purpose: 'connect_credit' | 'monthly_subscription'
  ): BitcoinInvoice {
    const usdCents = purpose === 'monthly_subscription' ? MONTHLY_SUB_CENTS : PAY_PER_CONNECT_CENTS;
    // Simulated testnet display rate ($95,000/BTC test peg)
    const btcAmount = (usdCents / 100 / 95000).toFixed(8);
    const shortHash = crypto.randomBytes(16).toString('hex');
    const testnetAddress = `tb1qcall4metest${shortHash.slice(0, 22)}`;
    const invoiceId = `btc_test_${crypto.randomUUID().slice(0, 10)}`;

    return {
      invoiceId,
      userId,
      purpose,
      usdCents,
      btcAmount,
      testnetAddress,
      bip21Uri: `bitcoin:${testnetAddress}?amount=${btcAmount}&label=Call4MeTestnet`,
      status: 'pending_test_payment',
      createdAt: new Date().toISOString(),
      confirmedAt: null,
    };
  }

  static mapAuthToPaymentStatus(auth: StripeTestPaymentAuth | null): PaymentAuthStatus {
    if (!auth) return 'none';
    if (auth.status === 'requires_capture') return 'authorized';
    if (auth.status === 'succeeded') return 'captured';
    return 'voided';
  }

  static computeMeteredMinutes(totalSimulatedSec: number): number {
    if (totalSimulatedSec <= 0) return 1;
    return Math.max(1, Math.ceil(totalSimulatedSec / 60));
  }

  static describeSettlement(
    planType: BillingPlanType,
    status: PaymentAuthStatus,
    minutesDeducted: number
  ): string {
    if (planType === 'monthly_pool') {
      return `Deducted ${minutesDeducted} metered min from monthly fair-use pool.`;
    }
    if (status === 'captured') {
      return 'Captured $5.00 in Stripe test mode after confirmed human connect.';
    }
    if (status === 'voided') {
      return 'Voided $5.00 authorization in Stripe test mode — $0.00 charged.';
    }
    return 'Stripe test authorization pending.';
  }
}
