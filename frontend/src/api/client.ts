const API_BASE = '/api';

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    let msg = text;
    try {
      const parsed = JSON.parse(text);
      msg = parsed.detail || text;
    } catch {
      // keep raw text
    }
    throw new Error(msg || `HTTP ${res.status}`);
  }
  return res.json();
}

export interface MetricPoint {
  id: number;
  ts: number;
  tenant: string;
  workload_mode: string;
  ttft_ms: number;
  tokens_per_sec: number;
  s3_p50_ms: number;
  s3_p99_ms: number;
  ops_per_sec: number;
  throughput_mbps: number;
  error_count: number;
}

export interface EventMarker {
  id: number;
  ts: number;
  category: string;
  label: string;
  tenant: string;
  duration_ms: number;
  status: string;
  details: Record<string, unknown>;
}

export interface CheckpointRun {
  id: number;
  ts: number;
  tenant: string;
  checkpoint_id: string;
  checkpoint_type: string;
  objects_saved: number;
  bytes_saved: number;
  flush_ms: number;
  stop_ms: number;
  restart_ms: number;
  restore_ms: number;
  total_rto_ms: number;
  cold_ttft_ms: number;
  restored_ttft_ms: number;
  notes: string;
  speedup_vs_cold?: number;
  disclaimer?: string;
  is_infinia_storage_snapshot?: boolean;
}

