import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cpu,
  Database,
  FileText,
  Info,
  Layers,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Upload,
  User,
  Zap,
} from 'lucide-react';
import { api } from '../api/client';

interface Scenario {
  id: string;
  title: string;
  subtitle: string;
  contextDoc: string;
  initialQuestion: string;
  followUp1: string;
  followUp2: string;
}

const SCENARIOS: Scenario[] = [
  {
    id: 'ai-infra',
    title: 'AI Infrastructure SLA Brief',
    subtitle: 'Multi-tenant GPU + DDN Infinia KV-cache architecture doc (~900 tokens)',
    contextDoc: `EXECUTIVE ARCHITECTURE BRIEF — ENTERPRISE AI INFERENCE PLATFORM (Q4 REVIEW)
1. Platform Scope: The production AI platform serves 12 business units across shared NVIDIA GPU clusters backed by DDN Infinia 2.5 S3 object storage. Each business unit operates as a strictly isolated tenant with dedicated S3 credentials, per-tenant virtual hosts, bucket quotas, and independent SLA monitoring.
2. KV-Cache Tiering Architecture: Large language models generate large Key-Value (KV) attention tensors during prompt prefill. Rather than keeping all conversation history trapped inside limited GPU HBM VRAM, vLLM integrates with LMCache to automatically offload 256-token BFLOAT16 KV-cache blocks to DDN Infinia over S3. When a user returns to an active session or asks a follow-up question on the same document, LMCache reads the cached KV blocks back from Infinia S3 so the GPU skips redundant prefill computation.
3. Day-2 Operational Requirements:
   - Zero-Disruption Admin Operations: Creating buckets, enabling S3 object versioning, and managing tenant policies must execute live while inference workloads run continuously with zero request failures and flat p99 tail latency.
   - Rapid Multi-Tenant Onboarding: New business units must be provisioned end-to-end (tenant, subtenant, admin user, isolated S3 keys, and dedicated KV bucket) in seconds, with automated cross-tenant isolation verification.
   - Bulk Provisioning at Scale: Platform teams must onboard dozens of new project tenants in a single CSV or YAML batch without impacting existing production tenants.
   - Fast GPU Crash Recovery: If a GPU inference server crashes and loses 100% of in-memory HBM VRAM, persisted KV-cache blocks remain durable on DDN Infinia S3 so the restarted model restores context immediately instead of recomputing cold prefill.
   - Native S3 Object Versioning: Configuration manifests and application state files leverage Infinia 2.5 native S3 versioning for instant point-in-time rollback from accidental overwrites or corruption.
4. Target Production SLAs:
   - End-to-End Inference Availability: 99.95% with zero errors during planned control-plane changes.
   - Cached Follow-Up TTFT Target: Sub-100 ms Time-To-First-Token on warm KV prefix hits vs. 200-500+ ms on cold prefill compute.
   - Multi-Tenant Isolation: Strict zero cross-tenant object read/list access verified continuously.`,
    initialQuestion:
      'Summarize the top 3 operational advantages of offloading LLM KV-cache to DDN Infinia based on this brief, in 3 short bullet points.',
    followUp1:
      'Based on the same brief, what happens if a GPU inference server crashes and loses all VRAM?',
    followUp2:
      'What are the target production SLAs mentioned in Section 4 for cached follow-up TTFT and availability?',
  },
  {
    id: 'supply-chain',
    title: 'Retail Supply-Chain Report',
    subtitle: 'Peak holiday logistics & warehouse AI telemetry brief (~850 tokens)',
    contextDoc: `GLOBAL RETAIL SUPPLY-CHAIN OPERATIONS REPORT — PEAK SEASON TELEMETRY
1. Regional Distribution Network: North America operates 14 automated regional fulfillment centers processing 1.8 million daily shipments. Each center runs real-time demand forecasting, autonomous picking optimization, and carrier routing copilots powered by shared enterprise LLMs.
2. Peak Traffic Challenge: During November–December peak events, warehouse managers query the same 40-page daily inventory manifests and carrier SLA schedules hundreds of times per hour. Without KV-cache persistence, every follow-up question forced the GPU cluster to re-read and recompute the entire manifest from scratch, spiking Time-To-First-Token (TTFT) above 1.2 seconds and creating user queues.
3. DDN Infinia KV Offload Impact:
   - Regional Manifest Caching: Once a facility's morning manifest is processed on GPU, its BFLOAT16 KV tensors are persisted to the facility's isolated Infinia S3 bucket.
   - Instant Follow-Up Queries: Subsequent supervisor questions about stockouts, cold-chain delays, or carrier rerouting reuse the cached KV prefix directly from Infinia, slashing TTFT by over 70% while freeing GPU HBM for higher user concurrency.
   - Zero-Downtime Regional Onboarding: Two new Midwest distribution centers were onboarded mid-shift via automated Infinia tenant provisioning without pausing live copilots at existing hubs.
4. Key Operational Findings:
   - Midwest Hub #4 reduced stockout escalation response time from 14 minutes to 3 minutes.
   - Carrier rerouting accuracy improved by 19% when copilots retained full 24-hour shift context.
   - Zero data cross-leakage occurred between regional franchise tenants.`,
    initialQuestion:
      'What were the main peak-season AI bottlenecks described in this report and how did KV-cache offloading solve them? Keep it to 3 concise bullets.',
    followUp1:
      'What specific operational improvements were recorded for Midwest Hub #4 and carrier rerouting?',
    followUp2:
      'How were the two new Midwest distribution centers onboarded without interrupting existing warehouses?',
  },
  {
    id: 'healthcare',
    title: 'Healthcare AI Governance Policy',
    subtitle: 'Clinical summarization isolation & S3 versioning policy (~850 tokens)',
    contextDoc: `ENTERPRISE HEALTHCARE CLINICAL AI GOVERNANCE & STORAGE POLICY (REV 2.5)
1. Purpose & Multi-Tenant Mandate: Hospital networks deploying clinical summarization and medical coding assistants must enforce strict tenant separation between hospital departments, research divisions, and regional clinics. Each clinical unit receives an isolated Infinia tenant namespace, dedicated S3 bucket, and scoped access credentials.
2. Performance & Clinician Experience: Physicians reviewing multi-page patient histories cannot wait several seconds for every follow-up question during rounds. By persisting long-context KV-cache tensors in DDN Infinia S3, clinicians can ask sequential questions about medications, lab trends, and discharge notes with near-instant Time-To-First-Token.
3. Auditability & Point-in-Time Recovery:
   - Native S3 Object Versioning is mandatory on all clinical configuration and prompt-template buckets. If a template or state file is accidentally overwritten, administrators must be able to inspect every historical version (v1, v2, v3) and promote a verified prior version back to LATEST within seconds.
   - Administrative maintenance (bucket provisioning, quota reviews, and tenant onboarding) must execute online without interrupting active clinical AI sessions.
4. Compliance Metrics:
   - Cross-Tenant Access Attempts: 100% denied (HTTP 403 / AccessDenied).
   - Configuration Rollback RTO: Under 5 seconds using native S3 version restore.
   - Continuous 24-Hour Stability: Zero inference errors under concurrent department load.`,
    initialQuestion:
      'Summarize the 3 core storage and governance mandates in this clinical AI policy in 3 short bullet points.',
    followUp1:
      'How does Section 3 handle accidental overwrites of clinical configuration or prompt-template files?',
    followUp2:
      'What are the compliance targets listed in Section 4 for cross-tenant access and rollback RTO?',
  },
];

