import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, Layers, Play, Plus, RefreshCw, Terminal, Trash2, Upload } from 'lucide-react';
import { api } from '../api/client';

const DEFAULT_CSV = `tenant,admin_user,subtenant
liveops-bulk-01,bulk01_admin,bulk01-sub
liveops-bulk-02,bulk02_admin,bulk02-sub
liveops-bulk-03,bulk03_admin,bulk03-sub
liveops-bulk-04,bulk04_admin,bulk04-sub
liveops-bulk-05,bulk05_admin,bulk05-sub`;

const DEFAULT_YAML = `tenants:
  - tenant: liveops-bulk-01
    admin_user: bulk01_admin
    subtenant: bulk01-sub
  - tenant: liveops-bulk-02
    admin_user: bulk02_admin
    subtenant: bulk02-sub
  - tenant: liveops-bulk-03
    admin_user: bulk03_admin
    subtenant: bulk03-sub
  - tenant: liveops-bulk-04
    admin_user: bulk04_admin
    subtenant: bulk04-sub
  - tenant: liveops-bulk-05
    admin_user: bulk05_admin
    subtenant: bulk05-sub`;

export default function BulkProvisionPage() {
  const [format, setFormat] = useState<'csv' | 'yaml'>('csv');
  const [content, setContent] = useState(DEFAULT_CSV);
  const [result, setResult] = useState<any>(null);
  const [cliEntries, setCliEntries] = useState<any[]>([]);
  const [cleanupMsg, setCleanupMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const tenantCount = useMemo(() => {
    const lines = content
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (format === 'csv') {
      return Math.max(0, lines.length - (lines[0]?.toLowerCase().startsWith('tenant') ? 1 : 0));
    }
    return lines.filter((l) => l.startsWith('- tenant:')).length;
  }, [content, format]);

  const switchFormat = (fmt: 'csv' | 'yaml') => {
    setFormat(fmt);
    setContent(fmt === 'csv' ? DEFAULT_CSV : DEFAULT_YAML);
  };

  const insertMoreTenants = (count: number) => {
    // Find highest existing numeric suffix in liveops-bulk-XX so new rows never collide
    const matches = Array.from(content.matchAll(/liveops-bulk-(\d+)/g)).map((m) => parseInt(m[1], 10));
    let nextNum = matches.length ? Math.max(...matches) + 1 : tenantCount + 1;

    const additions: string[] = [];
    for (let i = 0; i < count; i++) {
      const idx = String(nextNum + i).padStart(2, '0');
      if (format === 'csv') {
        additions.push(`liveops-bulk-${idx},bulk${idx}_admin,bulk${idx}-sub`);
      } else {
        additions.push(
          `  - tenant: liveops-bulk-${idx}\n    admin_user: bulk${idx}_admin\n    subtenant: bulk${idx}-sub`
        );
      }
    }
    setContent((prev) => `${prev.trimEnd()}\n${additions.join('\n')}`);
  };

  const generateFreshSet = (count: number) => {
    // Replace editor with a brand-new set starting AFTER the highest existing tenant number
    // so previously provisioned tenants (e.g. 01..05) are never touched or re-run.
    const matches = Array.from(content.matchAll(/liveops-bulk-(\d+)/g)).map((m) => parseInt(m[1], 10));
    const startNum = matches.length ? Math.max(...matches) + 1 : 1;

    const rows: string[] = [];
    for (let i = 0; i < count; i++) {
      const idx = String(startNum + i).padStart(2, '0');
      if (format === 'csv') {
        rows.push(`liveops-bulk-${idx},bulk${idx}_admin,bulk${idx}-sub`);
      } else {
        rows.push(
          `  - tenant: liveops-bulk-${idx}\n    admin_user: bulk${idx}_admin\n    subtenant: bulk${idx}-sub`
        );
      }
    }
    setContent(format === 'csv' ? `tenant,admin_user,subtenant\n${rows.join('\n')}` : `tenants:\n${rows.join('\n')}`);
    setCleanupMsg('');
  };

  const handleDownloadTemplate = () => {
    const ext = format === 'csv' ? 'csv' : 'yaml';
    const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'text/yaml;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `liveops_bulk_tenants.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.endsWith('.yml') || file.name.endsWith('.yaml')) {
      setFormat('yaml');
    } else {
      setFormat('csv');
    }
    const reader = new FileReader();
    reader.onload = () => setContent(String(reader.result || ''));
    reader.readAsText(file);
  };

  const handleRunBulk = async () => {
    setBusy(true);
    setError('');
    setCleanupMsg('');
    setCliEntries([
      {
        step: 'init',
        command: `bulk-provision --format ${format} --count ${tenantCount}`,
        output: `⏳ Submitting ${tenantCount} tenant(s) to DDN Infinia 2.5 /redapi/v1...`,
        status: 'running',
      },
    ]);

    const pollId = window.setInterval(async () => {
      try {
        const logRes = await api.getTenantsLiveLog('bulk');
        if (logRes?.entries?.length) {
          setCliEntries(logRes.entries);
        }
      } catch {
        // ignore
      }
    }, 500);

    try {
      const res = await api.bulkProvision(format, content);
      setResult(res);
      try {
        const logRes = await api.getTenantsLiveLog('bulk');
        if (logRes?.entries?.length) setCliEntries(logRes.entries);
      } catch {
        // ignore
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      window.clearInterval(pollId);
      setBusy(false);
    }
  };

  const handleCleanup = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.bulkCleanup();
      setCleanupMsg(`Removed ${res.deleted?.length || 0} bulk test tenants (${(res.deleted || []).join(', ') || 'none'}).`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Layers className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Bulk Provisioning Under Load</h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                {tenantCount} Tenants Ready
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Import multiple tenants & subtenants simultaneously while Llama-3.1-8B inference is running to prove zero performance dip.
            </p>
          </div>
        </div>

        <div className="rounded-r-xl border border-blue-100 border-l-4 border-l-blue-600 bg-blue-50/70 px-4 py-3 text-sm text-slate-700">
          <strong className="font-semibold text-blue-700">How It Works:</strong> Runs rapid multi-tenant creation against Infinia 2.5 <span className="font-mono text-xs">/redapi/v1</span>, automatically drops a <span className="font-mono text-xs font-semibold text-rose-700">BULK</span> vertical marker on the 24h Runtime chart, and measures Tenant A p99 latency before vs. after.
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}
      {cleanupMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">{cleanupMsg}</div>
      )}

      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
            <button
              onClick={() => switchFormat('csv')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                format === 'csv' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              CSV Template
            </button>
            <button
              onClick={() => switchFormat('yaml')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold ${
                format === 'yaml' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              YAML Template
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => generateFreshSet(5)}
              title="Replace list with 5 brand-new tenant names (e.g. 06-10) so already-created tenants are untouched"
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            >
              <RefreshCw className="h-3.5 w-3.5" /> Generate New Set (5)
            </button>
            <button
              type="button"
              onClick={() => insertMoreTenants(1)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
            >
              <Plus className="h-3.5 w-3.5" /> +1 Tenant
            </button>
            <button
              type="button"
              onClick={() => insertMoreTenants(5)}
              className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100"
            >
              <Plus className="h-3.5 w-3.5" /> +5 More
            </button>
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5 text-blue-600" /> Download Template
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50">
              <Upload className="h-3.5 w-3.5 text-blue-600" /> Upload File
              <input type="file" accept=".csv,.yaml,.yml,.txt" onChange={handleFileUpload} className="hidden" />
            </label>
          </div>
        </div>

        <textarea
          rows={9}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          className="w-full rounded-xl border border-slate-200 bg-slate-50 p-3.5 font-mono text-xs text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
        />

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            disabled={busy}
            onClick={handleRunBulk}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-4 w-4" />
            {busy ? 'Provisioning Bulk Tenants...' : `Run Bulk Provisioning (${tenantCount} Tenants)`}
          </button>

          <button
            disabled={busy}
            onClick={handleCleanup}
            className="inline-flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-4 py-2.5 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" /> Cleanup Bulk Test Tenants
          </button>
        </div>
      </div>

      {/* Runtime Live CLI Monitor (Bulk Provisioning) */}
      <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-200 shadow-xs">
        <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
          <div className="flex items-center gap-2 font-mono text-slate-300">
            <Terminal className="h-4 w-4 text-blue-400" />
            <span>Runtime Live CLI Monitor (Bulk Tenant Provisioning)</span>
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
              $ Waiting for bulk provisioning job... Click "Run Bulk Provisioning" to watch live tenant &amp; subtenant creation on Infinia 2.5.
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

      {result && (
        <div className="space-y-4">
          {/* Performance Impact Strip */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="text-xs text-slate-500">Tenants Provisioned</div>
              <div className="mt-1 text-2xl font-bold text-blue-700">
                {result.created_count} / {result.results?.length || 0}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="text-xs text-slate-500">Total Bulk Time</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{result.total_duration_ms} ms</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="text-xs text-slate-500">Tenant A p99 Before → After</div>
              <div className="mt-1 text-lg font-bold text-slate-900">
                {result.metrics_before?.s3_p99_ms ?? 0} → {result.metrics_after?.s3_p99_ms ?? 0} ms
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
              <div className="text-xs text-slate-500">Latency Delta</div>
              <div
                className={`mt-1 text-2xl font-bold ${
                  Math.abs(result.p99_delta_pct) <= 10 ? 'text-emerald-600' : 'text-amber-600'
                }`}
              >
                {result.p99_delta_pct >= 0 ? `+${result.p99_delta_pct}%` : `${result.p99_delta_pct}%`}
              </div>
            </div>
          </div>

          {/* Per-Tenant Table */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-2xs">
            <h2 className="mb-3 text-base font-semibold text-slate-900">Bulk Provisioning Results</h2>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    <th className="py-2 pr-4">Tenant</th>
                    <th className="py-2 pr-4">Subtenant</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Duration</th>
                    <th className="py-2">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {result.results?.map((r: any, idx: number) => (
                    <tr key={idx}>
                      <td className="py-2.5 pr-4 font-mono font-medium text-blue-700">{r.tenant}</td>
                      <td className="py-2.5 pr-4 font-mono text-xs text-slate-700">{r.subtenant}</td>
                      <td className="py-2.5 pr-4">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                            r.status === 'failed'
                              ? 'bg-rose-50 text-rose-700'
                              : 'bg-emerald-50 text-emerald-700'
                          }`}
                        >
                          <CheckCircle2 className="h-3 w-3" /> {r.status}
                        </span>
                      </td>
                      <td className="py-2.5 pr-4 text-slate-700">{r.duration_ms} ms</td>
                      <td className="py-2.5 text-xs text-slate-500">{r.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
