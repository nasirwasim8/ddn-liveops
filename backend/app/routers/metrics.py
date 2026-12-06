"""24-hour time-series metrics, summary stats, event markers, and CSV export."""
from typing import Any, Dict, Optional

from fastapi import APIRouter, Query
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from app.core.metrics_store import metrics_store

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


@router.get("/metrics/export.csv")
def export_metrics_csv(hours: float = Query(24.0, ge=0.05, le=168.0)):
    csv_text = metrics_store.export_csv(hours=hours)
    return PlainTextResponse(
        content=csv_text,
        media_type="text/csv",
        headers={"Content-Disposition": "attachment; filename=liveops_24h_metrics.csv"},
    )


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
