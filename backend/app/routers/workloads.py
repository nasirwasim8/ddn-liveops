"""
Workloads Router:
- Start/stop Job A (Tenant A) and Job B (Tenant B) in s3_soak or vllm_inference mode
- GPU VRAM telemetry + one-click Pause/Restore KV Demo (ddn-vllm)
- One-click Launch/Stop isolated Live Ops vLLM (:11010/:11011) + live CLI terminal logs
- Generate isolated per-tenant LMCache YAML
"""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import get_tenant_config, load_config
from app.services.load_generator import load_manager
from app.services.workload_manager import (
    check_kv_demo_guard,
    generate_lmcache_yaml,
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
    gpu_mem: float = 0.88


@router.get("/workloads")
def get_workloads():
    return {
        "mode": load_config().get("mode", "dryrun"),
        "gpu": get_gpu_status(),
        "kv_demo_guard": check_kv_demo_guard(),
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
        return launch_liveops_vllm(tenant_key=tenant_key, model_path=req.model_path, gpu_mem=req.gpu_mem)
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
    if req.workload_mode == "vllm_inference" and load_config().get("mode") == "live":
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


@router.get("/workloads/{tenant_key}/lmcache-config")
def get_lmcache_config(tenant_key: str):
    if tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=404, detail="Invalid tenant_key")
    return generate_lmcache_yaml(tenant_key)
