"""
Background soak load generator for Tenant A and Tenant B.
Supports:
  - s3_soak: Real Infinia S3 PUT/GET KV-chunk I/O (P0, no GPU required)
  - vllm_inference: Real streaming OpenAI API prompts to per-tenant vLLM + LMCache (P1, GPU node)
  - dryrun: Local deterministic simulation when LIVEOPS_MODE=dryrun
"""
import json
import math
import os
import random
import statistics
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests

from app.core.config import ensure_bucket, get_s3_client, get_tenant_config, load_config
from app.core.metrics_store import metrics_store

_CURATED_TRACES_CACHE: Optional[List[Dict[str, Any]]] = None


def _load_curated_traces() -> List[Dict[str, Any]]:
    """Lazy-load the curated 8K-scaled SemiAnalysis CC-Traces slice (Apache-2.0)."""
    global _CURATED_TRACES_CACHE
    if _CURATED_TRACES_CACHE is not None:
        return _CURATED_TRACES_CACHE
    data_path = Path(__file__).resolve().parent.parent / "data" / "cc_traces_curated.json"
    try:
        raw = json.loads(data_path.read_text(encoding="utf-8"))
        _CURATED_TRACES_CACHE = raw.get("traces", [])
    except Exception:
        _CURATED_TRACES_CACHE = []
    return _CURATED_TRACES_CACHE


def _hash_block_to_text(trace_id: str, cycle_id: int, hash_id: int) -> str:
    """Deterministically map a 64-token CC-Trace hash_id to a ~64-token coding-agent block.
    Identical (trace_id, cycle_id, hash_id) across turns produces bit-for-bit identical tokens
    for real vLLM + LMCache prefix reuse."""
    return (
        f"[cc_trace:{trace_id}:c{cycle_id}:blk_{hash_id:05d}] "
        f"agentic_coding_step file_diff=module_{hash_id % 97}.py "
        f"ast_node=fn_{hash_id % 313} tool_call=pytest_check "
        f"kv_block_hash={hash_id} status=verified_context "
        f"storage_tier=infinia_s3_kv_cache latency_budget_ms=150 "
        f"multi_turn_prefix_alignment=64tok_chunk_preserved."
    )

SHARED_SYSTEM_PREFIX = (
    "You are a senior enterprise AI infrastructure and storage architect specializing in large-scale "
    "LLM inference deployments on DDN Infinia object storage with vLLM and LMCache KV-cache tiering. "
    "Analyze the following production telemetry, multi-tenant SLA requirements, and storage architecture "
    "context carefully. Focus on how prefix caching, 256-token KV-cache chunk offloading from GPU HBM "
    "to high-throughput NVMe object storage, and strict tenant isolation impact time-to-first-token (TTFT), "
    "p99 tail latency, and recovery time objectives during 24-hour continuous endurance runs, live tenant "
    "onboarding, concurrent multi-tenant workloads, and administrative control-plane operations. "
    "Always provide structured, concise engineering guidance grounded in real storage and GPU metrics. "
) * 2  # ~260+ tokens shared prefix -> guaranteed full 256-token (~32 MB) reusable KV block

SESSION_TOPICS = [
    "multi-tenant RAG ingestion pipeline with 128K context windows, concurrent embedding refresh, and NVMe flash tiering across 7 Infinia storage nodes",
    "autonomous coding agent workflow with deep multi-turn tool calls, repository file injections, subagent branching, and 95% prefix cache reuse",
    "enterprise customer support copilot handling 500 concurrent long-context call transcripts, compliance audit logging, and strict p99 TTFT SLAs",
    "financial risk analysis assistant querying quarterly filings, market tick history, and policy documents with S3 object versioning enabled",
    "retail supply-chain forecasting agent processing real-time inventory events, warehouse telemetry, and seasonal demand simulations",
    "healthcare clinical summarization service enforcing per-tenant bucket isolation, zero-downtime onboarding, and deterministic tail latency",
]

SESSION_TOPIC_LABELS = [
    "RAG Ingestion Pipeline",
    "Autonomous Coding Agent",
    "Customer Support Copilot",
    "Financial Risk Assistant",
    "Supply-Chain Forecaster",
    "Healthcare Summarizer",
]

SESSION_QUERIES = [
    "Extract the key compliance retention mandates and KV-cache storage priorities for RAG pipeline #{sid}.",
    "Identify the top 2 latency bottlenecks and prefix-caching optimizations for coding agent session #{sid}.",
    "Summarize the primary root causes and p99 TTFT SLA safeguards for support copilot session #{sid}.",
    "Highlight the top 2 financial audit risks and S3 versioning protections for risk portfolio #{sid}.",
    "Summarize the regional inventory bottlenecks and storage throughput takeaways for forecast job #{sid}.",
    "List the top 2 tenant-isolation and clinical latency safeguards for healthcare session #{sid}.",
]


PROMPT_PROFILES: Dict[str, Dict[str, Any]] = {
    "small": {
        "label": "Small (~150 tok · ~1 GB cap)",
        "prefix_repeats": 1,
        "context_blocks": 1,
        "max_sessions": 40,
    },
    "medium": {
        "label": "Medium (~450 tok · ~3 GB cap)",
        "prefix_repeats": 2,
        "context_blocks": 3,
        "max_sessions": 80,
    },
    "large": {
        "label": "Large (~900 tok · ~10 GB cap)",
        "prefix_repeats": 2,
        "context_blocks": 8,
        "max_sessions": 120,
    },
}


