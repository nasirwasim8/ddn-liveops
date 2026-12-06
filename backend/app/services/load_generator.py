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
from typing import Any, Dict, List, Optional

import requests

from app.core.config import ensure_bucket, get_s3_client, get_tenant_config, load_config
from app.core.metrics_store import metrics_store

SAMPLE_PROMPTS = [
    (
        "You are an enterprise storage architect. Summarize the key operational requirements "
        "for running multi-tenant LLM inference on DDN Infinia object storage with LMCache KV offload, "
        "covering tenant isolation, p99 time-to-first-token stability, and recovery time objectives."
    ),
    (
        "Explain how prefix caching and KV-cache tiering from GPU HBM to high-throughput object storage "
        "reduce prefill latency for long-context enterprise RAG and multi-turn customer support workloads."
    ),
    (
        "Compare noisy-neighbour performance isolation strategies when two inference services share "
        "an object storage cluster under continuous 24-hour soak load and concurrent administrative tasks."
    ),
]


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
        self.interval_sec = 3.0
        self.object_kb = 256
        self.ops_per_tick = 6
        self.started_at: Optional[float] = None
        self.last_sample: Dict[str, Any] = {}
        self.last_error: Optional[str] = None
        self.total_ops = 0
        self._key_ring: List[str] = []

    def start(self, workload_mode: str = "s3_soak", interval_sec: float = 3.0, object_kb: int = 256) -> Dict[str, Any]:
        if self.running:
            return self.status()
        self.workload_mode = workload_mode
        self.interval_sec = max(1.0, float(interval_sec))
        self.object_kb = max(16, min(4096, int(object_kb)))
        self._stop_event.clear()
        self.running = True
        self.started_at = time.time()
        self.last_error = None
        self._thread = threading.Thread(target=self._run_loop, name=f"liveops-{self.tenant_key}", daemon=True)
        self._thread.start()
        metrics_store.record_event(
            category="workload",
            label=f"Started {self.tenant_key} ({workload_mode})",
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
        metrics_store.record_event(
            category="workload",
            label=f"Stopped {self.tenant_key}",
            tenant=self.tenant_key,
            status="success",
        )
        return self.status()

    def status(self) -> Dict[str, Any]:
        tcfg = get_tenant_config(self.tenant_key)
        return {
            "tenant_key": self.tenant_key,
            "tenant_name": tcfg.get("name"),
            "bucket": tcfg.get("bucket"),
            "vllm_port": tcfg.get("vllm_port"),
            "running": self.running,
            "workload_mode": self.workload_mode,
            "interval_sec": self.interval_sec,
            "object_kb": self.object_kb,
            "started_at": self.started_at,
            "uptime_seconds": round(time.time() - self.started_at, 1) if (self.running and self.started_at) else 0.0,
            "total_ops": self.total_ops,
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
        t0 = time.perf_counter()

        for i in range(self.ops_per_tick):
            op_start = time.perf_counter()
            try:
                if i % 2 == 0 or not self._key_ring:
                    key = f"kv-soak/{self.tenant_key}/chunk-{int(time.time() * 1000)}-{i}.bin"
                    s3.put_object(Bucket=bucket, Key=key, Body=payload)
                    self._key_ring.append(key)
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
        }

    def _tick_vllm(self) -> Dict[str, Any]:
        """Real streaming inference request to per-tenant vLLM + LMCache endpoint."""
        tcfg = get_tenant_config(self.tenant_key)
        port = tcfg.get("vllm_port", 11010)
        model = tcfg.get("model", "meta-llama/Llama-3.1-8B-Instruct")
        url = f"http://127.0.0.1:{port}/v1/chat/completions"
        prompt = random.choice(SAMPLE_PROMPTS)

        t0 = time.perf_counter()
        first_token_time: Optional[float] = None
        token_chunks = 0

        with requests.post(
            url,
            json={
                "model": model,
                "messages": [{"role": "user", "content": prompt}],
                "max_tokens": 96,
                "temperature": 0.2,
                "stream": True,
            },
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
                except Exception:
                    continue

        total_s = max(0.001, time.perf_counter() - t0)
        ttft_ms = ((first_token_time - t0) * 1000.0) if first_token_time else (total_s * 1000.0)
        decode_s = max(0.001, (time.perf_counter() - (first_token_time or t0)))
        tok_s = token_chunks / decode_s if token_chunks else 0.0
        self.total_ops += 1

        # Quick S3 probe on the tenant's bucket alongside inference
        s3_p50 = 0.0
        s3_p99 = 0.0
        try:
            s3 = get_s3_client(self.tenant_key)
            bucket = tcfg["bucket"]
            p0 = time.perf_counter()
            s3.list_objects_v2(Bucket=bucket, MaxKeys=10)
            s3_p50 = (time.perf_counter() - p0) * 1000.0
            s3_p99 = s3_p50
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
        }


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
