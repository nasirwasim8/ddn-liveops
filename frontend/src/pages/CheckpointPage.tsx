import React, { useEffect, useState } from 'react';
import { AlertTriangle, History, RotateCcw, Timer } from 'lucide-react';
import { api, CheckpointRun, formatTime } from '../api/client';

export default function CheckpointPage() {
  const [runs, setRuns] = useState<CheckpointRun[]>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [latest, setLatest] = useState<CheckpointRun | null>(null);
  const [verResult, setVerResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const res = await api.getCheckpoints();
      setRuns(res.runs);
      setDisclaimer(res.disclaimer);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    load();
  }, []);

  const runDrill = async () => {
    setBusy(true);
    setError('');
    try {
      const res = await api.runCheckpoint('tenant_a');
      setLatest(res);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const runVersioning = async () => {
    setBusy(true);
    setError('');
    try {
      setVerResult(await api.runVersioningTest('tenant_a'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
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
            Measure real recovery time: flush KV/inference state to Infinia S3, stop the service, restart, and restore.
          </p>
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
        {/* Stopwatch Drill */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex items-center gap-2">
            <Timer className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-semibold text-slate-900">Timed Kill + Restart + Restore Drill</h2>
          </div>
          <p className="text-sm text-slate-500">
            Flushes Tenant A state manifest to Infinia S3, stops the workload, restarts it, restores state, and compares cold vs restored TTFT.
          </p>
          <button
            disabled={busy}
            onClick={runDrill}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
          >
            <RotateCcw className="h-4 w-4" />
            {busy ? 'Running Timed Drill...' : 'Run Checkpoint → Kill → Restore'}
          </button>

          {latest && (
            <div className="grid grid-cols-2 gap-3 pt-2 text-xs sm:grid-cols-3">
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">Total RTO</div>
                <div className="mt-1 text-xl font-bold text-emerald-600">{latest.total_rto_ms} ms</div>
              </div>
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">Cold → Restored TTFT</div>
                <div className="mt-1 text-sm font-semibold text-blue-700">
                  {latest.cold_ttft_ms} → {latest.restored_ttft_ms} ms
                </div>
              </div>
              <div className="rounded-lg border border-slate-100 bg-slate-50 p-3">
                <div className="text-slate-500">Speedup vs Cold</div>
                <div className="mt-1 text-xl font-bold text-indigo-600">{latest.speedup_vs_cold}x</div>
              </div>
            </div>
          )}
        </div>

        {/* S3 Object Versioning Point-in-Time Restore */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">S3 Object Versioning Restore Test</h2>
          </div>
          <p className="text-sm text-slate-500">
            Validates S3 bucket versioning on Infinia 2.5 by writing v1, overwriting with v2, and restoring v1 point-in-time.
          </p>
          <button
            disabled={busy}
            onClick={runVersioning}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
          >
            <History className="h-4 w-4" /> Run S3 Versioning Restore Test
          </button>

          {verResult && (
            <div
              className={`rounded-lg border p-3.5 text-xs ${
                verResult.supported
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              <div className="font-semibold">
                {verResult.supported ? 'SUPPORTED' : 'NOT VERIFIED'} ({verResult.duration_ms} ms · {verResult.mode})
              </div>
              <div className="mt-1">{verResult.message}</div>
              {verResult.v1_version_id && (
                <div className="mt-1 font-mono text-[11px] text-slate-500">
                  v1: {verResult.v1_version_id} · v2: {verResult.v2_version_id}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* History */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
        <h2 className="mb-3 text-base font-semibold text-slate-900">Checkpoint & Restore History</h2>
        {runs.length === 0 ? (
          <p className="text-sm text-slate-500">No checkpoint/restore runs recorded yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                <tr>
                  <th className="py-2.5 pr-4">Time</th>
                  <th className="py-2.5 pr-4">Checkpoint ID</th>
                  <th className="py-2.5 pr-4">Flush</th>
                  <th className="py-2.5 pr-4">Restore</th>
                  <th className="py-2.5 pr-4">Total RTO</th>
                  <th className="py-2.5">Cold → Restored TTFT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-500">{formatTime(r.ts)}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs font-medium text-blue-700">{r.checkpoint_id}</td>
                    <td className="py-2.5 pr-4 text-slate-700">{r.flush_ms} ms</td>
                    <td className="py-2.5 pr-4 text-slate-700">{r.restore_ms} ms</td>
                    <td className="py-2.5 pr-4 font-semibold text-emerald-600">{r.total_rto_ms} ms</td>
                    <td className="py-2.5 text-slate-700">
                      {r.cold_ttft_ms} → {r.restored_ttft_ms} ms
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
