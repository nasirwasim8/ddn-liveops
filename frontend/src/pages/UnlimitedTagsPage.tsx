import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Tag,
  Terminal,
  Trash2,
  Upload,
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

const QUICK_SEARCHES = [
  { label: 'ddn:cv.', desc: 'Computer Vision tags' },
  { label: 'ddn:governance.', desc: 'Governance & PII' },
  { label: 'ddn:video.', desc: 'Video analytics' },
  { label: 'ddn:nlp.', desc: 'NLP & RAG' },
  { label: 'ddn:governance.pii=false', desc: 'PII-free assets' },
  { label: 'ddn:video.event.anomaly=true', desc: 'Detected anomalies' },
];

export default function UnlimitedTagsPage() {
  const [status, setStatus] = useState<any>(null);
  const [selectedKey, setSelectedKey] = useState<string>('');
  const [inspectData, setInspectData] = useState<any>(null);
  const [prefixFilter, setPrefixFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [searchRes, setSearchRes] = useState<any>(null);
  const [customKey, setCustomKey] = useState('');
  const [customVal, setCustomVal] = useState('');
  const [uploadTagCount, setUploadTagCount] = useState<number>(60);
  const [busy, setBusy] = useState<string | null>(null);
  const [banner, setBanner] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [copiedCli, setCopiedCli] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const loadStatus = async (keepSelection = true) => {
    try {
      const res = await api.getTagsStatus();
      setStatus(res);
      if (res.objects?.length > 0) {
        const nextKey =
          keepSelection && selectedKey && res.objects.some((o: any) => o.key === selectedKey)
            ? selectedKey
            : res.objects[0].key;
        setSelectedKey(nextKey);
      } else {
        setSelectedKey('');
        setInspectData(null);
      }
    } catch (e: any) {
      setError(e.message || 'Failed to load tags bucket status');
    }
  };

  const loadInspect = async (key: string, prefix = prefixFilter) => {
    if (!key) return;
    try {
      const res = await api.inspectObjectTags(key, prefix);
      setInspectData(res);
    } catch (e: any) {
      setError(e.message || 'Failed to inspect object tags');
    }
  };

  useEffect(() => {
    loadStatus(false);
  }, []);

  useEffect(() => {
    if (selectedKey) {
      loadInspect(selectedKey, prefixFilter);
    }
  }, [selectedKey, prefixFilter]);

  const handleSeed = async () => {
    setBusy('seed');
    setError('');
    setBanner('');
    try {
      const res = await api.seedTaggedAssets();
      setBanner(
        `Seeded 3 real AI assets (Image, Document, Video) with ${res.total_tags_written} total tags in ${res.total_ms} ms inside dedicated bucket '${res.bucket}'.`
      );
      setSearchRes(null);
      await loadStatus(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleUploadFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 15 * 1024 * 1024) {
      setError('Please choose a file under 15 MB for live upload.');
      return;
    }
    setBusy('upload');
    setError('');
    setBanner('');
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
        initial_ddn_tags: uploadTagCount,
      });
      setBanner(
        `Uploaded '${file.name}' (${res.asset_type}) to '${res.bucket}' with ${res.tags_written} live tags in ${res.put_ms} ms.`
      );
      await loadStatus(false);
      setSelectedKey(res.key);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const handleAddBulk = async (count: number) => {
    if (!selectedKey) return;
    setBusy(`add-${count}`);
    setError('');
    setBanner('');
    try {
      const res = await api.addBulkTags({ key: selectedKey, count });
      setBanner(
        `Appended +${res.added_count} ddn: tags to '${selectedKey}' in ${res.put_ms} ms — verified ${res.verified_total_tags} total tags on this single object (GET ${res.verify_get_ms} ms).`
      );
      await Promise.all([loadStatus(true), loadInspect(selectedKey, prefixFilter)]);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleAddCustomTag = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedKey || !customKey.trim()) return;
    setBusy('custom');
    setError('');
    try {
      const res = await api.addBulkTags({
        key: selectedKey,
        custom_key: customKey.trim(),
        custom_value: customVal.trim() || 'true',
      });
      setCustomKey('');
      setCustomVal('');
      setBanner(
        `Added custom DDN tag in ${res.put_ms} ms — object now holds ${res.verified_total_tags} total tags.`
      );
      await Promise.all([loadStatus(true), loadInspect(selectedKey, prefixFilter)]);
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
      const res = await api.searchTags(q);
      setSearchRes(res);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  const handleReset = async () => {
    setBusy('reset');
    setError('');
    setBanner('');
    try {
      const res = await api.resetTagsBucket();
      setBanner(`Cleared ${res.deleted} object(s) from dedicated bucket 'liveops-tags-demo'.`);
      setSearchRes(null);
      setInspectData(null);
      setSelectedKey('');
      await loadStatus(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <Tag className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Unlimited Object Tags &amp; Live Search
              </h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 font-mono text-xs font-semibold text-blue-700">
                Infinia 2.5.1 · liveops-tags-demo
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Dedicated bucket showcasing DDN Infinia&apos;s unlimited <span className="font-mono text-blue-700">ddn:</span> tags (beyond AWS S3&apos;s 10-tag ceiling) on Image, Document &amp; Video assets with live prefix search.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy !== null}
            onClick={handleSeed}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" />
            {busy === 'seed' ? 'Seeding Assets...' : 'Seed 3 AI Assets (Image · Doc · Video)'}
          </button>

          <input
            ref={fileRef}
            type="file"
            className="hidden"
            onChange={handleUploadFile}
          />
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => fileRef.current?.click()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
            title="Upload any Image, Document, or Video and auto-tag it live"
          >
            <Upload className="h-3.5 w-3.5" />
            {busy === 'upload' ? 'Uploading...' : `Upload File (+${uploadTagCount} Tags)`}
          </button>

          <button
            type="button"
            onClick={() => loadStatus(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>

          {status?.objects?.length > 0 && (
            <button
              type="button"
              disabled={busy !== null}
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" /> Clear Bucket
            </button>
          )}
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-blue-100 border-l-4 border-l-blue-600 bg-white p-3.5 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-blue-700">
            Dedicated Tag Bucket
          </div>
          <div className="mt-1 font-mono text-base font-bold text-slate-900">
            {status?.bucket || 'liveops-tags-demo'}
          </div>
          <div className="text-xs text-slate-500">
            Tenant <span className="font-mono">red</span> · {status?.objects?.length || 0} tagged AI asset(s)
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            DDN Unlimited Tags Stored
          </div>
          <div className="mt-1 text-base font-bold text-blue-700">
            {(status?.total_ddn_tags || 0).toLocaleString()} <span className="text-xs font-normal text-slate-500">ddn:* tags</span>
          </div>
          <div className="text-xs text-slate-500">
            No 10-tag ceiling · up to 64 KB per tag value
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Dual-Class S3 Compatibility
          </div>
          <div className="mt-1 text-base font-bold text-slate-900">
            AWS (≤10) + DDN (Unlimited)
          </div>
          <div className="text-xs text-slate-500">
            Queried live via <span className="font-mono text-blue-700">x-ddn-tagging-unlimited: true</span>
          </div>
        </div>
      </div>

      {banner && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-900">
          {banner}
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700">
          {error}
        </div>
      )}

      {/* Live Tag Search Card */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Search className="h-4 w-4 text-blue-600" />
            <h2 className="text-sm font-semibold text-slate-900">
              Live Tag Search Across Assets (Native <span className="font-mono text-blue-700">x-ddn-tagging-prefix</span>)
            </h2>
          </div>
          {searchRes && (
            <span className="rounded-full bg-blue-50 border border-blue-200 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-blue-700">
              {searchRes.match_count} / {searchRes.scanned_objects} asset(s) matched · {searchRes.search_ms} ms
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
            placeholder="Search by ddn: prefix (e.g. ddn:cv.) or key=value (e.g. ddn:governance.pii=false)..."
            className="flex-1 min-w-[260px] rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none font-mono"
          />
          <button
            type="submit"
            disabled={busy === 'search'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Search className="h-3.5 w-3.5" />
            {busy === 'search' ? 'Searching...' : 'Search Tags'}
          </button>
          {searchRes && (
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSearchRes(null);
              }}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              Clear
            </button>
          )}
        </form>

        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-slate-500 mr-1">Try live queries:</span>
          {QUICK_SEARCHES.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => handleSearch(q.label)}
              title={q.desc}
              className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 transition"
            >
              {q.label}
            </button>
          ))}
        </div>

        {searchRes && (
          <div className="pt-1">
            {searchRes.matches?.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-3 text-xs text-slate-500">
                No assets in <span className="font-mono">liveops-tags-demo</span> matched <span className="font-mono font-semibold">{searchRes.query}</span>.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                {searchRes.matches.map((m: any) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => setSelectedKey(m.key)}
                    className={`text-left rounded-lg border p-3 transition ${
                      selectedKey === m.key
                        ? 'border-blue-500 bg-blue-50/60 ring-1 ring-blue-200'
                        : 'border-slate-200 bg-slate-50/60 hover:bg-white'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-900 truncate">
                        <AssetIcon type={m.asset_type} />
                        {m.key.split('/').pop()}
                      </span>
                      <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-700 shrink-0">
                        {m.matched_count} hit(s) · {m.get_ms} ms
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1">
                      {m.matched_tags.slice(0, 4).map((t: any) => (
                        <span
                          key={t.Key}
                          className="rounded bg-white border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                        >
                          {t.Key}=<strong className="text-blue-700">{t.Value}</strong>
                        </span>
                      ))}
                      {m.matched_count > 4 && (
                        <span className="text-[10px] font-medium text-slate-500 self-center">
                          +{m.matched_count - 4} more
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

      {/* Main 2-Column Workspace: Asset List + Side-by-Side AWS vs DDN Inspector */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Column: Tagged AI Assets */}
        <div className="lg:col-span-4 rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">
              Assets in <span className="font-mono text-blue-700">liveops-tags-demo</span>
            </h2>
            <select
              value={uploadTagCount}
              onChange={(e) => setUploadTagCount(Number(e.target.value))}
              title="Initial ddn: tags applied when uploading a custom file"
              className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[11px] text-slate-600"
            >
              <option value={25}>Upload: +25 tags</option>
              <option value={60}>Upload: +60 tags</option>
              <option value={150}>Upload: +150 tags</option>
            </select>
          </div>

          {!status?.objects?.length ? (
            <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 p-6 text-center space-y-2">
              <Layers className="mx-auto h-7 w-7 text-slate-300" />
              <div className="text-xs font-semibold text-slate-700">No tagged assets yet</div>
              <p className="text-[11px] text-slate-500">
                Click <strong>Seed 3 AI Assets</strong> above to create <span className="font-mono">liveops-tags-demo</span> with Image, Document &amp; Video assets (62 tags each).
              </p>
            </div>
          ) : (
            <div className="space-y-2">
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
                    className={`w-full text-left rounded-xl border p-3 transition ${
                      active
                        ? 'border-blue-500 bg-blue-50/60 shadow-2xs'
                        : 'border-slate-200 bg-white hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <AssetIcon type={o.asset_type} />
                        <span className="font-mono text-xs font-bold text-slate-900 truncate">
                          {o.key.split('/').pop()}
                        </span>
                      </div>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600 shrink-0">
                        {o.asset_type}
                      </span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-1 text-[11px]">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                          AWS: {o.aws_tag_count}
                        </span>
                        <span className="rounded bg-blue-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                          DDN: {o.ddn_tag_count} tags
                        </span>
                      </div>
                      <span className="font-mono text-[10px] text-slate-400">
                        {formatBytes(o.size)} · {o.get_ms} ms
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Right Column: Side-by-Side AWS S3 vs DDN Unlimited Inspector */}
        <div className="lg:col-span-8 rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs space-y-4">
          {!inspectData ? (
            <div className="flex h-64 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50/50 text-xs text-slate-500">
              Select an asset on the left (or seed the 3 AI assets) to compare Standard AWS S3 vs. DDN Infinia 2.5.1 Unlimited Tags.
            </div>
          ) : (
            <>
              {/* Inspector Header + Live Stress Buttons */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <AssetIcon type={inspectData.asset_type} className="h-5 w-5" />
                    <span className="font-mono text-sm font-bold text-slate-900">{inspectData.key}</span>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    Side-by-side proof: same object in <span className="font-mono">liveops-tags-demo</span>, queried with and without <span className="font-mono text-blue-700">x-ddn-tagging-unlimited: true</span>.
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => handleAddBulk(100)}
                    className="inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {busy === 'add-100' ? 'Writing...' : '+100 ddn: Tags'}
                  </button>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => handleAddBulk(250)}
                    className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {busy === 'add-250' ? 'Writing...' : '+250 ddn: Tags'}
                  </button>
                </div>
              </div>

              {/* Side-by-Side Comparison */}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                {/* Standard AWS S3 View */}
                <div className="md:col-span-4 rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                      Standard S3 Client
                    </span>
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                      AWS Cap: 10 max
                    </span>
                  </div>
                  <div className="text-xs text-slate-500">
                    Default <span className="font-mono">GetObjectTagging</span> (no header) · <strong>{inspectData.aws_view.count}</strong> tag(s) · {inspectData.aws_view.latency_ms} ms
                  </div>
                  <div className="space-y-1.5 pt-1">
                    {inspectData.aws_view.tags.map((t: any) => (
                      <div
                        key={t.Key}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-[11px]"
                      >
                        <span className="text-slate-500">{t.Key}</span> ={' '}
                        <strong className="text-slate-900">{t.Value}</strong>
                      </div>
                    ))}
                  </div>
                </div>

                {/* DDN Infinia Unlimited View */}
                <div className="md:col-span-8 rounded-xl border border-blue-200 bg-blue-50/40 p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-blue-800">
                      DDN Infinia 2.5.1 Unlimited View
                    </span>
                    <span className="rounded-full bg-blue-600 px-2.5 py-0.5 font-mono text-[11px] font-bold text-white">
                      {inspectData.ddn_view.total_count} Total Tags ({inspectData.ddn_view.ddn_only_count} ddn:*) · {inspectData.ddn_view.latency_ms} ms
                    </span>
                  </div>

                  {/* Server-side x-ddn-tagging-prefix filter chips */}
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="text-[10px] font-semibold uppercase text-slate-500 mr-1">
                      Server Prefix:
                    </span>
                    <button
                      type="button"
                      onClick={() => setPrefixFilter('')}
                      className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold transition ${
                        prefixFilter === ''
                          ? 'bg-blue-600 text-white'
                          : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-50'
                      }`}
                    >
                      All ({inspectData.ddn_view.ddn_only_count})
                    </button>
                    {(inspectData.ddn_view.namespaces || []).map((ns: string) => (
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

                  {/* Tag Pills Grid */}
                  <div className="max-h-52 overflow-y-auto rounded-lg border border-blue-100 bg-white p-2.5 flex flex-wrap gap-1.5">
                    {inspectData.ddn_view.ddn_tags.map((t: any) => (
                      <span
                        key={t.Key}
                        className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10.5px] text-slate-700"
                      >
                        <span className="text-blue-700 font-semibold">{t.Key}</span>={t.Value}
                      </span>
                    ))}
                  </div>

                  {/* Add 1 Custom Tag inline */}
                  <form onSubmit={handleAddCustomTag} className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="text"
                      value={customKey}
                      onChange={(e) => setCustomKey(e.target.value)}
                      placeholder="ddn:project.owner"
                      className="w-44 rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
                    />
                    <input
                      type="text"
                      value={customVal}
                      onChange={(e) => setCustomVal(e.target.value)}
                      placeholder="value (e.g. ai-platform)"
                      className="flex-1 min-w-[140px] rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] focus:border-blue-500 focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={busy !== null || !customKey.trim()}
                      className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-45"
                    >
                      + Add Tag
                    </button>
                  </form>
                </div>
              </div>

              {/* Copyable awscurl CLI Proof */}
              <div className="rounded-lg border border-slate-200 bg-slate-900 p-3 text-[11px] text-slate-200">
                <div className="mb-1.5 flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-300">
                    <Terminal className="h-3.5 w-3.5 text-blue-400" />
                    Independent CLI Verification (<span className="font-mono text-blue-300">awscurl</span>)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(inspectData.awscurl_cmd);
                      setCopiedCli(true);
                      setTimeout(() => setCopiedCli(false), 1600);
                    }}
                    className="inline-flex items-center gap-1 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-medium text-slate-300 hover:bg-slate-700"
                  >
                    {copiedCli ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                    {copiedCli ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <pre className="overflow-x-auto font-mono text-[10.5px] leading-relaxed text-sky-200">
                  {inspectData.awscurl_cmd}
                </pre>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
