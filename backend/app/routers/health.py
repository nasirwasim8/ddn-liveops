"""Health, uptime, resource guard, and isolated Live Ops configuration endpoints."""
import json
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.core.config import get_s3_client, get_tenant_config, load_config, sanitize_config, save_config
from app.core.infinia_mgmt import ssh_exec, strip_ansi
from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager
from app.services.workload_manager import check_kv_demo_guard, get_gpu_status, get_vllm_status

router = APIRouter()

_DATA_PLANE_CACHE: Dict[str, Any] = {"ts": 0.0, "payload": None}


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


@router.get("/health/data-plane")
def get_unified_data_plane(refresh: bool = Query(False)):
    """Live snapshot of DDN Infinia unified data plane services (S3, KV Cache, POSIX) via redcli."""
    now = time.time()
    if not refresh and _DATA_PLANE_CACHE["payload"] and (now - _DATA_PLANE_CACHE["ts"]) < 30.0:
        return _DATA_PLANE_CACHE["payload"]

    t0 = time.perf_counter()
    cfg = load_config()
    t_a = get_tenant_config("tenant_a")
    tenant_name = t_a.get("name", "red")

    services: List[Dict[str, Any]] = []
    cluster_name = "cluster-1"
    kvcache_enabled = False
    error_msg: Optional[str] = None

    try:
        rc1, out1, err1 = ssh_exec(f"redcli service list -t {tenant_name} -o json", timeout=15)
        raw_svc = strip_ansi(out1 or "")
        json_start = raw_svc.find("{")
        if rc1 == 0 and json_start >= 0:
            parsed = json.loads(raw_svc[json_start:])
            items = parsed.get("data", {}).get("items") or []
            for it in items:
                scope = str(it.get("scope") or "")
                if "/" in scope:
                    cluster_name = scope.split("/")[0]
                proto = str(it.get("protocol") or "").lower()
                if proto == "kvcache":
                    kvcache_enabled = True
                services.append({
                    "name": it.get("name", ""),
                    "protocol": proto,
                    "service_type": it.get("servicetype", ""),
                    "dataset": it.get("dataset", ""),
                    "dp_profile": it.get("dpprofile", ""),
                    "scope": scope,
                    "used_bytes": int(it.get("used_bytes") or 0),
                    "quota_bytes": int(it.get("bulk_quota") or 0),
                })

        rc2, out2, _ = ssh_exec("redcli cluster tunable kvcache status", timeout=10)
        if rc2 == 0 and "enabled" in strip_ansi(out2 or "").lower():
            kvcache_enabled = True

        kv_tunables: Dict[str, str] = {}
        rc3, out3, _ = ssh_exec("redcli cluster tunable list | grep kvcache", timeout=10)
        if rc3 == 0:
            for ln in strip_ansi(out3 or "").splitlines():
                parts = [p.strip() for p in ln.split("|") if p.strip()]
                if len(parts) >= 2 and parts[0].startswith("kvcache_"):
                    kv_tunables[parts[0]] = parts[1]
    except Exception as exc:
        error_msg = str(exc)
        kv_tunables = {}

    # Sort S3 -> KV Cache -> POSIX for clean executive display
    order = {"s3": 0, "kvcache": 1, "posix": 2}
    services.sort(key=lambda s: (order.get(s.get("protocol", ""), 9), s.get("name", "")))

    payload = {
        "cluster": cluster_name,
        "tenant": tenant_name,
        "kvcache_enabled": kvcache_enabled,
        "kv_eviction": {
            "policy": kv_tunables.get("kvcache_evict_policy", "EVICT_OLDEST"),
            "high_pct": int(kv_tunables.get("kvcache_evict_high_threshold", "80") or 80),
            "low_pct": int(kv_tunables.get("kvcache_evict_low_threshold", "60") or 60),
            "bg_enabled": kv_tunables.get("kvcache_bg_enabled", "false").lower() == "true",
        },
        "services": services,
        "latency_ms": round((time.perf_counter() - t0) * 1000.0, 1),
        "checked_at": now,
        "error": error_msg,
    }
    if not error_msg:
        _DATA_PLANE_CACHE["ts"] = now
        _DATA_PLANE_CACHE["payload"] = payload
    return payload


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