interface RagSource {
  rank: number;
  chunk_id: string;
  s3_key: string;
  chunk_index: number;
  section_title: string;
  score_pct: number;
  word_count: number;
  approx_tokens: number;
  matched_terms: string[];
  snippet: string;
  text: string;
}

interface RagDocumentManifest {
  doc_id: string;
  filename: string;
  file_type: string;
  pages?: number | null;
  bucket: string;
  prefix: string;
  original_stored: boolean;
  original_bytes: number;
  extracted_chars: number;
  extracted_words: number;
  chunks_created: number;
  sections_detected: number;
  sections?: string[];
  avg_words_per_chunk: number;
  avg_tokens_per_chunk: number;
  total_chunk_tokens: number;
  chunk_storage_bytes: number;
  extract_ms: number;
  chunk_ms: number;
  upload_ms: number;
  total_index_ms: number;
  chunks_per_sec: number;
  strategy: string;
  suggested_questions?: string[];
  created_at: number;
  chunks_preview?: {
    chunk_id: string;
    s3_key: string;
    section_title: string;
    word_count: number;
    approx_tokens: number;
    boundary_reason: string;
    snippet: string;
  }[];
}

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  displayText: string;
  sourceQuestion?: string;
  sourceApiMessages?: { role: string; content: string }[];
  ttft_ms?: number;
  total_ms?: number;
  tokens_per_sec?: number;
  tokens_generated?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prefill_tokens_saved?: number;
  prefill_tokens_computed?: number;
  prefill_saved_pct?: number;
  cache_status?: 'kv_miss_prefill' | 'kv_hit_reuse';
  is_exact_repeat?: boolean;
  speedup_vs_cold?: number | null;
  background_load_running?: boolean;
  bucket?: string;
  rag_sources?: RagSource[];
  s3_retrieval_ms?: number;
  chunks_scanned?: number;
  top_k?: number;
}

const CUSTOM_RAG_SCENARIO_ID = 'custom-rag';
const CHAT_STORAGE_KEY = 'liveops_live_chat_v1';

