import React, { useEffect, useState } from 'react';
import { Building2, CheckCircle2, Play, RefreshCw, ShieldCheck, UserPlus, Users } from 'lucide-react';
import { api } from '../api/client';

export default function TenantsPage() {
  const [data, setData] = useState<any>(null);
  const [clusterTree, setClusterTree] = useState<any>(null);
  const [tenantName, setTenantName] = useState('liveops-tenant-b');
  const [bucketName, setBucketName] = useState('liveops-kv-b');
  const [adminUser, setAdminUser] = useState('liveops_b_admin');
  const [provResult, setProvResult] = useState<any>(null);
  const [isoResult, setIsoResult] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const [res, tree] = await Promise.all([
        api.getTenants(),
        api.getClusterTree().catch(() => null),
      ]);
      setData(res);
      if (tree) setClusterTree(tree);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const handleProvision = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.provisionTenantB({
        tenant_name: tenantName,
        bucket_name: bucketName,
        admin_user: adminUser,
      });
      setProvResult(res);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyIsolation = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.verifyIsolation();
      setIsoResult(res);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const handleStartJobB = async () => {
    setBusy(true);
    setError('');
    try {
      await api.startWorkload('tenant_b', 's3_soak', 3, 256);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const tenantA = data?.tenants?.tenant_a;
  const tenantB = data?.tenants?.tenant_b;

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Users className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Live Multi-Tenant Onboarding
              </h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                Zero Downtime
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Onboard Tenant B (tenant, subtenant, S3 keys, isolated bucket) while Tenant A runs uninterrupted.
            </p>
          </div>
        </div>

        <div className="rounded-r-xl border border-blue-100 border-l-4 border-l-blue-600 bg-blue-50/70 px-4 py-3 text-sm text-slate-700">
          <strong className="font-semibold text-blue-700">Multi-Tenancy Proof:</strong> Uses Infinia's `/redapi/v1` management plane and `redcli` to provision a new tenant live, then verifies strict cross-tenant bucket isolation.
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Tenant A */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Tenant A — Baseline 24h Soak</h2>
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700">
              ACTIVE
            </span>
          </div>
          <dl className="mt-4 divide-y divide-slate-100 text-sm">
            <div className="flex justify-between py-2.5">
              <dt className="text-slate-500">Tenant Name</dt>
              <dd className="font-mono font-medium text-slate-900">{tenantA?.name || 'liveops-tenant-a'}</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-slate-500">Isolated Bucket</dt>
              <dd className="font-mono font-medium text-blue-700">{tenantA?.bucket || 'liveops-kv-a'}</dd>
            </div>
            <div className="flex justify-between py-2.5">
              <dt className="text-slate-500">vLLM Port</dt>
              <dd className="font-mono font-medium text-slate-900">{tenantA?.vllm_port || 11010}</dd>
            </div>
          </dl>
        </div>

        {/* Tenant B */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-900">Tenant B — Live Onboarding Target</h2>
            <span
              className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                tenantB?.provisioned
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border border-amber-200 bg-amber-50 text-amber-700'
              }`}
            >
              {tenantB?.provisioned ? 'PROVISIONED' : 'NOT PROVISIONED'}
            </span>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-600">Tenant Name</label>
              <input
                value={tenantName}
                onChange={(e) => setTenantName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600">Bucket</label>
              <input
                value={bucketName}
                onChange={(e) => setBucketName(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600">Admin User</label>
              <input
                value={adminUser}
                onChange={(e) => setAdminUser(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-sm text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div className="mt-5 flex flex-wrap gap-2">
            <button
              disabled={busy}
              onClick={handleProvision}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
            >
              <UserPlus className="h-4 w-4" /> Onboard Tenant B Live
            </button>
            <button
              disabled={busy || !tenantB?.provisioned}
              onClick={handleVerifyIsolation}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
            >
              <ShieldCheck className="h-4 w-4 text-emerald-600" /> Verify Isolation
            </button>
            <button
              disabled={busy || !tenantB?.provisioned}
              onClick={handleStartJobB}
              className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white shadow-xs hover:bg-indigo-700 disabled:opacity-40"
            >
              <Play className="h-4 w-4" /> Start Job B
            </button>
          </div>
        </div>
      </div>

      {provResult && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-emerald-800">
              Tenant B Provisioned in {provResult.duration_ms} ms ({provResult.mode} mode)
            </h3>
            <span className="rounded bg-white px-2.5 py-1 font-mono text-xs text-slate-700 border border-emerald-200">
              Access Key: {provResult.access_key}
            </span>
          </div>
          <ul className="mt-3 space-y-1.5 text-sm text-slate-700">
            {provResult.steps?.map((s: any, idx: number) => (
              <li key={idx} className="flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span className="font-mono text-xs font-semibold text-slate-500">{s.step}</span>
                <span>{s.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {isoResult && (
        <div
          className={`rounded-xl border p-4 text-sm ${
            isoResult.isolated
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          <strong>Cross-Tenant Isolation Check:</strong> {isoResult.detail}
        </div>
      )}

      {/* Live Infinia Cluster Tenant Manager Tree (same-UI verification) */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Building2 className="h-5 w-5 text-blue-600" />
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Live Infinia Cluster Tenants {clusterTree?.cluster ? `(${clusterTree.cluster})` : ''}
              </h2>
              <p className="text-xs text-slate-500">
                Real-time view from Infinia 2.5 <span className="font-mono">/redapi/v1</span> — newly onboarded or bulk-provisioned tenants appear immediately below.
              </p>
            </div>
          </div>
          <button
            onClick={load}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5 text-blue-600" /> Refresh Tree
          </button>
        </div>

        {!clusterTree?.tenants?.length ? (
          <p className="text-sm text-slate-500">No tenants returned from Infinia management API yet.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {clusterTree.tenants.map((t: any) => {
              const usedGb = ((t.used_bytes || 0) / 1024 ** 3).toFixed(1);
              const quotaGb = ((t.quota_bytes || 0) / 1024 ** 3).toFixed(1);
              const pct = Number(t.used_pct || 0);
              return (
                <div
                  key={t.name}
                  className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-2.5"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-slate-900">{t.name}</span>
                      {t.name.startsWith('liveops-') && (
                        <span className="rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700">
                          LIVE OPS
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs font-semibold text-blue-700">{pct.toFixed(1)}%</span>
                  </div>

                  {/* Per-Tenant Storage Usage Bar */}
                  <div className="space-y-1">
                    <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className="h-full rounded-full bg-emerald-500 transition-all"
                        style={{ width: `${Math.min(100, Math.max(pct > 0 ? 2 : 0, pct))}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-600 font-mono">
                      <span>{usedGb} GB used</span>
                      <span>{Number(quotaGb) > 0 ? `${quotaGb} GB quota` : 'No quota set'}</span>
                    </div>
                  </div>

                  {t.admin && (
                    <div className="text-xs text-slate-500">
                      Admin: <span className="font-mono text-slate-700">{t.admin}</span>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {t.subtenants?.length ? (
                      t.subtenants.map((sub: string) => (
                        <span
                          key={sub}
                          className="rounded-full bg-white border border-slate-200 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                        >
                          • {sub}
                        </span>
                      ))
                    ) : (
                      <span className="text-[11px] text-slate-400">No subtenants</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
