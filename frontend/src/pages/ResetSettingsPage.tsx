import React, { useEffect, useState } from 'react';
import { CheckCircle2, Database, Plug, RefreshCw, Save, Settings, XCircle } from 'lucide-react';
import { api } from '../api/client';

export default function ResetSettingsPage() {
  const [cfg, setCfg] = useState<any>(null);
  const [clearA, setClearA] = useState(false);
  const [resetResult, setResetResult] = useState<any>(null);
  const [s3Test, setS3Test] = useState<any>(null);
  const [saveMsg, setSaveMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      setCfg(await api.getConfig());
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleReset = async () => {
    setBusy(true);
    setError('');
    try {
      setResetResult(await api.resetEnv(clearA, true));
      try {
        sessionStorage.removeItem('liveops_checkpoint_state_v1');
        sessionStorage.removeItem('liveops_live_chat_v1');
      } catch {
        // ignore storage errors
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSaveMsg('');
    try {
      await api.saveConfig(cfg);
      setSaveMsg('Configuration saved.');
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const handleTestS3 = async () => {
    setBusy(true);
    setError('');
    setS3Test(null);
    try {
      // Save current form values first so test runs against what the user typed
      await api.saveConfig(cfg);
      const res = await api.testS3('tenant_a');
      setS3Test(res);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const updateTenantA = (field: string, value: string) => {
    setCfg({
      ...cfg,
      tenants: {
        ...cfg.tenants,
        tenant_a: {
          ...cfg.tenants?.tenant_a,
          [field]: value,
        },
      },
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
          <Settings className="h-5 w-5" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            S3 Configuration, Infinia Setup & Repeat Reset
          </h1>
          <p className="text-sm text-slate-500">
            Configure Tenant A S3 keys & bucket, Infinia 2.5 management credentials, and reset Tenant B between customer sessions.
          </p>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}

      {cfg && (
        <form onSubmit={handleSave} className="space-y-6">
          {/* Card 1: Tenant A S3 Configuration (Easy UI showcase) */}
          <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Database className="h-5 w-5 text-blue-600" />
                <h2 className="text-base font-semibold text-slate-900">
                  Tenant A S3 Configuration (24h Soak & KV-Cache Target)
                </h2>
              </div>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                Dedicated S3 Bucket
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-600">Operating Mode</label>
                <select
                  value={cfg.mode}
                  onChange={(e) => setCfg({ ...cfg, mode: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                >
                  <option value="dryrun">Dry-Run (Local Simulation — No Infinia Required)</option>
                  <option value="live">Live (Real Infinia 2.5 S3 + /redapi/v1 + redcli)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">Tenant A Name (e.g. red or liveops-tenant-a)</label>
                <input
                  value={cfg.tenants?.tenant_a?.name || ''}
                  onChange={(e) => updateTenantA('name', e.target.value)}
                  placeholder="red"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">Tenant A Bucket</label>
                <input
                  value={cfg.tenants?.tenant_a?.bucket || ''}
                  onChange={(e) => updateTenantA('bucket', e.target.value)}
                  placeholder="liveops-kv-a"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">Infinia S3 Endpoint</label>
                <input
                  value={cfg.tenants?.tenant_a?.endpoint || cfg.s3_endpoint || ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCfg({
                      ...cfg,
                      s3_endpoint: val,
                      tenants: {
                        ...cfg.tenants,
                        tenant_a: { ...cfg.tenants?.tenant_a, endpoint: val },
                      },
                    });
                  }}
                  placeholder="https://192.168.147.129:8111"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">S3 Access Key</label>
                <input
                  value={cfg.tenants?.tenant_a?.access_key || ''}
                  onChange={(e) => updateTenantA('access_key', e.target.value)}
                  placeholder="Paste Tenant S3 Access Key"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">S3 Secret Key</label>
                <input
                  type="password"
                  value={cfg.tenants?.tenant_a?.secret_key || ''}
                  onChange={(e) => updateTenantA('secret_key', e.target.value)}
                  placeholder="Paste Tenant S3 Secret Key"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
              >
                <Save className="h-4 w-4" /> Save Configuration
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleTestS3}
                className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
              >
                <Plug className="h-4 w-4" /> Test S3 Connection
              </button>
              {saveMsg && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600">
                  <CheckCircle2 className="h-4 w-4" /> {saveMsg}
                </span>
              )}
            </div>

            {s3Test && (
              <div
                className={`flex items-center gap-2.5 rounded-xl border p-3.5 text-sm ${
                  s3Test.connected
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-rose-200 bg-rose-50 text-rose-800'
                }`}
              >
                {s3Test.connected ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 text-rose-600" />
                )}
                <span>{s3Test.message}</span>
              </div>
            )}
          </div>

          {/* Card 2: Infinia 2.5 Management & SSH (for Live Tenant B Onboarding & Admin Ops) */}
          <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex items-center gap-2">
              <Settings className="h-5 w-5 text-blue-600" />
              <h2 className="text-base font-semibold text-slate-900">
                Infinia 2.5 Management Plane & SSH (`redcli`)
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <label className="block text-xs font-medium text-slate-600">Infinia Mgmt / SSH IP</label>
                <input
                  value={cfg.mgmt_server || ''}
                  onChange={(e) => setCfg({ ...cfg, mgmt_server: e.target.value, ssh_host: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">Mgmt User (`/redapi/v1`)</label>
                <input
                  value={cfg.mgmt_user || ''}
                  onChange={(e) => setCfg({ ...cfg, mgmt_user: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">Mgmt Password</label>
                <input
                  type="password"
                  value={cfg.mgmt_password || ''}
                  onChange={(e) => setCfg({ ...cfg, mgmt_password: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">SSH User (for `redcli`)</label>
                <input
                  value={cfg.ssh_user || ''}
                  onChange={(e) => setCfg({ ...cfg, ssh_user: e.target.value })}
                  placeholder="admin"
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-600">SSH Password</label>
                <input
                  type="password"
                  value={cfg.ssh_password || ''}
                  onChange={(e) => setCfg({ ...cfg, ssh_password: e.target.value })}
                  className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
            </div>
          </div>
        </form>
      )}

      {/* Card 3: One-Click Repeat Reset */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
        <div className="flex items-center gap-2">
          <RefreshCw className="h-5 w-5 text-blue-600" />
          <h2 className="text-base font-semibold text-slate-900">Reset for Next Customer Session</h2>
        </div>
        <p className="text-sm text-slate-500">
          Stops Job B, resets Tenant B to ready-for-onboarding, cleans Tenant B objects, and clears event markers & checkpoints.
        </p>
        <label className="flex items-center gap-2 text-sm text-slate-700">
          <input
            type="checkbox"
            checked={clearA}
            onChange={(e) => setClearA(e.target.checked)}
            className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
          />
          Also clear Tenant A 24h soak metrics and restart the uptime clock
        </label>
        <button
          disabled={busy}
          onClick={handleReset}
          className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" /> Run Reset
        </button>

        {resetResult && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">
            <div className="font-semibold">Reset Complete (Tenant A running: {String(resetResult.tenant_a_running)})</div>
            <ul className="mt-1 list-disc pl-5 text-xs text-emerald-700">
              {resetResult.actions?.map((a: string, i: number) => (
                <li key={i}>{a}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
