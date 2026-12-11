import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  FileText,
  Film,
  Image as ImageIcon,
  Play,
  Plus,
  RefreshCw,
  Search,
  Tag,
  Terminal,
  Trash2,
  Upload,
  XCircle,
} from 'lucide-react';
import { api } from '../api/client';

function formatBytes(b: number): string {
  if (!b) return '0 B';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function AssetIcon({ type, className = 'h-4 w-4' }: { type: string; className?: string }) {
  if (type === 'Image') return <ImageIcon className={`${className} text-blue-600`} />;
  if (type === 'Video') return <Film className={`${className} text-purple-600`} />;
  return <FileText className={`${className} text-emerald-600`} />;
}

const TAG_COUNT_OPTIONS = [10, 50, 100, 250];

const QUICK_SEARCHES = [
  'ddn:cv.',
  'ddn:governance.',
  'ddn:video.',
  'ddn:governance.pii=false',
  'ddn:video.event.anomaly=true',
];

export default function UnlimitedTagsPage() {
  const [status, setStatus] = useState<any>(null);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [inspectData, setInspectData] = useState<any>(null);
  const [compareCount, setCompareCount] = useState<number>(100);
  const [compareRes, setCompareRes] = useState<any>(null);
  const [prefixFilter, setPrefixFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchRes, setSearchRes] = useState<any>(null);
  const [customKey, setCustomKey] = useState('');
  const [customVal, setCustomVal] = useState('');
  const [showCli, setShowCli] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string>('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadStatus = async (preferredKey?: string) => {
    try {
      const res = await api.getTagsStatus();
      setStatus(res);
      if (res.objects?.length > 0) {
        const target =
          preferredKey && res.objects.some((o: any) => o.key === preferredKey)
            ? preferredKey
            : selectedKey && res.objects.some((o: any) => o.key === selectedKey)
              ? selectedKey
              : res.objects[0].key;
        setSelectedKey(target);
      } else {
        setSelectedKey('');
        setInspectData(null);
      }
    } catch (e: any) {
      setError(e.message || 'Failed to load bucket status');
    }
  };

  const loadInspect = async (key: string, prefix = prefixFilter) => {
    if (!key) return;
    try {
      setInspectData(await api.inspectObjectTags(key, prefix));
    } catch (e: any) {
      setError(e.message || 'Failed to inspect object tags');
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  useEffect(() => {
    if (selectedKey) {
      loadInspect(selectedKey, prefixFilter);
    }
  }, [selectedKey, prefixFilter]);

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setError('Please choose a file under 15 MB for live upload.');
      return;
    }
    setBusy('upload');
    setError('');
    setCompareRes(null);
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          resolve(result.includes(',') ? result.split(',')[1] : result);
        };
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const res = await api.uploadTaggedFile({
        filename: file.name,
        content_base64: base64,
        content_type: file.type || 'application/octet-stream',
      });
      setPrefixFilter('');
      await loadStatus(res.key);
      await loadInspect(res.key, '');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleUploadSample = async (kind: 'image' | 'document' | 'video') => {
    setBusy(`sample-${kind}`);
    setError('');
    setCompareRes(null);
    try {
      const res = await api.uploadCleanSample(kind);
      setPrefixFilter('');
      await loadStatus(res.key);
      await loadInspect(res.key, '');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleCompareWrite = async () => {
    if (!selectedKey) return;
    setBusy('compare');
    setError('');
    try {
      const res = await api.compareWriteTags(selectedKey, compareCount);
      setCompareRes(res);
      await Promise.all([loadStatus(selectedKey), loadInspect(selectedKey, prefixFilter)]);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleAwsAddMore = async (count: number) => {
    if (!selectedKey) return;
    setBusy(`aws-add-${count}`);
    setError('');
    try {
      const res = await api.awsAddBulkTags(selectedKey, count);
      setCompareRes((prev: any) => ({
        ...(prev && prev.key === selectedKey ? prev : { key: selectedKey }),
        key: selectedKey,
        aws: res.aws,
      }));
      await Promise.all([loadStatus(selectedKey), loadInspect(selectedKey, prefixFilter)]);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleAddMore = async (count: number) => {
    if (!selectedKey) return;
    setBusy(`add-${count}`);
    setError('');
    try {
      const res = await api.addBulkTags({ key: selectedKey, count });
      setCompareRes((prev: any) => ({
        ...(prev && prev.key === selectedKey ? prev : { key: selectedKey }),
        key: selectedKey,
        ddn: {
          status: 'passed',
          http_status: 200,
          tags_written: res.added_count,
          verified_ddn_tags: res.verified_total_tags,
          put_ms: res.put_ms,
          get_ms: res.verify_get_ms,
        },
      }));
      await Promise.all([loadStatus(selectedKey), loadInspect(selectedKey, prefixFilter)]);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedKey || !customKey.trim()) return;
    setBusy('custom');
    setError('');
    try {
      await api.addBulkTags({
        key: selectedKey,
        custom_key: customKey.trim(),
        custom_value: customVal.trim() || 'true',
      });
      setCustomKey('');
      setCustomVal('');
      await Promise.all([loadStatus(selectedKey), loadInspect(selectedKey, prefixFilter)]);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const handleSearch = async (qOverride?: string) => {
    const q = qOverride !== undefined ? qOverride : searchQuery;
    if (qOverride !== undefined) setSearchQuery(qOverride);
    setBusy('search');
    setError('');
    try {
      setSearchRes(await api.searchTags(q));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleReset = async () => {
    setBusy('reset');
    setError('');
    try {
      await api.resetTagsBucket();
      setCompareRes(null);
      setSearchRes(null);
      setInspectData(null);
      setSelectedKey('');
      await loadStatus();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const activeCompare = compareRes && compareRes.key === selectedKey ? compareRes : null;

  return (
    <div className="space-y-6">
      {/* Clean Apple Page Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Tag className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Unlimited Object Tags
              </h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 font-mono text-xs font-semibold text-blue-700">
                Infinia 2.5.1 · liveops-tags-demo
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Upload any file clean, then compare Standard AWS S3 (10-tag limit) vs. DDN Infinia unlimited <span className="font-mono text-blue-700">ddn:</span> tags live.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadStatus(selectedKey)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          {status?.objects?.length > 0 && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-600 hover:bg-rose-50 hover:border-rose-200 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Clear Bucket
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {/* =================================================================
          STEP 1 — UPLOAD OR SELECT A CLEAN FILE (0 TAGS)
          ================================================================= */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">
              1
            </span>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Upload or Select a File in <span className="font-mono text-blue-700">liveops-tags-demo</span>
              </h2>
              <p className="text-xs text-slate-500">
                Files upload completely clean with <strong>0 tags</strong> so you can test AWS vs. Infinia live.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" className="hidden" onChange={handleUploadFile} />
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
            >
              <Upload className="h-3.5 w-3.5" />
              {busy === 'upload' ? 'Uploading...' : 'Upload Any File'}
            </button>

            <span className="text-xs text-slate-300">|</span>

            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleUploadSample('image')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-white hover:border-blue-300 disabled:opacity-50"
            >
              <ImageIcon className="h-3.5 w-3.5 text-blue-600" />
              {busy === 'sample-image' ? 'Adding...' : '+ Sample Image'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleUploadSample('document')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-white hover:border-blue-300 disabled:opacity-50"
            >
              <FileText className="h-3.5 w-3.5 text-emerald-600" />
              {busy === 'sample-document' ? 'Adding...' : '+ Sample Doc'}
            </button>
            <button
              type="button"
              disabled={busy !== null}
              onClick={() => handleUploadSample('video')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-white hover:border-blue-300 disabled:opacity-50"
            >
              <Film className="h-3.5 w-3.5 text-purple-600" />
              {busy === 'sample-video' ? 'Adding...' : '+ Sample Video'}
            </button>
          </div>
        </div>

        {/* Clean Horizontal File Selector Pills */}
        {!status?.objects?.length ? (
          <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-6 text-center text-xs text-slate-500">
            Bucket <span className="font-mono font-semibold text-slate-700">liveops-tags-demo</span> is empty. Click <strong>Upload Any File</strong> or add a clean sample above to begin.
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {status.objects.map((o: any) => {
              const active = selectedKey === o.key;
              return (
                <button
                  key={o.key}
                  type="button"
                  onClick={() => {
                    setSelectedKey(o.key);
                    setPrefixFilter('');
                  }}
                  className={`inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs transition ${
                    active
                      ? 'border-blue-600 bg-blue-50/80 text-slate-900 shadow-2xs ring-1 ring-blue-200'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <AssetIcon type={o.asset_type} />
                  <span className="font-mono font-semibold">{o.key.split('/').pop()}</span>
                  <span className="text-[10px] text-slate-400">{formatBytes(o.size)}</span>
                  <span className="rounded-full bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-600">
                    AWS {o.aws_tag_count}
                  </span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      o.ddn_tag_count > 0
                        ? 'bg-blue-600 text-white'
                        : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    DDN {o.ddn_tag_count}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* =================================================================
          STEP 2 — HEAD-TO-HEAD SHOWDOWN (STANDARD AWS S3 VS DDN INFINIA)
          ================================================================= */}
      {selectedKey && (
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-5">
          {/* Action Header */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">
                2
              </span>
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Live Head-to-Head Tag Write on{' '}
                  <span className="font-mono text-blue-700">{selectedKey.split('/').pop()}</span>
                </h2>
                <p className="text-xs text-slate-500">
                  Sends the exact same tags to Standard AWS S3 API (left) and DDN Infinia 2.5.1 Unlimited API (right).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                {TAG_COUNT_OPTIONS.map((cnt) => (
                  <button
                    key={cnt}
                    type="button"
                    onClick={() => setCompareCount(cnt)}
                    className={`min-w-[74px] rounded-lg border px-2.5 py-1 text-center text-xs font-semibold tabular-nums transition ${
                      compareCount === cnt
                        ? 'bg-white text-blue-700 shadow-2xs border-slate-200/80'
                        : 'border-transparent text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cnt} Tags
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={busy !== null}
                onClick={handleCompareWrite}
                className="inline-flex min-w-[215px] items-center justify-center gap-1.5 rounded-xl bg-blue-600 px-4 py-2 text-xs font-semibold tabular-nums text-white shadow-xs hover:bg-blue-700 disabled:opacity-50 transition"
              >
                <Play className="h-3.5 w-3.5 shrink-0" />
                {busy === 'compare'
                  ? `Writing ${compareCount} Tags...`
                  : `Apply ${compareCount} Tags to Both`}
              </button>
            </div>
          </div>

          {/* Symmetrical 2-Column Showdown Cards */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
            {/* LEFT CARD: Standard AWS S3 API */}
            <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3 flex flex-col">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-slate-900">Standard AWS S3 API</div>
                  <div className="text-[11px] text-slate-500">
                    <span className="font-mono">PutObjectTagging</span> (no prefix · hard 10-tag ceiling)
                  </div>
                </div>
                <span className="rounded-full border border-slate-200 bg-white px-2.5 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                  Stored: {inspectData?.aws_view?.count ?? 0} / 10 max
                </span>
              </div>

              <div className="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => handleAwsAddMore(100)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" /> {busy === 'aws-add-100' ? '...' : '+100'}
                </button>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => handleAwsAddMore(250)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                >
                  <Plus className="h-3 w-3" /> {busy === 'aws-add-250' ? '...' : '+250'}
                </button>
              </div>

              {/* Live AWS Result Banner */}
              {activeCompare?.aws?.status === 'rejected' && (
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-700">
                      <XCircle className="h-4 w-4 shrink-0" />
                      REJECTED · HTTP {activeCompare.aws.http_status} {activeCompare.aws.error_code}
                    </span>
                    <span className="font-mono text-[11px] text-rose-600">
                      {activeCompare.aws.latency_ms} ms
                    </span>
                  </div>
                  <p className="font-mono text-xs text-rose-800">
                    &ldquo;{activeCompare.aws.message}&rdquo;
                  </p>
                  <p className="text-[11px] text-rose-700/80">
                    Attempted {activeCompare.aws.tags_attempted} tags → standard S3 rejects anything above 10 tags per object.
                  </p>
                </div>
              )}

              {activeCompare?.aws?.status === 'passed' && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      PASSED · HTTP 200 OK ({activeCompare.aws.tags_written} tags)
                    </span>
                    <span className="font-mono text-[11px] text-emerald-700">
                      {activeCompare.aws.latency_ms} ms
                    </span>
                  </div>
                  <p className="text-[11px] text-emerald-800">
                    {activeCompare.aws.message} Try <strong>50, 100, or 250 Tags</strong> to hit the AWS 10-tag wall.
                  </p>
                </div>
              )}

              {/* Current AWS Tags on Object */}
              <div className="flex-1 rounded-xl border border-slate-200/80 bg-white p-3">
                {!inspectData?.aws_view?.tags?.length ? (
                  <div className="flex h-32 items-center justify-center text-center text-xs text-slate-400">
                    0 AWS-compliant tags stored on this object.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {inspectData.aws_view.tags.map((t: any) => (
                      <span
                        key={t.Key}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                      >
                        <span className="font-semibold text-slate-900">{t.Key}</span>={t.Value}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT CARD: DDN Infinia 2.5.1 Unlimited Tags */}
            <div className="rounded-2xl border border-blue-200 bg-blue-50/40 p-4 space-y-3 flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-bold text-blue-950">DDN Infinia 2.5.1 Unlimited Tags</div>
                  <div className="text-[11px] text-slate-600">
                    Same S3 API with <span className="font-mono text-blue-700">ddn:</span> prefix · no tag limit
                  </div>
                </div>
                <span className="rounded-full bg-blue-600 px-2.5 py-0.5 font-mono text-[11px] font-bold text-white">
                  Stored: {inspectData?.ddn_view?.ddn_only_count ?? 0} ddn:* tags
                </span>
              </div>

              {/* Live Infinia Result Banner */}
              {activeCompare?.ddn && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700">
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      PASSED · HTTP 200 OK · {activeCompare.ddn.tags_written} Tags Written
                    </span>
                    <span className="font-mono text-[11px] font-semibold text-emerald-700">
                      PUT {activeCompare.ddn.put_ms} ms · GET {activeCompare.ddn.get_ms} ms
                    </span>
                  </div>
                  <p className="text-[11px] text-emerald-800">
                    Verified <strong>{activeCompare.ddn.verified_ddn_tags}</strong> live <span className="font-mono">ddn:</span> tags via <span className="font-mono">x-ddn-tagging-unlimited: true</span>.
                  </p>
                </div>
              )}

              {/* Quick Stack Buttons + Server Prefix Filter */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setPrefixFilter('')}
                    className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold transition ${
                      prefixFilter === ''
                        ? 'bg-blue-600 text-white'
                        : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    All
                  </button>
                  {(inspectData?.ddn_view?.namespaces || []).map((ns: string) => (
                    <button
                      key={ns}
                      type="button"
                      onClick={() => setPrefixFilter(ns)}
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold transition ${
                        prefixFilter === ns
                          ? 'bg-blue-600 text-white'
                          : 'bg-white border border-blue-200 text-blue-700 hover:bg-blue-50'
                      }`}
                    >
                      {ns}*
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => handleAddMore(100)}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" /> {busy === 'add-100' ? '...' : '+100'}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => handleAddMore(250)}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-white px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" /> {busy === 'add-250' ? '...' : '+250'}
                  </button>
                </div>
              </div>

              {/* Scrollable DDN Tags Box */}
              <div className="max-h-44 min-h-[128px] overflow-y-auto rounded-xl border border-blue-100 bg-white p-3">
                {!inspectData?.ddn_view?.ddn_tags?.length ? (
                  <div className="flex h-28 items-center justify-center text-center text-xs text-slate-400">
                    0 DDN unlimited tags yet. Click <strong>Apply {compareCount} Tags to Both</strong> above.
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {inspectData.ddn_view.ddn_tags.map((t: any) => (
                      <span
                        key={t.Key}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10.5px] text-slate-700"
                      >
                        <span className="font-semibold text-blue-700">{t.Key}</span>={t.Value}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Subtle Inline Custom Tag + Collapsible CLI Proof */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <form onSubmit={handleAddCustom} className="flex flex-1 items-center gap-1.5 min-w-[240px]">
                  <input
                    type="text"
                    value={customKey}
                    onChange={(e) => setCustomKey(e.target.value)}
                    placeholder="ddn:custom.key"
                    className="w-36 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    value={customVal}
                    onChange={(e) => setCustomVal(e.target.value)}
                    placeholder="value"
                    className="flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={busy !== null || !customKey.trim()}
                    className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-45"
                  >
                    + Add
                  </button>
                </form>

                {inspectData?.awscurl_cmd && (
                  <button
                    type="button"
                    onClick={() => setShowCli((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-blue-700"
                  >
                    {showCli ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    <Terminal className="h-3.5 w-3.5" /> CLI Proof
                  </button>
                )}
              </div>

              {showCli && inspectData?.awscurl_cmd && (
                <div className="rounded-xl bg-slate-900 p-3 text-[11px] text-slate-200">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="font-mono text-[10px] text-slate-400">awscurl verification</span>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(inspectData.awscurl_cmd);
                        setCopiedCli(true);
                        setTimeout(() => setCopiedCli(false), 1600);
                      }}
                      className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] text-slate-300 hover:bg-slate-700"
                    >
                      {copiedCli ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                      {copiedCli ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                  <pre className="overflow-x-auto font-mono text-[10.5px] leading-relaxed text-sky-200">
                    {inspectData.awscurl_cmd}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* =================================================================
          STEP 3 — LIVE TAG SEARCH ACROSS TAGGED ASSETS
          ================================================================= */}
      <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-blue-600 text-xs font-bold text-white">
              3
            </span>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Search Across Tagged Assets
              </h2>
              <p className="text-xs text-slate-500">
                Queries <span className="font-mono">liveops-tags-demo</span> live using Infinia&apos;s <span className="font-mono text-blue-700">x-ddn-tagging-prefix</span> header.
              </p>
            </div>
          </div>
          {searchRes && (
            <span className="rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-blue-700">
              {searchRes.match_count} / {searchRes.scanned_objects} matched · {searchRes.search_ms} ms
            </span>
          )}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            handleSearch();
          }}
          className="flex flex-wrap items-center gap-2"
        >
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by ddn: prefix (ddn:cv.) or key=value (ddn:governance.pii=false)..."
            className="flex-1 min-w-[260px] rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 font-mono text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
          />
          <button
            type="submit"
            disabled={busy === 'search'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            <Search className="h-3.5 w-3.5" />
            {busy === 'search' ? 'Searching...' : 'Search'}
          </button>
          {searchRes && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchRes(null);
              }}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Clear
            </button>
          )}
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          {QUICK_SEARCHES.map((q) => (
            <button
              key={q}
              type="button"
              onClick={() => handleSearch(q)}
              className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] text-slate-600 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 transition"
            >
              {q}
            </button>
          ))}
        </div>

        {searchRes && (
          <div className="pt-1">
            {searchRes.matches?.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
                No tagged files matched <span className="font-mono font-semibold">{searchRes.query}</span>.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                {searchRes.matches.map((m: any) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setSelectedKey(m.key)}
                    className={`text-left rounded-xl border p-3 transition ${
                      selectedKey === m.key
                        ? 'border-blue-500 bg-blue-50/60'
                        : 'border-slate-200 bg-slate-50/50 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-slate-900 truncate">
                        <AssetIcon type={m.asset_type} />
                        {m.key.split('/').pop()}
                      </span>
                      <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700 shrink-0">
                        {m.matched_count} hit(s) · {m.get_ms} ms
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {m.matched_tags.slice(0, 3).map((t: any) => (
                        <span
                          key={t.Key}
                          className="rounded bg-white border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                        >
                          {t.Key}=<strong className="text-blue-700">{t.Value}</strong>
                        </span>
                      ))}
                      {m.matched_count > 3 && (
                        <span className="text-[10px] text-slate-500 self-center">
                          +{m.matched_count - 3} more
                        </span>
                      )}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
