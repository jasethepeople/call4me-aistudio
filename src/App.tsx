import { useCallback, useEffect, useState } from 'react';
import type {
  DirectoryEntry,
  PublicUser,
  TreeScenarioId,
  TruthTableSummary,
} from '../shared/types.ts';
import { AuthModal } from './components/AuthModal.tsx';
import { DialerView } from './components/DialerView.tsx';
import { DirectoryView } from './components/DirectoryView.tsx';
import { Header, type AppTab } from './components/Header.tsx';
import { PricingView } from './components/PricingView.tsx';
import { TruthTableView } from './components/TruthTableView.tsx';
import { api, setAuthToken } from './lib/api.ts';

export default function App() {
  const [activeTab, setActiveTab] = useState<AppTab>('dialer');
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);

  const [directory, setDirectory] = useState<DirectoryEntry[]>([]);
  const [scenarios, setScenarios] = useState<
    Array<{ id: TreeScenarioId; label: string; description: string }>
  >([]);
  const [selectedCompanyId, setSelectedCompanyId] = useState<string>('wells-fargo');

  const [truthTable, setTruthTable] = useState<TruthTableSummary | null>(null);
  const [loadingTruth, setLoadingTruth] = useState(false);

  const loadDirectoryAndTruth = useCallback(async () => {
    setLoadingTruth(true);
    try {
      const [dirRes, truthRes] = await Promise.all([
        api.getDirectory(),
        api.getTruthTable(),
      ]);
      setDirectory(dirRes.entries);
      setScenarios(dirRes.scenarios);
      setTruthTable(truthRes);
    } catch {
      // handled cleanly by empty UI state
    } finally {
      setLoadingTruth(false);
    }
  }, []);

  useEffect(() => {
    void loadDirectoryAndTruth();
  }, [loadDirectoryAndTruth]);

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setAuthToken(null);
    setUser(null);
  };

  const handleDialFromDirectory = (companyId: string) => {
    setSelectedCompanyId(companyId);
    setActiveTab('dialer');
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F7FA] text-slate-900 pb-20 md:pb-8">
      <Header
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        user={user}
        onOpenAuth={() => setAuthModalOpen(true)}
        onLogout={handleLogout}
      />

      <main className="flex-1">
        {activeTab === 'dialer' && (
          <DialerView
            user={user}
            directory={directory}
            scenarios={scenarios}
            selectedCompanyId={selectedCompanyId}
            onSelectCompanyId={setSelectedCompanyId}
            onRequireAuth={() => setAuthModalOpen(true)}
            onUserUpdated={setUser}
            onCallCompleted={() => void loadDirectoryAndTruth()}
          />
        )}

        {activeTab === 'directory' && (
          <DirectoryView
            entries={directory}
            onDialCompany={handleDialFromDirectory}
          />
        )}

        {activeTab === 'truth' && (
          <TruthTableView
            truthTable={truthTable}
            loading={loadingTruth}
            onRefresh={() => void loadDirectoryAndTruth()}
            onGoToDialer={() => setActiveTab('dialer')}
          />
        )}

        {activeTab === 'pricing' && (
          <PricingView
            user={user}
            onRequireAuth={() => setAuthModalOpen(true)}
            onUserUpdated={setUser}
          />
        )}
      </main>

      <footer className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 border-t border-slate-200/80 text-xs text-slate-500 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
        <span>Call4Me · Simulated Staging Harness · Zero audio recording</span>
        <span>Minimal accounts (username + PIN) · No trackers or analytics</span>
      </footer>

      <AuthModal
        open={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={(u) => setUser(u)}
      />
    </div>
  );
}
