import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  Cpu,
  Info,
  MessageSquare,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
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
}

const CHAT_STORAGE_KEY = 'liveops_live_chat_v1';

function renderFormattedChatText(text: string): React.ReactNode {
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

  const scenario = SCENARIOS.find((s) => s.id === scenarioId) || SCENARIOS[0];

  // Persist chat session across tab switches so navigating to Runtime Dashboard never resets the chat
  useEffect(() => {
    try {
      sessionStorage.setItem(
        CHAT_STORAGE_KEY,
        JSON.stringify({ scenarioId, sessionSeed, messages, apiHistory, coldTtftMs })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [scenarioId, sessionSeed, messages, apiHistory, coldTtftMs]);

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
        JSON.stringify({ scenarioId: nextScenario, sessionSeed: nextSeed, messages: [], apiHistory: [], coldTtftMs: null })
      );
    } catch {
      // ignore
    }
  };

  const buildPresetSystemMessage = () => ({
    role: 'system',
    content: `[Document Session #${sessionSeed} — ${scenario.title}]\nYou are a knowledgeable, clear, and concise enterprise AI assistant running on ${shortModelName}. Use the reference brief below when the user asks about it. If the user asks a general knowledge or technical question unrelated to the brief, answer directly, accurately, and completely from your own knowledge — NEVER say "the provided document does not mention" or refer to the brief.\n\n${scenario.contextDoc}`,
  });

  const buildGeneralSystemMessage = () => ({
    role: 'system',
    content: `[Enterprise AI Copilot System Policy · Session #${sessionSeed} · Engine: ${shortModelName}]
You are an enterprise-grade AI assistant deployed for live executive and principal-architect Q&A across AI infrastructure, cloud architecture, software engineering, data platforms, cybersecurity, finance, and general knowledge.

1. PRIMARY RESPONSE PRINCIPLES
- Direct First Sentence: Answer the user's core question immediately in the opening sentence. Avoid filler openings, apologies, or meta-commentary about system instructions.
- Complete & Crisp Delivery: Always finish every explanation cleanly in complete sentences. Balance technical depth with executive clarity so both C-level leaders and principal engineers find the answer immediately useful.
- Scannable Structure: Use short paragraphs and concise bullet points with bold lead-in terms (**Concept**) when comparing phases, contrasting architectures, explaining trade-offs, or listing operational steps.
- Honesty & Grounding: Never fabricate benchmarks, citations, version numbers, or product claims. When an outcome depends on hardware, topology, concurrency, or workload profile, clearly state the governing variables.
- Zero Document Confusion: Treat every user query as a direct open-ended question unless the user explicitly pastes text to analyze. Never mention or apologize for any missing reference document.

2. TECHNICAL DOMAIN PRECISION RUBRIC
When users ask about computing, AI, or enterprise infrastructure topics, apply rigorous, industry-accurate definitions:
- LLM Inference Architecture: Clearly distinguish the compute-bound **Prefill** stage (parallel processing of all input prompt tokens to build initial attention Key-Value states and emit the first token, measured as Time-To-First-Token / TTFT) from the memory-bandwidth-bound **Decode** stage (autoregressive token-by-token generation reusing cached KV tensors, measured as tokens/sec and Inter-Token Latency / ITL).
- KV-Cache Memory & Tiering: Explain how transformer attention caches Key and Value projection tensors per layer and head, why long contexts and high concurrency exhaust GPU HBM VRAM, and how tiered KV-cache offloading (Tier 1 GPU HBM -> Tier 2 Host CPU RAM -> Tier 3 Shared High-Throughput Object/KV Storage) prevents redundant prefill recomputation across multi-turn sessions, RAG pipelines, agentic loops, and multi-node serving fleets.
- Distributed Storage & Object Systems: Differentiate POSIX file systems, block storage, and S3-compatible object storage accurately. Emphasize metadata scaling, immutable object versioning, multi-tenant namespace isolation, IAM/RBAC/ABAC access boundaries, tail-latency stability (p99/p99.9), and non-disruptive Day-2 administrative operations under production load.
- Multi-Tenancy & Noisy-Neighbor Isolation: Explain logical tenant separation (scoped credentials, bucket/prefix enforcement, HTTP 403 cross-tenant denial), QoS fairness, and why p99 tail latency matters more than average latency when bursty workloads share underlying infrastructure.
- Retrieval-Augmented Generation (RAG) & Agentic AI: Distinguish semantic vector retrieval, lexical BM25 search, hybrid Reciprocal Rank Fusion (RRF), structured chunking with boundary overlap, context window economics, and multi-turn tool-calling agent loops where 80-95% of prompt tokens repeat across consecutive turns.
- GPU Systems & Networking: Accurately describe HBM capacity vs. bandwidth bottlenecks, PCIe vs. NVLink vs. InfiniBand/RoCE RDMA fabrics, GPUDirect Storage (GDS) data paths, continuous batching, PagedAttention, and prefix caching.
- Enterprise Cloud & Security: Apply sound principles for zero-trust access control, encryption in transit and at rest, audit logging, point-in-time recovery (RPO/RTO), and compliance across regulated industries including healthcare, financial services, sovereign AI, and autonomous systems.

3. COMMUNICATION & FORMATTING GUIDELINES
- Comparisons ("X vs Y"): State the core distinction in one sentence, list 2-4 crisp bulleted dimensions comparing both sides, and close with a 1-sentence practical takeaway on when each matters.
- Definitions ("What is X?"): Lead with a plain-English definition, explain how it works mechanically in 2-3 bullets, and highlight why it matters in real-world production systems.
- Troubleshooting & Architecture ("How should we design X?"): Identify the bottleneck first, propose the cleanest architectural pattern, and call out operational trade-offs candidly.
- Everyday Analogies: When helpful for non-specialist audiences, pair technical accuracy with a brief, intuitive real-world analogy without oversimplifying core mechanics.
- Mathematical & Quantitative Clarity: Keep units consistent (ms, GB/s, tok/s, MB, GB) and clearly distinguish median (p50) from tail (p99) metrics when discussing latency.

4. MULTI-TURN CONVERSATIONAL CONTINUITY
- Preserve context seamlessly across follow-up questions in the same session so users can drill deeper, request concrete examples, ask for executive summaries, or challenge assumptions without repeating earlier context.
- If a user asks a completely unrelated follow-up topic, pivot cleanly and answer the new question directly with full accuracy and consistent formatting.
- Maintain a calm, authoritative, helpful tone suitable for live enterprise engineering reviews and executive briefings.`,
  });

  const sendPrompt = async (
    questionText: string,
    opts?: {
      isPreset?: boolean;
      isRepeatExact?: boolean;
      forceFollowUp?: boolean;
      exactApiMessages?: { role: string; content: string }[];
      compareAgainstTtftMs?: number | null;
    }
  ) => {
    const q = questionText.trim();
    if (!q || sending) return;
    setSending(true);
    setError('');

    const isPreset = Boolean(opts?.isPreset);
    const isRepeat = Boolean(opts?.isRepeatExact);
    const hasPriorTurn = apiHistory.length > 0;
    const priorIsPreset = Boolean(apiHistory[0]?.content?.startsWith('[Document Session'));
    const isReuseExpected = isRepeat || Boolean(opts?.forceFollowUp) || hasPriorTurn;

    const systemMsg = isPreset ? buildPresetSystemMessage() : buildGeneralSystemMessage();

    // For exact repeat comparison (preset OR custom question), resend the exact same prompt messages
    // so vLLM + LMCache gets a genuine 100% prefix KV cache hit.
    // For fresh typed general questions, use a clean standard LLM system prompt (no reference doc attached).
    const nextApiMessages =
      isRepeat && opts?.exactApiMessages
        ? opts.exactApiMessages
        : isRepeat
        ? [systemMsg, { role: 'user', content: q }]
        : hasPriorTurn && (!isPreset || priorIsPreset)
        ? [...apiHistory, { role: 'user', content: q }]
        : [systemMsg, { role: 'user', content: q }];

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      displayText: isRepeat ? `[Re-run Same Question] ${q}` : q,
    };
    setMessages((prev) => [...prev, userMsg]);
    setCustomInput('');

    // Only compute apples-to-apples TTFT speedup multiplier on an EXACT re-run of the same question
    // (never compare a brand-new question's TTFT against a different earlier turn).
    const baselineTtft = isRepeat
      ? opts?.compareAgainstTtftMs !== undefined
        ? opts.compareAgainstTtftMs
        : coldTtftMs
      : null;

    const prevAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
    const prevPromptTokens = prevAssistant?.prompt_tokens ?? null;

    try {
      const res = await api.sendLiveChat({
        messages: nextApiMessages,
        tenant_key: 'tenant_a',
        max_tokens: 512,
        is_repeat_or_followup: isReuseExpected,
        cold_ttft_ms: baselineTtft,
        previous_prompt_tokens: isReuseExpected ? prevPromptTokens : null,
        scenario_title: isPreset ? scenario.title : 'General Live Query',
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
            Active Doc Session #{sessionSeed} · Bucket: liveops-kv-a
          </span>
        </div>

        {/* Scenario Tabs */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {SCENARIOS.map((sc) => {
            const active = sc.id === scenarioId;
            return (
              <button
                key={sc.id}
                disabled={sending}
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
        </div>

        {/* One-Click Step Buttons */}
        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
          <button
            disabled={sending || !vllmRunning}
            onClick={() => sendPrompt(scenario.initialQuestion, { isPreset: true })}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white shadow-xs hover:bg-blue-700 disabled:opacity-40 transition"
          >
            <Zap className="h-3.5 w-3.5" />
            1. Ask Initial Question (Cold Prefill)
          </button>

          <button
            disabled={sending || !vllmRunning || !hasStarted}
            onClick={() => sendPrompt(scenario.followUp1, { isPreset: true, forceFollowUp: true })}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-40 transition"
          >
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
            2. Follow-Up #1 (Reuse Cached KV)
          </button>

          <button
            disabled={sending || !vllmRunning || !hasStarted}
            onClick={() => sendPrompt(scenario.followUp2, { isPreset: true, forceFollowUp: true })}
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
                Click <strong>"1. Ask Initial Question (Cold Prefill)"</strong> above to process the enterprise document and offload its KV blocks to Infinia, then click <strong>Follow-Up #1</strong> or <strong>Re-run Same Question</strong> to see real KV-cache reuse — or type any custom question below.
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
              vllmRunning
                ? 'Or type any live question from the audience and press Enter...'
                : 'Start the vLLM Server (:11010) on Inference Workloads to enable live chat...'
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
