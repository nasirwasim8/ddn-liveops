import React, { useEffect, useState } from 'react';
import {
  Activity,
  Cpu,
  HardDrive,
  Layers,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Sliders,
  Tag,
  Trash2,
  Users,
} from 'lucide-react';
import { api } from './api/client';
import RuntimeDashboard from './pages/RuntimeDashboard';
import TenantsPage from './pages/TenantsPage';
import BulkProvisionPage from './pages/BulkProvisionPage';
import TeardownPage from './pages/TeardownPage';
import AdminOpsPage from './pages/AdminOpsPage';
import WorkloadsPage from './pages/WorkloadsPage';
import LiveChatPage from './pages/LiveChatPage';
import InfiniaExplorerPage from './pages/InfiniaExplorerPage';
import UnlimitedTagsPage from './pages/UnlimitedTagsPage';
import CheckpointPage from './pages/CheckpointPage';
import ResetSettingsPage from './pages/ResetSettingsPage';

type TabId = 'runtime' | 'tenants' | 'bulk' | 'teardown' | 'admin' | 'workloads' | 'chat' | 'explorer' | 'tags' | 'checkpoint' | 'reset';

interface NavGroup {
  heading: string;
  items: { id: TabId; label: string; icon: React.ComponentType<{ className?: string }> }[];
}

const NAV_GROUPS: NavGroup[] = [
  {
    heading: 'OPERATIONS',
    items: [
      { id: 'runtime', label: 'Runtime Dashboard', icon: Activity },
      { id: 'admin', label: 'Admin Ops Under Load', icon: Sliders },
    ],
  },
  {
    heading: 'INFERENCE',
    items: [
      { id: 'workloads', label: 'Inference Workloads', icon: Cpu },
      { id: 'chat', label: 'Live AI Chat', icon: MessageSquare },
    ],
  },
  {
    heading: 'MULTI-TENANCY',
    items: [
      { id: 'tenants', label: 'Live Tenant Onboarding', icon: Users },
      { id: 'bulk', label: 'Bulk Provisioning', icon: Layers },
      { id: 'teardown', label: 'Teardown Wizard', icon: Trash2 },
    ],
  },
  {
    heading: 'STORAGE & RECOVERY',
    items: [
      { id: 'explorer', label: 'Infinia Explorer', icon: HardDrive },
      { id: 'tags', label: 'Unlimited Tags', icon: Tag },
      { id: 'checkpoint', label: 'App Checkpoint & Restore', icon: RotateCcw },
      { id: 'reset', label: 'Reset & Config', icon: RefreshCw },
    ],
  },
];

const TOP_TABS: { id: TabId; label: string }[] = [
  { id: 'runtime', label: 'Runtime' },
  { id: 'admin', label: 'Admin Ops' },
  { id: 'workloads', label: 'Inference' },
  { id: 'chat', label: 'Live Chat' },
  { id: 'tenants', label: 'Tenants' },
  { id: 'bulk', label: 'Bulk' },
  { id: 'explorer', label: 'Infinia Explorer' },
  { id: 'tags', label: 'Unlimited Tags' },
  { id: 'checkpoint', label: 'App Checkpoint' },
  { id: 'reset', label: 'Setup' },
];

