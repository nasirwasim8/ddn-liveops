import React, { useEffect, useState } from 'react';
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, AlertTriangle, Check, Copy, Download, FileText, Flag, Info, Play, RefreshCw, Sparkles, Square, X } from 'lucide-react';
import { api, EventMarker, formatDuration, formatTime, MetricPoint } from '../api/client';
import { openValidationReport } from '../utils/generateReport';

export default function RuntimeDashboard() {
  const [hours, setHours] = useState<number>(0.25); // default 15 min for crisp live view
  const [points, setPoints] = useState<MetricPoint[]>([]);
  const [events, setEvents] = useState<EventMarker[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [health, setHealth] = useState<any>(null);
  const [markerLabel, setMarkerLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [reportBusy, setReportBusy] = useState(false);
  const [showMetricGuide, setShowMetricGuide] = useState(false);
  const [analysis, setAnalysis] = useState<any>(null);
  const [analyzeBusy, setAnalyzeBusy] = useState(false);
  const [llmBusy, setLlmBusy] = useState(false);
  const [copiedTalkTrack, setCopiedTalkTrack] = useState(false);
  const [dataPlane, setDataPlane] = useState<any>(null);
  const [dataPlaneBusy, setDataPlaneBusy] = useState(false);
  const [showDataPlaneInfo, setShowDataPlaneInfo] = useState(false);

  const loadDataPlane = async (refresh = false) => {
    setDataPlaneBusy(true);
    try {
      setDataPlane(await api.getDataPlane(refresh));
    } catch {
      // keep previous snapshot
    } finally {
      setDataPlaneBusy(false);
    }
  };

  useEffect(() => {
    loadDataPlane(false);
  }, []);

  const handleAnalyze = async (useLlm = false) => {
    if (useLlm) setLlmBusy(true);
    else setAnalyzeBusy(true);
    try {
      const res = await api.analyzeDashboard(hours, useLlm);
      setAnalysis(res);
    } finally {
      if (useLlm) setLlmBusy(false);
      else setAnalyzeBusy(false);
    }
  };

  const handleOpenReport = async () => {
    setReportBusy(true);
    try {
      const reportData = await api.getReportData(hours);
      openValidationReport(reportData);
    } finally {
      setReportBusy(false);
    }
  };

  const load = async () => {
    try {
      const [ts, sum, h] = await Promise.all([
        api.getTimeseries(hours),
        api.getSummary(hours),
        api.getHealth(),
      ]);
      setPoints(ts.points);
      setEvents(ts.events);
      setSummary(sum);
      setHealth(h);
    } catch {
      // backend may still be starting
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [hours]);

  const tenantAWorker = health?.workers?.tenant_a;
  const tenantBWorker = health?.workers?.tenant_b;

  const toggleTenantA = async () => {
    setBusy(true);
    try {
      if (tenantAWorker?.running) {
        await api.stopWorkload('tenant_a');
      } else {
        const preferredMode = health?.vllm?.tenant_a?.status === 'running' ? 'vllm_inference' : 's3_soak';
        await api.startWorkload('tenant_a', preferredMode, 3, 256);
      }
      await load();
    } finally {
      setBusy(false);
    }
  };

  const addMarker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markerLabel.trim()) return;
    await api.postEvent(markerLabel.trim(), 'manual', 'tenant_a');
    setMarkerLabel('');
    await load();
  };

  // Group metrics into 3-second buckets so Tenant A and Tenant B share rows cleanly
  // (preventing alternating tenant rows from breaking lines when connectNulls=false).
  const bucketMap = new Map<number, any>();
  for (const p of points) {
    const bts = Math.floor(p.ts / 3) * 3;
    if (!bucketMap.has(bts)) {
      bucketMap.set(bts, {
        ts: bts,
        time: formatTime(bts),
        tenantA_p50: null,
        tenantA_p99: null,
        tenantB_p99: null,
        ttft_ms: null,
      });
    }
    const row = bucketMap.get(bts);
    if (p.tenant === 'tenant_a') {
      row.tenantA_p50 = p.s3_p50_ms;
      row.tenantA_p99 = p.s3_p99_ms;
      row.ttft_ms = p.ttft_ms;
    } else if (p.tenant === 'tenant_b') {
      row.tenantB_p99 = p.s3_p99_ms;
    }
  }

  const sortedBuckets = Array.from(bucketMap.values()).sort((a, b) => a.ts - b.ts);
  const chartData: any[] = [];
  let lastA: { ts: number; p50: number; p99: number; ttft: number } | null = null;
  let lastB: { ts: number; p99: number } | null = null;

  for (let i = 0; i < sortedBuckets.length; i++) {
    const row = { ...sortedBuckets[i] };

    // Insert explicit null gap break if total chart has an idle gap > 60s
    if (i > 0 && row.ts - sortedBuckets[i - 1].ts > 60) {
      chartData.push({
        ts: sortedBuckets[i - 1].ts + 3,
        time: formatTime(sortedBuckets[i - 1].ts + 3),
        tenantA_p50: null,
        tenantA_p99: null,
        tenantB_p99: null,
        ttft_ms: null,
      });
      lastA = null;
      lastB = null;
    }

    if (row.tenantA_p50 !== null) {
      lastA = { ts: row.ts, p50: row.tenantA_p50, p99: row.tenantA_p99, ttft: row.ttft_ms };
    } else if (lastA && row.ts - lastA.ts <= 15) {
      // Carry across minor 3s bucket jitter while Tenant A is actively running
      row.tenantA_p50 = lastA.p50;
      row.tenantA_p99 = lastA.p99;
      row.ttft_ms = lastA.ttft;
    }

    if (row.tenantB_p99 !== null) {
      lastB = { ts: row.ts, p99: row.tenantB_p99 };
    } else if (lastB && row.ts - lastB.ts <= 15) {
      // Carry across minor 3s bucket jitter while Tenant B is actively running
      row.tenantB_p99 = lastB.p99;
    }

    chartData.push(row);
  }

  // Filter & space out event markers so labels never pile up into an unreadable stack
  const visibleMarkers: EventMarker[] = [];
  if (chartData.length >= 2) {
    const minTs = chartData[0].ts;
    const maxTs = chartData[chartData.length - 1].ts;
    const minSpacing = Math.max(5, (maxTs - minTs) * 0.055);
    const prioritySpacing = Math.max(5, (maxTs - minTs) * 0.045);
    for (const ev of events) {
      if (ev.ts < minTs || ev.ts > maxTs) continue;
      const last = visibleMarkers[visibleMarkers.length - 1];
      const isPriority = ev.category === 'noisy' || ev.category === 'chat' || ev.category === 'tags' || ev.category === 'qos' || ev.category === 'checkpoint' || ev.category === 'restore';
      const needed = isPriority ? prioritySpacing : minSpacing;
      if (!last || ev.ts - last.ts >= needed) {
        visibleMarkers.push(ev);
      }
    }
  }

  const statsA = summary?.per_tenant?.tenant_a;

  return (
    <div className="space-y-6">
      {/* Page Header (Infinia 101 Style) */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                  DDN Infinia — Inference Demo
                </h1>
                <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                  Release 2.5
                </span>
              </div>
              <p className="text-sm text-slate-500">
                Continuous 24-hour soak telemetry, multi-tenant isolation, and zero-disruption administrative operations.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-2xs">
              {[
                { label: '5m', val: 0.084 },
                { label: '15m', val: 0.25 },
                { label: '30m', val: 0.5 },
                { label: '2h', val: 2 },
                { label: '24h', val: 24 },
              ].map((opt) => (
                <button
                  key={opt.label}
                  onClick={() => setHours(opt.val)}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                    hours === opt.val
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <a
              href={`/api/metrics/export.csv?hours=${hours}`}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-2xs hover:bg-slate-50"
            >
              <Download className="h-4 w-4 text-slate-500" /> Export CSV
            </a>
            <button
              disabled={analyzeBusy}
              onClick={() => handleAnalyze(false)}
              title="Analyze the exact live telemetry currently plotted on this chart"
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-sm font-semibold text-indigo-700 shadow-2xs hover:bg-indigo-100 disabled:opacity-50 transition"
            >
              <Sparkles className="h-4 w-4 text-indigo-600" />
              {analyzeBusy ? 'Analyzing...' : 'Analyze Chart'}
            </button>
            <button
              disabled={reportBusy}
              onClick={handleOpenReport}
              title="Generate branded Apple-style Live Validation Report (HTML / Printable PDF)"
              className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2 text-sm font-semibold text-blue-700 shadow-2xs hover:bg-blue-100 disabled:opacity-50 transition"
            >
              <FileText className="h-4 w-4 text-blue-600" />
              {reportBusy ? 'Building Report...' : 'Proof Report'}
            </button>
            <button
              disabled={busy}
              onClick={toggleTenantA}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-xs transition ${
                tenantAWorker?.running
                  ? 'bg-rose-600 hover:bg-rose-700'
                  : 'bg-blue-600 hover:bg-blue-700'
              }`}
            >
              {tenantAWorker?.running ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              {tenantAWorker?.running ? 'Stop Tenant A Soak' : 'Start Tenant A Soak'}
            </button>
          </div>
        </div>

        {/* 3-Column Environment & Active Model Strip (consistent with Inference Workloads) */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-blue-100 border-l-4 border-l-blue-600 bg-white p-3.5 shadow-2xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-700">
                Inference Engine (vLLM + LMCache)
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                  health?.vllm?.tenant_a?.status === 'running'
                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    : 'bg-slate-100 text-slate-500'
                }`}
              >
                {health?.vllm?.tenant_a?.status === 'running' ? 'ONLINE' : 'STOPPED'}
              </span>
            </div>
            <div
              className="mt-1 font-mono text-sm font-bold text-slate-900 truncate"
              title={health?.vllm?.tenant_a?.model || 'meta-llama/Llama-3.1-8B-Instruct'}
            >
              {health?.vllm?.tenant_a?.model || 'meta-llama/Llama-3.1-8B-Instruct'}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              Port :{health?.vllm?.tenant_a?.port || 11010} · Mode:{' '}
              <span className="font-mono text-blue-700">{tenantAWorker?.workload_mode || 's3_soak'}</span>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Lab Host GPU
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900 truncate">
              {health?.gpu?.available ? health.gpu.name : 'Local Lab Workstation'}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {health?.gpu?.available
                ? `${Math.round(health.gpu.memory_total_mib / 1024)} GB VRAM · ${health.gpu.memory_free_mib.toLocaleString()} MiB free`
                : 'GPU telemetry unavailable'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Storage Backend
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900">
              Single-Node DDN Infinia 2.5
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              S3 KV-Cache Buckets: <span className="font-mono text-blue-700">liveops-kv-a</span> /{' '}
              <span className="font-mono text-blue-700">liveops-kv-b</span>
            </div>
          </div>
        </div>
      </div>

      {/* Live Unified Infinia Data Plane Status Strip (S3 + Native KV Cache + POSIX on Single Engine) */}
      {dataPlane && Array.isArray(dataPlane.services) && dataPlane.services.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white px-4 py-3 shadow-2xs space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                Unified Infinia Data Plane
              </span>
              <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                {dataPlane.cluster} · tenant/{dataPlane.tenant}
              </span>
              {dataPlane.kvcache_enabled && (
                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  S3 + Native KV Cache Enabled
                </span>
              )}
              <button
                type="button"
                onClick={() => setShowDataPlaneInfo((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-blue-600 transition-colors"
                title="How Lab S3/TCP maps to Production Native KV Cache Data Service"
              >
                <Info className="h-3.5 w-3.5" />
                <span>Architecture Note</span>
              </button>
            </div>
            <button
              type="button"
              disabled={dataPlaneBusy}
              onClick={() => loadDataPlane(true)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[10.5px] font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 transition"
            >
              <RefreshCw className={`h-3 w-3 ${dataPlaneBusy ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
            {dataPlane.services.map((svc: any) => {
              const isKv = svc.protocol === 'kvcache';
              const isS3 = svc.protocol === 's3';
              const usedGb = (Number(svc.used_bytes || 0) / (1024 ** 3)).toFixed(2);
              const quotaGb = Math.round(Number(svc.quota_bytes || 0) / 1e9);
              return (
                <div
                  key={svc.name}
                  className={`rounded-lg border px-3 py-2 flex items-center justify-between gap-2 ${
                    isKv
                      ? 'border-emerald-200 bg-emerald-50/40'
                      : isS3
                      ? 'border-blue-200 bg-blue-50/40'
                      : 'border-slate-200 bg-slate-50/50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          isKv
                            ? 'bg-emerald-600 text-white'
                            : isS3
                            ? 'bg-blue-600 text-white'
                            : 'bg-slate-600 text-white'
                        }`}
                      >
                        {isKv ? 'KV CACHE' : svc.protocol.toUpperCase()}
                      </span>
                      <span className="truncate font-mono text-xs font-semibold text-slate-900">{svc.name}</span>
                    </div>
                    <div className="mt-1 truncate text-[10.5px] text-slate-500">
                      Profile: <span className="font-mono font-medium text-slate-700">{svc.dp_profile || '—'}</span>
                      {svc.dataset ? (
                        <>
                          {' · '}Dataset: <span className="font-mono text-slate-700">{svc.dataset}</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        isKv || isS3
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${isKv || isS3 ? 'bg-emerald-500' : 'bg-slate-400'}`} />
                      {isKv ? 'Enabled' : isS3 ? `${usedGb} GB` : 'Configured'}
                    </span>
                    {isKv && (
                      <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                        {quotaGb > 0 ? `${quotaGb} GB · ` : ''}
                        {dataPlane.kv_eviction?.policy || 'EVICT_OLDEST'} ({dataPlane.kv_eviction?.high_pct ?? 80}%/{dataPlane.kv_eviction?.low_pct ?? 60}%)
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {showDataPlaneInfo && (
            <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] leading-relaxed text-slate-700 space-y-1">
              <p>
                <strong className="text-blue-900">Single Infinia Data Plane, Per-IO Optimization:</strong>{' '}
                Durable S3 object services (<span className="font-mono">redobj</span> · <span className="font-mono">DEFAULT_SMALL</span> parity protection) and native AI KV Cache services (<span className="font-mono">liveops-kv-svc</span> · <span className="font-mono">DEFAULT_KVCACHE_1</span> 1-way, uncompressed, <span className="font-mono">EVICT_OLDEST</span>) run side by side on the same distributed KV engine.
              </p>
              <p className="text-slate-600">
                <strong className="text-slate-800">Lab vs. Bare-Metal Production Path:</strong> This single-node VM workstation offloads live vLLM <span className="font-mono">BFLOAT16</span> KV blocks via <strong>LMCache over S3/TCP</strong> for zero-client portability. On bare-metal GPU clusters (H100/B200 with RoCE/InfiniBand), production deployments connect vLLM <span className="font-mono">OffloadingConnector</span> (or SGLang HiCache) through the <strong>NIXL INFINIA plugin</strong> (<span className="font-mono">libred_async.so</span>) over RDMA directly into <span className="font-mono">DEFAULT_KVCACHE_1</span>.
              </p>
            </div>
          )}
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">System Uptime</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                tenantAWorker?.running
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-slate-100 text-slate-600'
              }`}
            >
              {tenantAWorker?.running ? 'ACTIVE' : 'IDLE'}
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">
            {formatDuration(summary?.uptime_seconds || 0)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Tenant A: <span className="font-medium text-slate-700">{tenantAWorker?.running ? 'Running' : 'Idle'}</span>
            {' · '}
            Tenant B: <span className="font-medium text-slate-700">{tenantBWorker?.running ? 'Running' : 'Idle'}</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
              Tenant A S3 p50 / p99
              <button
                type="button"
                onClick={() => setShowMetricGuide((v) => !v)}
                title="How S3 p50 / p99 is measured"
                className="text-slate-400 hover:text-blue-600 transition-colors"
              >
                <Info className="h-3.5 w-3.5" />
              </button>
            </span>
            <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
              S3 ENGINE
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold text-blue-700">
            {statsA ? `${statsA.avg_s3_p50_ms} / ${statsA.avg_s3_p99_ms} ms` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Peak p99: <span className="font-medium text-slate-700">{statsA ? `${statsA.max_s3_p99_ms} ms` : '—'}</span>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500">
              Avg TTFT & Throughput
              <button
                type="button"
                onClick={() => setShowMetricGuide((v) => !v)}
                title="How TTFT & Throughput is measured"
                className="text-slate-400 hover:text-blue-600 transition-colors"
              >
                <Info className="h-3.5 w-3.5" />
              </button>
            </span>
            <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
              INFERENCE
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">
            {statsA ? `${statsA.avg_ttft_ms} ms` : '—'}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {statsA ? `${statsA.avg_ops_per_sec} ops/s · ${statsA.samples} live probes` : 'Start soak to collect'}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">Recorded Events / Errors</span>
            <span
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                statsA?.total_errors
                  ? 'bg-rose-50 text-rose-700 border border-rose-200'
                  : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
              }`}
            >
              {statsA?.total_errors ? `${statsA.total_errors} ERRORS` : 'HEALTHY'}
            </span>
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">
            {events.length} <span className="text-base font-normal text-slate-500">markers</span>
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Errors: <span className="font-medium text-slate-700">{statsA?.total_errors || 0}</span>
          </div>
        </div>
      </div>

      {/* Compact Tenant A vs Tenant B Live Isolation Strip (only visible while Tenant B is running) */}
      {tenantBWorker?.running && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-purple-200 bg-purple-50/70 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="rounded-full bg-purple-600 px-2.5 py-0.5 text-[11px] font-bold text-white">
              {tenantBWorker.workload_mode === 'noisy_neighbor' ? 'NOISY NEIGHBOR ACTIVE' : 'CONCURRENT TENANT B'}
            </span>
            <span className="font-medium text-purple-900">
              Tenant B (<span className="font-mono">{tenantBWorker.bucket}</span>):{' '}
              <strong className="font-mono">
                {tenantBWorker.last_sample?.ops_per_sec ?? 0} ops/s · p99{' '}
                {tenantBWorker.last_sample?.s3_p99_ms ?? 0} ms
              </strong>
            </span>
          </div>
          <div className="flex items-center gap-2 text-slate-700">
            <span>
              Tenant A Isolation:{' '}
              <strong className="font-mono text-blue-700">
                TTFT {tenantAWorker?.last_sample?.ttft_ms ? `${tenantAWorker.last_sample.ttft_ms} ms` : `${statsA?.avg_ttft_ms || 0} ms`}
              </strong>
            </span>
            <span className="text-slate-300">|</span>
            <span className="font-semibold text-emerald-700">
              Errors: {statsA?.total_errors || 0}
            </span>
          </div>
        </div>
      )}

      {/* Point-in-Time Telemetry Brief (Hybrid: Deterministic Ground Truth + Optional Local LLM) */}
      {analysis && (
        <div className="rounded-xl border border-indigo-200/90 bg-white p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <Sparkles className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">
                Point-in-Time Chart Analysis ({analysis.window_label} window)
              </h2>
              <span
                className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                  analysis.verdict_tone === 'warn'
                    ? 'bg-rose-50 text-rose-700 border border-rose-200'
                    : analysis.verdict_tone === 'good'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-slate-100 text-slate-600'
                }`}
              >
                {analysis.verdict}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={analyzeBusy || llmBusy}
                onClick={() => handleAnalyze(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${analyzeBusy ? 'animate-spin' : ''}`} />
                Refresh Snapshot
              </button>
              <button
                type="button"
                disabled={llmBusy || !analysis.llm_available}
                onClick={() => handleAnalyze(true)}
                title={
                  analysis.llm_available
                    ? `Ask live local ${analysis.llm_model} (:11010) to articulate these exact verified facts`
                    : 'Start local vLLM server (:11010) to enable LLM executive articulation'
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white shadow-2xs hover:bg-blue-700 disabled:opacity-45 transition"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {llmBusy ? 'Articulating on Local GPU...' : 'Articulate with Local LLM'}
              </button>
              <button
                type="button"
                onClick={() => setAnalysis(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                title="Close analysis"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <p className="text-sm font-medium text-slate-800">{analysis.headline}</p>

          {analysis.key_points?.length > 0 && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {analysis.key_points.map((pt: any, i: number) => (
                <div
                  key={i}
                  className="rounded-lg border border-slate-200/80 bg-slate-50/70 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-900">{pt.title}</span>
                    <span className="rounded-md bg-blue-50 border border-blue-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-blue-700">
                      {pt.badge}
                    </span>
                  </div>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-600">{pt.detail}</p>
                </div>
              ))}
            </div>
          )}

          {analysis.honest_notes?.length > 0 && (
            <div className="rounded-lg border border-amber-200/80 bg-amber-50/60 px-3.5 py-2.5 text-xs text-amber-950 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold text-amber-900">
                <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                Candid Audit &amp; Anomaly Notes (100% Live Chart Ground Truth)
              </div>
              <ul className="list-disc pl-5 space-y-0.5 text-amber-900/90">
                {analysis.honest_notes.map((n: string, idx: number) => (
                  <li key={idx}>{n}</li>
                ))}
              </ul>
            </div>
          )}

          {analysis.llm_error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {analysis.llm_error}
            </div>
          )}

          {analysis.llm_narrative && (
            <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs font-semibold text-blue-900">
                  <Sparkles className="h-4 w-4 text-blue-600" />
                  Executive Talk Track · Articulated Live by{' '}
                  <span className="font-mono">{analysis.llm_model}</span>
                  {analysis.llm_latency_ms ? (
                    <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10px] text-slate-500 border border-blue-100">
                      {analysis.llm_latency_ms} ms
                    </span>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard?.writeText(analysis.llm_narrative);
                    setCopiedTalkTrack(true);
                    setTimeout(() => setCopiedTalkTrack(false), 1800);
                  }}
                  className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50"
                >
                  {copiedTalkTrack ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                  {copiedTalkTrack ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="whitespace-pre-line text-xs leading-relaxed text-slate-800">
                {analysis.llm_narrative}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Main Latency & Event Marker Chart */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Activity className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-semibold text-slate-900">Latency & Event Markers (p50 / p99 ms)</h2>
            <button
              type="button"
              onClick={() => setShowMetricGuide((v) => !v)}
              title="Click to explain what each chart metric measures"
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium transition-colors ${
                showMetricGuide
                  ? 'bg-blue-600 text-white'
                  : 'bg-blue-50 text-blue-700 hover:bg-blue-100'
              }`}
            >
              <Info className="h-3.5 w-3.5" />
              <span>Metrics Guide</span>
            </button>
          </div>
          <form onSubmit={addMarker} className="flex items-center gap-2">
            <input
              type="text"
              value={markerLabel}
              onChange={(e) => setMarkerLabel(e.target.value)}
              placeholder="Mark custom event on chart..."
              className="w-60 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-sm text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Flag className="h-4 w-4 text-blue-600" /> Mark Event
            </button>
          </form>
        </div>

        {showMetricGuide && (
          <div className="mb-4 rounded-xl border border-blue-100 bg-blue-50/50 p-4 text-xs text-slate-700">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="font-semibold text-slate-900">
                What We Are Measuring &amp; How Each Line Is Collected (Live Every ~3s)
              </span>
              <button
                type="button"
                onClick={() => setShowMetricGuide(false)}
                className="rounded p-0.5 text-slate-400 hover:bg-white hover:text-slate-700"
                title="Close metrics guide"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 lg:grid-cols-3">
              <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-blue-700">
                  <span className="h-2.5 w-2.5 rounded-full bg-blue-600 shrink-0" />
                  Tenant A S3 p50 (Median)
                </div>
                <p className="mt-1 leading-relaxed text-slate-600">
                  Median round-trip latency of 5 live Infinia S3 <span className="font-mono">PUT/GET</span> probes per tick against <span className="font-mono">liveops-kv-a</span> while LMCache actively offloads &amp; retrieves BFLOAT16 KV blocks.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-amber-700">
                  <span className="h-2.5 w-2.5 rounded-full bg-amber-600 shrink-0" />
                  Tenant A S3 p99 (Tail Latency)
                </div>
                <p className="mt-1 leading-relaxed text-slate-600">
                  99th-percentile tail latency of those same <span className="font-mono">liveops-kv-a</span> S3 probes. Proves predictable storage SLA with no sustained degradation during admin ops or noisy-neighbor load.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-emerald-700">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-600 shrink-0" />
                  Tenant A TTFT (Time to First Token)
                </div>
                <p className="mt-1 leading-relaxed text-slate-600">
                  Real end-to-end streaming inference latency from local vLLM (<span className="font-mono">:11010</span>). Lower valleys = KV blocks reused from Infinia (prefill skipped); higher peaks = fresh prompt prefill computed on GPU.
                </p>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white p-2.5">
                <div className="flex items-center gap-1.5 font-semibold text-purple-700">
                  <span className="h-2.5 w-2.5 rounded-full bg-purple-600 shrink-0" />
                  Tenant B S3 p99 (Concurrent Tenant)
                </div>
                <p className="mt-1 leading-relaxed text-slate-600">
                  99th-percentile S3 latency for Tenant B&apos;s isolated workload on <span className="font-mono">liveops-kv-b</span> (Noisy Neighbor Burst: 12 heavy 2 MB PUT/GET, List, Head &amp; Delete ops/tick; or 256 KB S3 Soak).
                </p>
              </div>
              <div className="rounded-lg border border-slate-200/80 bg-white p-2.5 md:col-span-2">
                <div className="flex items-center gap-1.5 font-semibold text-rose-700">
                  <span className="inline-block w-3 border-t-2 border-dashed border-rose-600 shrink-0" />
                  Red Dashed Vertical Lines (Operational Event Markers)
                </div>
                <p className="mt-1 leading-relaxed text-slate-600">
                  Exact timestamps of live operations — <span className="font-mono">ADMIN</span>, <span className="font-mono">TENANT</span>, <span className="font-mono">BULK</span>, <span className="font-mono">NOISY START/STOP</span>, <span className="font-mono">QOS</span>, <span className="font-mono">CHAT</span>, <span className="font-mono">TAGS</span>, <span className="font-mono">VERSIONING</span>, <span className="font-mono">CHECKPOINT</span>, <span className="font-mono">RESTORE</span> — overlaid directly on telemetry to verify zero-disruption execution.
                </p>
              </div>
            </div>
          </div>
        )}

        <div className="h-80 w-full">
          {chartData.length === 0 ? (
            <div className="flex h-full items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/50 text-sm text-slate-500">
              No telemetry points yet. Click "Start Tenant A Soak" to begin collecting live samples.
            </div>
          ) : (
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData} margin={{ top: 18, right: 24, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis
                  dataKey="ts"
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={(v) => formatTime(Number(v))}
                  stroke="#64748b"
                  fontSize={11}
                />
                <YAxis stroke="#64748b" fontSize={11} unit=" ms" />
                <Tooltip
                  labelFormatter={(v) => formatTime(Number(v))}
                  contentStyle={{
                    backgroundColor: '#ffffff',
                    border: '1px solid #e2e8f0',
                    borderRadius: 10,
                    boxShadow: '0 4px 12px rgba(15, 23, 42, 0.08)',
                  }}
                />
                <Legend />
                <Line type="linear" dataKey="tenantA_p50" name="Tenant A S3 p50" stroke="#2563eb" dot={false} strokeWidth={2} isAnimationActive={false} connectNulls={false} />
                <Line type="linear" dataKey="tenantA_p99" name="Tenant A S3 p99" stroke="#d97706" dot={false} strokeWidth={2} isAnimationActive={false} connectNulls={false} />
                <Line type="linear" dataKey="tenantB_p99" name="Tenant B S3 p99" stroke="#7c3aed" dot={false} strokeWidth={2.5} isAnimationActive={false} connectNulls={false} />
                <Line type="linear" dataKey="ttft_ms" name="Tenant A TTFT" stroke="#059669" dot={false} strokeWidth={1.75} isAnimationActive={false} connectNulls={false} />
                {visibleMarkers.slice(-14).map((ev) => {
                  const markerLabel =
                    ev.category === 'noisy'
                      ? ev.label.includes('STOPPED')
                        ? 'NOISY STOP'
                        : 'NOISY START'
                      : ev.category.toUpperCase();
                  return (
                    <ReferenceLine
                      key={ev.id}
                      x={ev.ts}
                      stroke="#e11d48"
                      strokeWidth={1.5}
                      strokeDasharray="4 4"
                      label={{
                        value: markerLabel,
                        fill: '#be123c',
                        fontSize: 10,
                        fontWeight: 600,
                        position: 'top',
                      }}
                    />
                  );
                })}
              </LineChart>
            </ResponsiveContainer>
          )}
        </div>
      </div>

      {/* Recent Event Log */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
        <h2 className="mb-3 text-base font-semibold text-slate-900">Operational Event Timeline</h2>
        {events.length === 0 ? (
          <p className="text-sm text-slate-500">No events recorded yet.</p>
        ) : (
          <div className="max-h-56 overflow-y-auto divide-y divide-slate-100 text-sm">
            {[...events].reverse().slice(0, 20).map((ev) => (
              <div key={ev.id} className="flex items-center justify-between py-2.5">
                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs text-slate-500">{formatTime(ev.ts)}</span>
                  <span className="rounded-md bg-blue-50 border border-blue-100 px-2 py-0.5 text-[11px] font-semibold uppercase text-blue-700">
                    {ev.category}
                  </span>
                  <span className="text-slate-800">{ev.label}</span>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    ev.status === 'success'
                      ? 'bg-emerald-50 text-emerald-700'
                      : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {ev.duration_ms > 0 ? `${ev.duration_ms} ms` : ev.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