export const api = {
  getHealth: () => req<any>('/health'),
  getConfig: () => req<any>('/config'),
  saveConfig: (payload: any) => req<any>('/config', { method: 'PUT', body: JSON.stringify(payload) }),
  testS3: (tenant_key = 'tenant_a') => req<any>(`/config/test-s3?tenant_key=${tenant_key}`, { method: 'POST' }),

  getTimeseries: (hours = 24, tenant?: string) =>
    req<{ hours: number; points: MetricPoint[]; events: EventMarker[] }>(
      `/metrics/timeseries?hours=${hours}${tenant ? `&tenant=${tenant}` : ''}`
    ),
  getSummary: (hours = 24) => req<any>(`/metrics/summary?hours=${hours}`),
  getReportData: (hours = 24) => req<any>(`/metrics/report-data?hours=${hours}`),
  analyzeDashboard: (hours = 0.25, useLlm = false) =>
    req<any>(`/metrics/analyze?hours=${hours}&use_llm=${useLlm ? 'true' : 'false'}`),
  postEvent: (label: string, category = 'manual', tenant = 'tenant_a') =>
    req<any>('/events', { method: 'POST', body: JSON.stringify({ label, category, tenant }) }),

  getTenants: () => req<any>('/tenants'),
  getTenantsLiveLog: (channel: 'single' | 'bulk' | 'teardown' = 'single') =>
    req<{ channel: string; running: boolean; entries: any[] }>(`/tenants/live-log?channel=${channel}`),
  getClusterTree: () => req<any>('/tenants/cluster-tree'),
  teardownTenant: (tenant_name: string, admin_user?: string) =>
    req<any>('/tenants/teardown', { method: 'POST', body: JSON.stringify({ tenant_name, admin_user }) }),
  bulkProvision: (format: 'csv' | 'yaml', content: string) =>
    req<any>('/tenants/bulk-provision', { method: 'POST', body: JSON.stringify({ format, content }) }),
  bulkCleanup: () => req<any>('/tenants/bulk-cleanup', { method: 'POST' }),
  provisionTenantB: (payload: {
    tenant_name?: string;
    subtenant_name?: string;
    bucket_name?: string;
    admin_user?: string;
  }) => req<any>('/tenants/provision-b', { method: 'POST', body: JSON.stringify(payload) }),
  verifyIsolation: () => req<any>('/tenants/verify-isolation', { method: 'POST' }),

  runAdminOp: (operation: string, tenant_key = 'tenant_a') =>
    req<any>('/admin-ops/run', { method: 'POST', body: JSON.stringify({ operation, tenant_key }) }),

  getWorkloads: () => req<any>('/workloads'),
  pauseKvDemo: () => req<any>('/workloads/gpu/pause-kv-demo', { method: 'POST' }),
  restoreKvDemo: () => req<any>('/workloads/gpu/restore-kv-demo', { method: 'POST' }),
  launchVllm: (
    tenant_key = 'tenant_a',
    model_path = '/home/nwasim/models/Llama-3.1-8B-Instruct',
    gpu_mem = 0.88,
    served_name?: string
  ) =>
    req<any>(`/workloads/${tenant_key}/vllm/launch`, {
      method: 'POST',
      body: JSON.stringify({ model_path, gpu_mem, served_name }),
    }),
  stopVllm: (tenant_key = 'tenant_a') => req<any>(`/workloads/${tenant_key}/vllm/stop`, { method: 'POST' }),
  startWorkload: (
    tenant_key: string,
    workload_mode = 's3_soak',
    interval_sec = 3,
    object_kb = 256,
    prompt_profile = 'medium'
  ) =>
    req<any>(`/workloads/${tenant_key}/start`, {
      method: 'POST',
      body: JSON.stringify({ workload_mode, interval_sec, object_kb, prompt_profile }),
    }),
  stopWorkload: (tenant_key: string) => req<any>(`/workloads/${tenant_key}/stop`, { method: 'POST' }),
  clearWorkloadActivity: (tenant_key: string) =>
    req<any>(`/workloads/${tenant_key}/clear-activity`, { method: 'POST' }),
  getLmcacheConfig: (tenant_key: string) => req<any>(`/workloads/${tenant_key}/lmcache-config`),
  sendLiveChat: (payload: {
    messages: { role: string; content: string }[];
    tenant_key?: string;
    max_tokens?: number;
    is_repeat_or_followup?: boolean;
    cold_ttft_ms?: number | null;
    previous_prompt_tokens?: number | null;
    scenario_title?: string;
  }) => req<any>('/workloads/chat', { method: 'POST', body: JSON.stringify(payload) }),

  listRagDocuments: () => req<any>('/rag/documents'),
  uploadRagDocument: (payload: {
    filename: string;
    content_base64: string;
    content_type?: string;
    chunk_target_chars?: number;
  }) => req<any>('/rag/upload', { method: 'POST', body: JSON.stringify(payload) }),
  deleteRagDocument: (doc_id: string) =>
    req<any>(`/rag/documents/${encodeURIComponent(doc_id)}`, { method: 'DELETE' }),
  queryRagDocument: (payload: {
    doc_id: string;
    question: string;
    top_k?: number;
    history?: { role: string; content: string }[];
    max_tokens?: number;
    is_repeat_or_followup?: boolean;
    cold_ttft_ms?: number | null;
    previous_prompt_tokens?: number | null;
    exact_messages?: { role: string; content: string }[];
  }) => req<any>('/rag/query', { method: 'POST', body: JSON.stringify(payload) }),

  getCheckpoints: () => req<{ disclaimer: string; runs: CheckpointRun[] }>('/checkpoints'),
  runCheckpoint: (tenant_key = 'tenant_a') =>
    req<CheckpointRun>('/checkpoints/run', { method: 'POST', body: JSON.stringify({ tenant_key }) }),
  runVersioningTest: (tenant_key = 'tenant_a') =>
    req<any>('/checkpoints/versioning-test', { method: 'POST', body: JSON.stringify({ tenant_key }) }),
  realCkptStep1: (tenant_key = 'tenant_a') =>
    req<any>('/checkpoints/real/step1-snapshot', { method: 'POST', body: JSON.stringify({ tenant_key }) }),
  realCkptStep2: (tenant_key = 'tenant_a') =>
    req<any>('/checkpoints/real/step2-kill', { method: 'POST', body: JSON.stringify({ tenant_key }) }),
  realCkptStep3: (tenant_key = 'tenant_a') =>
    req<any>('/checkpoints/real/step3-restart', { method: 'POST', body: JSON.stringify({ tenant_key }) }),

  getExplorerBuckets: (tenant_key = 'tenant_a') => req<any>(`/explorer/buckets?tenant_key=${tenant_key}`),
  createExplorerBucket: (
    bucket_name: string,
    enable_versioning = false,
    enable_object_lock = false,
    tenant_key = 'tenant_a'
  ) =>
    req<any>(`/explorer/buckets?tenant_key=${tenant_key}`, {
      method: 'POST',
      body: JSON.stringify({ bucket_name, enable_versioning, enable_object_lock }),
    }),
  getExplorerObjects: (bucket: string, tenant_key = 'tenant_a', prefix = '', show_versions = false) =>
    req<any>(
      `/explorer/buckets/${encodeURIComponent(bucket)}/objects?tenant_key=${tenant_key}${
        prefix ? `&prefix=${encodeURIComponent(prefix)}` : ''
      }${show_versions ? '&show_versions=true' : ''}`
    ),
  deleteExplorerBucket: (bucket: string, tenant_key = 'tenant_a') =>
    req<any>(`/explorer/buckets/${encodeURIComponent(bucket)}?tenant_key=${tenant_key}`, {
      method: 'DELETE',
    }),
  deleteExplorerObject: (bucket: string, key: string, tenant_key = 'tenant_a') =>
    req<any>(`/explorer/buckets/${encodeURIComponent(bucket)}/objects?key=${encodeURIComponent(key)}&tenant_key=${tenant_key}`, {
      method: 'DELETE',
    }),
  deleteExplorerBatch: (bucket: string, keys: string[], delete_all = false, tenant_key = 'tenant_a') =>
    req<any>(`/explorer/buckets/${encodeURIComponent(bucket)}/delete-batch?tenant_key=${tenant_key}`, {
      method: 'POST',
      body: JSON.stringify({ keys, delete_all }),
    }),
  restoreExplorerVersion: (bucket: string, key: string, version_id: string, tenant_key = 'tenant_a') =>
    req<any>(`/explorer/buckets/${encodeURIComponent(bucket)}/restore-version?tenant_key=${tenant_key}`, {
      method: 'POST',
      body: JSON.stringify({ key, version_id }),
    }),
  getExplorerObjectTags: (bucket: string, key: string, tenant_key = 'tenant_a') =>
    req<any>(
      `/explorer/buckets/${encodeURIComponent(bucket)}/objects/tags?key=${encodeURIComponent(key)}&tenant_key=${tenant_key}`
    ),

  getTagsStatus: () => req<any>('/tags/status'),
  seedTaggedAssets: () => req<any>('/tags/seed', { method: 'POST' }),
  uploadCleanSample: (kind: 'image' | 'document' | 'video') =>
    req<any>('/tags/sample', { method: 'POST', body: JSON.stringify({ kind }) }),
  uploadTaggedFile: (payload: {
    filename: string;
    content_base64: string;
    content_type?: string;
  }) => req<any>('/tags/upload', { method: 'POST', body: JSON.stringify(payload) }),
  compareWriteTags: (key: string, count: number) =>
    req<any>('/tags/compare-write', { method: 'POST', body: JSON.stringify({ key, count }) }),
  awsAddBulkTags: (key: string, count: number) =>
    req<any>('/tags/aws-add-bulk', { method: 'POST', body: JSON.stringify({ key, count }) }),
  inspectObjectTags: (key: string, prefix = '') =>
    req<any>(
      `/tags/inspect?key=${encodeURIComponent(key)}${prefix ? `&prefix=${encodeURIComponent(prefix)}` : ''}`
    ),
  addBulkTags: (payload: {
    key: string;
    count?: number;
    namespace?: string;
    custom_key?: string;
    custom_value?: string;
  }) => req<any>('/tags/add-bulk', { method: 'POST', body: JSON.stringify(payload) }),
  searchTags: (q: string) => req<any>(`/tags/search?q=${encodeURIComponent(q)}`),
  resetTagsBucket: () => req<any>('/tags/reset', { method: 'DELETE' }),

  resetEnv: (clear_tenant_a_metrics = false, delete_tenant_b_objects = true) =>
    req<any>('/reset', {
      method: 'POST',
      body: JSON.stringify({ clear_tenant_a_metrics, delete_tenant_b_objects }),
    }),
};

export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, '0')}h ${String(m).padStart(2, '0')}m ${String(sec).padStart(2, '0')}s`;
}

export function formatTime(ts: number): string {
  return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}