function renderFormattedChatText(text: string): React.ReactNode {
  // Cleanly render **bold** spans while preserving line breaks & bullets
  const parts = (text || '').split(/(\*\*[^*\n]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-slate-900">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function loadSavedChat() {
  try {
    const raw = sessionStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

interface LiveChatPageProps {
  onNavigate?: (tab: 'runtime' | 'workloads' | 'explorer') => void;
}

export default function LiveChatPage({ onNavigate }: LiveChatPageProps) {
  const saved = useRef(loadSavedChat()).current;
  const [scenarioId, setScenarioId] = useState<string>(saved?.scenarioId || SCENARIOS[0].id);
  const [sessionSeed, setSessionSeed] = useState<number>(
    saved?.sessionSeed || Math.floor(Date.now() / 1000) % 10000
  );
  const [messages, setMessages] = useState<ChatMessage[]>(saved?.messages || []);
  const [apiHistory, setApiHistory] = useState<{ role: string; content: string }[]>(saved?.apiHistory || []);
  const [coldTtftMs, setColdTtftMs] = useState<number | null>(saved?.coldTtftMs ?? null);
  const [customInput, setCustomInput] = useState('');
  const [openBadgeInfoId, setOpenBadgeInfoId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [workloadState, setWorkloadState] = useState<any>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Semantic RAG Document Upload & Grounding state
  const [ragDocs, setRagDocs] = useState<RagDocumentManifest[]>([]);
  const [selectedDocId, setSelectedDocId] = useState<string>(saved?.selectedDocId || '');
  const [ragTopK, setRagTopK] = useState<number>(saved?.ragTopK || 3);
  const [ragUploading, setRagUploading] = useState(false);
  const [ragLoadingDocs, setRagLoadingDocs] = useState(false);
  const [showChunkInspector, setShowChunkInspector] = useState(false);
  const [expandedSourceKey, setExpandedSourceKey] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isRagMode = scenarioId === CUSTOM_RAG_SCENARIO_ID;
  const scenario = SCENARIOS.find((s) => s.id === scenarioId) || SCENARIOS[0];
  const activeRagDoc = ragDocs.find((d) => d.doc_id === selectedDocId) || null;

  const refreshRagDocs = async (preferredDocId?: string) => {
    setRagLoadingDocs(true);
    try {
      const res = await api.listRagDocuments();
      const list: RagDocumentManifest[] = res.documents || [];
      setRagDocs(list);
      if (preferredDocId && list.some((d) => d.doc_id === preferredDocId)) {
        setSelectedDocId(preferredDocId);
      } else if (list.length > 0 && !list.some((d) => d.doc_id === selectedDocId)) {
        setSelectedDocId(list[0].doc_id);
      } else if (list.length === 0) {
        setSelectedDocId('');
      }
    } catch {
      // ignore initial list failure if backend warming up
    } finally {
      setRagLoadingDocs(false);
    }
  };

  useEffect(() => {
    if (isRagMode) {
      refreshRagDocs();
    }
  }, [isRagMode]);

  // Persist chat session across tab switches so navigating to Runtime Dashboard never resets the chat
  useEffect(() => {
    try {
      sessionStorage.setItem(
        CHAT_STORAGE_KEY,
        JSON.stringify({ scenarioId, sessionSeed, messages, apiHistory, coldTtftMs, selectedDocId, ragTopK })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [scenarioId, sessionSeed, messages, apiHistory, coldTtftMs, selectedDocId, ragTopK]);

  useEffect(() => {
    const poll = async () => {
      try {
        setWorkloadState(await api.getWorkloads());
      } catch {
        // ignore
      }
    };
    poll();
    const id = setInterval(poll, 3000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, sending]);

  const resetConversation = (newScenarioId?: string) => {
    const nextScenario = newScenarioId || scenarioId;
    const nextSeed = Math.floor(Date.now() / 1000) % 10000;
    if (newScenarioId) setScenarioId(newScenarioId);
    setMessages([]);
    setApiHistory([]);
    setColdTtftMs(null);
    setError('');
    setSessionSeed(nextSeed);
    try {
      sessionStorage.setItem(
        CHAT_STORAGE_KEY,
        JSON.stringify({
          scenarioId: nextScenario,
          sessionSeed: nextSeed,
          messages: [],
          apiHistory: [],
          coldTtftMs: null,
          selectedDocId,
          ragTopK,
        })
      );
    } catch {
      // ignore
    }
  };

  const handleRagFileUpload = async (file: File | null) => {
    if (!file || ragUploading) return;
    setRagUploading(true);
    setError('');
    try {
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
          const result = String(reader.result || '');
          const commaIdx = result.indexOf(',');
          resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
        };
        reader.onerror = () => reject(new Error('Failed to read selected file.'));
        reader.readAsDataURL(file);
      });
      const manifest: RagDocumentManifest = await api.uploadRagDocument({
        filename: file.name,
        content_base64: base64,
        content_type: file.type || 'application/octet-stream',
      });
      setRagDocs((prev) => [manifest, ...prev.filter((d) => d.doc_id !== manifest.doc_id)]);
      setSelectedDocId(manifest.doc_id);
      setMessages([]);
      setApiHistory([]);
      setColdTtftMs(null);
      setShowChunkInspector(false);
    } catch (e: any) {
      setError(e.message || 'Failed to chunk and upload document to Infinia S3.');
    } finally {
      setRagUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleDeleteRagDoc = async (docId: string) => {
    try {
      await api.deleteRagDocument(docId);
      const remaining = ragDocs.filter((d) => d.doc_id !== docId);
      setRagDocs(remaining);
      if (selectedDocId === docId) {
        setSelectedDocId(remaining[0]?.doc_id || '');
        setMessages([]);
        setApiHistory([]);
        setColdTtftMs(null);
      }
    } catch (e: any) {
      setError(e.message || 'Failed to delete indexed document chunks.');
    }
  };

  const buildSystemMessage = () => ({
    role: 'system',
    content: `[Document Session #${sessionSeed} — ${scenario.title}]\nYou are a concise, helpful enterprise AI assistant running on ${shortModelName} backed by DDN Infinia KV-cache storage. If the user asks about the reference document below, answer accurately from it; if the user asks any general knowledge or open-ended question unrelated to the document, answer directly and concisely from your own knowledge without refusing.\n\n${scenario.contextDoc}`,
  });

  const sendPrompt = async (
    questionText: string,
    opts?: {
      isRepeatExact?: boolean;
      forceFollowUp?: boolean;
      exactApiMessages?: { role: string; content: string }[];
      compareAgainstTtftMs?: number | null;
    }
  ) => {
    const q = questionText.trim();
    if (!q || sending) return;
    if (isRagMode && !activeRagDoc) {
      setError('Upload or select a semantically chunked document first to ask a grounded RAG question.');
      return;
    }
    setSending(true);
    setError('');

    const isRepeat = Boolean(opts?.isRepeatExact);
    const hasPriorTurn = apiHistory.length > 0;
    const isReuseExpected = isRepeat || Boolean(opts?.forceFollowUp) || hasPriorTurn;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      displayText: isRepeat ? `[Re-run Same Question] ${q}` : q,
    };
    setMessages((prev) => [...prev, userMsg]);
    setCustomInput('');

    // Only compute apples-to-apples TTFT speedup multiplier on an EXACT re-run of the same question
    const baselineTtft = isRepeat
      ? opts?.compareAgainstTtftMs !== undefined
        ? opts.compareAgainstTtftMs
        : coldTtftMs
      : null;

    const prevAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    const prevPromptTokens = prevAssistant?.prompt_tokens ?? null;

    try {
      if (isRagMode && activeRagDoc) {
        const res = await api.queryRagDocument({
          doc_id: activeRagDoc.doc_id,
          question: q,
          top_k: ragTopK,
          history: isRepeat ? [] : apiHistory,
          max_tokens: 450,
          is_repeat_or_followup: isRepeat,
          cold_ttft_ms: baselineTtft,
          previous_prompt_tokens: isRepeat ? prevPromptTokens : null,
          exact_messages: isRepeat ? opts?.exactApiMessages : undefined,
        });

        if (!isRepeat && coldTtftMs === null && res.ttft_ms > 0) {
          setColdTtftMs(res.ttft_ms);
        }
        if (!isRepeat) {
          setApiHistory((prev) => [...prev, { role: 'user', content: q }, { role: 'assistant', content: res.reply }]);
        }

        const botMsg: ChatMessage = {
          id: `a-${Date.now()}`,
          role: 'assistant',
          displayText: res.reply || '(No text returned)',
          sourceQuestion: q,
          sourceApiMessages: res.used_messages,
          ttft_ms: res.ttft_ms,
          total_ms: res.total_ms,
          tokens_per_sec: res.tokens_per_sec,
          tokens_generated: res.tokens_generated,
          prompt_tokens: res.prompt_tokens,
          completion_tokens: res.completion_tokens,
          total_tokens: res.total_tokens,
          prefill_tokens_saved: res.prefill_tokens_saved,
          prefill_tokens_computed: res.prefill_tokens_computed,
          prefill_saved_pct: res.prefill_saved_pct,
          cache_status: res.cache_status,
          is_exact_repeat: isRepeat,
          speedup_vs_cold: isRepeat ? res.speedup_vs_cold : null,
          background_load_running: res.background_load_running,
          bucket: res.bucket,
          rag_sources: res.rag_sources || [],
          s3_retrieval_ms: res.s3_retrieval_ms,
          chunks_scanned: res.chunks_scanned,
          top_k: res.top_k,
        };
        setMessages((prev) => [...prev, botMsg]);
        return;
      }

      // Standard 3 Guided Scenarios flow (100% preserved as-is)
      const nextApiMessages =
        isRepeat && opts?.exactApiMessages
          ? opts.exactApiMessages
          : isRepeat
          ? [buildSystemMessage(), { role: 'user', content: q }]
          : hasPriorTurn
          ? [...apiHistory, { role: 'user', content: q }]
          : [buildSystemMessage(), { role: 'user', content: q }];

      const res = await api.sendLiveChat({
        messages: nextApiMessages,
        tenant_key: 'tenant_a',
        max_tokens: 200,
        is_repeat_or_followup: isReuseExpected,
        cold_ttft_ms: baselineTtft,
        previous_prompt_tokens: isReuseExpected ? prevPromptTokens : null,
        scenario_title: scenario.title,
      });

      if (!isReuseExpected && res.ttft_ms > 0) {
        setColdTtftMs(res.ttft_ms);
      }

      if (!isRepeat) {
        setApiHistory([...nextApiMessages, { role: 'assistant', content: res.reply }]);
      }

      const botMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        displayText: res.reply || '(No text returned)',
        sourceQuestion: q,
        sourceApiMessages: nextApiMessages,
        ttft_ms: res.ttft_ms,
        total_ms: res.total_ms,
        tokens_per_sec: res.tokens_per_sec,
        tokens_generated: res.tokens_generated,
        prompt_tokens: res.prompt_tokens,
        completion_tokens: res.completion_tokens,
        total_tokens: res.total_tokens,
        prefill_tokens_saved: res.prefill_tokens_saved,
        prefill_tokens_computed: res.prefill_tokens_computed,
        prefill_saved_pct: res.prefill_saved_pct,
        cache_status: res.cache_status,
        is_exact_repeat: isRepeat,
        speedup_vs_cold: isRepeat ? res.speedup_vs_cold : null,
        background_load_running: res.background_load_running,
        bucket: res.bucket,
      };
      setMessages((prev) => [...prev, botMsg]);
    } catch (e: any) {
      setError(e.message || 'Failed to get response from vLLM.');
    } finally {
      setSending(false);
    }
  };

  const vllmRunning = workloadState?.vllm?.tenant_a?.status === 'running';
  const activeModelName = workloadState?.vllm?.tenant_a?.model || 'meta-llama/Llama-3.1-8B-Instruct';
  const shortModelName = activeModelName.includes('/') ? activeModelName.split('/').pop() : activeModelName;
  const tenantARunning = Boolean(workloadState?.workers?.tenant_a?.running);
  const hasStarted = messages.length > 0;
  const assistantMsgs = messages.filter((m) => m.role === 'assistant');
  const lastAssistantMsg = assistantMsgs[assistantMsgs.length - 1];
  const sessionTotalTokens = assistantMsgs.reduce((acc, m) => acc + (m.total_tokens || 0), 0);
  const sessionPromptTokens = assistantMsgs.reduce((acc, m) => acc + (m.prompt_tokens || 0), 0);
  const sessionPrefillSaved = assistantMsgs.reduce((acc, m) => acc + (m.prefill_tokens_saved || 0), 0);
  const sessionSavedPct =
    sessionPromptTokens > 0 ? Math.round((sessionPrefillSaved / sessionPromptTokens) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 text-white shadow-sm">
            <MessageSquare className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Live AI Chat</h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  vllmRunning
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-800'
                }`}
              >
                <span className={`h-1.5 w-1.5 rounded-full ${vllmRunning ? 'bg-emerald-500' : 'bg-amber-500'}`} />
                {vllmRunning ? `${shortModelName} (:11010) ONLINE` : 'vLLM (:11010) STOPPED'}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  tenantARunning
                    ? 'border-blue-200 bg-blue-50 text-blue-700'
                    : 'border-slate-200 bg-slate-100 text-slate-600'
                }`}
              >
                <Cpu className="h-3 w-3" />
                Tenant A Background Load: {tenantARunning ? 'RUNNING' : 'IDLE'}
              </span>
            </div>
            <p className="text-sm text-slate-500">
              Chat directly with live {shortModelName} while Tenant A runs in the background — prove real KV-cache reuse and zero latency dip.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {onNavigate && (
            <button
              onClick={() => onNavigate('runtime')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-700 hover:bg-blue-100 transition"
            >
              <Activity className="h-3.5 w-3.5" /> View CHAT Markers on Dashboard
            </button>
          )}
          <button
            onClick={() => resetConversation()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 transition"
          >
            <RotateCcw className="h-3.5 w-3.5" /> New Session
          </button>
        </div>
      </div>

      {/* Scenario Selector + One-Click Guided Buttons (No Typing Mistakes) */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-2xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <Sparkles className="h-3.5 w-3.5 text-blue-600" />
            <span>1-Click Guided Demo Scenarios · OR Type General Query</span>
          </div>
          <span className="font-mono text-[11px] text-slate-400">
            {isRagMode
              ? `Semantic RAG · Chunks Bucket: liveops-rag-chunks (Raw Doc Not Stored)`
              : `Active Doc Session #${sessionSeed} · Bucket: liveops-kv-a`}
          </span>
        </div>

        {/* Scenario Tabs */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {SCENARIOS.map((sc) => {
            const active = sc.id === scenarioId;
            return (
              <button
                key={sc.id}
                disabled={sending || ragUploading}
                onClick={() => resetConversation(sc.id)}
                className={`rounded-lg border p-3 text-left transition ${
                  active
                    ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                    : 'border-slate-200 bg-slate-50/50 hover:bg-slate-50'
                }`}
              >
                <div className={`text-xs font-semibold ${active ? 'text-blue-800' : 'text-slate-800'}`}>
                  {sc.title}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">{sc.subtitle}</div>
              </button>
            );
          })}

          {/* 4th Card: Upload Your Own Document → Semantic Chunking in Infinia S3 */}
          <button
            disabled={sending || ragUploading}
            onClick={() => resetConversation(CUSTOM_RAG_SCENARIO_ID)}
            className={`rounded-lg border p-3 text-left transition ${
              isRagMode
                ? 'border-blue-500 bg-blue-50/70 ring-1 ring-blue-500/30'
                : 'border-dashed border-blue-300 bg-blue-50/25 hover:bg-blue-50/60'
            }`}
          >
            <div className={`flex items-center gap-1.5 text-xs font-semibold ${isRagMode ? 'text-blue-800' : 'text-blue-700'}`}>
              <Upload className="h-3.5 w-3.5" />
              Upload Your Doc (Infinia RAG)
            </div>
            <div className="mt-0.5 text-[11px] text-slate-500">
              Semantic chunks only in Infinia S3 · Top-K grounded chat
            </div>
          </button>
        </div>

        {/* Conditional Action Row: Standard 3 Scenarios (untouched) OR Semantic RAG Indexing Panel */}
        {!isRagMode ? (
          <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <button
              disabled={sending || !vllmRunning}
              onClick={() => sendPrompt(scenario.initialQuestion)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-40 transition"
            >
              <Zap className="h-3.5 w-3.5" />
              1. Ask Initial Question (Cold Prefill)
            </button>

            <button
              disabled={sending || !vllmRunning || !hasStarted}
              onClick={() => sendPrompt(scenario.followUp1, { forceFollowUp: true })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40 transition"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              2. Follow-Up #1 (Reuse Cached KV)
            </button>

            <button
              disabled={sending || !vllmRunning || !hasStarted}
              onClick={() => sendPrompt(scenario.followUp2, { forceFollowUp: true })}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40 transition"
            >
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
              3. Follow-Up #2 (Reuse Cached KV)
            </button>

            <button
              disabled={sending || !vllmRunning || !lastAssistantMsg}
              onClick={() =>
                sendPrompt(lastAssistantMsg?.sourceQuestion || scenario.initialQuestion, {
                  isRepeatExact: true,
                  exactApiMessages: lastAssistantMsg?.sourceApiMessages,
                  compareAgainstTtftMs: lastAssistantMsg?.ttft_ms ?? coldTtftMs,
                })
              }
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40 transition"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-run Last Question (Test KV Hit)
            </button>
          </div>
        ) : (
          <div className="space-y-3 border-t border-slate-100 pt-3">
            {/* Upload Bar + Indexed Document Selector + Top-K Control */}
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.docx,.txt,.md,.csv,.json,.log,.yaml,.yml"
                className="hidden"
                onChange={(e) => handleRagFileUpload(e.target.files?.[0] || null)}
              />
              <button
                type="button"
                disabled={ragUploading || sending}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-50 transition"
              >
                <Upload className={`h-3.5 w-3.5 ${ragUploading ? 'animate-bounce' : ''}`} />
                {ragUploading ? 'Chunking & Uploading to Infinia...' : 'Upload Document (.pdf, .docx, .txt, .md)'}
              </button>

              {ragDocs.length > 0 && (
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedDocId}
                    disabled={ragUploading || sending}
                    onChange={(e) => {
                      setSelectedDocId(e.target.value);
                      setMessages([]);
                      setApiHistory([]);
                      setColdTtftMs(null);
                    }}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none"
                  >
                    {ragDocs.map((d) => (
                      <option key={d.doc_id} value={d.doc_id}>
                        {d.filename} ({d.chunks_created} chunks · {d.total_index_ms} ms)
                      </option>
                    ))}
                  </select>
                  {activeRagDoc && (
                    <button
                      type="button"
                      title="Delete indexed chunks from Infinia S3"
                      onClick={() => handleDeleteRagDoc(activeRagDoc.doc_id)}
                      className="rounded-lg border border-slate-200 bg-white p-2 text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 transition"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )}

              {/* Top-K Grounding Selector */}
              <div className="ml-auto flex items-center gap-1.5 text-xs">
                <span className="font-medium text-slate-500">Grounded Retrieval:</span>
                {[2, 3].map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setRagTopK(k)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                      ragTopK === k
                        ? 'bg-blue-600 text-white shadow-2xs'
                        : 'border border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    Top-{k} Chunks
                  </button>
                ))}
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('explorer')}
                    className="ml-1 inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-50 transition"
                    title="Inspect stored semantic chunk JSON objects & ddn:* tags in Infinia Explorer"
                  >
                    <Database className="h-3 w-3 text-blue-600" /> Explorer
                  </button>
                )}
              </div>
            </div>

            {/* Live Indexing / Chunking / Upload Numbers Card */}
            {activeRagDoc ? (
              <div className="rounded-xl border border-blue-100 bg-gradient-to-r from-blue-50/70 via-slate-50/70 to-emerald-50/50 p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs">
                    <FileText className="h-4 w-4 text-blue-600" />
                    <span className="font-semibold text-slate-900">{activeRagDoc.filename}</span>
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
                      Chunks Only in Infinia S3 · Raw Doc Not Stored
                    </span>
                    <span className="rounded-full border border-blue-200 bg-white px-2 py-0.5 font-mono text-[10px] text-blue-700">
                      {activeRagDoc.bucket}/{activeRagDoc.prefix}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowChunkInspector((v) => !v)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700 hover:text-blue-900"
                  >
                    <Layers className="h-3 w-3" />
                    {showChunkInspector ? 'Hide' : 'Inspect'} {activeRagDoc.chunks_created} Semantic Chunks
                    {showChunkInspector ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                </div>

                {/* 5 Clean Indexing / Chunking / Upload KPI Tiles */}
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                  <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Semantic Chunks</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-slate-900">
                      {activeRagDoc.chunks_created}
                      <span className="ml-1 text-[10px] font-normal text-slate-500">
                        ({activeRagDoc.sections_detected} sec)
                      </span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Avg Chunk Size</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-slate-900">
                      {activeRagDoc.avg_words_per_chunk}w
                      <span className="ml-1 text-[10px] font-normal text-slate-500">
                        ~{activeRagDoc.avg_tokens_per_chunk} tok
                      </span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Extract + Chunk</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-slate-900">
                      {(activeRagDoc.extract_ms + activeRagDoc.chunk_ms).toFixed(1)} ms
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Infinia S3 Upload</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-blue-700">
                      {activeRagDoc.upload_ms} ms
                      <span className="ml-1 text-[10px] font-normal text-slate-500">
                        ({activeRagDoc.chunks_per_sec}/s)
                      </span>
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2">
                    <div className="text-[10px] font-medium uppercase tracking-wide text-slate-400">Total Indexing</div>
                    <div className="mt-0.5 font-mono text-sm font-bold text-emerald-700">
                      {activeRagDoc.total_index_ms} ms
                      <span className="ml-1 text-[10px] font-normal text-slate-500">
                        ({(activeRagDoc.chunk_storage_bytes / 1024).toFixed(1)} KB)
                      </span>
                    </div>
                  </div>
                </div>

                {/* Collapsible Semantic Chunk Preview List */}
                {showChunkInspector && activeRagDoc.chunks_preview && activeRagDoc.chunks_preview.length > 0 && (
                  <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                    {activeRagDoc.chunks_preview.map((ch) => (
                      <div key={ch.chunk_id} className="px-3 py-2 text-[11px] space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-blue-700">{ch.chunk_id}</span>
                          <span className="font-semibold text-slate-800">{ch.section_title}</span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                            {ch.word_count}w · ~{ch.approx_tokens} tok · {ch.boundary_reason}
                          </span>
                          <span className="ml-auto font-mono text-[10px] text-slate-400">{ch.s3_key}</span>
                        </div>
                        <p className="text-slate-600 line-clamp-2">{ch.snippet}</p>
                      </div>
                    ))}
                  </div>
                )}

                {/* Auto-Generated 1-Click Starter Questions for the Uploaded Doc */}
                {activeRagDoc.suggested_questions && activeRagDoc.suggested_questions.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                    <span className="text-[11px] font-semibold text-slate-500">Try asking:</span>
                    {activeRagDoc.suggested_questions.map((sq, idx) => (
                      <button
                        key={idx}
                        type="button"
                        disabled={sending || !vllmRunning}
                        onClick={() => sendPrompt(sq)}
                        className="rounded-lg border border-blue-200 bg-white px-2.5 py-1 text-[11px] font-medium text-blue-700 hover:bg-blue-50 disabled:opacity-40 transition text-left"
                      >
                        {sq}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50/70 px-4 py-3 text-xs text-slate-500">
                {ragLoadingDocs
                  ? 'Checking Infinia S3 bucket liveops-rag-chunks for indexed documents...'
                  : 'Upload any PDF, DOCX, TXT, or Markdown file above. It will be split into intelligent semantic chunks and stored as JSON chunk objects inside Infinia S3 (liveops-rag-chunks) without storing the raw document.'}
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-sm text-rose-700">{error}</div>
      )}

      {/* Live Chat Window */}
      <div className="rounded-xl border border-slate-200/80 bg-white shadow-2xs flex flex-col overflow-hidden">
        {sessionTotalTokens > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-blue-50/60 px-4 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold text-slate-700">
                Session Tokens Processed:{' '}
                <strong className="font-mono text-slate-900">{sessionTotalTokens.toLocaleString()} tok</strong>
              </span>
              <span className="text-slate-300">|</span>
              <span className="font-semibold text-emerald-700">
                Prefill Tokens Skipped via Infinia KV:{' '}
                <strong className="font-mono text-emerald-800">
                  {sessionPrefillSaved.toLocaleString()} / {sessionPromptTokens.toLocaleString()} tok ({sessionSavedPct}% saved)
                </strong>
              </span>
            </div>
            <span className="text-[11px] text-slate-500">
              {assistantMsgs.length} {assistantMsgs.length === 1 ? 'reply' : 'replies'}
            </span>
          </div>
        )}
        <div className="min-h-[340px] max-h-[480px] overflow-y-auto p-5 space-y-4 bg-slate-50/40">
          {messages.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center space-y-2">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-50 border border-blue-100 text-blue-600">
                <Bot className="h-6 w-6" />
              </div>
              <p className="text-sm font-semibold text-slate-800">
                Ready to query live {shortModelName} on DDN Infinia
              </p>
              <p className="max-w-lg text-xs text-slate-500">
                {isRagMode ? (
                  <>
                    Upload a document above to split it into <strong>semantic chunks stored in Infinia S3</strong> (original file not stored), then ask any question below to see <strong>Top-{ragTopK} grounded chunks</strong> retrieved live from Infinia.
                  </>
                ) : (
                  <>
                    Click <strong>"1. Ask Initial Question (Cold Prefill)"</strong> above to process the enterprise document and offload its KV blocks to Infinia, then click <strong>Follow-Up #1</strong> or <strong>Re-run Same Question</strong> to see real KV-cache reuse — or type any custom question below.
                  </>
                )}
              </p>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`flex gap-3 ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                {m.role === 'assistant' && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white mt-0.5">
                    <Bot className="h-4 w-4" />
                  </div>
                )}
                <div
                  className={`max-w-[82%] rounded-xl px-4 py-3 text-sm ${
                    m.role === 'user'
                      ? 'bg-blue-600 text-white shadow-2xs'
                      : 'bg-white border border-slate-200 text-slate-800 shadow-2xs space-y-2.5'
                  }`}
                >
                  <div className="whitespace-pre-wrap leading-relaxed">
                    {m.role === 'assistant' ? renderFormattedChatText(m.displayText) : m.displayText}
                  </div>

                  {/* Top-K Grounded Semantic Chunks Retrieved Live from Infinia S3 */}
                  {m.role === 'assistant' && m.rag_sources && m.rag_sources.length > 0 && (
                    <div className="rounded-lg border border-blue-200/80 bg-blue-50/40 p-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <div className="flex items-center gap-1.5 font-semibold text-blue-900">
                          <Layers className="h-3.5 w-3.5 text-blue-600" />
                          <span>
                            Grounded in Top-{m.rag_sources.length} Semantic Chunks from Infinia S3
                          </span>
                        </div>
                        <span className="font-mono text-[10px] text-blue-700">
                          {m.bucket || 'liveops-rag-chunks'} · {m.chunks_scanned} chunks scanned ·{' '}
                          <strong>{m.s3_retrieval_ms} ms</strong> S3 read
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-1.5">
                        {m.rag_sources.map((src) => {
                          const expandId = `${m.id}-${src.chunk_id}`;
                          const isOpen = expandedSourceKey === expandId;
                          return (
                            <div
                              key={src.chunk_id}
                              className="rounded-md border border-slate-200/90 bg-white px-2.5 py-2 text-[11px] space-y-1"
                            >
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="inline-flex items-center rounded bg-blue-600 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                                  #{src.rank}
                                </span>
                                <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700">
                                  {src.score_pct}% match
                                </span>
                                <span className="font-semibold text-slate-800">{src.section_title}</span>
                                <span className="font-mono text-[10px] text-slate-400">
                                  {src.s3_key} · {src.word_count}w
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setExpandedSourceKey(isOpen ? null : expandId)}
                                  className="ml-auto inline-flex items-center gap-0.5 text-[10px] font-semibold text-blue-600 hover:text-blue-800"
                                >
                                  {isOpen ? 'Less' : 'Full chunk'}
                                  {isOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                </button>
                              </div>
                              <p className="text-slate-600 leading-relaxed whitespace-pre-wrap">
                                {isOpen ? src.text : src.snippet}
                              </p>
                              {src.matched_terms && src.matched_terms.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                  <span className="text-[10px] text-slate-400">Matched:</span>
                                  {src.matched_terms.map((term) => (
                                    <span
                                      key={term}
                                      className="rounded bg-blue-50 border border-blue-100 px-1.5 py-0.2 font-mono text-[10px] text-blue-700"
                                    >
                                      {term}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Real Per-Message Telemetry Strip */}
                  {m.role === 'assistant' && (
                    <div className="space-y-2 border-t border-slate-100 pt-2">
                    <div className="flex flex-wrap items-center gap-2 text-[11px]">
                      {m.cache_status === 'kv_hit_reuse' ? (
                        <button
                          type="button"
                          onClick={() => setOpenBadgeInfoId((prev) => (prev === m.id ? null : m.id))}
                          title="Click to see how KV Prefix / Cache Reuse works"
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-semibold text-emerald-700 hover:bg-emerald-100 transition cursor-pointer"
                        >
                          <CheckCircle2 className="h-3 w-3" />
                          {m.is_exact_repeat ? 'KV CACHE HIT · Reused from Infinia' : 'KV PREFIX HIT · Context Reused'}
                          <Info className="h-3 w-3 ml-0.5 text-emerald-600/80" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setOpenBadgeInfoId((prev) => (prev === m.id ? null : m.id))}
                          title="Click to see what Prefill Compute & KV Offload means"
                          className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 font-semibold text-amber-800 hover:bg-amber-100 transition cursor-pointer"
                        >
                          <Zap className="h-3 w-3" />
                          PREFILL COMPUTE · Offloaded to Infinia
                          <Info className="h-3 w-3 ml-0.5 text-amber-700/80" />
                        </button>
                      )}

                      <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono font-semibold text-slate-800">
                        TTFT: {m.ttft_ms} ms
                      </span>

                      {m.is_exact_repeat && m.speedup_vs_cold && m.speedup_vs_cold > 1.05 && (
                        <span className="rounded-md bg-emerald-100 px-2 py-0.5 font-mono font-bold text-emerald-800">
                          {m.speedup_vs_cold}× faster vs cold
                        </span>
                      )}

                      {(m.total_tokens || 0) > 0 && (
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono font-semibold ${
                            (m.prefill_tokens_saved || 0) > 0
                              ? 'bg-blue-50 border border-blue-200 text-blue-800'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {(m.prefill_tokens_saved || 0) > 0
                            ? `${m.prefill_tokens_saved} / ${m.prompt_tokens} prompt tok KV-reused (${m.prefill_saved_pct}%) · ${m.prefill_tokens_computed} computed · ${m.completion_tokens} out · ${m.total_tokens} total`
                            : `${m.prompt_tokens} prompt tok computed · ${m.completion_tokens} out · ${m.total_tokens} total`}
                        </span>
                      )}

                      <span className="font-mono text-slate-500">
                        {m.tokens_per_sec} tok/s · {m.total_ms} ms total
                      </span>

                      {m.sourceQuestion && (
                        <button
                          type="button"
                          disabled={sending || !vllmRunning}
                          onClick={() =>
                            sendPrompt(m.sourceQuestion!, {
                              isRepeatExact: true,
                              exactApiMessages: m.sourceApiMessages,
                              compareAgainstTtftMs: m.ttft_ms ?? coldTtftMs,
                            })
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-semibold text-indigo-700 hover:bg-indigo-100 disabled:opacity-40 transition"
                          title="Re-run this exact question to prove KV Cache Hit & TTFT speedup"
                        >
                          <RefreshCw className="h-3 w-3" /> Re-run This Question
                        </button>
                      )}

                      <span className="ml-auto inline-flex items-center gap-1 text-rose-600 font-medium">
                        <Activity className="h-3 w-3" /> CHAT marker stamped
                      </span>
                    </div>

                    {openBadgeInfoId === m.id && (
                      <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-[11px] leading-relaxed text-slate-700 space-y-1">
                        {m.cache_status !== 'kv_hit_reuse' ? (
                          <p>
                            <strong className="text-amber-800">PREFILL COMPUTE · Offloaded to Infinia:</strong> First time this document session prefix is processed. The GPU computes full attention KV tensors for all prompt tokens, and <strong>LMCache</strong> persists full 256-token <span className="font-mono">BFLOAT16</span> KV blocks into <strong>Tier 3 DDN Infinia S3</strong> (<span className="font-mono">liveops-kv-a</span>) so future turns, evicted sessions, or restarted GPUs can reuse them.
                          </p>
                        ) : m.is_exact_repeat ? (
                          <>
                            <p>
                              <strong className="text-emerald-800">KV CACHE HIT · Reused from Infinia:</strong> Exact same prompt re-run — every full 256-token prefix chunk matched cached KV tensors, skipping redundant GPU prefill for an apples-to-apples Cold vs. Cached TTFT comparison.
                            </p>
                            <p className="text-slate-600">
                              <strong className="text-slate-800">3-Tier KV Hierarchy:</strong> Immediate repeats on the same GPU are served from the hottest tier first (<strong>Tier 1 GPU HBM / Tier 2 CPU RAM</strong>). Once local memory evicts older sessions, across multiple GPU nodes, or after a vLLM kill/restart (Step 13), LMCache fetches the durable KV blocks directly from <strong>Tier 3 DDN Infinia S3</strong> via <span className="font-mono">S3 GET</span>.
                            </p>
                          </>
                        ) : (
                          <>
                            <p>
                              <strong className="text-emerald-800">KV PREFIX HIT · Context Reused:</strong> Even though your follow-up question is new, decoder-only LLMs use <em>causal (left-to-right) attention</em> — so the leading document + prior conversation prefix produces bit-for-bit identical KV tensors. <strong>vLLM + LMCache</strong> reuses those cached prefix chunks and only computes GPU prefill for the newly appended tokens.
                            </p>
                            <p className="text-slate-600">
                              <strong className="text-slate-800">3-Tier KV Hierarchy:</strong> Immediate follow-ups on the same GPU hit <strong>Tier 1 GPU HBM / Tier 2 CPU RAM</strong> first, while <strong>Tier 3 DDN Infinia S3</strong> holds the durable shared KV copy for evicted sessions, multi-node serving, and GPU restart recovery.
                            </p>
                          </>
                        )}
                      </div>
                    )}
                    </div>
                  )}
                </div>
                {m.role === 'user' && (
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-slate-700 mt-0.5">
                    <User className="h-4 w-4" />
                  </div>
                )}
              </div>
            ))
          )}

          {sending && (
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Bot className="h-4 w-4 animate-pulse" />
              </div>
              <div className="rounded-xl border border-blue-200 bg-blue-50/70 px-4 py-2.5 text-xs font-medium text-blue-700 animate-pulse">
                {shortModelName} is generating a live response on GPU (:11010)...
              </div>
            </div>
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Free-Text Input Bar */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendPrompt(customInput);
          }}
          className="flex items-center gap-2 border-t border-slate-200 bg-white p-3.5"
        >
          <input
            type="text"
            value={customInput}
            disabled={sending || !vllmRunning}
            onChange={(e) => setCustomInput(e.target.value)}
            placeholder={
              !vllmRunning
                ? 'Start the vLLM Server (:11010) on Inference Workloads to enable live chat...'
                : isRagMode
                ? activeRagDoc
                  ? `Ask a grounded question about "${activeRagDoc.filename}" (retrieves Top-${ragTopK} chunks from Infinia S3)...`
                  : 'Upload or select a document above to start Top-K grounded RAG chat...'
                : 'Or type any live question from the audience and press Enter...'
            }
            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none disabled:opacity-50"
          />
          <button
            type="submit"
            disabled={sending || !vllmRunning || !customInput.trim()}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-40 transition"
          >
            <Send className="h-4 w-4" /> Ask Live
          </button>
        </form>
      </div>
    </div>
  );
}