def _build_realistic_prompt(session_id: int, profile: str = "medium") -> tuple:
    p = PROMPT_PROFILES.get(profile, PROMPT_PROFILES["medium"])
    topic = SESSION_TOPICS[session_id % len(SESSION_TOPICS)]
    query_line = SESSION_QUERIES[session_id % len(SESSION_QUERIES)].format(sid=session_id)
    base_prefix = (
        "You are a senior enterprise AI infrastructure and storage architect specializing in large-scale "
        "LLM inference deployments on DDN Infinia object storage with vLLM and LMCache KV-cache tiering. "
        "Analyze the production telemetry, multi-tenant SLA requirements, and storage architecture context. "
        "Focus on how prefix caching, 256-token KV-cache chunk offloading from GPU HBM to high-throughput "
        "NVMe object storage, and strict tenant isolation impact TTFT and p99 latency. "
    ) * p["prefix_repeats"]

    filler_paragraphs = "\n".join(
        f"[Context Block {i + 1} · Session #{session_id}] Evaluating {topic}. "
        f"Workload profile #{session_id}-{i + 1}: batch_concurrency={8 + (session_id % 16)}, "
        f"target_p99_ttft_ms=250, kv_chunk_tokens=256, storage_tier=infinia_s3_nvme, "
        f"erasure_coding=4+2, tenant_isolation=strict."
        for i in range(p["context_blocks"])
    )
    full_prompt = (
        f"{base_prefix}\n\n"
        f"=== Active Enterprise Session #{session_id} ===\n"
        f"{filler_paragraphs}\n\n"
        f"{query_line} Respond in 2 short bullet points."
    )
    return full_prompt, query_line


def _percentile(values: List[float], p: float) -> float:
    if not values:
        return 0.0
    s = sorted(values)
    idx = min(len(s) - 1, max(0, int(math.ceil((p / 100.0) * len(s))) - 1))
    return s[idx]


