import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Database,
  Gauge,
  Info,
  Play,
  RefreshCw,
  ShieldAlert,
  Square,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';

const PRIO_OPTIONS: { id: 'high' | 'med' | 'low'; label: string; weight: string }[] = [
  { id: 'high', label: 'High', weight: '3×' },
  { id: 'med', label: 'Med', weight: '2×' },
  { id: 'low', label: 'Low', weight: '1×' },
];

const THEME_A = {
  card: 'border-blue-200/80 bg-blue-50/30',
  border: 'border-blue-200/80',
  text: 'text-blue-700',
  icon: 'text-blue-600',
  btn: 'bg-blue-600 text-white shadow-2xs',
  bar: 'bg-blue-600',
};

const THEME_B = {
  card: 'border-sky-200/90 bg-sky-50/40',
  border: 'border-sky-200/90',
  text: 'text-sky-700',
  icon: 'text-sky-600',
  btn: 'bg-sky-500 text-white shadow-2xs',
  bar: 'bg-sky-400',
};

function normPrio(p?: string): 'high' | 'med' | 'low' {
  const low = (p || '').toLowerCase();
  if (low === 'high') return 'high';
  if (low === 'low') return 'low';
  return 'med';
}

export interface QosPrioritySnapshot {
  tenantA: 'high' | 'med' | 'low';
  tenantB: 'high' | 'med' | 'low';
  bProvisioned: boolean;
}

