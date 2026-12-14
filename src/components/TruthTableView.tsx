import { RefreshCw } from 'lucide-react';
import type { TruthTableSummary } from '../../shared/types.ts';

interface TruthTableViewProps {
  truthTable: TruthTableSummary | null;
  loading: boolean;
  onRefresh: () => void;
  onGoToDialer: () => void;
}

export function TruthTableView({
  truthTable,
  loading,
  onRefresh,
  onGoToDialer,
}: TruthTableViewProps) {
  const totals = truthTable?.totals;

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Public Truth Table
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {truthTable?.stagingNotice ||
              'STAGING DATA — Generated strictly from measured runs against the simulated harness.'}
          </p>
        </div>

        <button
          type="button"
          onClick={onRefresh}
          disabled={loading}
          className="min-h-[44px] px-4 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 flex items-center gap-2 whitespace-nowrap shrink-0 transition-colors"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Measurements</span>
        </button>
      </div>

      {/* Aggregate KPI Grid (tabular-nums) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Measured Calls</div>
          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
            {totals?.totalMeasuredCalls ?? 0}
          </div>
          <div className="text-xs text-slate-500 mt-1">Staging simulated runs</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Humans Reached</div>
          <div className="text-2xl font-bold text-emerald-700 font-mono tabular-nums mt-1">
            {totals?.humansReached ?? 0}
          </div>
          <div className="text-xs text-slate-500 font-mono tabular-nums mt-1">
            Success rate: {totals?.successRatePct ?? 0}%
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Avg Time to Human</div>
          <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
            {totals?.avgTimeToHumanSec !== null && totals?.avgTimeToHumanSec !== undefined
              ? `${totals.avgTimeToHumanSec}s`
              : '—'}
          </div>
          <div className="text-xs text-slate-500 mt-1">Simulated clock seconds</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 sm:p-5">
          <div className="text-xs font-medium text-slate-500">Honest Non-Human Stops</div>
          <div className="text-xs text-slate-700 font-mono tabular-nums mt-2 space-y-1">
            <div>Auth walls: {totals?.authWallStops ?? 0}</div>
            <div>Remote hangups: {totals?.remoteHangups ?? 0}</div>
            <div>2h vigil caps: {totals?.vigilCapStops ?? 0}</div>
          </div>
        </div>
      </div>

      {/* Measured Companies Table */}
      <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        {!truthTable || truthTable.rows.length === 0 ? (
          <div className="p-8 text-center space-y-3">
            <h2 className="text-base font-bold text-slate-900">
              No measured calls recorded yet
            </h2>
            <p className="text-sm text-slate-600 max-w-md mx-auto">
              Every company starts unverified with zero fabricated metrics. Run a simulated call in the Dialer to write the first measured outcome here.
            </p>
            <button
              type="button"
              onClick={onGoToDialer}
              className="min-h-[44px] px-5 py-2.5 rounded-xl bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-xs font-semibold transition-colors"
            >
              Run a Simulated Call
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Company</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Runs</th>
                  <th className="py-3 px-4 text-right">Humans</th>
                  <th className="py-3 px-4 text-right">Rate</th>
                  <th className="py-3 px-4 text-right">Avg Time</th>
                  <th className="py-3 px-4">Latest Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {truthTable.rows.map((row) => (
                  <tr key={row.companyId} className="hover:bg-slate-50/70">
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{row.company}</div>
                      <div className="text-xs text-slate-500">{row.category}</div>
                    </td>
                    <td className="py-3 px-4 text-xs font-semibold">
                      <span className={row.verified ? 'text-emerald-700' : 'text-amber-700'}>
                        {row.verified ? 'VERIFIED' : 'UNVERIFIED'}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                      {row.measuredCalls}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                      {row.humansReached}
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                      {row.successRatePct}%
                    </td>
                    <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-800">
                      {row.avgTimeToHumanSec !== null ? `${row.avgTimeToHumanSec}s` : '—'}
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 max-w-xs truncate">
                      {row.lastOutcome || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
