import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Cpu, Database, FolderPlus, History, Layers, ListChecks, Play, ShieldAlert, Sliders, Terminal, Trash2, UserCheck } from 'lucide-react';
import { api } from '../api/client';

const ADMIN_OPS = [
  { id: 'create_bucket', label: 'Create Temp Bucket', desc: 'Creates a new bucket under active I/O load', icon: FolderPlus },
  { id: 'delete_bucket', label: 'Delete Temp Bucket', desc: 'Deletes a temporary admin bucket', icon: Trash2 },
  { id: 'list_buckets', label: 'List S3 Buckets', desc: 'Lists tenant S3 buckets & usage via redcli s3 bucket list', icon: Database },
  { id: 'inspect_kvcache', label: 'Inspect KV Cache Dataset', desc: 'Verifies native kvcache dataset (DEFAULT_KVCACHE_1, 1-way, uncompressed)', icon: Cpu },
  { id: 'create_user', label: 'Create Tenant User', desc: 'Adds a new tenant user via Infinia redcli', icon: UserCheck },
  { id: 'enable_versioning', label: 'Enable & Verify Versioning', desc: 'Enables and verifies S3 bucket versioning (supported in Infinia 2.5)', icon: History },
  { id: 'list_tenants', label: 'Query Cluster Tenants', desc: 'Queries /redapi/v1 management API under load', icon: ListChecks },
];

const DATA_PLANE_INSPECTIONS = [
  {
    id: 'list_services',
    label: 'List Unified Data Services (S3 + KV + POSIX)',
    cmd: 'redcli service list -t red',
    desc: 'Shows S3 (redobj), Native KV Cache (liveops-kv-svc), and POSIX running on one data plane.',
  },
  {
    id: 'kvcache_status',
    label: 'Verify Cluster KV Cache Enabled',
    cmd: 'redcli cluster tunable kvcache status',
    desc: 'Confirms native KV Cache data services are enabled on cluster-1.',
  },
  {
    id: 'dataset_profiles',
    label: 'Compare Per-IO Protection Profiles',
    cmd: 'redcli dataset profile list',
    desc: 'Shows DEFAULT_KVCACHE_1 (1way, 0 spares) alongside 2parity/3parity S3 profiles.',
  },
  {
    id: 'inspect_kvcache',
    label: 'Inspect Native KV Cache Dataset',
    cmd: 'redcli dataset show liveops-kv-native -t red -s red',
    desc: 'Verifies flavor=kvcache, profile=DEFAULT_KVCACHE_1, compression=0, ec_nparity=0.',
  },
  {
    id: 'list_buckets',
    label: 'List Tenant S3 Buckets & Usage',
    cmd: 'redcli s3 bucket list -t red -s red -u s3user',
    desc: 'Lists live S3 buckets and consumed capacity under tenant red.',
  },
  {
    id: 'kvcache_tunables',
    label: 'Inspect KV Cache Eviction Tunables',
    cmd: 'redcli cluster tunable list | grep kvcache',
    desc: 'Displays EVICT_OLDEST policy, 80%/60% watermarks, and metrics status.',
  },
];

interface CliEntry {
  ts: string;
  operation: string;
  command: string;
  output: string;
  duration_ms: number;
  p99_delta_pct: number;
  status: 'success' | 'error';
}