export default function App() {
  const [tab, setTab] = useState<TabId>('runtime');
  const [health, setHealth] = useState<any>(null);

  useEffect(() => {
    const fetchHealth = async () => {
      try {
        setHealth(await api.getHealth());
      } catch {
        setHealth(null);
      }
    };
    fetchHealth();
    const id = setInterval(fetchHealth, 5000);
    return () => clearInterval(id);
  }, []);

  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-900 flex flex-col">
      {/* Top DDN Brand Header (aligned with Infinia 101) */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="flex h-14 items-center justify-between px-5">
          <div className="flex items-center gap-3">
            <img src="/logo-ddn.svg" alt="DDN" className="h-6 w-auto" />
            <div className="h-5 w-px bg-slate-200" />
            <div className="flex items-center gap-2 text-xs font-semibold tracking-wide">
              <span className="text-slate-400">BUILD.DDN:</span>
              <span className="-ml-2 text-blue-600">INFINIA</span>
            </div>
            <span className="hidden rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 text-[11px] font-semibold text-blue-700 md:inline-block">
              INFERENCE DEMO
            </span>
          </div>

          {/* Top Navigation Shortcuts */}
          <nav className="hidden items-center gap-1 lg:flex">
            {TOP_TABS.map((t) => {
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setTab(t.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-blue-50 text-blue-700 font-semibold'
                      : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </nav>

          {/* Right Status Pill */}
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700">
              <span
                className={`h-2 w-2 rounded-full ${health ? 'bg-emerald-500' : 'bg-rose-500'}`}
              />
              Infinia 2.5 ·{' '}
              <span className="font-semibold uppercase text-blue-600">
                {health?.mode || 'offline'}
              </span>
            </span>
          </div>
        </div>

        {/* Tagline Strip */}
        <div className="border-t border-slate-100 bg-slate-50/70 px-5 py-1.5 text-[10px] font-medium tracking-widest text-slate-400">
          UNIFIED DATA PLANE (S3 · KV CACHE) &nbsp;·&nbsp; AGENTIC TRACE WORKLOADS &nbsp;·&nbsp; ZERO-TRUST MULTI-TENANCY &nbsp;·&nbsp; UNLIMITED TAGS &nbsp;·&nbsp; ZERO-DISRUPTION OPS &nbsp;·&nbsp; FAST GPU RECOVERY
        </div>
      </header>

      {/* Body: Left Sidebar + Main Workspace */}
      <div className="flex flex-1">
        <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white px-4 py-6 md:flex md:flex-col">
          <div className="flex-1 space-y-6">
            {NAV_GROUPS.map((group) => (
              <div key={group.heading}>
                <div className="mb-2 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  {group.heading}
                </div>
                <div className="space-y-1">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = tab === item.id;
                    return (
                      <button
                        key={item.id}
                        onClick={() => setTab(item.id)}
                        className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] whitespace-nowrap transition ${
                          active
                            ? 'bg-blue-50 font-semibold text-blue-700'
                            : 'font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                        }`}
                      >
                        <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                        <span className="truncate">{item.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>

          <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-600">
            <div className="flex items-center justify-between">
              <span className="text-slate-500">Backend API</span>
              <span className="font-mono font-medium text-slate-800">:8010</span>
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span className="text-slate-500">Frontend UI</span>
              <span className="font-mono font-medium text-slate-800">:5180</span>
            </div>
            <div className="mt-1 flex items-center justify-between">
              <span className="text-slate-500">Status</span>
              <span className={health ? 'font-semibold text-emerald-600' : 'font-semibold text-rose-600'}>
                {health ? 'Connected' : 'Offline'}
              </span>
            </div>
          </div>
        </aside>

        <main className="flex-1 overflow-y-auto px-6 py-7 lg:px-10">
          <div className="mx-auto max-w-6xl">
            {tab === 'runtime' && <RuntimeDashboard />}
            {tab === 'tenants' && <TenantsPage />}
            {tab === 'bulk' && <BulkProvisionPage />}
            {tab === 'teardown' && <TeardownPage />}
            {tab === 'admin' && <AdminOpsPage />}
            {tab === 'workloads' && <WorkloadsPage onNavigate={(t) => setTab(t as TabId)} />}
            {tab === 'chat' && <LiveChatPage onNavigate={(t) => setTab(t)} />}
            {tab === 'explorer' && <InfiniaExplorerPage />}
            {tab === 'tags' && <UnlimitedTagsPage />}
            {tab === 'checkpoint' && <CheckpointPage />}
            {tab === 'reset' && <ResetSettingsPage />}
          </div>
        </main>
      </div>
    </div>
  );
}
