"""
Reset Router:
Prepares the environment for repeat sessions:
- Stops Job B
- Resets Tenant B provisioned state (and optionally cleans Tenant B bucket in live mode)
- Clears event markers, checkpoints, and Tenant B metrics
- Keeps Tenant A soak running uninterrupted (unless full_reset=True)
"""
import time

from fastapi import APIRouter
from pydantic import BaseModel

from app.core.config import get_s3_client, get_tenant_config, load_config, update_tenant_config
from app.core.metrics_store import metrics_store
from app.services.load_generator import load_manager

router = APIRouter()


class ResetRequest(BaseModel):
    clear_tenant_a_metrics: bool = False
    delete_tenant_b_objects: bool = True


@router.post("/reset")
def reset_environment(req: ResetRequest):
    cfg = load_config()
    actions = []

    # 1. Stop Job B if running and clear its activity
    worker_b = load_manager.get("tenant_b")
    if worker_b.running:
        worker_b.stop()
        actions.append("Stopped Tenant B workload")
    worker_b.clear_activity()

    # 2. Optionally clean Tenant B objects in live mode
    t_b = get_tenant_config("tenant_b")
    objects_deleted = 0
    if req.delete_tenant_b_objects and cfg.get("mode") == "live" and t_b.get("access_key"):
        try:
            s3 = get_s3_client("tenant_b")
            bucket = t_b["bucket"]
            resp = s3.list_objects_v2(Bucket=bucket, MaxKeys=1000)
            keys = [{"Key": o["Key"]} for o in resp.get("Contents", [])]
            if keys:
                s3.delete_objects(Bucket=bucket, Delete={"Objects": keys})
                objects_deleted = len(keys)
            actions.append(f"Deleted {objects_deleted} objects from '{bucket}'")
        except Exception as exc:
            actions.append(f"Skipped Tenant B S3 cleanup: {str(exc)[:120]}")

    # 3. Mark Tenant B as unprovisioned so it can be onboarded live again
    update_tenant_config("tenant_b", {"provisioned": False})
    actions.append("Reset Tenant B state to ready-for-onboarding")

    # 4. Clear Tenant B metrics, event markers, and checkpoints (keeping Tenant A soak intact)
    db_counts = metrics_store.reset_for_repeat(clear_tenant_a_metrics=req.clear_tenant_a_metrics)
    if req.clear_tenant_a_metrics:
        metrics_store.set_started_at(time.time())
        load_manager.get("tenant_a").clear_activity()
        actions.append("Reset 24h uptime clock, cleared all metrics & live activity history")
    else:
        actions.append("Cleared Tenant B metrics, event markers, and checkpoints (Tenant A soak preserved)")

    return {
        "status": "reset_complete",
        "tenant_a_running": load_manager.get("tenant_a").running,
        "db_counts": db_counts,
        "objects_deleted": objects_deleted,
        "actions": actions,
    }
