"""Health, uptime, resource guard, and isolated Live Ops configuration endpoints."""
import time
from typing import Any, Dict, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.config import get_s3_client, get_tenant_config, load_config, sanitize_config, save_config
from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager
from app.services.workload_manager import check_kv_demo_guard, get_gpu_status, get_vllm_status

router = APIRouter()


class ConfigUpdate(BaseModel):
    mode: Optional[str] = None
    mgmt_server: Optional[str] = None
    mgmt_user: Optional[str] = None
    mgmt_password: Optional[str] = None
    ssh_host: Optional[str] = None
    ssh_port: Optional[int] = None
    ssh_user: Optional[str] = None
    ssh_password: Optional[str] = None
    s3_endpoint: Optional[str] = None
    s3_verify_ssl: Optional[bool] = None
    tenants: Optional[Dict[str, Any]] = None


@router.get("/health")
def get_health():
    cfg = load_config()
    started_at = metrics_store.get_started_at()
    return {
        "status": "ok",
        "app": "ddn-liveops",
        "mode": cfg.get("mode", "dryrun"),
        "started_at": started_at,
        "uptime_seconds": round(max(0.0, time.time() - started_at), 1),
        "gpu": get_gpu_status(),
        "kv_demo_guard": check_kv_demo_guard(),
        "workers": load_manager.status_all(),
        "vllm": {
            "tenant_a": get_vllm_status("tenant_a"),
            "tenant_b": get_vllm_status("tenant_b"),
        },
    }


@router.get("/config")
def get_config():
    return sanitize_config(load_config())


@router.put("/config")
def put_config(req: ConfigUpdate):
    cfg = load_config()
    data = req.model_dump(exclude_none=True)
    for k, v in data.items():
        if k == "tenants" and isinstance(v, dict):
            for slot, tvals in v.items():
                if slot in cfg["tenants"] and isinstance(tvals, dict):
                    for tk, tv in tvals.items():
                        if tk in ("secret_key", "access_key") and isinstance(tv, str) and "••••" in tv:
                            continue
                        cfg["tenants"][slot][tk] = tv
        else:
            if k in ("mgmt_password", "ssh_password") and v == "••••••••":
                continue
            cfg[k] = v
    try:
        save_config(cfg)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    return {"status": "saved", "config": sanitize_config(cfg)}


@router.post("/config/test-s3")
def test_s3_connection(tenant_key: str = "tenant_a"):
    """Verify S3 connectivity and bucket access for the specified tenant."""
    tcfg = get_tenant_config(tenant_key)
    bucket = tcfg.get("bucket", "")
    endpoint = tcfg.get("endpoint") or load_config().get("s3_endpoint", "")
    t0 = time.perf_counter()
    try:
        s3 = get_s3_client(tenant_key)
        s3.head_bucket(Bucket=bucket)
        resp = s3.list_objects_v2(Bucket=bucket, MaxKeys=100)
        obj_count = resp.get("KeyCount", len(resp.get("Contents", [])))
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "connected": True,
            "tenant_key": tenant_key,
            "tenant_name": tcfg.get("name"),
            "endpoint": endpoint,
            "bucket": bucket,
            "object_count": obj_count,
            "latency_ms": latency_ms,
            "message": f"Connected to '{bucket}' on {endpoint} ({obj_count} objects, {latency_ms} ms).",
        }
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        return {
            "connected": False,
            "tenant_key": tenant_key,
            "tenant_name": tcfg.get("name"),
            "endpoint": endpoint,
            "bucket": bucket,
            "latency_ms": latency_ms,
            "message": f"S3 connection failed: {exc}",
        }
