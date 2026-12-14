import { useEffect, useState } from 'react';
import { Bitcoin, CheckCircle2, CreditCard, ShieldCheck } from 'lucide-react';
import type { BillingPlanType, BitcoinInvoice, PublicUser } from '../../shared/types.ts';
import { api } from '../lib/api.ts';

interface PricingViewProps {
  user: PublicUser | null;
  onRequireAuth: () => void;
  onUserUpdated: (user: PublicUser) => void;
}

export function PricingView({ user, onRequireAuth, onUserUpdated }: PricingViewProps) {
  const [authorizations, setAuthorizations] = useState<
    Array<{
      authId: string;
      paymentIntentId: string;
      amountCents: number;
      status: string;
      reason: string;
      createdAt: string;
    }>
  >([]);
  const [invoices, setInvoices] = useState<BitcoinInvoice[]>([]);
  const [activeInvoice, setActiveInvoice] = useState<BitcoinInvoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const loadBilling = async () => {
    if (!user) return;
    try {
      const data = await api.getBillingStatus();
      setAuthorizations(data.authorizations);
      setInvoices(data.bitcoinInvoices);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadBilling();
  }, [user?.id, user?.planType, user?.monthlyPoolMinutesRemaining]);

  const handleSelectPlan = async (planType: BillingPlanType) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.switchPlan(planType);
      onUserUpdated(res.user);
      setMessage(
        planType === 'monthly_pool'
          ? 'Monthly fair-use plan active (Stripe test mode: 180 minutes credited).'
          : 'Pay-per-connect active (Stripe test mode: $5 hold authorized per call, captured only when a human connects).'
      );
      await loadBilling();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBtcInvoice = async (
    purpose: 'connect_credit' | 'monthly_subscription'
  ) => {
    if (!user) {
      onRequireAuth();
      return;
    }
    setBusy(true);
    setMessage(null);
    try {
      const res = await api.createBitcoinInvoice(purpose);
      setActiveInvoice(res.invoice);
      await loadBilling();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmBtc = async (invoiceId: string) => {
    setBusy(true);
    try {
      const res = await api.confirmBitcoinInvoice(invoiceId);
      setActiveInvoice(res.invoice);
      onUserUpdated(res.user);
      setMessage('Bitcoin testnet payment marked confirmed (staging test pattern).');
      await loadBilling();
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <div className="max-w-3xl">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          Plain Pricing. Pay Only When a Human Answers.
        </h1>
        <p className="text-sm text-slate-600 mt-2 leading-relaxed">
          No trials with traps, no auto-converting subscriptions, and no hidden fees. Both card billing (Stripe Test Mode) and Bitcoin testnet checkout are available right below.
        </p>
      </div>

      {/* What "successful" means */}
      <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6 grid grid-cols-1 md:grid-cols-3 gap-5">
        <div>
          <h2 className="text-sm font-bold text-slate-900">What "successful" means</h2>
          <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
            A named human representative picks up and your browser WebRTC bridge connects. Bots, keypad loops, and hold queues do not count.
          </p>
        </div>
        <div>
          <h2 className="text-sm font-bold text-slate-900">When $0 is charged</h2>
          <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
            If the line drops, hits the 2-hour hold vigil cap, or stops early at an identity check before a human answers, the $5.00 hold is voided immediately.
          </p>
        </div>
        <div>
          <h2 className="text-sm font-bold text-slate-900">No trials with traps</h2>
          <p className="text-xs text-slate-600 mt-1.5 leading-relaxed">
            Choose per-connect or monthly explicitly. Cancel or switch anytime with one click and zero retention dark patterns.
          </p>
        </div>
      </div>

      {message && (
        <div className="p-3.5 rounded-xl bg-slate-900 text-white text-xs font-medium">
          {message}
        </div>
      )}

      {/* Two Plan Cards with Stripe Test Mode Card + Bitcoin Testnet Checkout side by side */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Shape A: $5 Pay-per-connect */}
        <div
          className={`bg-white rounded-2xl border p-6 flex flex-col justify-between ${
            user?.planType === 'pay_per_connect'
              ? 'border-[#1D4ED8]'
              : 'border-slate-200'
          }`}
        >
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-lg font-bold text-slate-900">Pay Per Human Connect</h2>
              <span className="text-xs font-mono text-slate-500">Stripe Test Mode</span>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5">
              <span className="text-3xl font-extrabold text-slate-900 font-mono tabular-nums">
                $5.00
              </span>
              <span className="text-xs text-slate-500">per confirmed human connect</span>
            </div>
            <p className="text-sm text-slate-600 mt-3">
              We authorize a $5.00 hold at call start. We capture it only if a named human connects; otherwise we void the hold automatically.
            </p>
          </div>

          <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSelectPlan('pay_per_connect')}
              className={`flex-1 min-h-[48px] px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                user?.planType === 'pay_per_connect'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-[#1D4ED8] hover:bg-[#1E40AF] text-white'
              }`}
            >
              {user?.planType === 'pay_per_connect' ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Active Card Plan</span>
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" />
                  <span>Use Card ($5 Hold)</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleCreateBtcInvoice('connect_credit')}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-900 text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
            >
              <Bitcoin className="w-4 h-4 text-amber-600" />
              <span>Bitcoin ($5 Test)</span>
            </button>
          </div>
        </div>

        {/* Shape B: $8.99/mo Fair-use Pool */}
        <div
          className={`bg-white rounded-2xl border p-6 flex flex-col justify-between ${
            user?.planType === 'monthly_pool'
              ? 'border-[#1D4ED8]'
              : 'border-slate-200'
          }`}
        >
          <div>
            <div className="flex items-baseline justify-between gap-2">
              <h2 className="text-lg font-bold text-slate-900">Monthly Vigil Pool</h2>
              <span className="text-xs font-mono text-slate-500">Metered 180 min/mo</span>
            </div>
            <div className="mt-3 flex items-baseline gap-1.5">
              <span className="text-3xl font-extrabold text-slate-900 font-mono tabular-nums">
                $8.99
              </span>
              <span className="text-xs text-slate-500">per month · 180 fair-use minutes</span>
            </div>
            <p className="text-sm text-slate-600 mt-3">
              For frequent callers. Includes 180 metered vigil minutes per month with no per-connect fee.
            </p>
            {user?.planType === 'monthly_pool' && (
              <div className="mt-4 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div className="flex justify-between text-xs font-medium text-slate-700 mb-1.5">
                  <span>Fair-use pool remaining</span>
                  <span className="font-mono tabular-nums">
                    {user.monthlyPoolMinutesRemaining} / {user.monthlyPoolMinutesTotal} min
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full bg-[#1D4ED8]"
                    style={{
                      width: `${Math.min(
                        100,
                        Math.round(
                          (user.monthlyPoolMinutesRemaining /
                            Math.max(1, user.monthlyPoolMinutesTotal)) *
                            100
                        )
                      )}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="mt-6 pt-5 border-t border-slate-100 flex flex-col sm:flex-row gap-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSelectPlan('monthly_pool')}
              className={`flex-1 min-h-[48px] px-4 py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                user?.planType === 'monthly_pool'
                  ? 'bg-emerald-700 text-white'
                  : 'bg-[#1D4ED8] hover:bg-[#1E40AF] text-white'
              }`}
            >
              {user?.planType === 'monthly_pool' ? (
                <>
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Active Monthly Plan</span>
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" />
                  <span>Start Monthly ($8.99 Test)</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={busy}
              onClick={() => handleCreateBtcInvoice('monthly_subscription')}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-slate-300 hover:bg-slate-50 text-slate-900 text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
            >
              <Bitcoin className="w-4 h-4 text-amber-600" />
              <span>Bitcoin ($8.99 Test)</span>
            </button>
          </div>
        </div>
      </div>

      {/* Bitcoin Testnet Invoice Drawer */}
      {activeInvoice && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-bold text-slate-900">
                <Bitcoin className="w-4 h-4 text-amber-600" />
                <span>Bitcoin Testnet Checkout (Manual Test Pattern — No Real Funds)</span>
              </div>
              <div className="text-xs text-slate-600 font-mono">
                Amount: {activeInvoice.btcAmount} tBTC (${(activeInvoice.usdCents / 100).toFixed(2)})
              </div>
              <div className="text-xs text-slate-600 font-mono break-all">
                Address: {activeInvoice.testnetAddress}
              </div>
              <div className="text-xs font-semibold text-slate-800">
                Status:{' '}
                {activeInvoice.status === 'confirmed_test'
                  ? 'Confirmed (Test Mode)'
                  : 'Awaiting test confirmation'}
              </div>
            </div>

            {activeInvoice.status !== 'confirmed_test' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleConfirmBtc(activeInvoice.invoiceId)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
              >
                Simulate Testnet Confirmation
              </button>
            )}
          </div>
        </div>
      )}

      {/* Recent Stripe Test Mode Authorizations Ledger */}
      {user && (authorizations.length > 0 || invoices.length > 0) && (
        <div className="bg-white rounded-2xl border border-slate-200 p-5 sm:p-6">
          <div className="flex items-center gap-2 mb-3">
            <ShieldCheck className="w-4 h-4 text-slate-700" />
            <h2 className="text-sm font-bold text-slate-900">
              Recent Test-Mode Settlement Ledger
            </h2>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {authorizations.map((a) => (
              <div key={a.authId} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="font-mono text-slate-700">{a.paymentIntentId}</div>
                <div className="text-slate-600">{a.reason}</div>
                <div className="font-mono font-semibold text-slate-900">
                  {a.status === 'succeeded'
                    ? '$5.00 captured'
                    : a.status === 'canceled'
                      ? '$0.00 voided'
                      : '$5.00 held'}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
