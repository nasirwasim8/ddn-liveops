"""24-hour time-series metrics, summary stats, event markers, and CSV export."""
from typing import Any, Dict, Optional

from fastapi import APIRouter, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from app.core.config import get_tenant_config, load_config
from app.core.metrics_store import metrics_store
from app.services.dashboard_analyzer import analyze_dashboard
from app.services.load_generator import load_manager
from app.services.workload_manager import get_gpu_status, get_vllm_status

router = APIRouter()


class CreateEventRequest(BaseModel):
    category: str = "manual"
    label: str
    tenant: str = ""
    duration_ms: float = 0.0
    status: str = "success"
    details: Optional[Dict[str, Any]] = None


@router.get("/metrics/timeseries")
def get_timeseries(
    hours: float = Query(24.0, ge=0.05, le=168.0),
    tenant: Optional[str] = Query(None),
    max_points: int = Query(300, ge=20, le=2000),
):
    points = metrics_store.query_metrics(hours=hours, tenant=tenant, max_points=max_points)
    events = metrics_store.query_events(hours=hours)
    return {"hours": hours, "points": points, "events": events}


@router.get("/metrics/summary")
def get_metrics_summary(hours: float = Query(24.0, ge=0.05, le=168.0)):
    return metrics_store.get_summary(hours=hours)


@router.get("/metrics/analyze")
def get_dashboard_analysis(
    hours: float = Query(0.25, ge=0.05, le=168.0),
    use_llm: bool = Query(False),
):
    return analyze_dashboard(hours=hours, use_llm=use_llm)


@router.get("/metrics/export.csv")
def export_metrics_csv(hours: float = Query(24.0, ge=0.05, le=168.0)):
    csv_text = metrics_store.export_csv(hours=hours)
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=liveops_24h_metrics.csv"},
    )


@router.get("/metrics/report-data")
def get_report_data(hours: float = Query(24.0, ge=0.05, le=168.0)):
    """Structured live validation payload for the 1-click executive Proof Report (HTML/PDF)."""
    rows = metrics_store.query_metrics(hours=hours, max_points=100000)
    chart_points = metrics_store.query_metrics(hours=hours, max_points=180)
    events = metrics_store.query_events(hours=hours)
    checkpoints = metrics_store.list_checkpoints(limit=10)
    summary = metrics_store.get_summary(hours=hours)

    total_samples = len(rows)
    total_errors = sum(int(r.get("error_count") or 0) for r in rows)
    fulfilled = [r for r in rows if int(r.get("error_count") or 0) == 0]
    vllm_rows = [
        r for r in fulfilled
        if str(r.get("workload_mode") or "").startswith(("vllm_inference", "agentic_trace_replay"))
    ]
    soak_rows = [r for r in fulfilled if str(r.get("workload_mode") or "").startswith("s3_soak")]
    noisy_rows = [r for r in fulfilled if str(r.get("workload_mode") or "").startswith("noisy_neighbor")]

    prefill_rows = [r for r in vllm_rows if r.get("cache_status") == "kv_miss_prefill"]
    reuse_rows = [r for r in vllm_rows if r.get("cache_status") == "kv_hit_reuse"]

    def _avg(items, field):
        vals = [float(x.get(field) or 0) for x in items if float(x.get(field) or 0) > 0]
        return round(sum(vals) / len(vals), 2) if vals else 0.0

    def _max(items, field):
        vals = [float(x.get(field) or 0) for x in items if float(x.get(field) or 0) > 0]
        return round(max(vals), 2) if vals else 0.0

    tagged_vllm = len(prefill_rows) + len(reuse_rows)
    kv_reuse_pct = round((len(reuse_rows) / tagged_vllm) * 100.0, 1) if tagged_vllm else 0.0

    cfg = load_config()
    t_a = get_tenant_config("tenant_a")
    t_b = get_tenant_config("tenant_b")

    return {
        "generated_at": __import__("time").time(),
        "window_hours": hours,
        "mode": cfg.get("mode", "live"),
        "environment": {
            "gpu": get_gpu_status(),
            "vllm_a": get_vllm_status("tenant_a"),
            "tenant_a": {"name": t_a.get("name", "red"), "bucket": t_a.get("bucket", "liveops-kv-a")},
            "tenant_b": {
                "name": t_b.get("name", "liveops-tenant-b"),
                "bucket": t_b.get("bucket", "liveops-kv-b"),
                "provisioned": bool(t_b.get("provisioned", False)),
            },
            "workers": load_manager.status_all(),
        },
        "kpis": {
            "uptime_seconds": summary.get("uptime_seconds", 0.0),
            "total_samples": total_samples,
            "fulfilled_count": len(fulfilled),
            "total_errors": total_errors,
            "vllm_requests": len(vllm_rows),
            "prefill_count": len(prefill_rows),
            "reuse_count": len(reuse_rows),
            "kv_reuse_pct": kv_reuse_pct,
            "avg_ttft_ms": _avg(vllm_rows, "ttft_ms"),
            "avg_prefill_ttft_ms": _avg(prefill_rows, "ttft_ms"),
            "avg_reuse_ttft_ms": _avg(reuse_rows, "ttft_ms"),
            "avg_tokens_per_sec": _avg(vllm_rows, "tokens_per_sec"),
            "s3_p50_ms": _avg(fulfilled, "s3_p50_ms"),
            "s3_p99_ms": _avg(fulfilled, "s3_p99_ms"),
            "peak_s3_p99_ms": _max(fulfilled, "s3_p99_ms"),
            "soak_batches": len(soak_rows),
            "noisy_batches": len(noisy_rows),
        },
        "points": chart_points,
        "events": events,
        "checkpoints": checkpoints,
        "qos_result": _get_qos_result(),
    }


def _get_qos_result():
    try:
        from app.routers.qos import get_latest_qos_result
        return get_latest_qos_result()
    except Exception:
        return None


@router.get("/events")
def list_events(hours: float = Query(24.0, ge=0.05, le=168.0)):
    return {"events": metrics_store.query_events(hours=hours)}


@router.post("/events")
def post_event(req: CreateEventRequest):
    ev = metrics_store.record_event(
        category=req.category,
        label=req.label,
        tenant=req.tenant,
        duration_ms=req.duration_ms,
        status=req.status,
        details=req.details,
    )
    return {"status": "recorded", "event": ev}
