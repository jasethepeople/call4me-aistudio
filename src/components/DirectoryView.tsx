import { useMemo, useState } from 'react';
import { Phone, Search } from 'lucide-react';
import type { DirectoryEntry } from '../../shared/types.ts';

interface DirectoryViewProps {
  entries: DirectoryEntry[];
  onDialCompany: (companyId: string) => void;
}

export function DirectoryView({ entries, onDialCompany }: DirectoryViewProps) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'verified' | 'unverified'>('all');

  const verifiedCount = useMemo(
    () => entries.filter((e) => e.verified).length,
    [entries]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((item) => {
      if (filter === 'verified' && !item.verified) return false;
      if (filter === 'unverified' && item.verified) return false;
      if (!q) return true;
      return (
        item.company.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        item.menuPath.toLowerCase().includes(q)
      );
    });
  }, [entries, query, filter]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Shortcut Book
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            25 major support lines seeded as <span className="font-semibold text-slate-800">UNVERIFIED</span>. A line becomes verified only after a measured simulated run reaches a human.
          </p>
        </div>
        <div className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
          {verifiedCount} verified · {entries.length - verifiedCount} unverified
        </div>
      </div>

      <div className="flex flex-col sm:flex-row gap-3 mb-6">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by company, category, or menu path..."
            className="w-full min-h-[44px] pl-10 pr-4 rounded-xl border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
          />
        </div>

        <div className="inline-flex p-1 bg-slate-200/70 rounded-xl shrink-0">
          {(['all', 'verified', 'unverified'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`min-h-[38px] px-3.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap ${
                filter === tab
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab === 'all' ? 'All Lines' : tab === 'verified' ? 'Verified' : 'Unverified'}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 divide-y divide-slate-100">
        {filtered.map((entry) => (
          <div
            key={entry.id}
            className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-slate-50/70 transition-colors"
          >
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h2 className="text-base font-bold text-slate-900">{entry.company}</h2>
                <span className="text-xs text-slate-500">
                  <span>{entry.category}</span>
                  <span aria-hidden="true"> · </span>
                  <span className="font-mono">{entry.supportNumber}</span>
                  <span aria-hidden="true"> · </span>
                  <span
                    className={
                      entry.verified
                        ? 'font-semibold text-emerald-700'
                        : 'font-semibold text-amber-700'
                    }
                  >
                    {entry.verified ? 'VERIFIED' : 'UNVERIFIED'}
                  </span>
                </span>
              </div>

              <div className="text-xs text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
                <span>
                  Menu path: <code className="font-mono text-slate-900">{entry.menuPath}</code>
                </span>
                <span>
                  Escalation phrase:{' '}
                  <span className="italic text-slate-800">
                    "{entry.escalationPhrases[0]}"
                  </span>
                </span>
              </div>

              <div className="text-xs text-slate-500 font-mono tabular-nums">
                <span>Measured runs: {entry.measuredCalls}</span>
                <span aria-hidden="true"> · </span>
                <span>Humans reached: {entry.humansReached}</span>
                <span aria-hidden="true"> · </span>
                <span>
                  Avg time-to-human:{' '}
                  {entry.avgTimeToHumanSec !== null ? `${entry.avgTimeToHumanSec}s` : '—'}
                </span>
                <span aria-hidden="true"> · </span>
                <span>
                  Last verified:{' '}
                  {entry.lastVerifiedAt
                    ? new Date(entry.lastVerifiedAt).toLocaleDateString()
                    : 'Never'}
                </span>
              </div>
            </div>

            <div className="shrink-0">
              <button
                type="button"
                onClick={() => onDialCompany(entry.id)}
                className="min-h-[44px] w-full lg:w-auto px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
              >
                <Phone className="w-3.5 h-3.5" />
                <span>Dial Line</span>
              </button>
            </div>
          </div>
        ))}

        {filtered.length === 0 && (
          <div className="p-8 text-center text-sm text-slate-500">
            No support lines match that filter yet.
          </div>
        )}
      </div>
    </div>
  );
}