export default function FairShareQosCard({
  onQosPrioritiesChange,
  onNavigate,
}: {
  onQosPrioritiesChange?: (info: QosPrioritySnapshot) => void;
  onNavigate?: (tab: string) => void;
} = {}) {
  const [qos, setQos] = useState<any>(null);
  const [duration, setDuration] = useState<number>(30);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [showInfo, setShowInfo] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const loadStatus = async (includeBuckets = true) => {
    try {
      const res = await api.getQosStatus(includeBuckets);
      setQos(res);
      onQosPrioritiesChange?.({
        tenantA: normPrio(res?.tenant_a?.priority),
        tenantB: normPrio(res?.tenant_b?.priority),
        bProvisioned: Boolean(res?.tenant_b?.provisioned),
      });
    } catch {
      // ignore transient poll errors
    }
  };

  useEffect(() => {
    loadStatus(true);
  }, []);

  // Poll rapidly (1.5s) while a QoS contention drill is actively running
  useEffect(() => {
    if (!qos?.running) return;
    const id = setInterval(() => loadStatus(false), 1500);
    return () => clearInterval(id);
  }, [qos?.running]);

  // Refresh bucket counts once right when drill transitions from running -> complete
  const [wasRunning, setWasRunning] = useState(false);
  useEffect(() => {
    if (qos?.running) {
      setWasRunning(true);
    } else if (wasRunning) {
      setWasRunning(false);
      loadStatus(true);
    }
  }, [qos?.running]);

  const setPriority = async (tenantKey: 'tenant_a' | 'tenant_b', prio: 'high' | 'med' | 'low') => {
    setBusy(`prio-${tenantKey}-${prio}`);
    setError('');
    try {
      await api.setQosPriority(tenantKey, prio);
      await loadStatus(false);
    } catch (e: any) {
      setError(e.message || 'Failed to update QoS priority.');
    } finally {
      setBusy(null);
    }
  };

  const swapPriorities = async () => {
    if (!qos?.tenant_b?.provisioned || qos?.running) return;
    setBusy('swap');
    setError('');
    try {
      const curA = normPrio(qos?.tenant_a?.priority);
      const curB = normPrio(qos?.tenant_b?.priority);
      const nextA: 'high' | 'low' = curA === 'high' ? 'low' : 'high';
      const nextB: 'high' | 'low' = curA === 'high' ? 'high' : curB === 'low' ? 'high' : 'low';
      await api.setQosPriority('tenant_a', nextA);
      await api.setQosPriority('tenant_b', nextB);
      await loadStatus(false);
    } catch (e: any) {
      setError(e.message || 'Failed to swap tenant priorities.');
    } finally {
      setBusy(null);
    }
  };

  const startDrill = async (mode: 'contention' | 'solo_b' = 'contention') => {
    setBusy(mode === 'solo_b' ? 'start-solo' : 'start');
    setError('');
    try {
      await api.startQosDrill(duration, 12, mode);
      await loadStatus(false);
    } catch (e: any) {
      setError(e.message || 'Failed to start Fair-Share QoS drill.');
    } finally {
      setBusy(null);
    }
  };

  const stopDrill = async () => {
    setBusy('stop');
    try {
      await api.stopQosDrill();
      await loadStatus(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const cleanupBuckets = async () => {
    setBusy('cleanup');
    setError('');
    try {
      await api.cleanupQosBuckets();
      await loadStatus(true);
    } catch (e: any) {
      setError(e.message || 'Failed to clean QoS buckets.');
    } finally {
      setBusy(null);
    }
  };

  const bProvisioned = Boolean(qos?.tenant_b?.provisioned);
  const isRunning = Boolean(qos?.running);
  const runningMode: 'contention' | 'solo_b' = qos?.running_mode === 'solo_b' ? 'solo_b' : 'contention';
  const prioA = normPrio(qos?.tenant_a?.priority);
  const prioB = normPrio(qos?.tenant_b?.priority);
  const credits = qos?.credits || {};
  const soloBaseline = qos?.solo_baseline;
  const lastRes = qos?.last_result;
  const prog = qos?.progress || {};
  const bucketA = qos?.buckets?.tenant_a;
  const bucketB = qos?.buckets?.tenant_b;

  const liveTotal = Math.max(1, (prog.tenant_a_ops || 0) + (prog.tenant_b_ops || 0));
  const liveShareA = Math.round(((prog.tenant_a_ops || 0) / liveTotal) * 100);
  const liveShareB = 100 - liveShareA;

  const themeA = THEME_A;
  const themeB = THEME_B;
  const resThemeA = THEME_A;
  const resThemeB = THEME_B;

  return (
    <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
      {/* Collapsible Header */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setExpanded((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setExpanded((v) => !v);
          }
        }}
        className="flex flex-wrap items-center justify-between gap-3 cursor-pointer select-none"
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-blue-50 text-blue-600 border border-blue-200/70">
            <Gauge className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-slate-900">
                Fair-Share Quality of Service (QoS) Contention Proof
              </h2>
              <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                c2s_credit_high: {credits.c2s_credit_high || '—'} · low: {credits.c2s_credit_low || '—'}
              </span>
              {!expanded && isRunning && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 font-mono text-[10px] font-bold text-rose-600">
                  <span className="h-1.5 w-1.5 rounded-full bg-rose-600 animate-pulse" />
                  LIVE · {prog.pct}%
                </span>
              )}
              {!expanded && !isRunning && lastRes && (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700">
                  {lastRes.fair_share_ratio}× Verified
                </span>
              )}
              {expanded && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowInfo((v) => !v);
                  }}
                  className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-blue-600 transition"
                >
                  <Info className="h-3.5 w-3.5" />
                  <span>How Fair-Share QoS Works</span>
                </button>
              )}
            </div>
            <p className="text-xs text-slate-500">
              {expanded ? (
                <>
                  Tenant I/O priorities set here apply <strong className="font-semibold text-slate-700">cluster-wide</strong>{' '}
                  (protecting Job A inference from Job B&apos;s Noisy Neighbor burst). Run the equal-pressure S3 contention
                  drill below on dedicated buckets (<span className={`font-mono ${themeA.text}`}>liveops-qos-a</span> vs{' '}
                  <span className={`font-mono ${themeB.text}`}>liveops-qos-b</span>) to quantitatively prove proportional{' '}
                  <span className="font-mono">3:2:1</span> scheduling without GPU bottlenecks.
                </>
              ) : (
                <>
                  Expand to adjust live tenant I/O priorities (<span className={`font-mono font-semibold ${themeA.text}`}>{qos?.tenant_a?.name || 'red'}: {prioA.toUpperCase()}</span>
                  {bProvisioned ? (
                    <> · <span className={`font-mono font-semibold ${themeB.text}`}>{qos?.tenant_b?.name || 'liveops-tenant-b'}: {prioB.toUpperCase()}</span></>
                  ) : null}) and run the equal-pressure Fair-Share S3 contention proof.
                </>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {expanded && (
            <button
              type="button"
              disabled={isRunning || busy !== null}
              onClick={(e) => {
                e.stopPropagation();
                loadStatus(true);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-50 transition"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy === 'refresh' ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
          <span className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 transition">
            {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
            {expanded ? 'Collapse' : 'Expand'}
          </span>
        </div>
      </div>

      {expanded && (
        <div className="mt-4 space-y-4 border-t border-slate-100 pt-4">

      {showInfo && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-xs leading-relaxed text-slate-700 space-y-1">
          <p>
            <strong className="text-blue-900">Proportional Fair-Share Scheduling (Infinia 2.5.1):</strong>{' '}
            Every S3/POSIX request inherits its owning tenant&apos;s I/O priority (<span className="font-mono">high</span> = 3× share,{' '}
            <span className="font-mono">medium</span> = 2× share, <span className="font-mono">low</span> = 1× baseline). During cluster contention, high-priority tenants receive ~2–3× the throughput share while credit-based admission control ensures lower-priority tenants are <strong>never starved</strong>.
          </p>
          <p className="text-slate-600">
            <strong className="text-slate-800">Dedicated Explorer-Visible Buckets:</strong> Runs 12 identical 512 KB S3 PUT threads per tenant against{' '}
            <span className="font-mono">liveops-qos-a</span> and <span className="font-mono">liveops-qos-b</span> without touching KV-cache buckets. Objects remain in both buckets afterward so you can visually confirm the proportional object count difference inside <strong>Infinia Explorer</strong> — or swap priorities (<span className="font-mono">A ↔ B</span>) and watch the lead reverse live.
          </p>
        </div>
      )}

      {(error || qos?.last_error) && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-700">
          <ShieldAlert className="h-4 w-4 shrink-0" />
          <span>{error || qos?.last_error}</span>
        </div>
      )}

      {!bProvisioned && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
          <strong>Prerequisite:</strong> Onboard <strong>Tenant B (liveops-tenant-b)</strong> first on{' '}
          <button
            type="button"
            onClick={() => onNavigate?.('tenants')}
            className="font-semibold text-blue-700 underline decoration-blue-400 underline-offset-2 hover:text-blue-900 cursor-pointer"
          >
            Live Tenant Onboarding
          </button>{' '}
          to enable multi-tenant Fair-Share QoS priority controls and the live contention drill.
        </div>
      )}

      {/* Live Tenant Priority Selector Row */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-[1fr_auto_1fr] items-center">
        {/* Tenant A Priority */}
        <div className={`rounded-xl border ${themeA.card} p-3 space-y-2 transition-colors`}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-900">
              Tenant A <span className={`font-mono ${themeA.text}`}>({qos?.tenant_a?.name || 'red'})</span>
            </div>
            <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-slate-500">
              <Database className={`h-3 w-3 ${themeA.icon}`} />
              liveops-qos-a · {bucketA?.count ?? 0} obj
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {PRIO_OPTIONS.map((opt) => {
              const active = prioA === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={isRunning || busy !== null}
                  onClick={() => setPriority('tenant_a', opt.id)}
                  className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    active
                      ? themeA.btn
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  } disabled:opacity-50`}
                >
                  {opt.label} <span className="opacity-80 font-mono text-[10px]">({opt.weight})</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Swap Priorities Button */}
        <div className="flex justify-center">
          <button
            type="button"
            disabled={!bProvisioned || isRunning || busy !== null}
            onClick={swapPriorities}
            title="Swap Tenant A & Tenant B priorities (e.g. High ↔ Low) to prove dynamic QoS reversal"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 disabled:opacity-40 transition"
          >
            <ArrowLeftRight className="h-3.5 w-3.5" />
            {busy === 'swap' ? 'Swapping...' : 'Swap A ↔ B'}
          </button>
        </div>

        {/* Tenant B Priority */}
        <div className={`rounded-xl border ${themeB.card} p-3 space-y-2 transition-colors`}>
          <div className="flex items-center justify-between gap-2">
            <div className="text-xs font-semibold text-slate-900">
              Tenant B <span className={`font-mono ${themeB.text}`}>({qos?.tenant_b?.name || 'liveops-tenant-b'})</span>
            </div>
            <span className="inline-flex items-center gap-1 font-mono text-[10.5px] text-slate-500">
              <Database className={`h-3 w-3 ${themeB.icon}`} />
              liveops-qos-b · {bucketB?.count ?? 0} obj
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            {PRIO_OPTIONS.map((opt) => {
              const active = bProvisioned && prioB === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  disabled={!bProvisioned || isRunning || busy !== null}
                  onClick={() => setPriority('tenant_b', opt.id)}
                  className={`flex-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                    active
                      ? themeB.btn
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                  } disabled:opacity-40`}
                >
                  {opt.label} <span className="opacity-80 font-mono text-[10px]">({opt.weight})</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Duration Selector + Action Buttons */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-slate-500">Contention Duration:</span>
          {[15, 30, 60].map((sec) => (
            <button
              key={sec}
              type="button"
              disabled={isRunning}
              onClick={() => setDuration(sec)}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                duration === sec
                  ? 'bg-slate-900 text-white'
                  : 'border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
              } disabled:opacity-50`}
            >
              {sec}s{sec === 30 ? ' (Default)' : ''}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!isRunning ? (
            <>
              <button
                type="button"
                disabled={!bProvisioned || busy !== null}
                onClick={() => startDrill('solo_b')}
                title="Phase 1 (Optional): Run Tenant B alone to prove work-conserving full throughput when the cluster has spare capacity"
                className="inline-flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3.5 py-2 text-xs font-semibold text-sky-700 hover:bg-sky-100 disabled:opacity-40 transition"
              >
                <Play className="h-3.5 w-3.5" />
                {busy === 'start-solo' ? 'Starting...' : `Solo Baseline (Tenant B Alone · ${duration}s)`}
              </button>
              <button
                type="button"
                disabled={!bProvisioned || busy !== null}
                onClick={() => startDrill('contention')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-40 transition"
              >
                <Play className="h-3.5 w-3.5" />
                {busy === 'start' ? 'Starting...' : `Run ${duration}s Fair-Share QoS Drill`}
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={busy !== null}
              onClick={stopDrill}
              className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50 transition"
            >
              <Square className="h-3.5 w-3.5" />
              Stop Drill
            </button>
          )}

          <button
            type="button"
            disabled={isRunning || busy !== null || ((bucketA?.count || 0) === 0 && (bucketB?.count || 0) === 0 && !lastRes && !soloBaseline)}
            onClick={cleanupBuckets}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-40 transition"
          >
            <Trash2 className="h-3.5 w-3.5" />
            {busy === 'cleanup' ? 'Cleaning...' : 'Clean QoS Buckets'}
          </button>
        </div>
      </div>

      {/* Live Running Scoreboard (Solo Baseline OR Full Contention) */}
      {isRunning && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-600">
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-500 opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-rose-600" />
                </span>
                {runningMode === 'solo_b' ? 'Live Solo Baseline' : 'Live Contention'}
              </span>
              <span className="font-semibold text-slate-800">
                {runningMode === 'solo_b' ? (
                  <>
                    12 threads · Tenant B (<span className="font-mono">{prioB.toUpperCase()}</span>) running uncontended on{' '}
                    <span className="font-mono">liveops-qos-b</span>
                  </>
                ) : (
                  <>
                    12 threads/tenant · 512 KB S3 PUT storm on <span className="font-mono">liveops-qos-a</span> &amp;{' '}
                    <span className="font-mono">liveops-qos-b</span>
                  </>
                )}
              </span>
            </div>
            <span className="font-mono font-semibold text-blue-700">
              {prog.elapsed_sec}s / {prog.duration_sec}s ({prog.pct}%)
            </span>
          </div>

          {/* Progress Bar */}
          <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
            <div
              className={`h-full rounded-full transition-all duration-500 ${
                runningMode === 'solo_b' ? 'bg-sky-500' : 'bg-blue-600'
              }`}
              style={{ width: `${prog.pct}%` }}
            />
          </div>

          {runningMode === 'solo_b' ? (
            <div className="flex items-center justify-between text-[11px] font-semibold">
              <span className={themeB.text}>
                Tenant B ({prioB.toUpperCase()} · Uncontended): {(prog.tenant_b_ops || 0).toLocaleString()} ops
              </span>
              <span className="font-mono text-slate-500">
                {prog.elapsed_sec > 0 ? `${((prog.tenant_b_ops || 0) / prog.elapsed_sec).toFixed(1)} ops/s` : '—'} · 0 contention
              </span>
            </div>
          ) : (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] font-semibold">
                <span className={themeA.text}>
                  Tenant A ({prioA.toUpperCase()}): {(prog.tenant_a_ops || 0).toLocaleString()} ops ({liveShareA}%)
                </span>
                <span className={themeB.text}>
                  Tenant B ({prioB.toUpperCase()}): {(prog.tenant_b_ops || 0).toLocaleString()} ops ({liveShareB}%)
                </span>
              </div>
              <div className="flex h-3 w-full overflow-hidden rounded-full bg-slate-200">
                <div className={`${themeA.bar} transition-all duration-500`} style={{ width: `${liveShareA}%` }} />
                <div className={`${themeB.bar} transition-all duration-500`} style={{ width: `${liveShareB}%` }} />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Captured Solo Baseline Banner (Work-Conserving Proof — Phase 1) */}
      {!isRunning && soloBaseline && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-sky-200 bg-sky-50/60 px-4 py-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-sky-500 px-2.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider text-white">
              Uncontended Baseline
            </span>
            <span className="text-slate-700">
              <strong className="font-mono text-sky-800">
                {soloBaseline.tenant_name} [{String(soloBaseline.priority).toUpperCase()}]
              </strong>{' '}
              alone ({soloBaseline.duration_sec}s):{' '}
              <strong className="font-mono text-slate-900">{soloBaseline.ops_per_sec} ops/s</strong> ·{' '}
              <span className="font-mono">{Number(soloBaseline.ops).toLocaleString()} ops</span> · p50{' '}
              <span className="font-mono">{soloBaseline.p50_ms} ms</span> ·{' '}
              <span className="font-semibold text-emerald-700">{soloBaseline.errors} errors</span>
            </span>
          </div>
          <span className="text-[11px] text-sky-800">
            Work-conserving: full speed when idle (no artificial cap)
          </span>
        </div>
      )}

      {/* Completed Contention Results Card */}
      {!isRunning && lastRes && (
        <div className="rounded-xl border border-blue-200/80 bg-gradient-to-br from-blue-50/40 via-white to-sky-50/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-emerald-600" />
              <span className="text-xs font-bold uppercase tracking-wider text-slate-800">
                Fair-Share QoS Contention Verified ({lastRes.duration_sec}s · 12 threads/tenant)
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-blue-600 px-2.5 py-0.5 font-mono text-xs font-bold text-white">
                {lastRes.fair_share_ratio}× Fair-Share Advantage (
                {lastRes.leader === 'tenant_a' ? lastRes.tenant_a.name : lastRes.tenant_b.name})
              </span>
              {lastRes.zero_starvation && (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
                  Zero Starvation · 0 Errors
                </span>
              )}
            </div>
          </div>

          {/* Automatic Before/After Work-Conserving Delta Strip */}
          {lastRes.work_conserving_delta && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-blue-200/80 bg-white/90 px-3 py-2 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-slate-900 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white">
                  Before → After Contention
                </span>
                <span className="text-slate-700">
                  <strong className="font-mono text-sky-700">
                    {lastRes.work_conserving_delta.tenant_name} [{String(lastRes.work_conserving_delta.contended_priority).toUpperCase()}]
                  </strong>
                  :{' '}
                  <strong className="font-mono text-slate-900">
                    {lastRes.work_conserving_delta.solo_ops_per_sec} → {lastRes.work_conserving_delta.contended_ops_per_sec} ops/s
                  </strong>{' '}
                  <span className="rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-800">
                    {lastRes.work_conserving_delta.delta_pct > 0 ? '+' : ''}
                    {lastRes.work_conserving_delta.delta_pct}% under contention
                  </span>
                </span>
              </div>
              <span className="font-mono text-[10.5px] text-slate-500">
                p50: {lastRes.work_conserving_delta.solo_p50_ms} → {lastRes.work_conserving_delta.contended_p50_ms} ms
              </span>
            </div>
          )}

          {/* Visual Proportional Share Split Bar */}
          <div className="space-y-1">
            <div className="flex justify-between text-[11px] font-semibold">
              <span className={resThemeA.text}>
                {lastRes.tenant_a.name} [{String(lastRes.tenant_a.priority).toUpperCase()}] · {lastRes.tenant_a.share_pct}% share
              </span>
              <span className={resThemeB.text}>
                {lastRes.tenant_b.name} [{String(lastRes.tenant_b.priority).toUpperCase()}] · {lastRes.tenant_b.share_pct}% share
              </span>
            </div>
            <div className="flex h-3.5 w-full overflow-hidden rounded-full bg-slate-200">
              <div className={resThemeA.bar} style={{ width: `${lastRes.tenant_a.share_pct}%` }} />
              <div className={resThemeB.bar} style={{ width: `${lastRes.tenant_b.share_pct}%` }} />
            </div>
          </div>

          {/* Side-by-side Metrics */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {[
              { key: 'a', d: lastRes.tenant_a, color: resThemeA.text, border: resThemeA.border },
              { key: 'b', d: lastRes.tenant_b, color: resThemeB.text, border: resThemeB.border },
            ].map(({ key, d, color, border }) => (
              <div key={key} className={`rounded-lg border ${border} bg-white p-3 space-y-1.5`}>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-900">
                    {d.name}{' '}
                    <span className={`font-mono uppercase ${color}`}>({d.priority})</span>
                  </span>
                  <span className="font-mono text-[10.5px] text-slate-500">{d.bucket}</span>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-0.5">
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Objects / Ops</div>
                    <div className={`font-mono text-sm font-bold ${color}`}>{Number(d.ops).toLocaleString()}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Ops / Sec</div>
                    <div className="font-mono text-sm font-bold text-slate-900">{d.ops_per_sec}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase text-slate-400">Median p50</div>
                    <div className="font-mono text-sm font-bold text-slate-900">{d.p50_ms} ms</div>
                  </div>
                </div>
                <div className="text-[10.5px] text-slate-500 font-mono">
                  Tail p99: {d.p99_ms} ms · Data written: {d.total_mb} MB · Errors: {d.errors}
                </div>
              </div>
            ))}
          </div>

          <div className="text-[11px] text-slate-600">
            Objects are preserved in <span className={`font-mono font-semibold ${resThemeA.text}`}>liveops-qos-a</span> (
            <strong>{Number(lastRes.tenant_a.ops).toLocaleString()}</strong> objects) and{' '}
            <span className={`font-mono font-semibold ${resThemeB.text}`}>liveops-qos-b</span> (
            <strong>{Number(lastRes.tenant_b.ops).toLocaleString()}</strong> objects) — open{' '}
            <button
              type="button"
              onClick={() => onNavigate?.('explorer')}
              className="font-semibold text-blue-600 underline decoration-blue-400 underline-offset-2 hover:text-blue-800 cursor-pointer"
            >
              Infinia Explorer
            </button>{' '}
            to visually verify the Fair-Share object split live.
          </div>
        </div>
      )}
        </div>
      )}
    </div>
  );
}
