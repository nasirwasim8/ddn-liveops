"""
Checkpoint & Restore Router:
- Timed application-level KV/state checkpoint -> stop -> restart -> restore drill
- S3 object versioning point-in-time restore validation
"""
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.core.metrics_store import metrics_store
from app.services.checkpoint_service import (
    HONESTY_DISCLAIMER,
    real_step1_snapshot_kv,
    real_step2_kill_vllm,
    real_step3_restart_and_restore,
    run_checkpoint_restore_drill,
    run_s3_versioning_restore_test,
)

router = APIRouter()


class CheckpointRequest(BaseModel):
    tenant_key: str = "tenant_a"


@router.get("/checkpoints")
def list_checkpoints():
    return {
        "disclaimer": HONESTY_DISCLAIMER,
        "is_infinia_storage_snapshot": False,
        "runs": metrics_store.list_checkpoints(limit=25),
    }


@router.post("/checkpoints/run")
def run_checkpoint(req: CheckpointRequest):
    if req.tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=400, detail="Invalid tenant_key")
    try:
        return run_checkpoint_restore_drill(req.tenant_key)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/checkpoints/versioning-test")
def run_versioning_test(req: CheckpointRequest):
    if req.tenant_key not in ("tenant_a", "tenant_b"):
        raise HTTPException(status_code=400, detail="Invalid tenant_key")
    return run_s3_versioning_restore_test(req.tenant_key)


@router.post("/checkpoints/real/step1-snapshot")
def api_real_step1(req: CheckpointRequest):
    try:
        return real_step1_snapshot_kv(req.tenant_key)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/checkpoints/real/step2-kill")
def api_real_step2(req: CheckpointRequest):
    try:
        return real_step2_kill_vllm(req.tenant_key)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.post("/checkpoints/real/step3-restart")
def api_real_step3(req: CheckpointRequest):
    try:
        return real_step3_restart_and_restore(req.tenant_key)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