class TenantWorkloadWorker:
    def __init__(self, tenant_key: str):
        self.tenant_key = tenant_key
        self._thread: Optional[threading.Thread] = None
        self._stop_event = threading.Event()
        self.running = False
        self.workload_mode = "s3_soak"  # "s3_soak" | "vllm_inference"
        self.prompt_profile = "medium"  # "small" | "medium" | "large"
        self.interval_sec = 3.0
        self.object_kb = 256
        self.ops_per_tick = 6
        self.started_at: Optional[float] = None
        self.last_sample: Dict[str, Any] = {}
        self.last_error: Optional[str] = None
        self.total_ops = 0
        self._key_ring: List[str] = []
        self._session_counter = 0
        self._recent_sessions: List[int] = []
        self.recent_requests: List[Dict[str, Any]] = []
        self._last_gc_ts: float = 0.0
        self._gc_lock = threading.Lock()
        # Interleaved multi-turn SemiAnalysis CC-Trace replay state (4 concurrent agent streams)
        self._trace_slots: List[Dict[str, int]] = []
        self._trace_rr_cursor: int = 0
        self._trace_next_idx: int = 0
        self._trace_cycle: int = 1
        # Cumulative real KV-cache efficiency counters for executive summary & Proof Report
        self._kv_turns_total: int = 0
        self._kv_reused_turns: int = 0
        self._kv_total_prompt_tokens: int = 0
        self._kv_saved_prompt_tokens: int = 0
        self._kv_cold_ttft_sum: float = 0.0
        self._kv_cold_ttft_count: int = 0
        self._kv_warm_ttft_sum: float = 0.0
        self._kv_warm_ttft_count: int = 0
        # Cumulative real S3 data-plane counters (Noisy Neighbor / S3 Soak live activity feed)
        self._s3_batches: int = 0
        self._s3_puts: int = 0
        self._s3_gets: int = 0
        self._s3_lists: int = 0
        self._s3_heads: int = 0
        self._s3_bytes_total: int = 0

    def start(
        self,
        workload_mode: str = "s3_soak",
        interval_sec: float = 3.0,
        object_kb: int = 256,
        prompt_profile: str = "medium",
    ) -> Dict[str, Any]:
        if self.running:
            return self.status()
        self.workload_mode = workload_mode
        self.prompt_profile = prompt_profile if prompt_profile in PROMPT_PROFILES else "medium"
        self.interval_sec = max(1.0, float(interval_sec))
        self.object_kb = max(16, min(4096, int(object_kb)))
        self._stop_event.clear()
        self.running = True
        self.started_at = time.time()
        self.last_error = None
        self._thread = threading.Thread(target=self._run_loop, name=f"liveops-{self.tenant_key}", daemon=True)
        self._thread.start()
        is_noisy = workload_mode == "noisy_neighbor"
        metrics_store.record_event(
            category="noisy" if is_noisy else "workload",
            label=(
                f"Noisy Neighbor Burst STARTED on {self.tenant_key} (2MB PUT/GET + List/Delete)"
                if is_noisy
                else f"Started {self.tenant_key} ({workload_mode})"
            ),
            tenant=self.tenant_key,
            status="success",
            details={"workload_mode": workload_mode, "interval_sec": self.interval_sec},
        )
        return self.status()

    def stop(self) -> Dict[str, Any]:
        if not self.running:
            return self.status()
        self._stop_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=5.0)
        self.running = False
        is_noisy = self.workload_mode == "noisy_neighbor"
        metrics_store.record_event(
            category="noisy" if is_noisy else "workload",
            label=(
                f"Noisy Neighbor Burst STOPPED on {self.tenant_key}"
                if is_noisy
                else f"Stopped {self.tenant_key}"
            ),
            tenant=self.tenant_key,
            status="success",
        )
        return self.status()

    def clear_activity(self) -> Dict[str, Any]:
        self.recent_requests.clear()
        self._recent_sessions.clear()
        self._session_counter = 0
        self._trace_slots.clear()
        self._trace_rr_cursor = 0
        self._trace_next_idx = 0
        self._trace_cycle = 1
        self.total_ops = 0
        self._kv_turns_total = 0
        self._kv_reused_turns = 0
        self._kv_total_prompt_tokens = 0
        self._kv_saved_prompt_tokens = 0
        self._kv_cold_ttft_sum = 0.0
        self._kv_cold_ttft_count = 0
        self._kv_warm_ttft_sum = 0.0
        self._kv_warm_ttft_count = 0
        self._s3_batches = 0
        self._s3_puts = 0
        self._s3_gets = 0
        self._s3_lists = 0
        self._s3_heads = 0
        self._s3_bytes_total = 0
        self.last_sample = {}
        self.last_error = None
        return self.status()

    def _record_kv_turn(self, cache_status: str, prompt_tokens: int, saved_tokens: int, ttft_ms: float) -> None:
        self._kv_turns_total += 1
        self._kv_total_prompt_tokens += max(0, int(prompt_tokens))
        if cache_status == "kv_hit_reuse":
            self._kv_reused_turns += 1
            self._kv_saved_prompt_tokens += max(0, min(int(prompt_tokens), int(saved_tokens)))
            self._kv_warm_ttft_sum += ttft_ms
            self._kv_warm_ttft_count += 1
        else:
            self._kv_cold_ttft_sum += ttft_ms
            self._kv_cold_ttft_count += 1

    def kv_summary(self) -> Dict[str, Any]:
        turns = self._kv_turns_total
        reused = self._kv_reused_turns
        cold = max(0, turns - reused)
        reuse_pct = round((reused / turns) * 100.0, 1) if turns > 0 else 0.0
        tot_tok = self._kv_total_prompt_tokens
        saved_tok = self._kv_saved_prompt_tokens
        tok_saved_pct = round((saved_tok / tot_tok) * 100.0, 1) if tot_tok > 0 else 0.0
        avg_cold = round(self._kv_cold_ttft_sum / self._kv_cold_ttft_count, 1) if self._kv_cold_ttft_count > 0 else 0.0
        avg_warm = round(self._kv_warm_ttft_sum / self._kv_warm_ttft_count, 1) if self._kv_warm_ttft_count > 0 else 0.0
        speedup_x = round(avg_cold / avg_warm, 2) if (avg_cold > 0 and avg_warm > 0 and avg_cold > avg_warm) else None
        return {
            "turns_total": turns,
            "reused_turns": reused,
            "cold_turns": cold,
            "reuse_rate_pct": reuse_pct,
            "total_prompt_tokens": tot_tok,
            "saved_prompt_tokens": saved_tok,
            "tokens_saved_pct": tok_saved_pct,
            "avg_cold_ttft_ms": avg_cold,
            "avg_warm_ttft_ms": avg_warm,
            "speedup_x": speedup_x,
        }

    def status(self) -> Dict[str, Any]:
        tcfg = get_tenant_config(self.tenant_key)
        return {
            "tenant_key": self.tenant_key,
            "tenant_name": tcfg.get("name"),
            "bucket": tcfg.get("bucket"),
            "vllm_port": tcfg.get("vllm_port"),
            "provisioned": bool(tcfg.get("provisioned", self.tenant_key == "tenant_a")),
            "running": self.running,
            "workload_mode": self.workload_mode,
            "prompt_profile": self.prompt_profile,
            "interval_sec": self.interval_sec,
            "object_kb": self.object_kb,
            "started_at": self.started_at,
            "uptime_seconds": round(time.time() - self.started_at, 1) if (self.running and self.started_at) else 0.0,
            "total_ops": self.total_ops,
            "active_sessions": len(self._recent_sessions),
            "kv_summary": self.kv_summary(),
            "s3_summary": {
                "batches": self._s3_batches,
                "puts": self._s3_puts,
                "gets": self._s3_gets,
                "lists": self._s3_lists,
                "heads": self._s3_heads,
                "total_ops": self.total_ops,
                "total_mb": round(self._s3_bytes_total / (1024 * 1024), 1),
                "ring_objects": len(self._key_ring),
            },
            "recent_requests": self.recent_requests[-5:],
            "last_sample": self.last_sample,
            "last_error": self.last_error,
        }

    def _run_loop(self) -> None:
        while not self._stop_event.is_set():
            tick_start = time.time()
            try:
                cfg = load_config()
                if cfg.get("mode") == "dryrun":
                    sample = self._tick_dryrun()
                elif self.workload_mode == "vllm_inference":
                    sample = self._tick_vllm()
                elif self.workload_mode == "agentic_trace_replay":
                    sample = self._tick_trace_replay()
                elif self.workload_mode == "noisy_neighbor":
                    sample = self._tick_noisy_neighbor()
                else:
                    sample = self._tick_s3_soak()

                self.last_sample = sample
                self.last_error = None
                metrics_store.record_metric(
                    tenant=self.tenant_key,
                    workload_mode=sample["workload_mode"],
                    ttft_ms=sample["ttft_ms"],
                    tokens_per_sec=sample["tokens_per_sec"],
                    s3_p50_ms=sample["s3_p50_ms"],
                    s3_p99_ms=sample["s3_p99_ms"],
                    ops_per_sec=sample["ops_per_sec"],
                    throughput_mbps=sample["throughput_mbps"],
                    error_count=sample["error_count"],
                    cache_status=sample.get("cache_status", ""),
                    session_id=sample.get("session_id", 0),
                )
            except Exception as exc:
                self.last_error = str(exc)
                metrics_store.record_metric(
                    tenant=self.tenant_key,
                    workload_mode=self.workload_mode,
                    ttft_ms=0.0,
                    tokens_per_sec=0.0,
                    s3_p50_ms=0.0,
                    s3_p99_ms=0.0,
                    ops_per_sec=0.0,
                    throughput_mbps=0.0,
                    error_count=1,
                )

            elapsed = time.time() - tick_start
            wait_for = max(0.2, self.interval_sec - elapsed)
            self._stop_event.wait(wait_for)

    def _tick_dryrun(self) -> Dict[str, Any]:
        """Realistic local simulation for UI validation and field rehearsal without a lab cluster."""
        base_s3 = 4.2 if self.tenant_key == "tenant_a" else 4.6
        s3_p50 = max(1.5, random.gauss(base_s3, 0.45))
        s3_p99 = s3_p50 * random.uniform(1.6, 2.3)
        ttft = max(22.0, random.gauss(48.0 if self.tenant_key == "tenant_a" else 52.0, 4.5))
        tok_s = max(30.0, random.gauss(74.0 if self.tenant_key == "tenant_a" else 71.0, 3.2))
        ops_s = max(10.0, random.gauss(145.0, 12.0))
        mbps = (ops_s * self.object_kb) / 1024.0
        self.total_ops += self.ops_per_tick
        return {
            "ts": time.time(),
            "workload_mode": f"{self.workload_mode}:dryrun",
            "ttft_ms": round(ttft, 2),
            "tokens_per_sec": round(tok_s, 2),
            "s3_p50_ms": round(s3_p50, 2),
            "s3_p99_ms": round(s3_p99, 2),
            "ops_per_sec": round(ops_s, 2),
            "throughput_mbps": round(mbps, 2),
            "error_count": 0,
        }

    def _tick_s3_soak(self) -> Dict[str, Any]:
        """Real Infinia S3 PUT/GET mix simulating KV cache chunk offload & restore."""
        s3 = get_s3_client(self.tenant_key)
        bucket = ensure_bucket(self.tenant_key)
        payload = os.urandom(self.object_kb * 1024)
        latencies_ms: List[float] = []
        bytes_xfer = 0
        errors = 0
        puts_cnt = 0
        gets_cnt = 0
        latest_key = ""
        t0 = time.perf_counter()

        for i in range(self.ops_per_tick):
            op_start = time.perf_counter()
            try:
                if i % 2 == 0 or not self._key_ring:
                    key = f"kv-soak/{self.tenant_key}/chunk-{int(time.time() * 1000)}-{i}.bin"
                    s3.put_object(Bucket=bucket, Key=key, Body=payload)
                    self._key_ring.append(key)
                    puts_cnt += 1
                    latest_key = key
                    if len(self._key_ring) > 200:
                        old_key = self._key_ring.pop(0)
                        try:
                            s3.delete_object(Bucket=bucket, Key=old_key)
                        except Exception:
                            pass
                    bytes_xfer += len(payload)
                else:
                    key = random.choice(self._key_ring)
                    resp = s3.get_object(Bucket=bucket, Key=key)
                    data = resp["Body"].read()
                    gets_cnt += 1
                    bytes_xfer += len(data)
                latencies_ms.append((time.perf_counter() - op_start) * 1000.0)
                self.total_ops += 1
            except Exception:
                errors += 1

        elapsed = max(0.001, time.perf_counter() - t0)
        p50 = statistics.median(latencies_ms) if latencies_ms else 0.0
        p99 = _percentile(latencies_ms, 99) if latencies_ms else 0.0
        ops_s = len(latencies_ms) / elapsed
        mbps = (bytes_xfer / (1024 * 1024)) / elapsed

        self._s3_batches += 1
        self._s3_puts += puts_cnt
        self._s3_gets += gets_cnt
        self._s3_bytes_total += bytes_xfer
        self.recent_requests.append({
            "ts": time.time(),
            "kind": "s3_activity",
            "batch_id": self._s3_batches,
            "bucket": bucket,
            "mode_label": "S3 Soak",
            "ops_summary": f"{puts_cnt}× PUT ({self.object_kb} KB) · {gets_cnt}× GET ({self.object_kb} KB)",
            "latest_key": latest_key,
            "mb_transferred": round(bytes_xfer / (1024 * 1024), 2),
            "throughput_mbps": round(mbps, 1),
            "p50_ms": round(p50, 1),
            "p99_ms": round(p99, 1),
            "errors": errors,
        })
        if len(self.recent_requests) > 10:
            self.recent_requests = self.recent_requests[-10:]

        return {
            "ts": time.time(),
            "workload_mode": "s3_soak",
            "ttft_ms": 0.0,
            "tokens_per_sec": 0.0,
            "s3_p50_ms": round(p50, 2),
            "s3_p99_ms": round(p99, 2),
            "ops_per_sec": round(ops_s, 2),
            "throughput_mbps": round(mbps, 2),
            "error_count": errors,
            "cache_status": "s3_soak",
            "session_id": 0,
        }

    def _tick_noisy_neighbor(self) -> Dict[str, Any]:
        """Heavy S3 data-plane burst (2 MB PUT/GET + ListObjectsV2 + HeadObject + Delete churn) on isolated tenant bucket."""
        s3 = get_s3_client(self.tenant_key)
        bucket = ensure_bucket(self.tenant_key)
        payload = os.urandom(2 * 1024 * 1024)  # 2 MB burst payload
        latencies_ms: List[float] = []
        bytes_xfer = 0
        errors = 0
        puts_cnt = 0
        gets_cnt = 0
        lists_cnt = 0
        heads_cnt = 0
        latest_key = ""
        t0 = time.perf_counter()

        # 12 mixed heavy data-plane operations per ~3s tick
        for i in range(12):
            op_start = time.perf_counter()
            try:
                if i % 4 == 0 or not self._key_ring:
                    # Heavy 2 MB PUT
                    key = f"noisy-burst/{self.tenant_key}/blob-{int(time.time() * 1000)}-{i}.bin"
                    s3.put_object(Bucket=bucket, Key=key, Body=payload)
                    self._key_ring.append(key)
                    puts_cnt += 1
                    latest_key = key
                    bytes_xfer += len(payload)
                    # Soft in-memory ring (up to 1500 objects = ~3 GB) backed by non-blocking S3 LRU janitor (3.0 GB -> 2.2 GB)
                    if len(self._key_ring) > 1500:
                        self._key_ring.pop(0)
                elif i % 4 == 1:
                    # Heavy 2 MB GET
                    key = random.choice(self._key_ring)
                    resp = s3.get_object(Bucket=bucket, Key=key)
                    data = resp["Body"].read()
                    gets_cnt += 1
                    bytes_xfer += len(data)
                elif i % 4 == 2:
                    # Metadata scan (ListObjectsV2)
                    s3.list_objects_v2(Bucket=bucket, Prefix=f"noisy-burst/{self.tenant_key}/", MaxKeys=100)
                    lists_cnt += 1
                else:
                    # Metadata stat (HeadObject)
                    key = random.choice(self._key_ring)
                    s3.head_object(Bucket=bucket, Key=key)
                    heads_cnt += 1
                latencies_ms.append((time.perf_counter() - op_start) * 1000.0)
                self.total_ops += 1
            except Exception:
                errors += 1

        elapsed = max(0.001, time.perf_counter() - t0)
        p50 = statistics.median(latencies_ms) if latencies_ms else 0.0
        p99 = _percentile(latencies_ms, 99) if latencies_ms else 0.0
        ops_s = len(latencies_ms) / elapsed
        mbps = (bytes_xfer / (1024 * 1024)) / elapsed

        self._s3_batches += 1
        self._s3_puts += puts_cnt
        self._s3_gets += gets_cnt
        self._s3_lists += lists_cnt
        self._s3_heads += heads_cnt
        self._s3_bytes_total += bytes_xfer
        self.recent_requests.append({
            "ts": time.time(),
            "kind": "s3_activity",
            "batch_id": self._s3_batches,
            "bucket": bucket,
            "mode_label": "Noisy Burst",
            "ops_summary": f"{puts_cnt}× PUT (2 MB) · {gets_cnt}× GET (2 MB) · {lists_cnt}× LIST · {heads_cnt}× HEAD",
            "latest_key": latest_key,
            "mb_transferred": round(bytes_xfer / (1024 * 1024), 1),
            "throughput_mbps": round(mbps, 1),
            "p50_ms": round(p50, 1),
            "p99_ms": round(p99, 1),
            "errors": errors,
        })
        if len(self.recent_requests) > 10:
            self.recent_requests = self.recent_requests[-10:]

        # Non-blocking S3 LRU janitor for Noisy Neighbor blobs (3.0 GB high-water -> 2.2 GB low-water)
        now_ts = time.time()
        if now_ts - self._last_gc_ts >= 60.0:
            self._last_gc_ts = now_ts
            threading.Thread(
                target=self._evict_old_noisy_blobs_if_needed,
                name=f"liveops-noisy-gc-{self.tenant_key}",
                daemon=True,
            ).start()

        return {
            "ts": time.time(),
            "workload_mode": "noisy_neighbor",
            "ttft_ms": 0.0,
            "tokens_per_sec": 0.0,
            "s3_p50_ms": round(p50, 2),
            "s3_p99_ms": round(p99, 2),
            "ops_per_sec": round(ops_s, 2),
            "throughput_mbps": round(mbps, 2),
            "error_count": errors,
            "cache_status": "noisy_neighbor_burst",
            "session_id": 0,
        }

    def _tick_vllm(self) -> Dict[str, Any]:
        """Real streaming inference request to per-tenant vLLM + LMCache endpoint with realistic long prompts."""
        tcfg = get_tenant_config(self.tenant_key)
        port = tcfg.get("vllm_port", 11010)
        model = tcfg.get("model", "meta-llama/Llama-3.1-8B-Instruct")
        url = f"http://127.0.0.1:{port}/v1/chat/completions"

        # Sliding-window session pool:
        # - During warm-up (< max_sessions): 55% new sessions to build a realistic KV footprint quickly.
        # - At steady state (>= max_sessions): 25% brand-new sessions (evicting oldest from hot pool)
        #   so fresh KV blocks continuously land in Infinia 24/7 while ~75% still hit cached sessions.
        # - Background LRU janitor keeps KV objects strictly within a 12-15 GB soft cap.
        max_sessions = PROMPT_PROFILES.get(self.prompt_profile, PROMPT_PROFILES["medium"])["max_sessions"]
        if len(self._recent_sessions) < max_sessions and (not self._recent_sessions or random.random() < 0.55):
            self._session_counter += 1
            sid = self._session_counter
            self._recent_sessions.append(sid)
            cache_status = "kv_miss_prefill"
        elif len(self._recent_sessions) >= max_sessions and random.random() < 0.25:
            self._session_counter += 1
            sid = self._session_counter
            self._recent_sessions.append(sid)
            self._recent_sessions.pop(0)
            cache_status = "kv_miss_prefill"
        else:
            sid = random.choice(self._recent_sessions)
            cache_status = "kv_hit_reuse"

        # Trigger non-blocking soft LRU KV-block cap check (15 GB -> 12 GB) every 90s
        now_ts = time.time()
        if now_ts - self._last_gc_ts >= 90.0:
            self._last_gc_ts = now_ts
            threading.Thread(
                target=self._evict_old_kv_blocks_if_needed,
                name=f"liveops-kv-gc-{self.tenant_key}",
                daemon=True,
            ).start()
        prompt, query_line = _build_realistic_prompt(sid, self.prompt_profile)

        t0 = time.perf_counter()
        first_token_time: Optional[float] = None
        token_chunks = 0
        reply_parts: List[str] = []

        vllm_payload: Dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "max_tokens": 96,
            "temperature": 0.2,
            "stream": True,
        }
        if "qwen3" in model.lower():
            vllm_payload["chat_template_kwargs"] = {"enable_thinking": False}

        with requests.post(
            url,
            json=vllm_payload,
            stream=True,
            timeout=60,
        ) as resp:
            resp.raise_for_status()
            for raw_line in resp.iter_lines(decode_unicode=True):
                if not raw_line or not raw_line.startswith("data:"):
                    continue
                data_str = raw_line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                    delta = chunk.get("choices", [{}])[0].get("delta", {})
                    if delta.get("content"):
                        if first_token_time is None:
                            first_token_time = time.perf_counter()
                        token_chunks += 1
                        if len(reply_parts) < 40:
                            reply_parts.append(delta["content"])
                except Exception:
                    continue

        total_s = max(0.001, time.perf_counter() - t0)
        ttft_ms = ((first_token_time - t0) * 1000.0) if first_token_time else (total_s * 1000.0)
        decode_s = max(0.001, (time.perf_counter() - (first_token_time or t0)))
        tok_s = token_chunks / decode_s if token_chunks else 0.0
        self.total_ops += 1
        est_prompt_tok = max(64, int(round(len(full_prompt.split()) * 1.32)))
        saved_tok = ((est_prompt_tok - 1) // 256) * 256 if (cache_status == "kv_hit_reuse" and est_prompt_tok >= 256) else 0
        self._record_kv_turn(cache_status, est_prompt_tok, saved_tok, ttft_ms)
        response_preview = " ".join("".join(reply_parts).split())[:180]
        self.recent_requests.append({
            "ts": time.time(),
            "session_id": sid,
            "topic": SESSION_TOPIC_LABELS[sid % len(SESSION_TOPIC_LABELS)],
            "query": query_line,
            "response_preview": response_preview,
            "cache_status": cache_status,
            "ttft_ms": round(ttft_ms, 1),
        })
        if len(self.recent_requests) > 10:
            self.recent_requests = self.recent_requests[-10:]

        # Run 5 quick S3 probes on the tenant's bucket so p50 (median) and p99 (tail) are genuinely distinct
        s3_p50 = 0.0
        s3_p99 = 0.0
        try:
            s3 = get_s3_client(self.tenant_key)
            bucket = tcfg["bucket"]
            probe_ms: List[float] = []
            for _ in range(5):
                p0 = time.perf_counter()
                s3.list_objects_v2(Bucket=bucket, MaxKeys=10)
                probe_ms.append((time.perf_counter() - p0) * 1000.0)
            s3_p50 = statistics.median(probe_ms)
            s3_p99 = _percentile(probe_ms, 99)
        except Exception:
            pass

        return {
            "ts": time.time(),
            "workload_mode": "vllm_inference",
            "ttft_ms": round(ttft_ms, 2),
            "tokens_per_sec": round(tok_s, 2),
            "s3_p50_ms": round(s3_p50, 2),
            "s3_p99_ms": round(s3_p99, 2),
            "ops_per_sec": round(1.0 / total_s, 2),
            "throughput_mbps": 0.0,
            "error_count": 0,
            "cache_status": cache_status,
            "session_id": sid,
        }

    def _tick_trace_replay(self) -> Dict[str, Any]:
        """Replay real curated multi-turn SemiAnalysis CC-Traces (8K-scaled 64-tok hash_ids) against local vLLM + LMCache."""
        traces = _load_curated_traces()
        if not traces:
            return self._tick_vllm()

        # Maintain 4 interleaved concurrent multi-turn coding agent slots
        num_slots = min(4, len(traces))
        if not self._trace_slots:
            for _ in range(num_slots):
                self._trace_slots.append({
                    "trace_idx": self._trace_next_idx % len(traces),
                    "turn_idx": 0,
                    "cycle": self._trace_cycle,
                })
                self._trace_next_idx += 1

        slot = self._trace_slots[self._trace_rr_cursor % len(self._trace_slots)]
        self._trace_rr_cursor += 1

        trace = traces[slot["trace_idx"]]
        turns = trace["turns"]
        turn_obj = turns[slot["turn_idx"]]
        trace_id = trace["trace_id"]
        cycle_id = slot["cycle"]
        turn_num = turn_obj["turn"]
        total_turns = len(turns)
        prefix_hit_pct = float(turn_obj.get("prefix_hit_pct", 0.0))
        scaled_in_tok = int(turn_obj.get("scaled_in_tokens", len(turn_obj["hash_ids"]) * 64))
        delta_tok = int(turn_obj.get("delta_blocks", 0)) * 64
        cache_status = "kv_miss_prefill" if slot["turn_idx"] == 0 else "kv_hit_reuse"

        # Advance turn (or rotate in next trace when finished)
        slot["turn_idx"] += 1
        if slot["turn_idx"] >= total_turns:
            if self._trace_next_idx >= len(traces):
                self._trace_next_idx = 0
                self._trace_cycle += 1
            slot["trace_idx"] = self._trace_next_idx
            slot["turn_idx"] = 0
            slot["cycle"] = self._trace_cycle
            self._trace_next_idx += 1

        # Build exact hash-preserving prompt so shared hash_ids produce identical KV prefix chunks
        blocks_text = "\n".join(
            _hash_block_to_text(trace_id, cycle_id, int(hid))
            for hid in turn_obj["hash_ids"]
        )
        query_line = (
            f"CC-Trace {trace_id[:8]} · Turn {turn_num}/{total_turns} "
            f"(~{scaled_in_tok} tok · {prefix_hit_pct}% prefix overlap · +{delta_tok} delta tok)"
        )
        full_prompt = (
            f"{blocks_text}\n\n"
            f"Agentic coding turn {turn_num}/{total_turns} for trace {trace_id[:8]}. "
            f"Give a concise 1-sentence next engineering action."
        )

        # Trigger non-blocking soft LRU KV-block cap check (15 GB -> 12 GB) every 90s
        now_ts = time.time()
        if now_ts - self._last_gc_ts >= 90.0:
            self._last_gc_ts = now_ts
            threading.Thread(
                target=self._evict_old_kv_blocks_if_needed,
                name=f"liveops-kv-gc-{self.tenant_key}",
                daemon=True,
            ).start()

        tcfg = get_tenant_config(self.tenant_key)
        port = tcfg.get("vllm_port", 11010)
        model = tcfg.get("model", "meta-llama/Llama-3.1-8B-Instruct")
        url = f"http://127.0.0.1:{port}/v1/chat/completions"

        t0 = time.perf_counter()
        first_token_time: Optional[float] = None
        token_chunks = 0
        reply_parts: List[str] = []

        vllm_payload: Dict[str, Any] = {
            "model": model,
            "messages": [{"role": "user", "content": full_prompt}],
            "max_tokens": min(64, int(turn_obj.get("max_out_tokens", 48))),
            "temperature": 0.1,
            "stream": True,
        }
        if "qwen3" in model.lower():
            vllm_payload["chat_template_kwargs"] = {"enable_thinking": False}

        with requests.post(url, json=vllm_payload, stream=True, timeout=60) as resp:
            resp.raise_for_status()
            for raw_line in resp.iter_lines(decode_unicode=True):
                if not raw_line or not raw_line.startswith("data:"):
                    continue
                data_str = raw_line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    chunk = json.loads(data_str)
                    delta = chunk.get("choices", [{}])[0].get("delta", {})
                    if delta.get("content"):
                        if first_token_time is None:
                            first_token_time = time.perf_counter()
                        token_chunks += 1
                        if len(reply_parts) < 32:
                            reply_parts.append(delta["content"])
                except Exception:
                    continue

        total_s = max(0.001, time.perf_counter() - t0)
        ttft_ms = ((first_token_time - t0) * 1000.0) if first_token_time else (total_s * 1000.0)
        decode_s = max(0.001, (time.perf_counter() - (first_token_time or t0)))
        tok_s = token_chunks / decode_s if token_chunks else 0.0
        self.total_ops += 1
        trace_saved_tok = int(round(scaled_in_tok * (prefix_hit_pct / 100.0))) if cache_status == "kv_hit_reuse" else 0
        self._record_kv_turn(cache_status, scaled_in_tok, trace_saved_tok, ttft_ms)
        response_preview = " ".join("".join(reply_parts).split())[:160]

        self.recent_requests.append({
            "ts": time.time(),
            "session_id": turn_num,
            "topic": f"CC-Trace {trace_id[:8]} · Turn {turn_num}/{total_turns}",
            "query": query_line,
            "response_preview": response_preview,
            "cache_status": cache_status,
            "ttft_ms": round(ttft_ms, 1),
            "trace_id": trace_id[:8],
            "turn": turn_num,
            "total_turns": total_turns,
            "prefix_hit_pct": prefix_hit_pct,
            "scaled_in_tokens": scaled_in_tok,
        })
        if len(self.recent_requests) > 10:
            self.recent_requests = self.recent_requests[-10:]

        # 5 quick S3 probes on tenant bucket for live p50 / p99 telemetry
        s3_p50 = 0.0
        s3_p99 = 0.0
        try:
            s3 = get_s3_client(self.tenant_key)
            bucket = tcfg["bucket"]
            probe_ms: List[float] = []
            for _ in range(5):
                p0 = time.perf_counter()
                s3.list_objects_v2(Bucket=bucket, MaxKeys=10)
                probe_ms.append((time.perf_counter() - p0) * 1000.0)
            s3_p50 = statistics.median(probe_ms)
            s3_p99 = _percentile(probe_ms, 99)
        except Exception:
            pass

        return {
            "ts": time.time(),
            "workload_mode": "agentic_trace_replay",
            "ttft_ms": round(ttft_ms, 2),
            "tokens_per_sec": round(tok_s, 2),
            "s3_p50_ms": round(s3_p50, 2),
            "s3_p99_ms": round(s3_p99, 2),
            "ops_per_sec": round(1.0 / total_s, 2),
            "throughput_mbps": 0.0,
            "error_count": 0,
            "cache_status": cache_status,
            "session_id": turn_num,
        }

    def _evict_old_kv_blocks_if_needed(
        self,
        high_water_bytes: int = 15 * 1024 * 1024 * 1024,
        low_water_bytes: int = 12 * 1024 * 1024 * 1024,
    ) -> None:
        """Non-blocking LRU janitor: keeps KV tensor objects in the tenant bucket bounded to 12-15 GB.
        Never touches checkpoints/ or versioning-test/ objects."""
        if not self._gc_lock.acquire(blocking=False):
            return
        try:
            cfg = load_config()
            if cfg.get("mode") != "live":
                return
            tcfg = get_tenant_config(self.tenant_key)
            bucket = tcfg.get("bucket")
            if not bucket or not tcfg.get("access_key"):
                return
            s3 = get_s3_client(self.tenant_key)
            paginator = s3.get_paginator("list_objects_v2")
            kv_objs: List[Dict[str, Any]] = []
            total_kv_bytes = 0
            for page in paginator.paginate(Bucket=bucket):
                for obj in page.get("Contents", []):
                    key = obj.get("Key", "")
                    if key.startswith(("checkpoints/", "versioning-test/", "liveops-probe/")):
                        continue
                    if "@bfloat16" not in key and "@float16" not in key:
                        continue
                    size = int(obj.get("Size", 0))
                    kv_objs.append({"Key": key, "Size": size, "LastModified": obj.get("LastModified")})
                    total_kv_bytes += size

            if total_kv_bytes <= high_water_bytes:
                return

            kv_objs.sort(key=lambda o: o["LastModified"].timestamp() if o.get("LastModified") else 0.0)
            to_delete: List[Dict[str, str]] = []
            for obj in kv_objs:
                if total_kv_bytes <= low_water_bytes:
                    break
                to_delete.append({"Key": obj["Key"]})
                total_kv_bytes -= obj["Size"]

            for i in range(0, len(to_delete), 500):
                batch = to_delete[i : i + 500]
                if batch:
                    s3.delete_objects(Bucket=bucket, Delete={"Objects": batch, "Quiet": True})
        except Exception:
            pass
        finally:
            self._gc_lock.release()

    def _evict_old_noisy_blobs_if_needed(
        self,
        high_water_bytes: int = 3 * 1024 * 1024 * 1024,
        low_water_bytes: int = int(2.2 * 1024 * 1024 * 1024),
    ) -> None:
        """Non-blocking LRU janitor for Tenant B Noisy Neighbor blobs: breathes cleanly between 2.2 GB and 3.0 GB."""
        if not self._gc_lock.acquire(blocking=False):
            return
        try:
            cfg = load_config()
            if cfg.get("mode") != "live":
                return
            tcfg = get_tenant_config(self.tenant_key)
            bucket = tcfg.get("bucket")
            if not bucket or not tcfg.get("access_key"):
                return
            s3 = get_s3_client(self.tenant_key)
            prefix = f"noisy-burst/{self.tenant_key}/"
            paginator = s3.get_paginator("list_objects_v2")
            blobs: List[Dict[str, Any]] = []
            total_bytes = 0
            for page in paginator.paginate(Bucket=bucket, Prefix=prefix):
                for obj in page.get("Contents", []):
                    size = int(obj.get("Size", 0))
                    blobs.append({"Key": obj["Key"], "Size": size, "LastModified": obj.get("LastModified")})
                    total_bytes += size

            if total_bytes <= high_water_bytes:
                return

            blobs.sort(key=lambda o: o["LastModified"].timestamp() if o.get("LastModified") else 0.0)
            to_delete: List[Dict[str, str]] = []
            deleted_keys = set()
            for obj in blobs:
                if total_bytes <= low_water_bytes:
                    break
                to_delete.append({"Key": obj["Key"]})
                deleted_keys.add(obj["Key"])
                total_bytes -= obj["Size"]

            for i in range(0, len(to_delete), 500):
                batch = to_delete[i : i + 500]
                if batch:
                    s3.delete_objects(Bucket=bucket, Delete={"Objects": batch, "Quiet": True})

            if deleted_keys:
                self._key_ring = [k for k in self._key_ring if k not in deleted_keys]
        except Exception:
            pass
        finally:
            self._gc_lock.release()


class LoadGeneratorManager:
    def __init__(self):
        self.workers: Dict[str, TenantWorkloadWorker] = {
            "tenant_a": TenantWorkloadWorker("tenant_a"),
            "tenant_b": TenantWorkloadWorker("tenant_b"),
        }

    def get(self, tenant_key: str) -> TenantWorkloadWorker:
        if tenant_key not in self.workers:
            raise KeyError(f"Unknown tenant slot: {tenant_key}")
        return self.workers[tenant_key]

    def status_all(self) -> Dict[str, Any]:
        return {k: w.status() for k, w in self.workers.items()}


load_manager = LoadGeneratorManager()
