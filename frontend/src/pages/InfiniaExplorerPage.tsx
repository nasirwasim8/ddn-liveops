import React, { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, Database, Folder, HardDrive, Plus, RefreshCw, RotateCcw, Search, Tag, Trash2, X } from 'lucide-react';
import { api } from '../api/client';

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

export default function InfiniaExplorerPage() {
  const [tenantKey, setTenantKey] = useState<'tenant_a' | 'tenant_b'>('tenant_a');
  const [buckets, setBuckets] = useState<any[]>([]);
  const [selectedBucket, setSelectedBucket] = useState<string>('');
  const [objectsData, setObjectsData] = useState<any>(null);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState('');
  const [activePrefix, setActivePrefix] = useState('');
  const [showVersions, setShowVersions] = useState(false);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());
  const [tenantName, setTenantName] = useState('');
  const [loading, setLoading] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [restoringVer, setRestoringVer] = useState<string | null>(null);
  const [showNewBucketModal, setShowNewBucketModal] = useState(false);
  const [newBucketName, setNewBucketName] = useState('');
  const [newBucketVersioning, setNewBucketVersioning] = useState(false);
  const [newBucketObjectLock, setNewBucketObjectLock] = useState(false);
  const [creatingBucket, setCreatingBucket] = useState(false);
  const [tagModal, setTagModal] = useState<{ open: boolean; key: string; loading: boolean; data: any; filter: string }>({
    open: false,
    key: '',
    loading: false,
    data: null,
    filter: '',
  });
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');

  const handleInspectTags = async (key: string) => {
    if (!selectedBucket) return;
    setTagModal({ open: true, key, loading: true, data: null, filter: '' });
    try {
      const res = await api.getExplorerObjectTags(selectedBucket, key, tenantKey);
      setTagModal((prev) => ({ ...prev, loading: false, data: res }));
    } catch (e: any) {
      setTagModal((prev) => ({ ...prev, loading: false, data: { error: e.message } }));
    }
  };

  const loadBuckets = async (tk: 'tenant_a' | 'tenant_b' = tenantKey) => {
    setLoading(true);
    setError('');
    setSelectedKeys(new Set());
    setSearchQuery('');
    setActivePrefix('');
    setShowVersions(false);
    try {
      const res = await api.getExplorerBuckets(tk);
      setBuckets(res.buckets || []);
      setTenantName(res.tenant_name || tk);
      const primary = res.buckets?.find((b: any) => b.is_primary)?.name || res.buckets?.[0]?.name || '';
      setSelectedBucket(primary);
      if (primary) {
        await loadObjects(primary, tk, '', false);
      } else {
        setObjectsData(null);
      }
    } catch (e: any) {
      setError(e.message);
      setBuckets([]);
      setObjectsData(null);
    } finally {
      setLoading(false);
    }
  };

  const loadObjects = async (
    bucket: string,
    tk: 'tenant_a' | 'tenant_b' = tenantKey,
    prefix = activePrefix,
    versions = showVersions
  ) => {
    if (!bucket) return;
    setLoading(true);
    setError('');
    setSelectedKeys(new Set());
    try {
      const res = await api.getExplorerObjects(bucket, tk, prefix, versions);
      setObjectsData(res);
      if (versions && res.objects?.length) {
        // Auto-expand the newest file so the nested versions are immediately visible
        setExpandedKeys(new Set([res.objects[0].key]));
      } else {
        setExpandedKeys(new Set());
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadBuckets(tenantKey);
  }, [tenantKey]);

  const canDelete = selectedBucket.startsWith('liveops-');
  const rawObjects: any[] = objectsData?.objects || [];
  const allObjects: any[] = searchQuery.trim()
    ? rawObjects.filter((o) => o.key.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    : rawObjects;

  // Group objects by key when showing all versions so each file renders as a collapsible parent row
  const groupedVersions = React.useMemo(() => {
    if (!showVersions) return [];
    const map = new Map<string, any[]>();
    for (const obj of allObjects) {
      if (!map.has(obj.key)) map.set(obj.key, []);
      map.get(obj.key)!.push(obj);
    }
    return Array.from(map.entries()).map(([key, versions]) => ({
      key,
      versions,
      latest: versions.find((v) => v.is_latest) || versions[0],
    }));
  }, [allObjects, showVersions]);

  const selectableKeys = showVersions ? groupedVersions.map((g) => g.key) : allObjects.map((o) => o.key);
  const allSelected = selectableKeys.length > 0 && selectedKeys.size === selectableKeys.length;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedKeys(new Set());
    } else {
      setSelectedKeys(new Set(selectableKeys));
    }
  };

  const toggleRow = (key: string) => {
    setSelectedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleExpand = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleDeleteObj = async (key: string) => {
    if (!selectedBucket) return;
    setStatusMsg('');
    try {
      await api.deleteExplorerObject(selectedBucket, key, tenantKey);
      setStatusMsg(`Permanently deleted '${key}' (including all versions) from '${selectedBucket}'.`);
      await loadObjects(selectedBucket, tenantKey, activePrefix, showVersions);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleRestoreVersion = async (key: string, versionId: string) => {
    if (!selectedBucket) return;
    setRestoringVer(`${key}:${versionId}`);
    setError('');
    setStatusMsg('');
    try {
      const res = await api.restoreExplorerVersion(selectedBucket, key, versionId, tenantKey);
      setStatusMsg(
        `Restored v${res.source_version_id} of '${res.key}' as new LATEST (v${res.new_version_id}, ${formatBytes(res.size)}) in ${res.duration_ms} ms.`
      );
      await loadObjects(selectedBucket, tenantKey, activePrefix, true);
      setExpandedKeys((prev) => new Set(prev).add(key));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRestoringVer(null);
    }
  };

  const handleCreateBucket = async (e: React.FormEvent) => {
    e.preventDefault();
    const bname = newBucketName.trim().toLowerCase();
    if (!bname) return;
    setCreatingBucket(true);
    setError('');
    setStatusMsg('');
    try {
      const res = await api.createExplorerBucket(
        bname,
        newBucketVersioning || newBucketObjectLock,
        newBucketObjectLock,
        tenantKey
      );
      setShowNewBucketModal(false);
      setNewBucketName('');
      setNewBucketVersioning(false);
      setNewBucketObjectLock(false);
      setStatusMsg(
        `Created bucket '${res.bucket}' on Infinia${res.versioning ? ' (Versioning enabled)' : ''}${res.object_lock ? ' (Object Lock WORM)' : ''} in ${res.duration_ms} ms.`
      );
      const bRes = await api.getExplorerBuckets(tenantKey);
      setBuckets(bRes.buckets || []);
      setSelectedBucket(res.bucket);
      setSearchQuery('');
      setActivePrefix('');
      setShowVersions(false);
      await loadObjects(res.bucket, tenantKey, '', false);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setCreatingBucket(false);
    }
  };

  const handleDeleteBucket = async (bucket: string) => {
    if (!bucket) return;
    const confirmed = window.confirm(
      `Permanently delete bucket '${bucket}' and all objects/versions inside it?\n\nThis action cannot be undone.`
    );
    if (!confirmed) return;
    setDeleting(true);
    setError('');
    setStatusMsg('');
    try {
      const res = await api.deleteExplorerBucket(bucket, tenantKey);
      setStatusMsg(
        `Deleted bucket '${res.bucket}' (purged ${res.purged_entries} object version(s)) in ${res.duration_ms} ms.`
      );
      await loadBuckets(tenantKey);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDeleting(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedBucket || selectedKeys.size === 0) return;
    setDeleting(true);
    setError('');
    setStatusMsg('');
    try {
      const deleteAll = !activePrefix && !showVersions && !searchQuery.trim() && allSelected && allObjects.length >= 200;
      const res = await api.deleteExplorerBatch(
        selectedBucket,
        Array.from(selectedKeys),
        deleteAll,
        tenantKey
      );
      setStatusMsg(`Permanently deleted ${res.deleted_count} object(s) (including all versions) from '${selectedBucket}'.`);
      await loadObjects(selectedBucket, tenantKey, activePrefix, showVersions);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <HardDrive className="h-5 w-5" />
          </div>
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Infinia Explorer</h1>
              <span className="rounded-md border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                Tenant: {tenantName || tenantKey}
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Browse live Infinia S3 buckets and objects (including real BFLOAT16 KV-cache tensors) directly inside Infinia Inference Demo.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5 shadow-2xs">
            <button
              onClick={() => setTenantKey('tenant_a')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tenantKey === 'tenant_a' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Tenant A (red)
            </button>
            <button
              onClick={() => setTenantKey('tenant_b')}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                tenantKey === 'tenant_b' ? 'bg-blue-600 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Tenant B
            </button>
          </div>
          <button
            disabled={loading}
            onClick={() => loadBuckets(tenantKey)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-2xs hover:bg-slate-50"
          >
            <RefreshCw className={`h-4 w-4 text-blue-600 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
          <button
            onClick={() => {
              setError('');
              setShowNewBucketModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 transition"
          >
            <Plus className="h-4 w-4" /> New Bucket
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}
      {statusMsg && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 text-sm text-emerald-800">{statusMsg}</div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Buckets List */}
        <div className="lg:col-span-3 rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs">
          <div className="mb-3 flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
            <span>Buckets ({buckets.length})</span>
            <Database className="h-4 w-4 text-blue-600" />
          </div>
          {buckets.length === 0 ? (
            <p className="text-xs text-slate-400">No buckets available for this tenant.</p>
          ) : (
            <div className="space-y-1">
              {buckets.map((b) => {
                const active = selectedBucket === b.name;
                return (
                  <button
                    key={b.name}
                    onClick={() => {
                      setSelectedBucket(b.name);
                      setStatusMsg('');
                      setSearchQuery('');
                      setActivePrefix('');
                      setShowVersions(false);
                      loadObjects(b.name, tenantKey, '', false);
                    }}
                    className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm transition ${
                      active
                        ? 'bg-blue-50 font-semibold text-blue-700 border border-blue-200'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <Folder className={`h-4 w-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                    <span className="truncate font-mono text-xs">{b.name}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Objects Table */}
        <div className="lg:col-span-9 rounded-xl border border-slate-200/80 bg-white p-5 shadow-2xs">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <Folder className="h-5 w-5 text-blue-600" />
              <span className="font-mono text-base font-bold text-slate-900">
                {selectedBucket || 'Select a bucket'}
              </span>
              {objectsData && (
                <span className="rounded-full bg-blue-50 border border-blue-100 px-2.5 py-0.5 text-xs font-semibold text-blue-700">
                  {objectsData.count} objects · {formatBytes(objectsData.total_bytes || 0)}
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {canDelete && selectedKeys.size > 0 && (
                <button
                  disabled={deleting}
                  onClick={handleDeleteSelected}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-semibold text-white shadow-xs hover:bg-rose-700 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {deleting ? 'Deleting...' : `Delete Selected (${selectedKeys.size})`}
                </button>
              )}
              {selectedBucket && (
                <button
                  onClick={() => loadObjects(selectedBucket, tenantKey, activePrefix, showVersions)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Refresh Objects
                </button>
              )}
              {selectedBucket && (
                <button
                  disabled={deleting}
                  onClick={() => handleDeleteBucket(selectedBucket)}
                  title="Empty and permanently delete this bucket"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Delete Bucket
                </button>
              )}
            </div>
          </div>

          {/* Search & Quick Filter Bar */}
          {selectedBucket && (
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-slate-400" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSelectedKeys(new Set());
                  }}
                  placeholder="Search object key (e.g. checkpoints, versioning, bfloat16)..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 pl-8 pr-3 py-1.5 text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div className="flex items-center gap-1">
                {[
                  { label: 'All', q: '', serverPrefix: '', versions: false },
                  { label: 'KV Blocks', q: 'bfloat16', serverPrefix: '', versions: false },
                  { label: 'Checkpoints', q: 'checkpoints/', serverPrefix: 'checkpoints/', versions: false },
                  { label: 'Versioning (All Versions)', q: 'versioning-test/', serverPrefix: 'versioning-test/', versions: true },
                ].map((f) => (
                  <button
                    key={f.label}
                    onClick={() => {
                      setSearchQuery(f.q);
                      setActivePrefix(f.serverPrefix);
                      setShowVersions(f.versions);
                      setSelectedKeys(new Set());
                      if (selectedBucket) loadObjects(selectedBucket, tenantKey, f.serverPrefix, f.versions);
                    }}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition ${
                      searchQuery === f.q && showVersions === f.versions
                        ? 'bg-blue-600 text-white'
                        : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          )}

          {!objectsData || allObjects.length === 0 ? (
            <p className="py-8 text-center text-sm text-slate-500">
              No objects found in this bucket yet. Start inference or soak to see live KV-cache objects appear.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 text-xs font-semibold uppercase text-slate-500">
                  <tr>
                    {canDelete && (
                      <th className="py-2.5 pr-3 w-8">
                        <input
                          type="checkbox"
                          checked={allSelected}
                          onChange={toggleSelectAll}
                          title="Select all objects"
                          className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                        />
                      </th>
                    )}
                    <th className="py-2.5 pr-4">Object Key</th>
                    <th className="py-2.5 pr-4">Size</th>
                    <th className="py-2.5 pr-4">Last Modified</th>
                    <th className="py-2.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {showVersions
                    ? groupedVersions.map((group) => {
                        const expanded = expandedKeys.has(group.key);
                        const checked = selectedKeys.has(group.key);
                        return (
                          <React.Fragment key={group.key}>
                            {/* Parent File Row */}
                            <tr
                              onClick={() => toggleExpand(group.key)}
                              className={`cursor-pointer ${checked ? 'bg-blue-50/40' : 'hover:bg-slate-50'}`}
                            >
                              {canDelete && (
                                <td className="py-2.5 pr-3" onClick={(e) => e.stopPropagation()}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={() => toggleRow(group.key)}
                                    className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                                  />
                                </td>
                              )}
                              <td className="py-2.5 pr-4">
                                <div className="flex items-center gap-2">
                                  {expanded ? (
                                    <ChevronDown className="h-4 w-4 shrink-0 text-blue-600" />
                                  ) : (
                                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
                                  )}
                                  <span className="font-mono text-xs font-semibold text-slate-900 break-all">
                                    {group.key}
                                  </span>
                                  <span className="shrink-0 rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                                    {group.versions.length} versions
                                  </span>
                                </div>
                              </td>
                              <td className="py-2.5 pr-4 whitespace-nowrap font-mono text-xs font-semibold text-slate-700">
                                {formatBytes(group.latest?.size || 0)}
                              </td>
                              <td className="py-2.5 pr-4 whitespace-nowrap text-xs text-slate-500">
                                {group.latest?.last_modified
                                  ? new Date(group.latest.last_modified).toLocaleString()
                                  : '—'}
                              </td>
                              <td className="py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                                {canDelete && (
                                  <button
                                    onClick={() => handleDeleteObj(group.key)}
                                    title="Delete object"
                                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </button>
                                )}
                              </td>
                            </tr>

                            {/* Nested Child Version Rows */}
                            {expanded &&
                              group.versions.map((ver: any, idx: number) => (
                                <tr key={`${group.key}-v${ver.version_id || idx}`} className="bg-slate-50/70">
                                  {canDelete && <td className="py-2 pr-3" />}
                                  <td className="py-2 pr-4 pl-8">
                                    <div className="flex items-center gap-2">
                                      <span className="text-slate-300 font-mono text-xs">└─</span>
                                      <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-indigo-700">
                                        v{ver.version_id}
                                      </span>
                                      {ver.is_latest && (
                                        <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-emerald-700">
                                          LATEST
                                        </span>
                                      )}
                                      <span className="font-mono text-[11px] text-slate-500">
                                        ETag: {(ver.etag || '').slice(0, 12)}…
                                      </span>
                                    </div>
                                  </td>
                                  <td className="py-2 pr-4 whitespace-nowrap font-mono text-xs text-slate-600">
                                    {formatBytes(ver.size)}
                                  </td>
                                  <td className="py-2 pr-4 whitespace-nowrap text-xs text-slate-500">
                                    {ver.last_modified ? new Date(ver.last_modified).toLocaleString() : '—'}
                                  </td>
                                  <td className="py-2 text-right whitespace-nowrap">
                                    {ver.is_latest ? (
                                      <span className="text-[11px] font-mono font-semibold text-emerald-600">
                                        Active Latest
                                      </span>
                                    ) : (
                                      canDelete && (
                                        <button
                                          disabled={restoringVer !== null}
                                          onClick={() => handleRestoreVersion(group.key, ver.version_id)}
                                          className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-700 hover:bg-blue-100 disabled:opacity-50"
                                        >
                                          <RotateCcw className="h-3 w-3" />
                                          {restoringVer === `${group.key}:${ver.version_id}`
                                            ? 'Restoring...'
                                            : 'Restore as Latest'}
                                        </button>
                                      )
                                    )}
                                  </td>
                                </tr>
                              ))}
                          </React.Fragment>
                        );
                      })
                    : allObjects.map((obj: any, rowIdx: number) => {
                        const isKvTensor =
                          obj.key.toLowerCase().includes('bfloat16') || obj.key.toLowerCase().includes('instruct');
                        const checked = selectedKeys.has(obj.key);
                        return (
                          <tr
                            key={`${obj.key}-${obj.version_id || rowIdx}`}
                            className={checked ? 'bg-blue-50/40' : 'hover:bg-slate-50/70'}
                          >
                            {canDelete && (
                              <td className="py-2.5 pr-3">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleRow(obj.key)}
                                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer"
                                />
                              </td>
                            )}
                            <td className="py-2.5 pr-4">
                              <div className="flex flex-wrap items-center gap-2">
                                {isKvTensor && (
                                  <span className="shrink-0 rounded bg-blue-50 border border-blue-200 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                                    KV BFLOAT16
                                  </span>
                                )}
                                <button
                                  type="button"
                                  onClick={() => handleInspectTags(obj.key)}
                                  title="Click to inspect AWS & DDN Unlimited tags on this object"
                                  className="text-left font-mono text-xs text-slate-800 hover:text-blue-700 hover:underline break-all cursor-pointer"
                                >
                                  {obj.key}
                                </button>
                              </div>
                            </td>
                            <td className="py-2.5 pr-4 whitespace-nowrap font-mono text-xs font-semibold text-slate-700">
                              {formatBytes(obj.size)}
                            </td>
                            <td className="py-2.5 pr-4 whitespace-nowrap text-xs text-slate-500">
                              {obj.last_modified ? new Date(obj.last_modified).toLocaleString() : '—'}
                            </td>
                            <td className="py-2.5 text-right whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => handleInspectTags(obj.key)}
                                title="Inspect object tags (AWS + DDN Unlimited)"
                                className="rounded p-1 text-slate-400 hover:bg-blue-50 hover:text-blue-600 mr-1"
                              >
                                <Tag className="h-4 w-4" />
                              </button>
                              {canDelete && (
                                <button
                                  onClick={() => handleDeleteObj(obj.key)}
                                  title="Delete object"
                                  className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                >
                                  <Trash2 className="h-4 w-4" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Object Tags Inspector Modal */}
      {tagModal.open && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]"
          onClick={() => setTagModal((p) => ({ ...p, open: false }))}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Tag className="h-4 w-4 text-blue-600 shrink-0" />
                  <h3 className="text-base font-bold text-slate-900">Object Tags Inspector</h3>
                  <span className="rounded bg-blue-50 border border-blue-200 px-2 py-0.5 font-mono text-[10px] font-semibold text-blue-700">
                    {selectedBucket}
                  </span>
                </div>
                <div className="mt-1 font-mono text-xs text-slate-600 break-all">{tagModal.key}</div>
              </div>
              <button
                type="button"
                onClick={() => setTagModal((p) => ({ ...p, open: false }))}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {tagModal.loading ? (
              <div className="py-10 text-center text-xs text-slate-500">
                Fetching AWS &amp; DDN Unlimited tags from Infinia S3...
              </div>
            ) : tagModal.data?.error ? (
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700">
                {tagModal.data.error}
              </div>
            ) : tagModal.data ? (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono font-semibold text-slate-700">
                      AWS Tags: {tagModal.data.aws_count} ({tagModal.data.aws_ms} ms)
                    </span>
                    <span className="rounded-full bg-blue-600 px-2.5 py-0.5 font-mono font-bold text-white">
                      DDN Unlimited (ddn:*): {tagModal.data.ddn_count} ({tagModal.data.ddn_ms} ms)
                    </span>
                  </div>
                  <input
                    type="text"
                    value={tagModal.filter}
                    onChange={(e) => setTagModal((p) => ({ ...p, filter: e.target.value }))}
                    placeholder="Filter tags..."
                    className="w-48 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none"
                  />
                </div>

                {/* AWS Tags */}
                <div>
                  <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                    Standard AWS-Compliant Tags ({tagModal.data.aws_count})
                  </div>
                  {tagModal.data.aws_tags?.length ? (
                    <div className="flex flex-wrap gap-1.5">
                      {tagModal.data.aws_tags
                        .filter(
                          (t: any) =>
                            !tagModal.filter ||
                            t.Key.toLowerCase().includes(tagModal.filter.toLowerCase()) ||
                            t.Value.toLowerCase().includes(tagModal.filter.toLowerCase())
                        )
                        .map((t: any) => (
                          <span
                            key={t.Key}
                            className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[11px] text-slate-700"
                          >
                            <strong className="text-slate-900">{t.Key}</strong>={t.Value}
                          </span>
                        ))}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400">No AWS-compliant tags on this object.</div>
                  )}
                </div>

                {/* DDN Unlimited Tags */}
                <div>
                  <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-700">
                    DDN Infinia 2.5.1 Unlimited Tags ({tagModal.data.ddn_count})
                  </div>
                  {tagModal.data.ddn_tags?.length ? (
                    <div className="max-h-60 overflow-y-auto rounded-xl border border-blue-100 bg-blue-50/40 p-3 flex flex-wrap gap-1.5">
                      {tagModal.data.ddn_tags
                        .filter(
                          (t: any) =>
                            !tagModal.filter ||
                            t.Key.toLowerCase().includes(tagModal.filter.toLowerCase()) ||
                            t.Value.toLowerCase().includes(tagModal.filter.toLowerCase())
                        )
                        .map((t: any) => (
                          <span
                            key={t.Key}
                            className="rounded-md border border-blue-200/80 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-700"
                          >
                            <strong className="text-blue-700">{t.Key}</strong>={t.Value}
                          </span>
                        ))}
                    </div>
                  ) : (
                    <div className="text-xs text-slate-400">No DDN unlimited tags on this object.</div>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {/* New Bucket Modal */}
      {showNewBucketModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[1px]">
          <form
            onSubmit={handleCreateBucket}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl space-y-4"
          >
            <div>
              <h2 className="text-lg font-bold text-slate-900">New Bucket</h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Creates the bucket directly on Infinia for tenant{' '}
                <strong className="font-mono text-slate-800">{tenantName || tenantKey}</strong>.
              </p>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-slate-700">Bucket Name</label>
              <input
                type="text"
                required
                autoFocus
                value={newBucketName}
                disabled={creatingBucket}
                onChange={(e) => setNewBucketName(e.target.value)}
                placeholder="e.g. liveops-demo-01"
                className="w-full rounded-lg border-2 border-blue-200 bg-slate-50 px-3.5 py-2 font-mono text-sm text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newBucketVersioning || newBucketObjectLock}
                  disabled={creatingBucket || newBucketObjectLock}
                  onChange={(e) => setNewBucketVersioning(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Enable Versioning
              </label>
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={newBucketObjectLock}
                  disabled={creatingBucket}
                  onChange={(e) => {
                    setNewBucketObjectLock(e.target.checked);
                    if (e.target.checked) setNewBucketVersioning(true);
                  }}
                  className="h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                Enable Object Lock (WORM)
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={creatingBucket}
                onClick={() => setShowNewBucketModal(false)}
                className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingBucket || !newBucketName.trim()}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50"
              >
                {creatingBucket ? 'Creating...' : 'Create Bucket'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
