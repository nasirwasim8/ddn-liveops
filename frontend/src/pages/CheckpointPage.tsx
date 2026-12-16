import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  FileJson,
  History,
  Info,
  Power,
  Rocket,
  RotateCcw,
  Save,
  Timer,
  Zap,
} from 'lucide-react';
import { api, CheckpointRun, formatTime } from '../api/client';

type RecoveryMode = 'real' | 'fast';

const CKPT_STORAGE_KEY = 'liveops_checkpoint_state_v1';

function loadSavedCkptState() {
  try {
    const raw = sessionStorage.getItem(CKPT_STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export default function CheckpointPage() {
  const saved = loadSavedCkptState();
  const [mode, setMode] = useState<RecoveryMode>(saved?.mode || 'real');
  const [runs, setRuns] = useState<CheckpointRun[]>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [activeModel, setActiveModel] = useState<string>(saved?.activeModel || '');
  const [latest, setLatest] = useState<any>(saved?.latest || null);
  const [step1Res, setStep1Res] = useState<any>(saved?.step1Res || null);
  const [step2Res, setStep2Res] = useState<any>(saved?.step2Res || null);
  const [step3Res, setStep3Res] = useState<any>(saved?.step3Res || null);
  const [verResult, setVerResult] = useState<any>(saved?.verResult || null);
  const [activeMetricHelp, setActiveMetricHelp] = useState<'flush' | 'restore' | 'rto' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    try {
      sessionStorage.setItem(
        CKPT_STORAGE_KEY,
        JSON.stringify({ mode, activeModel, latest, step1Res, step2Res, step3Res, verResult })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [mode, activeModel, latest, step1Res, step2Res, step3Res, verResult]);

  const load = async () => {
    try {
      const [res, h] = await Promise.all([api.getCheckpoints(), api.getHealth()]);
      setRuns(res.runs);
      setDisclaimer(res.disclaimer);
      const m = h?.vllm?.tenant_a?.model;
      if (m) setActiveModel(m);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const runFastDrill = async () => {
    setBusy('fast');
    setError('');
    try {
      const res = await api.runCheckpoint('tenant_a');
      setLatest(res);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const runRealStep1 = async () => {
    setBusy('step1');
    setError('');
    setStep2Res(null);
    setStep3Res(null);
    try {
      setStep1Res(await api.realCkptStep1('tenant_a'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const runRealStep2 = async () => {
    setBusy('step2');
    setError('');
    try {
      setStep2Res(await api.realCkptStep2('tenant_a'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const runRealStep3 = async () => {
    setBusy('step3');
    setError('');
    try {
      const res = await api.realCkptStep3('tenant_a');
      setStep3Res(res);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const runVersioning = async () => {
    setBusy('versioning');
    setError('');
    try {
      setVerResult(await api.runVersioningTest('tenant_a'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <RotateCcw className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Application-Level Checkpoint & Restore
              </h1>
              <span className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-800">
                Application-Level Only
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Choose full 3-step real GPU vLLM kill & restore (~60s) or fast S3 state drill (~2s), plus native S3 Object Versioning.
            </p>
          </div>
        </div>

        {/* Mode Switcher: Option A (Real 3-Step GPU) vs Option B (Fast S3 Drill) */}
        <div className="inline-flex rounded-xl border border-slate-200 bg-white p-1 shadow-2xs">
          <button
            onClick={() => setMode('real')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              mode === 'real' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Cpu className="h-3.5 w-3.5" /> Real GPU Recovery (3-Step)
          </button>
          <button
            onClick={() => setMode('fast')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              mode === 'fast' ? 'bg-blue-600 text-white shadow-xs' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            <Zap className="h-3.5 w-3.5" /> Fast S3 State Drill
          </button>
        </div>
      </div>

      {/* Explicit Honesty Guardrail Banner */}
      <div className="flex items-start gap-3 rounded-r-xl border border-amber-200 border-l-4 border-l-amber-500 bg-amber-50/80 p-4 text-sm text-amber-900">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
        <div>
          <strong className="font-semibold">Disclosure (Infinia 2.5):</strong>{' '}
          {disclaimer ||
            'Application-level inference state checkpoint stored on DDN Infinia S3. This is NOT an Infinia 2.5 storage snapshot (storage snapshots ship in a later release).'}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {/* Left Card: Selected Recovery Flow (Option A Real 3-Step OR Option B Fast Drill) */}
        {mode === 'real' ? (
          <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Cpu className="h-5 w-5 text-blue-600" />
                <h2 className="text-base font-semibold text-slate-900">1. Real GPU vLLM Kill & Restore (3-Step)</h2>
              </div>
              <div className="flex items-center gap-2">
                {(step1Res || step2Res || step3Res) && (
                  <button
                    type="button"
                    onClick={() => {
                      setStep1Res(null);
                      setStep2Res(null);
                      setStep3Res(null);
                    }}
                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                  >
                    Clear Steps
                  </button>
                )}
                <span className="rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 text-[11px] font-semibold text-blue-700">
                  ~60s Live GPU
                </span>
              </div>
            </div>
            <p className="text-xs text-slate-500">
              Executes a genuine GPU server crash & recovery: indexes all persisted KV blocks in <span className="font-mono text-blue-700">liveops-kv-a</span>, terminates real <span className="font-mono">vLLM (:11010)</span> (wiping GPU VRAM), then restarts vLLM and times real KV restore from Infinia S3.
            </p>

            <div className="space-y-2.5">
              {/* Step 1 */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900">Step 1 · Snapshot KV State on Infinia S3</div>
                  <div className="text-[11px] text-slate-500">Indexes persisted BFLOAT16 KV blocks & saves manifest</div>
                </div>
                <button
                  disabled={busy !== null}
                  onClick={runRealStep1}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                >
                  <Save className="h-3.5 w-3.5" />
                  {busy === 'step1' ? 'Saving...' : '1. Snapshot KV'}
                </button>
              </div>
              {step1Res && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 space-y-1">
                  <div>
                    <strong>Saved:</strong> {step1Res.objects_saved} KV blocks ({step1Res.gb_saved} GB persisted on Infinia) in {step1Res.flush_ms} ms
                  </div>
                  <div className="font-mono text-[11px] text-slate-700 break-all">{step1Res.s3_uri}</div>
                </div>
              )}

              {/* Step 2 */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900">Step 2 · Kill Real vLLM Server (:11010)</div>
                  <div className="text-[11px] text-slate-500">Terminates GPU process & wipes 100% of GPU HBM KV cache</div>
                </div>
                <button
                  disabled={busy !== null}
                  onClick={runRealStep2}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  <Power className="h-3.5 w-3.5" />
                  {busy === 'step2' ? 'Killing...' : '2. Kill vLLM'}
                </button>
              </div>
              {step2Res && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                  <strong>vLLM (:11010) Stopped</strong> ({step2Res.stop_ms} ms) — GPU Free:{' '}
                  <strong>{step2Res.gpu?.memory_free_mib?.toLocaleString() || '—'} MiB</strong> (GPU HBM wiped; KV blocks remain safe on Infinia S3).
                </div>
              )}

              {/* Step 3 */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-slate-900">Step 3 · Restart vLLM & Restore from Infinia</div>
                  <div className="text-[11px] text-slate-500">
                    Reloads <span className="font-mono font-medium text-slate-700">{activeModel || 'active model'}</span> (~30–60s) &amp; measures real restored TTFT
                  </div>
                </div>
                <button
                  disabled={busy !== null}
                  onClick={runRealStep3}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  <Rocket className="h-3.5 w-3.5" />
                  {busy === 'step3' ? 'Restarting (~50s)...' : '3. Restart & Restore'}
                </button>
              </div>
              {step3Res && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-1">
                  <div className="font-semibold text-sm text-emerald-800">Real GPU Recovery Complete</div>
                  <div className="grid grid-cols-3 gap-2 pt-1">
                    <div className="rounded bg-white border border-emerald-200 p-2">
                      <div className="text-[10px] text-slate-500">vLLM Reload</div>
                      <div className="font-bold text-slate-900">{step3Res.restart_sec} s</div>
                    </div>
                    <div className="rounded bg-white border border-emerald-200 p-2">
                      <div className="text-[10px] text-slate-500">Restored TTFT</div>
                      <div className="font-bold text-blue-700">{Number(step3Res.restored_ttft_ms).toFixed(1)} ms</div>
                    </div>
                    <div className="rounded bg-white border border-emerald-200 p-2">
                      <div className="text-[10px] text-slate-500">Total RTO</div>
                      <div className="font-bold text-emerald-700">{(Number(step3Res.total_rto_ms) / 1000).toFixed(2)} s</div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Timer className="h-5 w-5 text-blue-600" />
                <h2 className="text-base font-semibold text-slate-900">1. Fast S3 State Drill (Quick Demo)</h2>
              </div>
              <span className="rounded-md bg-slate-100 border border-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-600">
                ~2s Synthetic Loop
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Quickly writes a checkpoint manifest to <span className="font-mono text-xs text-blue-700">liveops-kv-a/checkpoints/</span>, restarts the Tenant A load loop (without restarting vLLM), and times S3 readback.
            </p>
            <button
              disabled={busy !== null}
              onClick={runFastDrill}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
            >
              <RotateCcw className="h-4 w-4" />
              {busy === 'fast' ? 'Running Fast Drill...' : 'Run Fast Checkpoint → Restore Drill'}
            </button>

            {latest && (
              <div className="space-y-3 pt-1">
                <div className="grid grid-cols-3 gap-3 text-xs">
                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="text-slate-500">Total RTO</div>
                    <div className="mt-1 text-lg font-bold text-emerald-600">
                      {Number(latest.total_rto_ms || 0).toFixed(2)} ms
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="text-slate-500">Cold → Restored</div>
                    <div className="mt-1 text-sm font-semibold text-blue-700">
                      {Number(latest.cold_ttft_ms || 0).toFixed(0)} → {Number(latest.restored_ttft_ms || 0).toFixed(1)} ms
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                    <div className="text-slate-500">KV Objects Indexed</div>
                    <div className="mt-1 text-lg font-bold text-indigo-600">{latest.objects_saved}</div>
                  </div>
                </div>

                <div className="rounded-lg border border-blue-100 bg-blue-50/60 p-3 text-xs space-y-1.5">
                  <div className="flex items-center gap-1.5 font-semibold text-blue-800">
                    <FileJson className="h-4 w-4 shrink-0" />
                    <span>Checkpoint File Saved on Infinia S3 (inspect in Infinia Explorer):</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-800 break-all bg-white border border-blue-100 rounded px-2 py-1">
                    {latest.s3_uri || `s3://liveops-kv-a/checkpoints/${latest.checkpoint_id}/manifest.json`}
                  </div>
                  <div className="grid grid-cols-2 gap-1 pt-1 text-[11px] text-slate-600">
                    <span>1. Flush to S3: <strong>{Number(latest.flush_ms).toFixed(1)} ms</strong></span>
                    <span>2. Stop Loop: <strong>{Number(latest.stop_ms).toFixed(1)} ms</strong></span>
                    <span>3. Restart Loop: <strong>{Number(latest.restart_ms).toFixed(1)} ms</strong></span>
                    <span>4. Restore S3: <strong>{Number(latest.restore_ms).toFixed(1)} ms</strong></span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Right Card: Native S3 Object Versioning Point-in-Time Restore */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-indigo-600" />
              <h2 className="text-base font-semibold text-slate-900">2. Native S3 Object Versioning Restore</h2>
            </div>
            {verResult && (
              <button
                type="button"
                onClick={() => setVerResult(null)}
                className="rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-600 hover:border-rose-200 transition"
              >
                Clear
              </button>
            )}
          </div>
          <p className="text-sm text-slate-500">
            Proves native Infinia 2.5 S3 versioning: writes <span className="font-mono text-xs">v1</span> ("good"), overwrites with <span className="font-mono text-xs">v2</span> ("corrupted"), and restores <span className="font-mono text-xs">v1</span> point-in-time inside <span className="font-mono text-xs text-blue-700">liveops-kv-a/versioning-test/</span>.
          </p>
          <button
            disabled={busy !== null}
            onClick={runVersioning}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
          >
            <History className="h-4 w-4" />
            {busy === 'versioning' ? 'Testing Versioning...' : 'Run S3 Versioning Restore Test'}
          </button>

          {verResult && (
            <div
              className={`rounded-xl border p-4 text-xs space-y-2 ${
                verResult.supported
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <div className="flex items-center gap-1.5 font-semibold text-sm">
                <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                <span>
                  {verResult.supported ? 'POINT-IN-TIME RESTORE VERIFIED' : 'NOT VERIFIED'} ({verResult.duration_ms} ms)
                </span>
              </div>
              <div>{verResult.message}</div>
              {verResult.key && (
                <div className="font-mono text-[11px] bg-white border border-emerald-200 rounded px-2 py-1 text-slate-800 break-all">
                  s3://{verResult.bucket}/{verResult.key}
                </div>
              )}
              {verResult.v1_version_id && (
                <div className="space-y-0.5 font-mono text-[11px] text-slate-600">
                  <div>v1 (Restored Good): <strong className="text-emerald-700">{verResult.v1_version_id}</strong></div>
                  <div>v2 (Overwritten): <strong className="text-slate-700">{verResult.v2_version_id}</strong></div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* History */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-slate-900">Checkpoint & Restore History</h2>
          <span className="text-xs text-slate-400">Click any ⓘ icon for metric definition</span>
        </div>
        {activeMetricHelp && (
          <div className="rounded-lg border border-blue-200 bg-blue-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700">
            {activeMetricHelp === 'flush' && (
              <p>
                <strong className="text-blue-800">Flush:</strong> Time to index all persisted <span className="font-mono">BFLOAT16</span> KV-cache blocks inside <span className="font-mono">liveops-kv-a</span> and write the checkpoint manifest (<span className="font-mono">manifest.json</span>) to DDN Infinia S3.
              </p>
            )}
            {activeMetricHelp === 'restore' && (
              <p>
                <strong className="text-blue-800">Restore / TTFT:</strong> First-token latency immediately after vLLM restarts as <strong>LMCache</strong> retrieves surviving KV-cache blocks from DDN Infinia S3 instead of recomputing cold GPU prefill.
              </p>
            )}
            {activeMetricHelp === 'rto' && (
              <p>
                <strong className="text-blue-800">Total RTO (Recovery Time Objective):</strong> End-to-end recovery time = <strong>Stop/Kill vLLM</strong> + <strong>Reload model weights into GPU VRAM</strong> + <strong>First restored token from Infinia S3</strong>.
              </p>
            )}
          </div>
        )}
        {runs.length === 0 ? (
          <p className="text-sm text-slate-500">No checkpoint/restore runs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 pr-4">Time</th>
                  <th className="py-2.5 pr-4">Mode</th>
                  <th className="py-2.5 pr-4">Checkpoint File (in liveops-kv-a)</th>
                  <th className="py-2.5 pr-4">
                    <button
                      type="button"
                      onClick={() => setActiveMetricHelp((p) => (p === 'flush' ? null : 'flush'))}
                      className="inline-flex items-center gap-1 uppercase hover:text-blue-700 cursor-pointer"
                    >
                      Flush <Info className="h-3.5 w-3.5 text-blue-500" />
                    </button>
                  </th>
                  <th className="py-2.5 pr-4">
                    <button
                      type="button"
                      onClick={() => setActiveMetricHelp((p) => (p === 'restore' ? null : 'restore'))}
                      className="inline-flex items-center gap-1 uppercase hover:text-blue-700 cursor-pointer"
                    >
                      Restore / TTFT <Info className="h-3.5 w-3.5 text-blue-500" />
                    </button>
                  </th>
                  <th className="py-2.5">
                    <button
                      type="button"
                      onClick={() => setActiveMetricHelp((p) => (p === 'rto' ? null : 'rto'))}
                      className="inline-flex items-center gap-1 uppercase hover:text-blue-700 cursor-pointer"
                    >
                      Total RTO <Info className="h-3.5 w-3.5 text-blue-500" />
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-500">{formatTime(r.ts)}</td>
                    <td className="py-2.5 pr-4">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                          r.checkpoint_type === 'real_gpu_vllm_kv_state'
                            ? 'bg-blue-50 text-blue-700 border border-blue-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {r.checkpoint_type === 'real_gpu_vllm_kv_state' ? 'Real GPU' : 'Fast Drill'}
                      </span>
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs font-medium text-blue-700">
                      checkpoints/{r.checkpoint_id}/manifest.json
                    </td>
                    <td className="py-2.5 pr-4 text-slate-700">{Number(r.flush_ms).toFixed(1)} ms</td>
                    <td className="py-2.5 pr-4 text-slate-700">{Number(r.restored_ttft_ms).toFixed(1)} ms</td>
                    <td className="py-2.5 font-semibold text-emerald-600">
                      {Number(r.total_rto_ms) >= 1000
                        ? `${(Number(r.total_rto_ms) / 1000).toFixed(2)} s`
                        : `${Number(r.total_rto_ms).toFixed(2)} ms`}
                    </td>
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