export default function AdminOpsPage() {
  const [results, setResults] = useState<any[]>([]);
  const [cliLog, setCliLog] = useState<CliEntry[]>([]);
  const [runningOp, setRunningOp] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showInspections, setShowInspections] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);
  const cliScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (cliScrollRef.current) {
      cliScrollRef.current.scrollTop = cliScrollRef.current.scrollHeight;
    }
  }, [cliLog]);

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd((prev) => (prev === cmd ? null : prev)), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const runOp = async (opId: string) => {
    setRunningOp(opId);
    setError('');
    const ts = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    try {
      const res = await api.runAdminOp(opId, 'tenant_a');
      setResults((prev) => [res, ...prev]);
      setCliLog((prev) => [
        ...prev,
        {
          ts,
          operation: opId,
          command: res.cli_command || `infinia-op ${opId}`,
          output: res.cli_output || res.detail,
          duration_ms: res.duration_ms,
          p99_delta_pct: res.p99_delta_pct,
          status: 'success',
        },
      ]);
    } catch (e: any) {
      setError(e.message);
      setCliLog((prev) => [
        ...prev,
        {
          ts,
          operation: opId,
          command: `infinia-op ${opId}`,
          output: `ERROR: ${e.message}`,
          duration_ms: 0,
          p99_delta_pct: 0,
          status: 'error',
        },
      ]);
    } finally {
      setRunningOp(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Sliders className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Admin Tasks Under Load</h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                Live Chart Markers
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Execute management plane tasks during active I/O and measure whether Tenant A p99 latency shifts.
            </p>
          </div>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">
          <ShieldAlert className="h-4 w-4" /> {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {ADMIN_OPS.map((op) => {
          const Icon = op.icon;
          const isRunning = runningOp === op.id;
          return (
            <button
              key={op.id}
              disabled={runningOp !== null}
              onClick={() => runOp(op.id)}
              className="flex flex-col items-start rounded-xl border border-slate-200/80 bg-white p-4 text-left shadow-2xs transition hover:border-blue-400 hover:bg-blue-50/30 disabled:opacity-50"
            >
              <div className="flex w-full items-center justify-between">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-50 text-blue-600">
                  <Icon className="h-5 w-5" />
                </div>
                <span className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white">
                  {isRunning ? 'Running...' : 'Execute'}
                </span>
              </div>
              <div className="mt-3 font-semibold text-slate-900">{op.label}</div>
              <div className="mt-1 text-xs text-slate-500">{op.desc}</div>
            </button>
          );
        })}
      </div>

      {/* Collapsible Unified Data Plane & KV Cache CLI Inspections (On-Demand for Core Storage Admins) */}
      <div className="rounded-xl border border-slate-200/80 bg-white shadow-2xs overflow-hidden">
        <button
          type="button"
          onClick={() => setShowInspections((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-slate-50/80 transition"
        >
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 border border-emerald-200/80">
              <Layers className="h-4 w-4" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-slate-900">
                  Unified Data Plane &amp; KV Cache CLI Inspections
                </span>
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700">
                  6 Live redcli Commands · S3 + KV Cache
                </span>
              </div>
              <p className="text-xs text-slate-500">
                On-demand CLI commands to prove S3 &amp; Native KV Cache services, per-IO protection profiles, and eviction policies live.
              </p>
            </div>
          </div>
          {showInspections ? (
            <ChevronDown className="h-4 w-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronRight className="h-4 w-4 text-slate-400 shrink-0" />
          )}
        </button>

        {showInspections && (
          <div className="border-t border-slate-100 bg-slate-50/50 p-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {DATA_PLANE_INSPECTIONS.map((item) => {
              const isRunning = runningOp === item.id;
              const isCopied = copiedCmd === item.cmd;
              return (
                <div
                  key={item.id}
                  className="rounded-lg border border-slate-200/90 bg-white p-3 space-y-2 shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-xs font-semibold text-slate-900">{item.label}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">{item.desc}</div>
                    </div>
                    <button
                      type="button"
                      disabled={runningOp !== null}
                      onClick={() => runOp(item.id)}
                      className="inline-flex items-center gap-1 rounded-md bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700 disabled:opacity-40 shrink-0 transition"
                    >
                      <Play className="h-3 w-3" />
                      {isRunning ? 'Running...' : 'Run Live'}
                    </button>
                  </div>
                  <div className="flex items-center justify-between gap-2 rounded-md border border-slate-200 bg-slate-900 px-2.5 py-1.5 text-[11px] font-mono text-emerald-300">
                    <span className="truncate">$ {item.cmd}</span>
                    <button
                      type="button"
                      onClick={() => copyCommand(item.cmd)}
                      title="Copy exact redcli command"
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-sans font-medium text-slate-300 hover:bg-slate-800 hover:text-white shrink-0 transition"
                    >
                      {isCopied ? (
                        <>
                          <Check className="h-3 w-3 text-emerald-400" /> Copied
                        </>
                      ) : (
                        <>
                          <Copy className="h-3 w-3" /> Copy
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Runtime Live CLI Monitor */}
      <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-200 shadow-xs">
        <div className="mb-2.5 flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
          <div className="flex items-center gap-2 font-mono text-slate-300">
            <Terminal className="h-4 w-4 text-blue-400" />
            <span>Runtime Live CLI Monitor (Infinia 2.5 S3 / redcli / redapi)</span>
          </div>
          {cliLog.length > 0 && (
            <button
              onClick={() => setCliLog([])}
              className="rounded border border-slate-700 px-2 py-0.5 font-mono text-[11px] text-slate-400 hover:bg-slate-800 hover:text-slate-200"
            >
              Clear
            </button>
          )}
        </div>
        <div ref={cliScrollRef} className="max-h-72 overflow-y-auto font-mono text-xs leading-relaxed space-y-3 scroll-smooth">
          {cliLog.length === 0 ? (
            <div className="text-slate-500">
              $ Waiting for admin task... Click any button above to execute and inspect the live command & response.
            </div>
          ) : (
            cliLog.map((entry, idx) => (
              <div key={idx} className="space-y-1">
                <div className="text-blue-400">
                  <span className="text-slate-500">[{entry.ts}]</span> $ {entry.command}
                </div>
                <pre
                  className={`whitespace-pre-wrap pl-4 ${
                    entry.status === 'success' ? 'text-emerald-300' : 'text-rose-400'
                  }`}
                >
                  {entry.output}
                  {entry.status === 'success'
                    ? `\n⏱ Completed in ${entry.duration_ms} ms | Tenant A p99 delta: ${
                        entry.p99_delta_pct >= 0 ? `+${entry.p99_delta_pct}%` : `${entry.p99_delta_pct}%`
                      }`
                    : ''}
                </pre>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
        <h2 className="mb-3 text-base font-semibold text-slate-900">Execution Matrix & Latency Impact</h2>
        {results.length === 0 ? (
          <p className="text-sm text-slate-500">
            Click any admin operation above to execute it under load and record its p99 latency delta.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 pr-4">Operation</th>
                  <th className="py-2.5 pr-4">Op Time</th>
                  <th className="py-2.5 pr-4">p99 Before</th>
                  <th className="py-2.5 pr-4">p99 After</th>
                  <th className="py-2.5 pr-4">Delta</th>
                  <th className="py-2.5">Detail</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {results.map((r, i) => (
                  <tr key={i}>
                    <td className="py-3 pr-4 font-mono font-medium text-blue-700">{r.operation}</td>
                    <td className="py-3 pr-4 text-slate-800">{r.duration_ms} ms</td>
                    <td className="py-3 pr-4 text-slate-600">{r.metrics_before?.s3_p99_ms ?? 0} ms</td>
                    <td className="py-3 pr-4 text-slate-600">{r.metrics_after?.s3_p99_ms ?? 0} ms</td>
                    <td className="py-3 pr-4">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                          Math.abs(r.p99_delta_pct) <= 10
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {r.p99_delta_pct >= 0 ? `+${r.p99_delta_pct}%` : `${r.p99_delta_pct}%`}
                      </span>
                    </td>
                    <td className="py-3 text-xs text-slate-500">{r.detail}</td>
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
