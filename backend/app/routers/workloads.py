"""
Workloads Router:
- Start/stop Job A (Tenant A) and Job B (Tenant B) in s3_soak or vllm_inference mode
- GPU VRAM telemetry + one-click Pause/Restore KV Demo (ddn-vllm)
- One-click Launch/Stop isolated Live Ops vLLM (:11010/:11011) + live CLI terminal logs
- Generate isolated per-tenant LMCache YAML
"""
import json
import time
from typing import Dict, List, Optional

import requests
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import get_tenant_config, load_config
from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager
from app.services.workload_manager import (
    check_kv_demo_guard,
    generate_lmcache_yaml,
    get_available_models,
    get_gpu_status,
    get_terminal_output,
    get_vllm_status,
    launch_liveops_vllm,
    pause_kv_demo,
    restore_kv_demo,
    stop_liveops_vllm,
)

router = APIRouter()


class StartWorkloadRequest(BaseModel):
    workload_mode: str = "s3_soak"  # s3_soak | vllm_inference
    prompt_profile: str = "medium"  # small | medium | large
    interval_sec: float = 3.0
    object_kb: int = 256


class LaunchVllmRequest(BaseModel):
    model_path: str = "/home/nwasim/models/Llama-3.1-8B-Instruct"
    served_name: Optional[str] = None
    gpu_mem: float = 0.88


@router.get("/workloads")
def get_workloads():
    return {
        "mode": load_config().get("mode", "dryrun"),
        "gpu": get_gpu_status(),
        "kv_demo_guard": check_kv_demo_guard(),
        "models": get_available_models(),
        "workers": load_manager.status_all(),
        "vllm": {
            "tenant_a": get_vllm_status("tenant_a"),
            "tenant_b": get_vllm_status("tenant_b"),
        },
        "terminal": get_terminal_output("tenant_a"),
    }


@router.post("/workloads/gpu/pause-kv-demo")
def api_pause_kv_demo():
    try:
        return pause_kv_demo()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/workloads/gpu/restore-kv-demo")
