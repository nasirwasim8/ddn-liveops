import React, { useEffect, useState } from 'react';
import { Building2, CheckCircle2, Info, Play, RefreshCw, ShieldCheck, Terminal, UserPlus, Users } from 'lucide-react';
import { api } from '../api/client';

export default function TenantsPage() {
  const [data, setData] = useState<any>(null);
  const [clusterTree, setClusterTree] = useState<any>(null);
  const [tenantName, setTenantName] = useState('liveops-tenant-b');
  const [bucketName, setBucketName] = useState('liveops-kv-b');
  const [adminUser, setAdminUser] = useState('liveops_b_admin');
  const [provResult, setProvResult] = useState<any>(null);
  const [isoResult, setIsoResult] = useState<any>(null);
  const [openIsoTestId, setOpenIsoTestId] = useState<number | null>(null);
  const [cliEntries, setCliEntries] = useState<any[]>([]);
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
    setCliEntries([
      {
        step: 'init',
        command: `onboard --tenant ${tenantName} --bucket ${bucketName} --admin ${adminUser}`,
        output: '⏳ Starting live multi-tenant provisioning on DDN Infinia 2.5...',
        status: 'running',
      },
    ]);

    // Poll live backend progress every 600ms so every step (tenant, subtenant, user, S3 keys, service, bucket) streams live
    const pollId = window.setInterval(async () => {
      try {
        const logRes = await api.getTenantsLiveLog('single');
        if (logRes?.entries?.length) {
          setCliEntries(logRes.entries);
        }
      } catch {
        // ignore transient poll errors
      }
    }, 600);

    try {
      const res = await api.provisionTenantB({
        tenant_name: tenantName,
        bucket_name: bucketName,
        admin_user: adminUser,
      });
      setProvResult(res);
      if (res.cli_log?.length) {
        setCliEntries(res.cli_log);
      }
      await load();
    } catch (e: any) {
      setError(e.message);
      try {
        const logRes = await api.getTenantsLiveLog('single');
        if (logRes?.entries?.length) setCliEntries(logRes.entries);
      } catch {
        // ignore
      }
    } finally {
      window.clearInterval(pollId);
      setBusy(false);
    }
  };

  const handleVerifyIsolation = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.verifyIsolation();
      setIsoResult(res);
      if (res.cli_log?.length) {
        setCliEntries((prev) => [...prev, ...res.cli_log]);
      } else {
        setCliEntries((prev) => [
          ...prev,
          {
            step: 'verify_isolation',
            command: `aws s3api list-objects-v2 --bucket ${res.tested_bucket} --profile ${tenantName} --no-verify-ssl`,
            output: res.detail,
            status: res.isolated ? 'success' : 'warning',
          },
        ]);
      }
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
          className={`rounded-xl border p-5 space-y-4 ${
            isoResult.isolated
              ? 'border-emerald-200 bg-white shadow-2xs'
              : 'border-rose-200 bg-rose-50'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <ShieldCheck className={`h-5 w-5 ${isoResult.isolated ? 'text-emerald-600' : 'text-rose-600'}`} />
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  Zero-Trust Multi-Tenant Isolation Audit ({isoResult.passed_count ?? 1}/{isoResult.total_count ?? 1} Passed)
                </h3>
                <p className="text-xs text-slate-500">
                  Shared Infinia S3 Endpoint:{' '}
                  <span className="font-mono font-semibold text-slate-700">{isoResult.endpoint}</span> · Logical VHosts:{' '}
                  <span className="font-mono text-blue-700">{isoResult.vhost_a}</span> ↔{' '}
                  <span className="font-mono text-indigo-700">{isoResult.vhost_b}</span>
                </p>
              </div>
            </div>
            <span
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                isoResult.isolated
                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                  : 'border border-rose-200 bg-rose-100 text-rose-700'
              }`}
            >
              {isoResult.isolated ? 'ISOLATION VERIFIED' : 'ISOLATION BREACH'}
            </span>
          </div>

          {isoResult.tests?.length > 0 ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-slate-200 text-[11px] font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-3">#</th>
                    <th className="py-2 pr-3">Attack Vector / Threat</th>
                    <th className="py-2 pr-3">Actor → Target</th>
                    <th className="py-2 pr-3">Result</th>
                    <th className="py-2 pr-3">Live Infinia S3 Response</th>
                    <th className="py-2 text-right">Time</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {isoResult.tests.map((t: any) => {
                    const plainHelp: Record<number, string> = {
                      1: 'Checks whether Tenant B can even see Tenant A’s bucket names when asking Infinia for a list of buckets. PASS means Tenant A’s namespace is completely invisible to Tenant B.',
                      2: 'Tenant B tries to list the files inside Tenant A’s bucket (liveops-kv-a). PASS means Infinia blocks metadata discovery so Tenant B cannot see what AI models or KV-cache files Tenant A is storing.',
                      3: 'We grab a real, live KV-cache file key from Tenant A’s bucket and try to download it using Tenant B’s credentials. PASS proves that even if an attacker guesses or leaks an exact file name, Infinia refuses to serve the data.',
                      4: 'Tenant B tries to upload a fake file into Tenant A’s bucket. PASS proves a malicious tenant cannot tamper with or poison another tenant’s AI KV-cache memory.',
                      5: 'Reverses the direction: baseline Tenant A (red) tries to peek inside Tenant B’s bucket (liveops-kv-b). PASS proves strict two-way isolation — neither tenant can cross into the other.',
                    };
                    const isOpen = openIsoTestId === t.id;
                    return (
                      <React.Fragment key={t.id}>
                        <tr className="hover:bg-slate-50/70">
                          <td className="py-2.5 pr-3 font-mono font-semibold text-slate-500">{t.id}</td>
                          <td className="py-2.5 pr-3">
                            <div className="flex items-center gap-1.5">
                              <span className="font-semibold text-slate-900">{t.vector}</span>
                              <button
                                type="button"
                                onClick={() => setOpenIsoTestId((prev) => (prev === t.id ? null : t.id))}
                                title="Click for plain-English explanation"
                                className="rounded p-0.5 text-blue-500 hover:bg-blue-50 hover:text-blue-700 transition cursor-pointer"
                              >
                                <Info className="h-3.5 w-3.5" />
                              </button>
                            </div>
                            <div className="text-[11px] text-slate-500">{t.threat}</div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-700">
                            <span className="text-indigo-700">{t.actor}</span> →{' '}
                            <span className="text-blue-700 break-all">{t.target}</span>
                          </td>
                          <td className="py-2.5 pr-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold ${
                                t.passed
                                  ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                                  : 'border border-rose-200 bg-rose-100 text-rose-700'
                              }`}
                            >
                              {t.passed ? 'PASS' : 'FAIL'} · {t.http_status}
                            </span>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600 max-w-xs truncate" title={t.raw_response}>
                            {t.raw_response}
                          </td>
                          <td className="py-2.5 text-right font-mono text-slate-600 whitespace-nowrap">
                            {t.duration_ms} ms
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="bg-blue-50/60">
                            <td colSpan={6} className="px-4 py-2.5 text-xs leading-relaxed text-slate-700">
                              <strong className="text-blue-800">What Test #{t.id} ({t.vector}) proves:</strong>{' '}
                              {plainHelp[t.id] || t.raw_response}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-sm text-emerald-800">
              <strong>Cross-Tenant Isolation Check:</strong> {isoResult.detail}
            </div>
          )}
        </div>
      )}

      {/* Live Onboarding CLI Terminal */}
      <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-200 shadow-xs">
        <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
          <div className="flex items-center gap-2 font-mono text-slate-300">
            <Terminal className="h-4 w-4 text-blue-400" />
            <span>Runtime Live CLI Monitor (Tenant B Provisioning & Isolation)</span>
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
        <div className="max-h-60 overflow-y-auto font-mono text-xs leading-relaxed space-y-2.5">
          {cliEntries.length === 0 ? (
            <div className="text-slate-500">
              $ Waiting for onboarding action... Click "Onboard Tenant B Live" or "Verify Isolation" to inspect live REST, redcli, and S3 commands.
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
