import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Cpu,
  FileCode2,
  Gauge,
  Info,
  Play,
  Square,
  Terminal,
  Trash2,
} from 'lucide-react';
import { api, formatDuration } from '../api/client';
import FairShareQosCard, { QosPrioritySnapshot } from '../components/FairShareQosCard';

const QOS_WEIGHT: Record<'high' | 'med' | 'low', { label: string; weight: string; rank: number }> = {
  high: { label: 'HIGH', weight: '3×', rank: 3 },
  med: { label: 'MED', weight: '2×', rank: 2 },
  low: { label: 'LOW', weight: '1×', rank: 1 },
};

export default function WorkloadsPage({
  onNavigate,
}: {
  onNavigate?: (tab: string) => void;
} = {}) {
  const [data, setData] = useState<any>(null);
  const [qosPriorities, setQosPriorities] = useState<QosPrioritySnapshot | null>(null);
  const [modeA, setModeA] = useState('vllm_inference');
  const [modeB, setModeB] = useState('s3_soak');
  const [profileA, setProfileA] = useState('medium');
  const [profileB, setProfileB] = useState('small');
  const [selectedModelPath, setSelectedModelPath] = useState('/home/nwasim/models/Llama-3.1-8B-Instruct');
  const [lmcacheDoc, setLmcacheDoc] = useState<any>(null);
  const [expandedInfo, setExpandedInfo] = useState<{ tenant_a: boolean; tenant_b: boolean }>({
    tenant_a: false,
    tenant_b: false,
  });
  const [error, setError] = useState('');
  const [slotError, setSlotError] = useState<{ tenant_a?: string; tenant_b?: string }>({});
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    try {
      const res = await api.getWorkloads();
      setData(res);
      const runningModel = res?.vllm?.tenant_a?.model;
      const vStatus = res?.vllm?.tenant_a?.status;
      if (runningModel && (vStatus === 'running' || vStatus === 'starting')) {
        const match = (res?.models || []).find((m: any) => m.served_name === runningModel);
        if (match?.path) setSelectedModelPath(match.path);
      }
      const wA = res?.workers?.tenant_a;
      if (wA?.running && wA?.workload_mode) {
        setModeA(wA.workload_mode);
        if (wA.prompt_profile) setProfileA(wA.prompt_profile);
      }
      const wB = res?.workers?.tenant_b;
      if (wB?.running && wB?.workload_mode) {
        setModeB(wB.workload_mode);
        if (wB.prompt_profile) setProfileB(wB.prompt_profile);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 2500);
    return () => clearInterval(id);
  }, []);

  const handleLaunchVllm = async () => {
    setBusy('launch_vllm');
    setError('');
    try {
      const catalog: any[] = data?.models || [];
      const chosen = catalog.find((m) => m.path === selectedModelPath);
      await api.launchVllm('tenant_a', selectedModelPath, 0.88, chosen?.served_name);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleStopVllm = async () => {
    setBusy('stop_vllm');
    setError('');
    try {
      await api.stopVllm('tenant_a');
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const toggle = async (tenantKey: 'tenant_a' | 'tenant_b') => {
    setBusy(tenantKey);
    setError('');
    setSlotError((prev) => ({ ...prev, [tenantKey]: '' }));
    try {
      const worker = data?.workers?.[tenantKey];
      if (worker?.running) {
        await api.stopWorkload(tenantKey);
      } else {
        await api.startWorkload(
          tenantKey,
          tenantKey === 'tenant_a' ? modeA : modeB,
          3,
          256,
          tenantKey === 'tenant_a' ? profileA : profileB
        );
      }
      await load();
    } catch (e: any) {
      setError(e.message);
      setSlotError((prev) => ({ ...prev, [tenantKey]: e.message }));
    } finally {
      setBusy(null);
    }
  };

  const showLmcache = async (tenantKey: 'tenant_a' | 'tenant_b') => {
    setError('');
    try {
      setLmcacheDoc(await api.getLmcacheConfig(tenantKey));
    } catch (e: any) {
      setError(e.message);
    }
  };

  const gpu = data?.gpu;
  const vllmA = data?.vllm?.tenant_a;
  const terminal = data?.terminal;
  const vllmLogRef = useRef<HTMLPreElement>(null);

  useEffect(() => {
    if (vllmLogRef.current) {
      vllmLogRef.current.scrollTop = vllmLogRef.current.scrollHeight;
    }
  }, [terminal?.vllm_log_lines?.length, terminal?.vllm_log_lines?.[terminal?.vllm_log_lines?.length - 1], terminal?.cli_lines?.length]);
  const catalog: any[] = data?.models || [];
  const selectedModelObj = catalog.find((m) => m.path === selectedModelPath);
  const displayModel =
    vllmA?.status === 'running' || vllmA?.status === 'starting'
      ? vllmA?.model || selectedModelObj?.served_name || 'meta-llama/Llama-3.1-8B-Instruct'
      : selectedModelObj?.served_name || vllmA?.model || 'meta-llama/Llama-3.1-8B-Instruct';

  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Concurrent Workloads & Local GPU Control
              </h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                Tenant A vs B
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Manage GPU VRAM, launch isolated vLLM + LMCache inference, and run Job A & Job B side by side.
            </p>
          </div>
        </div>

        {/* 3-Column Environment & Active Model Strip (updates dynamically with Model Selector) */}
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <div className="rounded-xl border border-blue-100 border-l-4 border-l-blue-600 bg-white p-3.5 shadow-2xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700">
              Inference Engine (vLLM + LMCache)
            </div>
            <div className="mt-1 font-mono text-sm font-bold text-slate-900 truncate" title={displayModel}>
              {displayModel}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {vllmA?.status === 'running'
                ? 'Active on :11010 · BFLOAT16 KV offload'
                : 'Selected model · Ready to start on :11010'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Lab Host GPU
            </div>
            <div className="mt-1 text-sm font-bold text-slate-900 truncate">
              {gpu?.available ? gpu.name : 'Local Lab Workstation'}
            </div>
            <div className="mt-0.5 text-xs text-slate-500">
              {gpu?.available
                ? `${Math.round(gpu.memory_total_mib / 1024)} GB VRAM · ${gpu.memory_free_mib.toLocaleString()} MiB free`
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
              Per-tenant S3 buckets for KV-cache &amp; versioning
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}

      {/* GPU & Local Model Control Panel (Step 2 & Step 3 right on the UI) */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Gauge className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-semibold text-slate-900">
              Local GPU & Model Control (5-Min Live Inference Test)
            </h2>
          </div>

          {/* Live Model Running Badge */}
          <div className="flex items-center gap-2">
            {vllmA?.status === 'running' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">
                <CheckCircle2 className="h-3.5 w-3.5" />
                MODEL RUNNING: {vllmA.model} (:11010)
              </span>
            ) : vllmA?.status === 'starting' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-700 animate-pulse">
                LOADING MODEL: {vllmA.model} (:11010)...
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
                vLLM Server (:11010): STOPPED
              </span>
            )}
          </div>
        </div>

        {/* GPU VRAM Meter */}
        {gpu?.available && (
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-slate-800">{gpu.name}</span>
              <div className="flex items-center gap-3 font-mono">
                <span className="text-slate-600">
                  Used: <strong className="text-slate-900">{gpu.memory_used_mib.toLocaleString()} MiB</strong>
                </span>
                <span className="text-slate-300">|</span>
                <span className={gpu.memory_free_mib > 16000 ? 'text-emerald-700 font-bold' : 'text-amber-700 font-bold'}>
                  Free: {gpu.memory_free_mib.toLocaleString()} MiB
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-slate-600">Total: {gpu.memory_total_mib.toLocaleString()} MiB</span>
              </div>
            </div>
            <div className="h-2.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div
                className={`h-full transition-all duration-500 ${
                  gpu.used_pct > 85 ? 'bg-amber-500' : 'bg-blue-600'
                }`}
                style={{ width: `${Math.min(100, gpu.used_pct)}%` }}
              />
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Model Selector Dropdown */}
          <select
            value={selectedModelPath}
            disabled={busy !== null || vllmA?.status === 'running' || vllmA?.status === 'starting'}
            onChange={(e) => setSelectedModelPath(e.target.value)}
            title="Select LLM model to run on vLLM Server (:11010)"
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 shadow-2xs focus:border-blue-500 focus:outline-none disabled:opacity-50"
          >
            {(data?.models || [
              { path: '/home/nwasim/models/Llama-3.1-8B-Instruct', label: 'Llama 3.1 8B Instruct (Meta · 16 GB)', installed: true },
              { path: '/home/nwasim/models/Qwen3-8B', label: 'Qwen 3 8B (Alibaba · 2025 · 16 GB)', installed: false },
              { path: '/home/nwasim/models/gemma-3-4b-it', label: 'Gemma 3 4B Instruct (Google · 2025 · 8 GB)', installed: false },
            ]).map((m: any) => (
              <option key={m.path} value={m.path} disabled={!m.installed}>
                {m.label}{!m.installed ? ' (Downloading...)' : ''}
              </option>
            ))}
          </select>

          <button
            disabled={busy !== null || vllmA?.status === 'running' || vllmA?.status === 'starting'}
            onClick={handleLaunchVllm}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-40"
          >
            <Play className="h-4 w-4" />
            {busy === 'launch_vllm' ? 'Starting...' : 'Start vLLM Server'}
          </button>

          <button
            disabled={busy !== null || vllmA?.status === 'stopped'}
            onClick={handleStopVllm}
            className="inline-flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-40"
          >
            <Square className="h-4 w-4" /> Stop vLLM Server
          </button>
        </div>

        {/* Live CLI Terminal Output */}
        <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 text-slate-200">
          <div className="mb-2 flex items-center justify-between border-b border-slate-800 pb-2 text-xs">
            <div className="flex items-center gap-2 font-mono text-slate-300">
              <Terminal className="h-4 w-4 text-blue-400" />
              <span>Live Server CLI & Model Output (Lab Host)</span>
            </div>
            <span className="font-mono text-[11px] text-emerald-400">
              {gpu?.available ? `GPU Free: ${gpu.memory_free_mib.toLocaleString()} MiB` : ''}
            </span>
          </div>
          <pre
            ref={vllmLogRef}
            className="max-h-56 overflow-y-auto font-mono text-xs leading-relaxed text-emerald-300 whitespace-pre-wrap scroll-smooth"
          >
            {gpu?.raw_cli ? `$ nvidia-smi\n${gpu.raw_cli}\n` : ''}
            {terminal?.cli_lines?.length ? `\n${terminal.cli_lines.join('\n')}\n` : ''}
            {terminal?.vllm_log_lines?.length
              ? `\n--- vLLM (:11010) Server Log ---\n${terminal.vllm_log_lines.slice(-25).join('\n')}`
              : '\nSelect a model above and click "Start vLLM Server" to load it onto the GPU with Infinia KV-cache offloading.'}
          </pre>
        </div>
      </div>

      {/* Job A vs Job B Side-by-Side Cards */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {(['tenant_a', 'tenant_b'] as const).map((slot) => {
          const worker = data?.workers?.[slot];
          const vllm = data?.vllm?.[slot];
          const mode = slot === 'tenant_a' ? modeA : modeB;
          const setMode = slot === 'tenant_a' ? setModeA : setModeB;
          const last = worker?.last_sample;
          const showQosPill =
            qosPriorities && (slot === 'tenant_a' || qosPriorities.bProvisioned);
          const slotPrio = qosPriorities
            ? slot === 'tenant_a'
              ? qosPriorities.tenantA
              : qosPriorities.tenantB
            : null;
          const isTenantA = slot === 'tenant_a';

          return (
            <div key={slot} className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <Cpu className={`h-5 w-5 ${isTenantA ? 'text-blue-600' : 'text-sky-600'}`} />
                  <h2 className="text-base font-semibold text-slate-900">
                    {isTenantA ? 'Job A — Tenant A' : 'Job B — Tenant B'}
                  </h2>
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-[11px] font-semibold ${
                      isTenantA
                        ? 'border-blue-200 bg-blue-50 text-blue-700'
                        : 'border-sky-200 bg-sky-50 text-sky-700'
                    }`}
                  >
                    {worker?.tenant_name || (isTenantA ? 'red' : 'liveops-tenant-b')}
                  </span>
                  {showQosPill && slotPrio && (
                    <span
                      title="Live Infinia 2.5.1 Fair-Share QoS priority applied cluster-wide to this tenant (adjustable in the Fair-Share QoS panel below)."
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold ${
                        isTenantA
                          ? 'border-blue-200 bg-blue-50 text-blue-700'
                          : 'border-sky-200 bg-sky-50 text-sky-700'
                      }`}
                    >
                      <Gauge className="h-3 w-3" />
                      QoS: {QOS_WEIGHT[slotPrio].label} · {QOS_WEIGHT[slotPrio].weight}
                    </span>
                  )}
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                    worker?.running
                      ? 'border border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {worker?.running ? 'RUNNING' : 'STOPPED'}
                </span>
              </div>

              <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div className="text-slate-500">Isolated Bucket</div>
                  <div className="mt-0.5 font-mono text-sm font-semibold text-blue-700">{worker?.bucket || '—'}</div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div className="text-slate-500">vLLM Port ({vllm?.port})</div>
                  <div
                    className={`mt-0.5 font-mono text-sm font-semibold ${
                      vllm?.status === 'running'
                        ? 'text-emerald-600'
                        : vllm?.status === 'starting'
                        ? 'text-blue-600'
                        : 'text-slate-500'
                    }`}
                  >
                    {vllm?.status || 'stopped'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div className="text-slate-500">Latest S3 p50 / p99</div>
                  <div className="mt-0.5 text-sm font-bold text-slate-900">
                    {last?.s3_p50_ms ? `${last.s3_p50_ms} / ${last.s3_p99_ms} ms` : '—'}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                  <div className="text-slate-500">TTFT / Ops · Uptime</div>
                  <div className="mt-0.5 text-sm font-semibold text-slate-800">
                    {last?.ttft_ms ? `${last.ttft_ms} ms` : `${worker?.total_ops || 0} ops`} ·{' '}
                    {formatDuration(worker?.uptime_seconds || 0)}
                  </div>
                </div>
              </div>

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <select
                  value={mode}
                  disabled={worker?.running}
                  onChange={(e) => setMode(e.target.value)}
                  className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700 disabled:opacity-50"
                >
                  <option value="vllm_inference">vLLM + LMCache Inference (GPU / P1)</option>
                  {slot === 'tenant_a' && (
                    <option value="agentic_trace_replay">Agentic Trace Replay (SemiAnalysis CC-Traces · GPU)</option>
                  )}
                  <option value="s3_soak">S3 KV-Chunk Soak (No GPU / P0)</option>
                  {slot === 'tenant_b' && (
                    <option value="noisy_neighbor">Noisy Neighbor Burst (2MB PUT/GET + List/Delete)</option>
                  )}
                </select>
                {mode === 'vllm_inference' && (
                  <select
                    value={slot === 'tenant_a' ? profileA : profileB}
                    disabled={worker?.running}
                    onChange={(e) => (slot === 'tenant_a' ? setProfileA(e.target.value) : setProfileB(e.target.value))}
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm text-slate-700 disabled:opacity-50"
                    title="Select inference prompt size"
                  >
                    <option value="small">Prompt: Small (~150 tokens)</option>
                    <option value="medium">Prompt: Medium (~450 tokens)</option>
                    <option value="large">Prompt: Large (~900 tokens)</option>
                  </select>
                )}
                <button
                  disabled={busy !== null}
                  onClick={() => toggle(slot)}
                  className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold text-white shadow-xs ${
                    worker?.running ? 'bg-rose-600 hover:bg-rose-700' : 'bg-blue-600 hover:bg-blue-700'
                  }`}
                >
                  {worker?.running ? <Square className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                  {worker?.running ? 'Stop' : 'Start'}
                </button>
                <button
                  onClick={() => showLmcache(slot)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <FileCode2 className="h-4 w-4 text-blue-600" /> LMCache YAML
                </button>
              </div>
              {slot === 'tenant_b' && worker && worker.provisioned === false && (
                <div className="mt-3 rounded-lg bg-amber-50 border border-amber-200 p-2.5 text-xs text-amber-900">
                  <strong>Tenant B is not onboarded yet.</strong> Go to <strong>Live Tenant Onboarding</strong> first to provision <span className="font-mono">liveops-tenant-b</span> &amp; <span className="font-mono">liveops-kv-b</span>, then click Start.
                </div>
              )}
              {slotError[slot] && (
                <div className="mt-3 rounded-lg bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-700">
                  {slotError[slot]}
                </div>
              )}
              {worker?.last_error && (
                <div className="mt-3 rounded-lg bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-700">
                  Last error: {worker.last_error}
                </div>
              )}

              {/* Live Plain-English Traffic Feed (shows non-technical viewers what Job A is actually running) */}
              {slot === 'tenant_a' && worker?.recent_requests?.length > 0 && (
                <div className="mt-3.5 rounded-lg border border-slate-200/80 bg-slate-50/80 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-600">
                    <span>
                      {worker.workload_mode === 'agentic_trace_replay'
                        ? `Live Trace Replay Activity (4 concurrent agents · ${worker.total_ops || 0} turns completed)`
                        : `Live Inference Activity (${worker.active_sessions || 0} active simulated user sessions)`}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[10px] text-slate-400">Every ~3s</span>
                      <button
                        type="button"
                        disabled={busy === 'clear-tenant_a'}
                        onClick={async () => {
                          setBusy('clear-tenant_a');
                          try {
                            await api.clearWorkloadActivity('tenant_a');
                            await load();
                          } catch (e: any) {
                            setSlotError((prev) => ({ ...prev, tenant_a: e.message }));
                          } finally {
                            setBusy(null);
                          }
                        }}
                        title="Clear previous session history & reset activity counters"
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" /> Clear
                      </button>
                    </div>
                  </div>
                  {worker.kv_summary && worker.kv_summary.turns_total > 0 && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-emerald-200/80 bg-emerald-50/60 px-2.5 py-1.5 text-[10.5px] text-slate-700">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                          worker.running
                            ? 'bg-rose-50 text-rose-600 border border-rose-200'
                            : 'bg-slate-100 text-slate-500 border border-slate-200'
                        }`}
                      >
                        <span className="relative flex h-2 w-2">
                          {worker.running && (
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75" />
                          )}
                          <span
                            className={`relative inline-flex h-2 w-2 rounded-full ${
                              worker.running ? 'bg-rose-600' : 'bg-slate-400'
                            }`}
                          />
                        </span>
                        {worker.running ? 'Live' : 'Paused'}
                      </span>
                      <span>
                        <strong className="text-emerald-800">KV Reused:</strong>{' '}
                        <span className="font-mono font-semibold text-emerald-700">
                          {worker.kv_summary.reuse_rate_pct}%
                        </span>{' '}
                        <span className="text-slate-500">
                          ({worker.kv_summary.reused_turns}/{worker.kv_summary.turns_total} turns)
                        </span>
                      </span>
                      {worker.kv_summary.total_prompt_tokens > 0 && (
                        <span>
                          <strong className="text-slate-700">Prefill Saved:</strong>{' '}
                          <span className="font-mono font-semibold text-blue-700">
                            {worker.kv_summary.saved_prompt_tokens >= 1_000_000
                              ? `${(worker.kv_summary.saved_prompt_tokens / 1_000_000).toFixed(2)}M`
                              : worker.kv_summary.saved_prompt_tokens >= 1_000
                              ? `${(worker.kv_summary.saved_prompt_tokens / 1_000).toFixed(1)}K`
                              : worker.kv_summary.saved_prompt_tokens}{' '}
                            tok ({worker.kv_summary.tokens_saved_pct}%)
                          </span>
                        </span>
                      )}
                      {worker.kv_summary.avg_cold_ttft_ms > 0 && worker.kv_summary.avg_warm_ttft_ms > 0 && (
                        <span>
                          <strong className="text-slate-700">Cold → Warm TTFT:</strong>{' '}
                          <span className="font-mono font-semibold text-slate-900">
                            {worker.kv_summary.avg_cold_ttft_ms} → {worker.kv_summary.avg_warm_ttft_ms} ms
                          </span>
                          {worker.kv_summary.speedup_x && worker.kv_summary.speedup_x > 1.05 && (
                            <span className="ml-1 rounded bg-emerald-100 px-1 py-0.2 font-mono font-bold text-emerald-800">
                              {worker.kv_summary.speedup_x}×
                            </span>
                          )}
                        </span>
                      )}
                    </div>
                  )}
                  <div className="space-y-1.5">
                    {[...worker.recent_requests].reverse().slice(0, 3).map((r: any, idx: number) => (
                      <div
                        key={`${r.ts}-${idx}`}
                        className="rounded-lg bg-white border border-slate-100 px-2.5 py-1.5 text-[11px] space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-slate-700">
                            <strong className="font-mono text-slate-900">Session #{r.session_id}</strong> · {r.topic}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span
                              className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                r.cache_status === 'kv_hit_reuse'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-amber-50 text-amber-800 border border-amber-200'
                              }`}
                            >
                              {r.cache_status === 'kv_hit_reuse' ? 'KV Reused' : 'Prefill → Infinia'}
                            </span>
                            <span className="font-mono font-semibold text-slate-700 w-14 text-right">
                              {r.ttft_ms} ms
                            </span>
                          </div>
                        </div>
                        {r.query && (
                          <div className="truncate text-[10.5px] text-slate-500" title={r.query}>
                            <span className="font-semibold text-blue-700">Q:</span> &ldquo;{r.query}&rdquo;
                          </div>
                        )}
                        {r.response_preview && (
                          <div className="truncate text-[10px] text-slate-400" title={r.response_preview}>
                            <span className="font-semibold text-emerald-700">A:</span> {r.response_preview}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Live S3 Data-Plane Activity Feed for Tenant B (Noisy Neighbor Burst / S3 Soak) */}
              {slot === 'tenant_b' && worker?.recent_requests?.length > 0 && (
                <div className="mt-3.5 rounded-lg border border-slate-200/80 bg-slate-50/80 p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-600">
                    <span>
                      {worker.workload_mode === 'noisy_neighbor'
                        ? `Live Noisy Neighbor S3 Activity (${worker.bucket || 'liveops-kv-b'} · ${(worker.total_ops || 0).toLocaleString()} ops)`
                        : `Live S3 Soak Activity (${worker.bucket || 'liveops-kv-b'} · ${(worker.total_ops || 0).toLocaleString()} ops)`}
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-mono text-[10px] text-slate-400">Every ~3s</span>
                      <button
                        type="button"
                        disabled={busy === 'clear-tenant_b'}
                        onClick={async () => {
                          setBusy('clear-tenant_b');
                          try {
                            await api.clearWorkloadActivity('tenant_b');
                            await load();
                          } catch (e: any) {
                            setSlotError((prev) => ({ ...prev, tenant_b: e.message }));
                          } finally {
                            setBusy(null);
                          }
                        }}
                        title="Clear previous Tenant B activity history & reset counters"
                        className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 transition-colors disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" /> Clear
                      </button>
                    </div>
                  </div>
                  {worker.s3_summary && worker.s3_summary.batches > 0 && (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-violet-200/80 bg-violet-50/60 px-2.5 py-1.5 text-[10.5px] text-slate-700">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-wider ${
                          worker.running
                            ? 'bg-rose-50 text-rose-600 border border-rose-200'
                            : 'bg-slate-100 text-slate-500 border border-slate-200'
                        }`}
                      >
                        <span className="relative flex h-2 w-2">
                          {worker.running && (
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75" />
                          )}
                          <span
                            className={`relative inline-flex h-2 w-2 rounded-full ${
                              worker.running ? 'bg-rose-600' : 'bg-slate-400'
                            }`}
                          />
                        </span>
                        {worker.running ? 'Live' : 'Paused'}
                      </span>
                      <span>
                        <strong className="text-violet-800">PUT/GET:</strong>{' '}
                        <span className="font-mono font-semibold text-violet-700">
                          {worker.s3_summary.puts}/{worker.s3_summary.gets}
                        </span>
                      </span>
                      {(worker.s3_summary.lists > 0 || worker.s3_summary.heads > 0) && (
                        <span>
                          <strong className="text-slate-700">LIST/HEAD:</strong>{' '}
                          <span className="font-mono font-semibold text-slate-900">
                            {worker.s3_summary.lists}/{worker.s3_summary.heads}
                          </span>
                        </span>
                      )}
                      <span>
                        <strong className="text-slate-700">Transferred:</strong>{' '}
                        <span className="font-mono font-semibold text-blue-700">
                          {worker.s3_summary.total_mb >= 1024
                            ? `${(worker.s3_summary.total_mb / 1024).toFixed(2)} GB`
                            : `${worker.s3_summary.total_mb} MB`}
                        </span>
                      </span>
                      <span>
                        <strong className="text-slate-700">Bucket Ring:</strong>{' '}
                        <span className="font-mono font-semibold text-slate-900">
                          {worker.s3_summary.ring_objects} obj
                        </span>
                      </span>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    {[...worker.recent_requests].reverse().slice(0, 3).map((r: any, idx: number) => (
                      <div
                        key={`${r.ts}-${idx}`}
                        className="rounded-lg bg-white border border-slate-100 px-2.5 py-1.5 text-[11px] space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-slate-700">
                            <strong className="font-mono text-slate-900">Batch #{r.batch_id}</strong> ·{' '}
                            <span className="font-mono text-violet-700">{r.bucket}</span>
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold bg-violet-50 text-violet-700 border border-violet-200">
                              {r.mode_label || 'S3 Burst'} · {r.mb_transferred} MB
                            </span>
                            <span className="font-mono font-semibold text-slate-700 w-20 text-right">
                              p99 {r.p99_ms} ms
                            </span>
                          </div>
                        </div>
                        {r.ops_summary && (
                          <div className="truncate text-[10.5px] text-slate-500">
                            <span className="font-semibold text-violet-700">Ops:</span> {r.ops_summary} ({r.mb_transferred} MB)
                          </div>
                        )}
                        {r.latest_key && (
                          <div className="truncate font-mono text-[10px] text-slate-400" title={r.latest_key}>
                            <span className="font-sans font-semibold text-slate-500">Latest PUT:</span> {r.latest_key}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Collapsible Workload Details (collapsed by default for clean presentation) */}
              <div className="mt-4 border-t border-slate-100 pt-3">
                <button
                  type="button"
                  onClick={() =>
                    setExpandedInfo((prev) => ({ ...prev, [slot]: !prev[slot] }))
                  }
                  className="flex w-full items-center justify-between text-left text-xs font-medium text-slate-500 hover:text-blue-600 transition"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Info className="h-3.5 w-3.5 text-blue-500" />
                    How {slot === 'tenant_a' ? 'Job A' : 'Job B'} runs & what it measures
                  </span>
                  {expandedInfo[slot] ? (
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  ) : (
                    <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                  )}
                </button>
                {expandedInfo[slot] && (
                  <div className="mt-2.5 rounded-lg border border-slate-200/80 bg-slate-50/80 p-3 text-xs leading-relaxed text-slate-600 space-y-1.5">
                    {mode === 'agentic_trace_replay' ? (
                      <>
                        <p>
                          <strong className="text-slate-800">Trace Source (SemiAnalysis / AgentX):</strong> Replays a curated 8K-context-scaled slice of 12 real multi-turn Claude Code agentic sessions from{' '}
                          <span className="font-mono text-blue-700">semianalysisai/cc-traces-weka-no-subagents-051826</span> (Apache-2.0) — preserving real 64-token <span className="font-mono">hash_ids</span> prefix overlap.
                        </p>
                        <p>
                          <strong className="text-slate-800">Interleaved Multi-Turn Pattern:</strong> Runs 4 concurrent coding agents in round-robin across 7 growing turns each (<span className="font-mono">768 → 3,648 tokens</span>). Turn 1 computes full GPU prefill; Turns 2–7 append real delta blocks achieving <strong>85–92% prefix reuse</strong> while offloading incremental <span className="font-mono">BFLOAT16</span> KV deltas to{' '}
                          <span className="font-mono text-blue-700">{worker?.bucket || 'liveops-kv-a'}</span>.
                        </p>
                        <p>
                          <strong className="text-slate-800">Lab-Safe Scaling &amp; S3 Telemetry:</strong> Contexts are windowed to fit safely within <span className="font-mono">max_model_len=8192</span> on this 24 GB GPU with automatic 12–15 GB LRU KV eviction, while running 5 live S3 probes/tick to track Infinia <strong>p50 / p99</strong> under realistic agentic contention.
                        </p>
                      </>
                    ) : mode === 'vllm_inference' ? (
                      <>
                        <p>
                          <strong className="text-slate-800">Client Pattern:</strong> 1 dedicated continuous worker submits live streaming prompts every ~3s to{' '}
                          <span className="font-mono text-slate-800">vLLM (:{vllm?.port})</span> across a rotating pool of 40–120 simulated enterprise user sessions.
                        </p>
                        <p>
                          <strong className="text-slate-800">KV-Cache Offload &amp; Reuse:</strong> New sessions compute GPU prefill and write real{' '}
                          <span className="font-mono text-slate-800">BFLOAT16</span> KV tensor blocks to{' '}
                          <span className="font-mono text-blue-700">{worker?.bucket || 'liveops-kv-a'}</span> via S3 PUT; returning sessions pull cached blocks back via S3 GET so the GPU skips redundant prefill (reflected in <strong>TTFT</strong>).
                        </p>
                        <p>
                          <strong className="text-slate-800">S3 Latency Telemetry:</strong> Runs 5 live S3 probes per tick against{' '}
                          <span className="font-mono text-blue-700">{worker?.bucket || 'liveops-kv-a'}</span> while LMCache is active to track real-time Infinia <strong>p50 / p99</strong> responsiveness.
                        </p>
                        <div className="mt-2 rounded-md border border-blue-200/80 bg-white p-2.5 space-y-1">
                          <div className="font-semibold text-blue-800">
                            KV-Cache Block Size Formula (256-token BFLOAT16 chunk):
                          </div>
                          <div className="font-mono text-[11px] text-slate-800">
                            2 (K+V) × Layers × KV_Heads × Head_Dim × 2 B (BF16) × 256 tok
                          </div>
                          <div className="text-[11px] text-slate-600 space-y-0.5 pt-0.5">
                            <div>
                              • <strong className="text-slate-800">Llama 3.1 8B:</strong>{' '}
                              <span className="font-mono">2 × 32 × 8 × 128 × 2 B × 256 = </span>
                              <strong className="font-mono text-blue-700">32.0 MB / block</strong> (128 KB/tok)
                            </div>
                            <div>
                              • <strong className="text-slate-800">Qwen 3 8B:</strong>{' '}
                              <span className="font-mono">2 × 36 × 8 × 128 × 2 B × 256 = </span>
                              <strong className="font-mono text-blue-700">36.0 MB / block</strong> (144 KB/tok)
                            </div>
                            <div>
                              • <strong className="text-slate-800">Gemma 3 4B:</strong>{' '}
                              <span className="font-mono">2 × 34 × 4 × 256 × 2 B × 256 = </span>
                              <strong className="font-mono text-blue-700">34.0 MB / block</strong> (136 KB/tok)
                            </div>
                          </div>
                          <div className="border-t border-slate-100 pt-1.5 text-[11px] text-slate-600">
                            <strong className="text-slate-800">How Prompt Length Scales Storage:</strong> Each S3 object stays a fixed 256-token block, while longer prompts create more blocks:{' '}
                            <span className="font-mono text-slate-800">Blocks = ⌊Prompt_Tokens / 256⌋</span>.
                            <div className="mt-0.5 text-slate-500">
                              e.g. Medium (~450 tok) = <strong>1 block</strong> (~32–36 MB) · Large (~900 tok) = <strong>3 blocks</strong> (~96–108 MB) · 16K enterprise doc = <strong>64 blocks</strong> (~2.1–2.3 GB/session → exceeds GPU VRAM, requiring Infinia S3 offload).
                            </div>
                          </div>
                        </div>
                      </>
                    ) : mode === 'noisy_neighbor' ? (
                      <>
                        <p>
                          <strong className="text-slate-800">Noisy Neighbor Burst:</strong> 1 aggressive concurrent worker executes 12 mixed heavy S3 data-plane ops every ~3s — <strong>2 MB PUT</strong>, <strong>2 MB GET</strong>, <strong>ListObjectsV2</strong>, <strong>HeadObject</strong>, and rolling <strong>DeleteObject</strong> churn against{' '}
                          <span className="font-mono text-purple-700">{worker?.bucket || 'liveops-kv-b'}</span>.
                        </p>
                        <p>
                          <strong className="text-slate-800">What It Proves:</strong> Stresses Infinia's data plane and metadata engine simultaneously under Tenant B while Tenant A serves live LLM inference — proving strict tenant isolation and zero errors.
                        </p>
                        <p>
                          <strong className="text-slate-800">Dashboard Markers:</strong> Stamps only clean <strong>START</strong> and <strong>STOP</strong> event markers (never floods the chart) while plotting Tenant B's purple p99 line live.
                        </p>
                      </>
                    ) : (
                      <>
                        <p>
                          <strong className="text-slate-800">Client Pattern:</strong> 1 independent concurrent worker executes a continuous 50/50 mix of real S3 <strong>PUT</strong> and <strong>GET</strong> KV-chunk objects (256 KB each, 6 ops per ~3s tick) against{' '}
                          <span className="font-mono text-blue-700">{worker?.bucket || 'liveops-kv-b'}</span>.
                        </p>
                        <p>
                          <strong className="text-slate-800">Multi-Tenant Isolation:</strong> Authenticates with {slot === 'tenant_a' ? "Tenant A's" : "Tenant B's"} dedicated Infinia S3 credentials and isolated bucket to prove concurrent traffic runs side-by-side with zero cross-tenant interference.
                        </p>
                        <p>
                          <strong className="text-slate-800">S3 Latency Telemetry:</strong> Measures direct S3 PUT/GET round-trip <strong>p50 / p99</strong> latency, <strong>ops/s</strong>, and <strong>MB/s</strong> on Infinia.
                        </p>
                      </>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Fair-Share Quality of Service (QoS) Priority Controls & Contention Proof */}
      <FairShareQosCard onQosPrioritiesChange={setQosPriorities} onNavigate={onNavigate} />

      {lmcacheDoc && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900">
              Generated Isolated LMCache Config ({lmcacheDoc.tenant_key})
            </h3>
            <span className="font-mono text-xs text-slate-500">{lmcacheDoc.yaml_path}</span>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-slate-500">GPU Lab Node Launch Command:</div>
            <pre className="overflow-x-auto rounded-lg bg-slate-900 p-3.5 font-mono text-xs text-emerald-300">
              {lmcacheDoc.launch_command}
            </pre>
          </div>
          <div>
            <div className="mb-1 text-xs font-medium text-slate-500">YAML Content:</div>
            <pre className="overflow-x-auto rounded-lg bg-slate-50 border border-slate-200 p-3.5 font-mono text-xs text-slate-800">
              {lmcacheDoc.yaml_content}
            </pre>
          </div>
        </div>
      )}
    </div>
  );
}
