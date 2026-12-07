import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, FileJson, History, RotateCcw, Timer } from 'lucide-react';
import { api, CheckpointRun, formatTime } from '../api/client';

export default function CheckpointPage() {
  const [runs, setRuns] = useState<CheckpointRun[]>([]);
  const [disclaimer, setDisclaimer] = useState('');
  const [latest, setLatest] = useState<any>(null);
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
            Save an inference checkpoint manifest to Infinia S3, stop & restart the workload, restore KV state, and validate native S3 Object Versioning.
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
        {/* Card 1: Timed Checkpoint -> Kill -> Restore */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex items-center gap-2">
            <Timer className="h-5 w-5 text-blue-600" />
            <h2 className="text-base font-semibold text-slate-900">1. App Checkpoint → Kill → Restore</h2>
          </div>
          <p className="text-sm text-slate-500">
            Writes a JSON checkpoint manifest to <span className="font-mono text-xs text-blue-700">liveops-kv-a/checkpoints/</span>, stops Tenant A, restarts it, and reads back the checkpoint & KV tensors from Infinia S3.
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

              {/* Exact S3 File Path + Step Breakdown */}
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
                  <span>2. Stop Job: <strong>{Number(latest.stop_ms).toFixed(1)} ms</strong></span>
                  <span>3. Restart Job: <strong>{Number(latest.restart_ms).toFixed(1)} ms</strong></span>
                  <span>4. Restore S3: <strong>{Number(latest.restore_ms).toFixed(1)} ms</strong></span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Card 2: Native S3 Object Versioning Point-in-Time Restore */}
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-indigo-600" />
            <h2 className="text-base font-semibold text-slate-900">2. Native S3 Object Versioning Restore</h2>
          </div>
          <p className="text-sm text-slate-500">
            Proves native Infinia 2.5 S3 versioning: writes <span className="font-mono text-xs">v1</span> ("good"), overwrites with <span className="font-mono text-xs">v2</span> ("corrupted"), and restores <span className="font-mono text-xs">v1</span> point-in-time inside <span className="font-mono text-xs text-blue-700">liveops-kv-a/versioning-test/</span>.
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
                  <th className="py-2.5 pr-4">Checkpoint File (in liveops-kv-a)</th>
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
                    <td className="py-2.5 pr-4 font-mono text-xs font-medium text-blue-700">
                      checkpoints/{r.checkpoint_id}/manifest.json
                    </td>
                    <td className="py-2.5 pr-4 text-slate-700">{Number(r.flush_ms).toFixed(2)} ms</td>
                    <td className="py-2.5 pr-4 text-slate-700">{Number(r.restore_ms).toFixed(2)} ms</td>
                    <td className="py-2.5 pr-4 font-semibold text-emerald-600">{Number(r.total_rto_ms).toFixed(2)} ms</td>
                    <td className="py-2.5 text-slate-700">
                      {Number(r.cold_ttft_ms).toFixed(0)} → {Number(r.restored_ttft_ms).toFixed(2)} ms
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
