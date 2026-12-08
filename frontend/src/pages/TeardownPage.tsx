import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  ShieldAlert,
  Terminal,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';

const PROTECTED_TENANTS = new Set(['red', 'default', 'root', 'system', 'admin', 'ddn']);

export default function TeardownPage() {
  const [clusterTree, setClusterTree] = useState<any>(null);
  const [selectedTenant, setSelectedTenant] = useState<string>('');
  const [confirmText, setConfirmText] = useState('');
  const [cliEntries, setCliEntries] = useState<any[]>([]);
  const [resultMsg, setResultMsg] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadTree = async () => {
    setLoading(true);
    setError('');
    try {
      const tree = await api.getClusterTree();
      setClusterTree(tree);
      const allTenants = tree?.tenants || [];
      const firstRemovable = allTenants.find(
        (t: any) => !PROTECTED_TENANTS.has(String(t.name || '').toLowerCase())
      );
      if (allTenants.length > 0) {
        if (!selectedTenant || !allTenants.some((t: any) => t.name === selectedTenant)) {
          setSelectedTenant(firstRemovable ? firstRemovable.name : allTenants[0].name);
          setConfirmText('');
        }
      } else {
        setSelectedTenant('');
        setConfirmText('');
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadTree();
  }, []);

  const allTenants = clusterTree?.tenants || [];
  const activeTenantObj = allTenants.find((t: any) => t.name === selectedTenant);
  const isProtected = PROTECTED_TENANTS.has(String(selectedTenant || '').toLowerCase());
  const isConfirmed = Boolean(selectedTenant && !isProtected && confirmText.trim() === selectedTenant);

  const handleTeardown = async () => {
    if (!isConfirmed || !selectedTenant) return;
    setBusy(true);
    setError('');
    setResultMsg('');
    setCliEntries([
      {
        step: 'init',
        command: `teardown --tenant ${selectedTenant}`,
        output: `⏳ Starting safe teardown of '${selectedTenant}' on DDN Infinia 2.5...`,
        status: 'running',
      },
    ]);

    const pollId = window.setInterval(async () => {
      try {
        const logRes = await api.getTenantsLiveLog('teardown');
        if (logRes?.entries?.length) {
          setCliEntries(logRes.entries);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 500);

    try {
      const res = await api.teardownTenant(selectedTenant, activeTenantObj?.admin || undefined);
      setResultMsg(`Successfully tore down tenant '${res.tenant}' and all its resources in ${res.duration_ms} ms.`);
      setConfirmText('');
      try {
        const logRes = await api.getTenantsLiveLog('teardown');
        if (logRes?.entries?.length) setCliEntries(logRes.entries);
      } catch {
        // ignore
      }
      await loadTree();
    } catch (e: any) {
      setError(e.message);
      try {
        const logRes = await api.getTenantsLiveLog('teardown');
        if (logRes?.entries?.length) setCliEntries(logRes.entries);
      } catch {
        // ignore
      }
    } finally {
      window.clearInterval(pollId);
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Trash2 className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Teardown Wizard</h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                Safe Tenant Removal
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Safely remove a tenant and all of its resources (buckets, S3 service, subtenants, and user) directly on Infinia 2.5.
            </p>
          </div>
        </div>

        <button
          disabled={loading || busy}
          onClick={loadTree}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-2xs hover:bg-slate-50 disabled:opacity-50"
        >
          <RefreshCw className={`h-4 w-4 text-blue-600 ${loading ? 'animate-spin' : ''}`} /> Refresh Tenants
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}
      {resultMsg && (
        <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
          <span>{resultMsg}</span>
        </div>
      )}

      {/* Step 1: Select Tenant */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">1. Select Tenant</h2>
          <span className="text-xs text-slate-500">{allTenants.length} tenant(s) on cluster</span>
        </div>
        {allTenants.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 p-3.5 text-sm text-slate-600">
            <ShieldAlert className="h-4 w-4 text-blue-600" />
            <span>No tenants returned from Infinia management API yet.</span>
          </div>
        ) : (
          <select
            value={selectedTenant}
            disabled={busy}
            onChange={(e) => {
              setSelectedTenant(e.target.value);
              setConfirmText('');
              setError('');
            }}
            className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2.5 text-sm font-mono font-medium text-slate-900 focus:border-blue-500 focus:outline-none"
          >
            {allTenants.map((t: any) => {
              const prot = PROTECTED_TENANTS.has(String(t.name || '').toLowerCase());
              return (
                <option key={t.name} value={t.name}>
                  {t.name}{prot ? ' (Protected — Baseline Tenant A)' : ''}
                </option>
              );
            })}
          </select>
        )}
      </div>

      {/* Step 2: Resources to be Deleted */}
      {activeTenantObj && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3">
          <h2 className="text-base font-semibold text-slate-900">2. Resources to be Deleted</h2>
          <div className="rounded-lg border border-slate-100 bg-slate-50/70 p-4 font-mono text-xs space-y-2">
            <div className="flex items-center gap-2 font-semibold text-rose-700">
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>Tenant: {activeTenantObj.name}</span>
            </div>
            {activeTenantObj.subtenants?.length > 0 ? (
              activeTenantObj.subtenants.map((sub: string) => (
                <div key={sub} className="flex items-center gap-2 pl-5 text-amber-700 font-medium">
                  <Trash2 className="h-3.5 w-3.5 shrink-0" />
                  <span>Subtenant: {sub}</span>
                </div>
              ))
            ) : (
              <div className="pl-5 text-slate-400">No subtenants</div>
            )}
            {activeTenantObj.admin && (
              <div className="flex items-center gap-2 pl-10 text-slate-600">
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>User: {activeTenantObj.admin}</span>
              </div>
            )}
            <div className="flex items-center gap-2 pl-10 text-slate-500">
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span>S3 Service &amp; Buckets (if present): {activeTenantObj.name}obj</span>
            </div>
          </div>
        </div>
      )}

      {/* Step 3: Confirmation Box */}
      {activeTenantObj && isProtected && (
        <div className="flex items-center gap-3 rounded-xl border border-blue-200 bg-blue-50/70 p-4 text-sm text-blue-900">
          <ShieldAlert className="h-5 w-5 shrink-0 text-blue-600" />
          <span>
            <strong>Protected Baseline Tenant:</strong> <span className="font-mono font-semibold">{selectedTenant}</span> hosts Tenant A and shared demo buckets, so teardown is disabled for safety. Select <span className="font-mono font-semibold">liveops-tenant-b</span> or any bulk test tenant to execute teardown.
          </span>
        </div>
      )}
      {activeTenantObj && !isProtected && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-5 space-y-4">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="h-5 w-5 shrink-0 text-rose-600 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-rose-800">This action cannot be undone</h3>
              <p className="mt-0.5 text-xs text-rose-700">
                All buckets, objects, S3 services, subtenants, and users under{' '}
                <strong className="font-mono">{selectedTenant}</strong> will be permanently deleted.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block text-xs font-medium text-slate-700">
              Type <strong className="font-mono text-slate-900">{selectedTenant}</strong> to confirm:
            </label>
            <input
              type="text"
              value={confirmText}
              disabled={busy}
              onChange={(e) => setConfirmText(e.target.value)}
              placeholder={selectedTenant}
              className="w-full rounded-lg border-2 border-rose-300 bg-white px-3.5 py-2 font-mono text-sm text-slate-900 focus:border-rose-500 focus:outline-none"
            />
          </div>

          <button
            disabled={!isConfirmed || busy}
            onClick={handleTeardown}
            className="flex w-full items-center justify-center gap-2 rounded-lg bg-rose-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-rose-700 disabled:opacity-40 transition"
          >
            <Trash2 className="h-4 w-4" />
            {busy ? `Tearing Down ${selectedTenant}...` : 'Execute Teardown'}
          </button>
        </div>
      )}

      {/* Live Teardown CLI Monitor */}
      <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-200 shadow-xs">
        <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
          <div className="flex items-center gap-2 font-mono text-slate-300">
            <Terminal className="h-4 w-4 text-blue-400" />
            <span>Runtime Live CLI Monitor (Teardown Wizard)</span>
          </div>
          {cliEntries.length > 0 && (
            <button
              onClick={() => setCliEntries([])}
              className="rounded border border-slate-700 px-2 py-0.5 font-mono text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              Clear
            </button>
          )}
        </div>
        <div className="max-h-56 overflow-y-auto font-mono text-xs leading-relaxed space-y-2">
          {cliEntries.length === 0 ? (
            <div className="text-slate-500">
              $ Waiting for teardown action... Select a tenant above and confirm to watch live bucket, service, subtenant, user, and tenant removal.
            </div>
          ) : (
            cliEntries.map((entry, idx) => (
              <div key={idx} className="space-y-0.5">
                <div className="text-blue-400">$ {entry.command}</div>
                <pre
                  className={`whitespace-pre-wrap pl-4 ${
                    entry.status === 'running'
                      ? 'text-sky-300 animate-pulse'
                      : entry.status === 'warning'
                      ? 'text-amber-300'
                      : 'text-emerald-300'
                  }`}
                >
                  {entry.output}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
