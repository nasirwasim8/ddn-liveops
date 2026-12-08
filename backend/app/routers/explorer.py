"""
Infinia Explorer Router (copied/adapted cleanly from Infinia 101, 100% isolated).
- Lists buckets for Tenant A / Tenant B (explicitly hides other demo buckets like ddn-kv-cache-01).
- Browses objects (e.g. Llama-3.1-8B-Instruct BFLOAT16 KV tensors in liveops-kv-a) with size & timestamps.
"""
import time
from typing import List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.core.config import FORBIDDEN_BUCKETS, get_s3_client, get_tenant_config, load_config
from app.core.metrics_store import metrics_store

router = APIRouter()

HIDDEN_OTHER_DEMO_BUCKETS = set(FORBIDDEN_BUCKETS) | {
    "ddn-infinia-rag-01",
    "ddn-intelligent-bucket-01",
    "ddn-vss-videos",
}


def _is_protected_bucket(name: str) -> bool:
    low = name.lower()
    if low in HIDDEN_OTHER_DEMO_BUCKETS:
        return True
    if low.startswith("ddn-kv-cache") or low.startswith("ddn-infinia-rag"):
        return True
    return False


@router.get("/explorer/buckets")
def list_explorer_buckets(tenant_key: str = Query("tenant_a")):
    cfg = load_config()
    tcfg = get_tenant_config(tenant_key)

    if cfg.get("mode") == "dryrun":
        return {
            "mode": "dryrun",
            "tenant_key": tenant_key,
            "tenant_name": tcfg["name"],
            "buckets": [
                {"name": tcfg["bucket"], "is_primary": True},
            ],
        }

    try:
        s3 = get_s3_client(tenant_key)
        resp = s3.list_buckets()
        buckets = []
        for b in resp.get("Buckets", []):
            name = b["Name"]
            if _is_protected_bucket(name):
                continue
            buckets.append(
                {
                    "name": name,
                    "created": b["CreationDate"].isoformat() if b.get("CreationDate") else "",
                    "is_primary": name == tcfg["bucket"],
                }
            )
        # Put primary liveops bucket first
        buckets.sort(key=lambda x: (not x["is_primary"], x["name"]))
        return {
            "mode": "live",
            "tenant_key": tenant_key,
            "tenant_name": tcfg["name"],
            "buckets": buckets,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.get("/explorer/buckets/{bucket}/objects")
def list_explorer_objects(
    bucket: str,
    tenant_key: str = Query("tenant_a"),
    prefix: str = Query(""),
    max_keys: int = Query(1000, ge=1, le=1000),
    show_versions: bool = Query(False),
):
    if _is_protected_bucket(bucket):
        raise HTTPException(status_code=403, detail=f"Isolation guardrail: bucket '{bucket}' belongs to another demo.")

    cfg = load_config()
    if cfg.get("mode") == "dryrun":
        return {
            "mode": "dryrun",
            "bucket": bucket,
            "count": 2,
            "total_bytes": 19 * 1024 * 1024,
            "objects": [
                {
                    "key": "vllm@meta-llama/Llama-3.1-8B-Instruct@1@0@-dryrun01@bfloat16",
                    "size": 10 * 1024 * 1024,
                    "last_modified": "",
                },
                {
                    "key": "vllm@meta-llama/Llama-3.1-8B-Instruct@1@0@-dryrun02@bfloat16",
                    "size": 9 * 1024 * 1024,
                    "last_modified": "",
                },
            ],
        }

    try:
        s3 = get_s3_client(tenant_key)
        kwargs = {"Bucket": bucket, "MaxKeys": max_keys}
        if prefix:
            kwargs["Prefix"] = prefix
        objs = []
        total_bytes = 0
        if show_versions:
            resp = s3.list_object_versions(**kwargs)
            for item in resp.get("Versions", []):
                sz = int(item.get("Size", 0))
                total_bytes += sz
                objs.append(
                    {
                        "key": item["Key"],
                        "version_id": item.get("VersionId", ""),
                        "is_latest": bool(item.get("IsLatest", False)),
                        "size": sz,
                        "etag": (item.get("ETag") or "").strip('"'),
                        "last_modified": item["LastModified"].isoformat() if item.get("LastModified") else "",
                    }
                )
        else:
            resp = s3.list_objects_v2(**kwargs)
            for item in resp.get("Contents", []):
                sz = int(item.get("Size", 0))
                total_bytes += sz
                objs.append(
                    {
                        "key": item["Key"],
                        "size": sz,
                        "etag": (item.get("ETag") or "").strip('"'),
                        "last_modified": item["LastModified"].isoformat() if item.get("LastModified") else "",
                    }
                )
        # Most recent first
        objs.sort(key=lambda x: (x["last_modified"], x.get("version_id", "")), reverse=True)
        return {
            "mode": "live",
            "bucket": bucket,
            "show_versions": show_versions,
            "count": len(objs),
            "total_bytes": total_bytes,
            "objects": objs,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.delete("/explorer/buckets/{bucket}/objects")
def delete_explorer_object(bucket: str, key: str = Query(...), tenant_key: str = Query("tenant_a")):
    if _is_protected_bucket(bucket) or not bucket.startswith("liveops-"):
        raise HTTPException(
            status_code=403,
            detail=f"Safety guardrail: object deletion is only permitted inside 'liveops-*' buckets (not '{bucket}').",
        )
    try:
        s3 = get_s3_client(tenant_key)
        s3.delete_object(Bucket=bucket, Key=key)
        return {"status": "deleted", "bucket": bucket, "key": key}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


class BatchDeleteRequest(BaseModel):
    keys: List[str] = []
    delete_all: bool = False


@router.post("/explorer/buckets/{bucket}/delete-batch")
def delete_explorer_batch(bucket: str, req: BatchDeleteRequest, tenant_key: str = Query("tenant_a")):
    """Bulk-delete selected keys (or all objects) inside a 'liveops-*' bucket."""
    if _is_protected_bucket(bucket) or not bucket.startswith("liveops-"):
        raise HTTPException(
            status_code=403,
            detail=f"Safety guardrail: bulk deletion is only permitted inside 'liveops-*' buckets (not '{bucket}').",
        )
    try:
        s3 = get_s3_client(tenant_key)
        deleted_count = 0
        if req.delete_all:
            while True:
                resp = s3.list_objects_v2(Bucket=bucket, MaxKeys=1000)
                contents = resp.get("Contents", [])
                if not contents:
                    break
                batch = [{"Key": o["Key"]} for o in contents]
                s3.delete_objects(Bucket=bucket, Delete={"Objects": batch})
                deleted_count += len(batch)
                if not resp.get("IsTruncated"):
                    break
        else:
            keys = [k for k in req.keys if k]
            for i in range(0, len(keys), 1000):
                batch = [{"Key": k} for k in keys[i : i + 1000]]
                s3.delete_objects(Bucket=bucket, Delete={"Objects": batch})
                deleted_count += len(batch)
        return {"status": "deleted", "bucket": bucket, "deleted_count": deleted_count}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


class RestoreVersionRequest(BaseModel):
    key: str
    version_id: str


@router.post("/explorer/buckets/{bucket}/restore-version")
def restore_object_version(bucket: str, req: RestoreVersionRequest, tenant_key: str = Query("tenant_a")):
    """Roll back / promote a historical S3 object version to become the new LATEST version."""
    if _is_protected_bucket(bucket) or not bucket.startswith("liveops-"):
        raise HTTPException(
            status_code=403,
            detail=f"Safety guardrail: version restore is only permitted inside 'liveops-*' buckets (not '{bucket}').",
        )
    t0 = time.perf_counter()
    try:
        s3 = get_s3_client(tenant_key)
        src = s3.get_object(Bucket=bucket, Key=req.key, VersionId=req.version_id)
        body = src["Body"].read()
        ctype = src.get("ContentType") or "application/octet-stream"
        put_resp = s3.put_object(Bucket=bucket, Key=req.key, Body=body, ContentType=ctype)
        new_ver = put_resp.get("VersionId", "")
        dur_ms = round((time.perf_counter() - t0) * 1000.0, 2)

        metrics_store.record_event(
            category="versioning",
            label=f"Rolled back {req.key} v{req.version_id} → v{new_ver} ({dur_ms} ms)",
            tenant=tenant_key,
            duration_ms=dur_ms,
            status="success",
        )
        return {
            "status": "restored",
            "bucket": bucket,
            "key": req.key,
            "source_version_id": req.version_id,
            "new_version_id": new_ver,
            "size": len(body),
            "duration_ms": dur_ms,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
