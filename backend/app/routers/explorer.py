"""
Infinia Explorer Router (copied/adapted cleanly from Infinia 101, 100% isolated).
- Lists buckets for Tenant A / Tenant B (explicitly hides other demo buckets like ddn-kv-cache-01).
- Browses objects (e.g. Llama-3.1-8B-Instruct BFLOAT16 KV tensors in liveops-kv-a) with size & timestamps.
"""
import re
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
        page_kwargs = {"Bucket": bucket}
        if prefix:
            page_kwargs["Prefix"] = prefix
        objs = []
        total_count = 0
        total_bytes = 0
        max_scan = 50000
        max_display = 1000
        if show_versions:
            paginator = s3.get_paginator("list_object_versions")
            for page in paginator.paginate(**page_kwargs):
                for item in page.get("Versions", []):
                    sz = int(item.get("Size", 0))
                    total_count += 1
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
                    if total_count >= max_scan:
                        break
                if total_count >= max_scan:
                    break
        else:
            paginator = s3.get_paginator("list_objects_v2")
            for page in paginator.paginate(**page_kwargs):
                for item in page.get("Contents", []):
                    sz = int(item.get("Size", 0))
                    total_count += 1
                    total_bytes += sz
                    objs.append(
                        {
                            "key": item["Key"],
                            "size": sz,
                            "etag": (item.get("ETag") or "").strip('"'),
                            "last_modified": item["LastModified"].isoformat() if item.get("LastModified") else "",
                        }
                    )
                    if total_count >= max_scan:
                        break
                if total_count >= max_scan:
                    break
        # Most recent first; for versioned views keep numeric VersionId ordering (v10 > v9 > v2 > v1)
        def _ver_sort_key(x):
            vid = str(x.get("version_id") or "")
            vid_num = int(vid) if vid.isdigit() else -1
            return (x["last_modified"], vid_num, vid)

        objs.sort(key=_ver_sort_key, reverse=True)
        return {
            "mode": "live",
            "bucket": bucket,
            "show_versions": show_versions,
            "count": total_count,
            "displayed": min(len(objs), max_display),
            "total_bytes": total_bytes,
            "objects": objs[:max_display],
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


def _purge_keys_with_versions(s3, bucket: str, target_keys: List[str]) -> int:
    """Permanently delete keys including all S3 Versions and DeleteMarkers on versioned buckets."""
    key_set = set(k for k in target_keys if k)
    if not key_set:
        return 0

    to_delete = []
    # Use common prefix when possible to keep list_object_versions fast
    prefix = ""
    if len(key_set) == 1:
        prefix = next(iter(key_set))
    else:
        first = next(iter(key_set))
        if "/" in first:
            cand = first.split("/", 1)[0] + "/"
            if all(k.startswith(cand) for k in key_set):
                prefix = cand

    try:
        kwargs = {"Bucket": bucket, "MaxKeys": 1000}
        if prefix:
            kwargs["Prefix"] = prefix
        while True:
            resp = s3.list_object_versions(**kwargs)
            for item in resp.get("Versions", []):
                if item["Key"] in key_set:
                    entry = {"Key": item["Key"]}
                    if item.get("VersionId"):
                        entry["VersionId"] = item["VersionId"]
                    to_delete.append(entry)
            for dm in resp.get("DeleteMarkers", []):
                if dm["Key"] in key_set:
                    entry = {"Key": dm["Key"]}
                    if dm.get("VersionId"):
                        entry["VersionId"] = dm["VersionId"]
                    to_delete.append(entry)
            if not resp.get("IsTruncated"):
                break
            kwargs["KeyMarker"] = resp.get("NextKeyMarker", "")
            if resp.get("NextVersionIdMarker"):
                kwargs["VersionIdMarker"] = resp["NextVersionIdMarker"]
    except Exception:
        # Fallback if bucket doesn't support list_object_versions
        to_delete = [{"Key": k} for k in key_set]

    if not to_delete:
        to_delete = [{"Key": k} for k in key_set]

    for i in range(0, len(to_delete), 1000):
        s3.delete_objects(Bucket=bucket, Delete={"Objects": to_delete[i : i + 1000]})
    return len(key_set)


class CreateBucketRequest(BaseModel):
    bucket_name: str
    enable_versioning: bool = False
    enable_object_lock: bool = False


@router.post("/explorer/buckets")
def create_explorer_bucket(req: CreateBucketRequest, tenant_key: str = Query("tenant_a")):
    """Create a new S3 bucket directly on Infinia 2.5 with optional Versioning and Object Lock (WORM)."""
    bname = (req.bucket_name or "").strip().lower()
    if not re.match(r"^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", bname):
        raise HTTPException(
            status_code=400,
            detail="Invalid bucket name. Use 3–63 lowercase letters, numbers, or hyphens (e.g. liveops-demo-01).",
        )
    if _is_protected_bucket(bname):
        raise HTTPException(status_code=403, detail=f"Bucket name '{bname}' is reserved.")

    cfg = load_config()
    t0 = time.perf_counter()
    if cfg.get("mode") == "dryrun":
        return {"status": "created", "bucket": bname, "versioning": req.enable_versioning, "object_lock": req.enable_object_lock, "duration_ms": 15.0}

    try:
        s3 = get_s3_client(tenant_key)
        if req.enable_object_lock:
            s3.create_bucket(Bucket=bname, ObjectLockEnabledForBucket=True)
        else:
            s3.create_bucket(Bucket=bname)

        versioning_enabled = bool(req.enable_object_lock)
        if req.enable_versioning and not req.enable_object_lock:
            s3.put_bucket_versioning(Bucket=bname, VersioningConfiguration={"Status": "Enabled"})
            versioning_enabled = True

        dur_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        flags = []
        if versioning_enabled:
            flags.append("Versioning")
        if req.enable_object_lock:
            flags.append("Object Lock")
        flag_str = f" ({', '.join(flags)})" if flags else ""
        metrics_store.record_event(
            category="admin",
            label=f"Created bucket '{bname}'{flag_str} ({dur_ms} ms)",
            tenant=tenant_key,
            duration_ms=dur_ms,
            status="success",
        )
        return {
            "status": "created",
            "bucket": bname,
            "versioning": versioning_enabled,
            "object_lock": req.enable_object_lock,
            "duration_ms": dur_ms,
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@router.delete("/explorer/buckets/{bucket}")
def delete_explorer_bucket(bucket: str, tenant_key: str = Query("tenant_a")):
    """Permanently empty (all objects, versions, and delete markers) and delete a non-protected bucket."""
    if _is_protected_bucket(bucket):
        raise HTTPException(
            status_code=403,
            detail=f"Safety guardrail: protected bucket '{bucket}' cannot be deleted.",
        )
    t0 = time.perf_counter()
    try:
        s3 = get_s3_client(tenant_key)
        purged_entries = 0
        # Purge all versions & delete markers so versioned or non-empty buckets delete cleanly
        while True:
            resp = s3.list_object_versions(Bucket=bucket, MaxKeys=1000)
            batch = []
            for item in resp.get("Versions", []):
                entry = {"Key": item["Key"]}
                if item.get("VersionId"):
                    entry["VersionId"] = item["VersionId"]
                batch.append(entry)
            for dm in resp.get("DeleteMarkers", []):
                entry = {"Key": dm["Key"]}
                if dm.get("VersionId"):
                    entry["VersionId"] = dm["VersionId"]
                batch.append(entry)
            if not batch:
                break
            for i in range(0, len(batch), 1000):
                s3.delete_objects(Bucket=bucket, Delete={"Objects": batch[i : i + 1000]})
            purged_entries += len(batch)
            if not resp.get("IsTruncated"):
                break

        s3.delete_bucket(Bucket=bucket)
        dur_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        metrics_store.record_event(
            category="admin",
            label=f"Deleted bucket '{bucket}' ({purged_entries} versions purged, {dur_ms} ms)",
            tenant=tenant_key,
            duration_ms=dur_ms,
            status="success",
        )
        return {
            "status": "deleted",
            "bucket": bucket,
            "purged_entries": purged_entries,
            "duration_ms": dur_ms,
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
        _purge_keys_with_versions(s3, bucket, [key])
        return {"status": "deleted", "bucket": bucket, "key": key}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


class BatchDeleteRequest(BaseModel):
    keys: List[str] = []
    delete_all: bool = False


@router.post("/explorer/buckets/{bucket}/delete-batch")
def delete_explorer_batch(bucket: str, req: BatchDeleteRequest, tenant_key: str = Query("tenant_a")):
    """Bulk-delete selected keys (or all objects + versions) inside a 'liveops-*' bucket."""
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
                resp = s3.list_object_versions(Bucket=bucket, MaxKeys=1000)
                batch = []
                for item in resp.get("Versions", []):
                    entry = {"Key": item["Key"]}
                    if item.get("VersionId"):
                        entry["VersionId"] = item["VersionId"]
                    batch.append(entry)
                for dm in resp.get("DeleteMarkers", []):
                    entry = {"Key": dm["Key"]}
                    if dm.get("VersionId"):
                        entry["VersionId"] = dm["VersionId"]
                    batch.append(entry)
                if not batch:
                    break
                for i in range(0, len(batch), 1000):
                    s3.delete_objects(Bucket=bucket, Delete={"Objects": batch[i : i + 1000]})
                deleted_count += len(batch)
                if not resp.get("IsTruncated"):
                    break
        else:
            keys = [k for k in req.keys if k]
            deleted_count = _purge_keys_with_versions(s3, bucket, keys)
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


@router.get("/explorer/buckets/{bucket}/objects/tags")
def get_explorer_object_tags(
    bucket: str,
    key: str = Query(...),
    tenant_key: str = Query("tenant_a"),
):
    """Fetch both Standard AWS S3 tags and DDN Infinia 2.5.1 Unlimited ('ddn:') tags for any object."""
    if _is_protected_bucket(bucket):
        raise HTTPException(status_code=403, detail=f"Isolation guardrail: bucket '{bucket}' belongs to another demo.")
    try:
        s3 = get_s3_client(tenant_key)

        # 1. Default AWS-compliant GetObjectTagging
        t0 = time.perf_counter()
        aws_resp = s3.get_object_tagging(Bucket=bucket, Key=key)
        aws_ms = round((time.perf_counter() - t0) * 1000.0, 2)
        aws_tags = aws_resp.get("TagSet", [])

        # 2. DDN Infinia 2.5.1 Unlimited GetObjectTagging (x-ddn-tagging-unlimited: true)
        def _inject_unlimited(request, **kwargs):
            request.headers["x-ddn-tagging-unlimited"] = "true"
            request.headers["x-ddn-tagging-max-tags"] = "1000"

        s3.meta.events.register("before-sign.s3.GetObjectTagging", _inject_unlimited)
        t1 = time.perf_counter()
        try:
            ddn_resp = s3.get_object_tagging(Bucket=bucket, Key=key)
            ddn_ms = round((time.perf_counter() - t1) * 1000.0, 2)
            all_tags = ddn_resp.get("TagSet", [])
        finally:
            s3.meta.events.unregister("before-sign.s3.GetObjectTagging", _inject_unlimited)

        ddn_only = sorted([t for t in all_tags if t["Key"].startswith("ddn:")], key=lambda x: x["Key"])
        return {
            "bucket": bucket,
            "key": key,
            "aws_count": len(aws_tags),
            "aws_ms": aws_ms,
            "aws_tags": aws_tags,
            "ddn_count": len(ddn_only),
            "ddn_ms": ddn_ms,
            "ddn_tags": ddn_only,
            "total_count": len(all_tags),
        }
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