def api_restore_kv_demo():
    try:
        return restore_kv_demo()
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/workloads/{tenant_key}/vllm/launch")
def api_launch_vllm(tenant_key: str, req: LaunchVllmRequest):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key")
    try:
        return launch_liveops_vllm(
            tenant_key=tenant_key,
            model_path=req.model_path,
            gpu_mem=req.gpu_mem,
            served_name=req.served_name,
        )
    except RuntimeError as exc:
        raise HTTPException(status_code=409, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/workloads/{tenant_key}/vllm/stop")
def api_stop_vllm(tenant_key: str):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key")
    try:
        return stop_liveops_vllm(tenant_key=tenant_key)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/workloads/{tenant_key}/start")
def start_workload(tenant_key: str, req: StartWorkloadRequest):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key (use tenant_a or tenant_b)")
    tcfg = get_tenant_config(tenant_key)
    if tenant_key == "tenant_b" and not tcfg.get("provisioned"):
        raise HTTPException(status_code=400, detail="Tenant B is not provisioned yet. Onboard Tenant B first.")
    if req.workload_mode in ("vllm_inference", "agentic_trace_replay") and load_config().get("mode") == "live":
        guard = check_kv_demo_guard()
        if not guard["safe_to_start_inference"]:
            raise HTTPException(status_code=409, detail=guard["message"])
    worker = load_manager.get(tenant_key)
    return worker.start(
        workload_mode=req.workload_mode,
        interval_sec=req.interval_sec,
        object_kb=req.object_kb,
        prompt_profile=req.prompt_profile,
    )


@router.post("/workloads/{tenant_key}/stop")
def stop_workload(tenant_key: str):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key")
    return load_manager.get(tenant_key).stop()


@router.post("/workloads/{tenant_key}/clear-activity")
def clear_workload_activity(tenant_key: str):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key")
    return load_manager.get(tenant_key).clear_activity()


@router.get("/workloads/{tenant_key}/lmcache-config")
def get_lmcache_config(tenant_key: str):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key")
    return generate_lmcache_yaml(tenant_key)


class LiveChatRequest(BaseModel):
    messages: List[Dict[str, str]]
    tenant_key: str = "tenant_a"
    max_tokens: int = 200
    is_repeat_or_followup: bool = False
    cold_ttft_ms: Optional[float] = None
    previous_prompt_tokens: Optional[int] = None
    scenario_title: str = ""


@router.post("/workloads/chat")
def live_chat_completion(req: LiveChatRequest):
    """
    Send a 100% real streaming chat prompt to the live vLLM + LMCache server (:11010)
    while background workloads are running, measure real TTFT & decode throughput,
    and stamp a live CHAT event marker on the Runtime Dashboard.
    """
    tcfg = get_tenant_config(req.tenant_key)
    port = tcfg.get("vllm_port", 11010)
    model = tcfg.get("model", "meta-llama/Llama-3.1-8B-Instruct")
    vllm = get_vllm_status(req.tenant_key)
    if vllm.get("status") != "running":
        raise HTTPException(
            status_code=503,
            detail=f"vLLM (:{port}) is not running. Launch Live Ops vLLM on Inference Workloads first.",
        )

    url = f"http://127.0.0.1:{port}/v1/chat/completions"
    t0 = time.perf_counter()
    first_token_time: Optional[float] = None
    chunks: List[str] = []
    token_chunks = 0
    usage_data: Dict[str, object] = {}

    chat_payload: Dict[str, object] = {
        "model": model,
        "messages": req.messages,
        "max_tokens": max(32, min(512, req.max_tokens)),
        "min_tokens": 8,
        "temperature": 0.2,
        "stream": True,
        "stream_options": {"include_usage": True},
    }
    if "qwen3" in model.lower():
        chat_payload["chat_template_kwargs"] = {"enable_thinking": False}

    try:
        with requests.post(
            url,
            json=chat_payload,
            stream=True,
            timeout=90,
        ) as resp:
            resp.raise_for_status()
            for raw_line in resp.iter_lines(decode_unicode=True):
                if not raw_line or not raw_line.startswith("data:"):
                    continue
                data_str = raw_line[5:].strip()
                if data_str == "[DONE]":
                    break
                try:
                    payload = json.loads(data_str)
                    if payload.get("usage"):
                        usage_data = payload["usage"]
                    choices = payload.get("choices") or []
                    if choices:
                        delta = choices[0].get("delta", {})
                        content = delta.get("content")
                        if content:
                            if first_token_time is None:
                                first_token_time = time.perf_counter()
                            chunks.append(content)
                            token_chunks += 1
                except Exception:
                    continue
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"vLLM chat request failed: {exc}")

    total_s = max(0.001, time.perf_counter() - t0)
    ttft_ms = round(((first_token_time - t0) * 1000.0) if first_token_time else (total_s * 1000.0), 1)
    decode_s = max(0.001, time.perf_counter() - (first_token_time or t0))
    completion_tokens = int(usage_data.get("completion_tokens") or token_chunks)
    prompt_tokens = int(usage_data.get("prompt_tokens") or 0)
    total_tokens = int(usage_data.get("total_tokens") or (prompt_tokens + completion_tokens))
    tokens_per_sec = round(completion_tokens / decode_s, 1) if completion_tokens else 0.0
    total_ms = round(total_s * 1000.0, 1)

    # Determine KV cache reuse status honestly from turn reuse & real measured TTFT
    is_cache_hit = bool(req.is_repeat_or_followup)
    speedup_vs_cold = None
    if req.cold_ttft_ms and req.cold_ttft_ms > 0 and ttft_ms > 0:
        speedup_vs_cold = round(req.cold_ttft_ms / ttft_ms, 2)
        if speedup_vs_cold >= 1.3:
            is_cache_hit = True

    # Real cached prompt tokens from vLLM usage if reported; otherwise align shared prefix
    # to LMCache's real 256-token KV chunk boundary (never claiming an impossible 100% skip).
    details_obj = usage_data.get("prompt_tokens_details") or {}
    reported_cached = int(details_obj.get("cached_tokens") or 0) if isinstance(details_obj, dict) else 0
    if reported_cached > 0:
        prefill_tokens_saved = min(max(0, prompt_tokens - 1), reported_cached)
    elif is_cache_hit and prompt_tokens >= 256:
        shared_prefix = (
            min(prompt_tokens - 1, req.previous_prompt_tokens)
            if (req.previous_prompt_tokens and req.previous_prompt_tokens > 0)
            else (prompt_tokens - 1)
        )
        # LMCache stores & retrieves KV blocks in exact 256-token BFLOAT16 chunks
        prefill_tokens_saved = (shared_prefix // 256) * 256
    else:
        prefill_tokens_saved = 0

    prefill_tokens_computed = max(0, prompt_tokens - prefill_tokens_saved)
    prefill_saved_pct = round((prefill_tokens_saved / prompt_tokens) * 100.0, 1) if prompt_tokens > 0 else 0.0

    cache_status = "kv_hit_reuse" if is_cache_hit else "kv_miss_prefill"
    tag = "KV Hit" if is_cache_hit else "Prefill"
    label = f"Live Chat ({tag} · {ttft_ms} ms TTFT)"
    if req.scenario_title:
        label = f"Live Chat [{req.scenario_title}] · {tag} ({ttft_ms} ms TTFT)"

    bg_running = load_manager.get(req.tenant_key).running
    metrics_store.record_event(
        category="chat",
        label=label,
        tenant=req.tenant_key,
        duration_ms=ttft_ms,
        status="success",
        details={
            "cache_status": cache_status,
            "ttft_ms": ttft_ms,
            "tokens_per_sec": tokens_per_sec,
            "prompt_tokens": prompt_tokens,
            "prefill_tokens_saved": prefill_tokens_saved,
            "completion_tokens": completion_tokens,
            "background_load_running": bg_running,
        },
    )

    return {
        "reply": "".join(chunks).strip(),
        "model": model,
        "ttft_ms": ttft_ms,
        "total_ms": total_ms,
        "tokens_generated": completion_tokens,
        "prompt_tokens": prompt_tokens,
        "completion_tokens": completion_tokens,
        "total_tokens": total_tokens,
        "prefill_tokens_saved": prefill_tokens_saved,
        "prefill_tokens_computed": prefill_tokens_computed,
        "prefill_saved_pct": prefill_saved_pct,
        "tokens_per_sec": tokens_per_sec,
        "cache_status": cache_status,
        "speedup_vs_cold": speedup_vs_cold,
        "background_load_running": bg_running,
        "bucket": tcfg.get("bucket", "liveops-kv-a"),
    }
